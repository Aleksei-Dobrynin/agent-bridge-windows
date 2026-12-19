---
title: "Адаптеры агентов: контракт, claude, opencode, generic"
level: L3
type: module
stack: bridge
parent: ../BRIDGE_CORE.md
related: [./CLAUDE_HOOK.md, ./SESSIONS_KEEPER.md, ../../shared/PROTOCOL.md]
sources:
  - bridge/agents/index.js
  - bridge/agents/claude.js
  - bridge/agents/opencode.js
  - bridge/agents/opencode-client.js
  - bridge/agents/generic.js
  - bridge/agents/keys.js
  - bridge/lib/session-events.js
  - bridge/lib/display-text.js
  - bridge/server.js
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
  - docs/superpowers/plans/2026-10-31-agent-adapters.md
status: draft
updated: 2026-12-09
last-reviewed: 2026-12-15
---

# Адаптеры агентов

> **Когда читать:** правишь `bridge/agents/*`, разбор хуков/SSE, кнопки ответа, запуск агента или
> добавляешь агента. Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md) · стек: `bridge`.

Специфика агента живёт только в адаптере (D-3): ядро моста не знает про Claude или opencode. Реестр
`loadAgents` строит адаптеры из `config.agents` (без ключа — `claude` и `opencode`, если найдены).
События адаптера применяет `lib/session-events.js`, ответы — семантический `reply` (D-4).

## 2. Правила

### 2.1 Контракт (P-2, финализация D-15.3) — `bridge/agents/index.js:3`

| Поле / метод | Смысл |
|---|---|
| `id`, `name`, `options[{id,label,type:'bool'}]` | диалог новой сессии; устройство шлёт только id опций (P-3) |
| `scroll: 'wheel'\|'pageKeys'` | чем клиент листает альтернативный экран (D-10) |
| `scrollStep: number` | строк TUI за одно событие колеса (целое ≥ 1, D-31): claude 1, opencode 3 (не замерено), generic 1; переопределяется `agents.<id>.scrollStep` (`bridge/agents/scroll-step.js:3`) |
| `keys: [{id,label,seq}]` | кнопки агента на панели клавиш клиента (D-34): умолчание адаптера (может отсутствовать — нет кнопок); реестр заменяет его целиком `agents.<id>.keys` (`[]` — без кнопок, не массив — умолчание + строка в логе); `id` — `^[a-z][a-z0-9-]{0,31}$`, `label` — `labelText` ≤ 24, `seq` — сырые байты 1…256, ≤ 16 кнопок; клиенту — только `{id,label}`, нажатие — WS `key` (`bridge/agents/keys.js:15`) |
| `events: 'hook'\|'sse'\|'none'` | источник событий |
| `available()` | исполняемый файл найден; недоступный адаптер не регистрируется |
| `async spawnSpec({cwd,title,options,rawArgs})` → `{command,args,env,state}` | что запустит keeper; `env` — добавка к окружению; `state` → `meta.agentState` |
| `isResumeLike({options,rawArgs})` | для конфликта resume (D-7) |
| `onHook(session,payload)`, `onInput(session,data)` → `Event[]` | хук `/hook`; ввод `input` с любого клиента (не `scroll` и не клавиши `reply`) |
| `subscribe(session,emit)` → `unsubscribe` | для `events:'sse'` |
| `async reply(session,request,decision,io)` → `{ok,stale?,error?:'failed',events}` | `io.write(data)` → `false`, если клавиша не дошла |

`Event`: `status{working|waiting|idle}` · `request{requestId,message,choices,agentSessionId?}` ·
`requestClosed{requestId}` · `notify{message,done?}`.

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---|---|---|---|
| 1 | Адаптер не бросает из `onHook`/`onInput`/`reply`: вход — недоверенный payload; `session.runtime` создаёт сам | контракт P-2; мост дополнительно оборачивает `adapterCall` | ❌ `p.tool_input.command.trim()` без проверок — ✅ `safe(fn)` | `bridge/agents/claude.js:283` |
| 2 | `decision` — только `once`/`always`/`reject`, и только из `choices` открытого запроса; подписи ≤ 40, `message` ≤ 500 (обрезает мост) | D-4, M-5 | ❌ кнопка без проверки `choices` — ✅ `cleanChoices` | `bridge/lib/session-events.js:7` |
| 3 | `reply`: запрос уже закрыт → `{ok:false, stale:true}` + `requestClosed`; клавиша не дошла → `error:'failed'`, запрос остаётся открытым | D-19.6, M-4 | ❌ `ok:true` при `io.write() === false` — ✅ эталон | `bridge/agents/claude.js:274` |
| 4 | Текст для человека — `displayText`/`labelText`; подпись «Всегда» — конкретная (D-23.6) | D-19.2: хвост команды виден | ❌ сырой `tool_input` — ✅ `describeTool(p)` | `bridge/agents/claude.js:68` |
| 5 | Id агента — `^[a-z][a-z0-9-]{0,31}$`; `type` по умолчанию = id для `claude`/`opencode`, иначе `generic`; неизвестный тип/недоступный агент — пропуск с причиной в логе | D-15.4, M-8 | — | `bridge/agents/index.js:42` |
| 6 | Сессия, чей агент пропал из конфига, или своя команда владельца — `generic` «только зеркало» | P-3: устройство не выбирает команду | — | `bridge/server.js:86` |
| 7 | Повтор ожидающих запросов новому WS-клиенту делает мост, не адаптер | D-20 | — | `bridge/server.js:1314` |

### 2.2 `claude` (events: hook)

| # | Правило | Почему | Эталон |
|---|---|---|---|
| 1 | Запуск — `claude.exe` за npm-шимом `claude.cmd`, иначе `claude.exe` из PATH; опции `resume` → `--resume`, `skipPermissions` → `--dangerously-skip-permissions`; resume-подобны также `-r`, `--continue`, `-c` | живая проба 2.1.284, D-19.5, P-3 | `bridge/agents/claude.js:297` |
| 2 | Источник запроса — хук `PermissionRequest` (мгновенно, без `tool_use_id`); кнопки — только для белого списка (Bash, PowerShell, Edit, MultiEdit, Write, NotebookEdit, WebFetch, WebSearch, Read, Glob, Grep, Task, `mcp__*`), иначе информационное `notify` | D-19.4: в `AskUserQuestion`/`ExitPlanMode` клавиши 1/2 значат другое | `bridge/agents/claude.js:185` |
| 3 | «Всегда» — только при непустом `permission_suggestions`, подпись — правила/каталоги из него | D-19.4, D-23.6 | `bridge/agents/claude.js:191` |
| 4 | Параллельные диалоги — очередь FIFO; `PreToolUse` открытый запрос не закрывает | D-19.3 | `bridge/agents/claude.js:197` |
| 5 | `Notification[idle_prompt]` — тишина; `[permission_prompt]` — игнор при открытом запросе и 8 с после активного ввода; в восстановленной сессии — `waiting` + уведомление без кнопок; если `PermissionRequest` уже видели — только уведомление; иначе запасной запрос `once`/`reject` | D-23.5, D-23.4 (клавиши вслепую не шлём), M-6 | `bridge/agents/claude.js:200` |
| 6 | Статусы: `UserPromptSubmit`/`PreToolUse`/`PostToolUse` → `working`; `Stop` → очередь сброшена, `idle` + `notify{done}`; события с `agent_id` статус не меняют (кроме запроса) | D-15.9, живая проба (субагенты) | `bridge/agents/claude.js:218` |
| 7 | Ответ — клавиши без Enter: `once` → `1`, `always` → `2`, `reject` → `W32.ESC` | живая проба диалога; D-23.1 | `bridge/agents/claude.js:27` |
| 8 | Любой непассивный ввод в PTY закрывает открытый запрос (Esc/`4` — отказ: очередь сброшена, `idle`); пассивны отчёт фокуса, CPR, DA, DECRPM, OSC, DCS, ответ kitty, колесо/движение мыши | D-15.9, D-19.1: xterm сам отвечает на запросы из буфера | `bridge/agents/claude.js:250` |
| 9 | Признак `sawPermissionRequest` хранится в `agentState` (мост перепишет meta) | M-6: после рестарта `Notification` не открывает запрос с кнопками | `bridge/agents/claude.js:132` |

### 2.3 `opencode` (events: sse) — D-2, D-12, D-14

| # | Правило | Почему | Эталон |
|---|---|---|---|
| 1 | Сервис — общий фоновый `opencode service` пользователя: `service.json` из `%USERPROFILE%\.local\state\opencode\` (или `XDG_STATE_HOME`, или `agents.<id>.serviceFile`); только loopback, из `url` берётся origin | D-12; M-1: пароль не уходит с ПК; M-2 | `bridge/agents/opencode-client.js:38` |
| 2 | Авторизация — `Basic opencode:<password>`; живость — `GET /api/info`; не отвечает → `opencode service start` (через `resolveSpawn`, каталог — домашний) и ожидание ≤ 25 с одной общей попыткой | живая проба v2.1.4; M-3, M-4 | `bridge/agents/opencode-client.js:118` |
| 3 | `spawnSpec`: `POST /api/session {title, location:{directory}, permissions?}` → `ses_…`; TUI `opencode.exe --server <url> --session <id>`, пароль — только env `OPENCODE_PASSWORD`; `state.opencodeSessionId` | D-12; пароль не в аргументах и не в meta | `bridge/agents/opencode.js:82` |
| 4 | По умолчанию разрешения opencode не меняются; опция `askShell` → `permissions:[{action:'shell',resource:'*',effect:'ask'}]` | D-14: стандартное поведение агента | `bridge/agents/opencode.js:15` |
| 5 | События — SSE `GET /api/event` (поток общий, фильтр по `sessionID`); тишина 45 с → переподключение, пауза 0,5–10 с, сброс по первому байту потока | живая проба (heartbeat 15 с); M-7 | `bridge/agents/opencode-client.js:267` |
| 6 | После (пере)подключения — ресинхронизация: список разрешений сессии и дочерних + `/api/session/active`; закрываются только запросы, известные до `startedAt` | пропущенное при обрыве не досылается; M-5, M-6 | `bridge/agents/opencode.js:159` |
| 7 | Карта: `permission.asked` → `request` + `waiting`; `permission.replied` → `requestClosed`; `session.execution.started` → `working`; `succeeded`/`failed`/`interrupted` → `idle` + `notify{done}`; «Всегда» — только при непустом `save[]` | живая проба; D-23.6 | `bridge/agents/opencode.js:135` |
| 8 | Дочерние сессии субагентов (`session.created` с `parentID`, поиск `GET /api/session?parentID=` до глубины 4): их `permission.*` — подписчику корня, `execution.*` статус корня не меняют; `agentSessionId` запроса — дочерняя сессия, ответ идёт по её пути | D-23.3 (B-3) | `bridge/agents/opencode-client.js:337` |
| 9 | Ответ — `POST /api/session/{sid}/permission/{rid}/reply {decision}`: 204/200 → ok, 404 `PermissionNotFoundError` → stale, прочее (вкл. сетевой сбой) → failed | D-12, M-6 | `bridge/agents/opencode-client.js:191` |
| 10 | Ввод в TUI запрос не закрывает (`onInput` пуст) — закрытие придёт как `permission.replied`; после `kill` сессия в сервисе не удаляется | D-15.11 | `bridge/agents/opencode.js:116` |
| 11 | Кнопки по умолчанию — keybinds opencode: «◀ вкл» `Alt+↑` (`\u001b[1;3A`, `session.tab.previous`), «вкл ▶» `Alt+↓` (`\u001b[1;3B`, `session.tab.next`), «☰ сессии» `Ctrl+X L` (`\u0018l`, `<leader>l`); переназначили клавиши — `agents.opencode.keys` | D-34; живая проба 2.6.4 в ConPTY | `bridge/agents/opencode.js:82` |

### 2.4 `generic` (events: none) и новый агент

`generic` — только зеркало (D-15.5): `command` обязателен, `args`, `scroll` из конфига (по умолчанию
`pageKeys`), `scrollStep` (по умолчанию 1), `keys` (по умолчанию нет), ни статусов, ни запросов, `reply` → `ok:false` (`bridge/agents/generic.js:7`).
Сессия своей команды владельца (зеркало вне реестра) кнопок не имеет.

> **Правило.** Новый TUI-агент без событий подключать **конфигом**:
> `agents.<id> = { type:'generic', command, args, scroll, scrollStep, keys }`. Новый тип адаптера (события/ответы) —
> модуль `bridge/agents/<type>.js` с `create(id, cfg, opts)` по контракту §2.1, регистрация в `TYPES`,
> тест `bridge/test/agent-<type>.test.js` с фейком — и только после «да» оператора.
> **Почему.** D-3: прочие агенты подключаются без кода; новый адаптер — изменение интерфейса/скоупа
> (arch-approval, [`../../PROCESS.md`](../../PROCESS.md)).
> ✅ запись в `config.json` — ❌ `if (agent === 'x')` в `server.js` (отвергнутый вариант C в D-3).
> **Эталон:** `bridge/agents/index.js:38`.

## 3. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `loadAgents`, `normalizeOptions` | `bridge/agents/index.js:108` | реестр и опции устройства |
| `npmShimExe`, `findOnPath`, `resolveSpawn` | `bridge/lib/agent-exe.js:11`, `bridge/lib/which.js:62` | поиск и запуск `.exe` агента |
| `cleanText`, `displayText`, `clipMiddle`, `labelText` | `bridge/lib/display-text.js:53` | текст и подписи кнопок |
| `ESC` (Esc в win32-input-mode) | `bridge/lib/win32-input.js:8` | клавиша отказа |
| `OpencodeClient`, `sseParser` | `bridge/agents/opencode-client.js:426` | любой обмен с сервисом opencode |
| `applyEvents`, `closeAllRequests`, `DECISIONS` | `bridge/lib/session-events.js:73` | применение событий (только в мосте) |
| `keysFrom`, `publicKeys`, `keySeq` | `bridge/agents/keys.js:15`, `bridge/agents/keys.js:44`, `bridge/agents/keys.js:49` | кнопки агента: конфиг/умолчание, выдача клиенту, последовательность по `keyId` (D-34) |

## 4. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| Хук → событие до ответа хуку | `bridge/server.js:984` |
| WS `reply`: stale / проверка `choices` / `replying` | `bridge/server.js:1400` |
| Закрытие запроса и показ следующего из очереди | `bridge/agents/claude.js:162` |
| Пассивный ввод | `bridge/agents/claude.js:55` |
| Подписка SSE с ресинхронизацией | `bridge/agents/opencode.js:110` |
| Фейковый сервис opencode для тестов | `bridge/test/helpers/fake-opencode.js:9` |

## 5. Текущее состояние / долг

- Очередь FIFO (D-19.3) вживую не наполняется: Claude 2.1.284 сериализует диалоги (задача 17).
- Ответ «3» на ПК в 3-пунктовом диалоге (= No) оставляет `working` до следующего события — принято
  (поправка 8 подплана 2).
- «Готово» может прийти раньше окончания фонового субагента Claude (O-2, D-23.7); после рестарта моста
  при открытом диалоге кнопок нет (D-23.4).
- opencode v2.1.4 не присылает текст запроса — сообщение собирается из `action` + `resources`; API
  меняется между версиями (риск D-2).
- `generic` — без статусов, уведомлений и кнопок (ARCHITECTURE §12).
- Прокрутка Claude Code без `"tui":"fullscreen"` не проверена (живая проба, «Мышь»).

## 6. Open Questions

Открытых вопросов по адаптерам в inventory нет.

## 7. Навигация

> ⬆ Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md)
> ↔ Related: [`./CLAUDE_HOOK.md`](./CLAUDE_HOOK.md), [`./SESSIONS_KEEPER.md`](./SESSIONS_KEEPER.md), [`../../shared/PROTOCOL.md`](../../shared/PROTOCOL.md)
> 📎 Pointers: `ARCHITECTURE.md §3.3` («Адаптеры агентов»), inventory (D-2…D-5, D-10, D-12, D-14, D-15, D-19, D-20, D-23, живые пробы), `docs/superpowers/plans/2026-10-31-agent-adapters.md` («Поправки»)
