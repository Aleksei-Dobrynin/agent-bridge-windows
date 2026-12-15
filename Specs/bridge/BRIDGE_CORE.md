---
title: "BRIDGE_CORE — quick-ref по мосту на ПК (bridge/)"
level: L1
type: architecture
stack: bridge
parent: ../README.md
related: [../PROCESS.md, ../shared/SECURITY_MODEL.md, ../shared/PROTOCOL.md, ../shared/REPO_MAP.md]
sources:
  - ARCHITECTURE.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
  - docs/superpowers/plans/2026-10-31-windows-bridge-core.md
  - docs/superpowers/plans/2026-10-31-agent-adapters.md
  - bridge/server.js
  - bridge/keeper.js
  - bridge/attach.js
  - bridge/start-bridge.js
  - bridge/config.example.json
  - bridge/package.json
  - bridge/lib/
status: draft
updated: 2026-12-15
last-reviewed: 2026-12-09
---

# BRIDGE_CORE — quick-ref

> **Когда читать:** сразу после `README`/`PROCESS`, перед любой правкой `bridge/` (сервер, keeper,
> `claude-mobile`, хук, `lib/`, адаптеры). Отсюда — спуск в паттерн (L2) или модуль (L3).
> Родитель: [`../README.md`](../README.md) · стек: `bridge`.

Мост — Node.js ≥ 20 (CommonJS) только на Windows-хосте (D-9): HTTPS/WSS-сервер, отдельный
keeper-процесс с ConPTY (`node-pty`) на каждую сессию агента, CLI владельца `claude-mobile`, Node-хук
Claude Code. Зависимости — `ws`, `node-pty`, `bonjour-service`, `qrcode-terminal`, `qrcode`, `jsqr`, `pngjs`, xterm
(`bridge/package.json`); новая зависимость — только с «да» оператора ([`../PROCESS.md`](../PROCESS.md)).

### Процессы

| Процесс | Файл | Кто запускает | Роль |
|---|---|---|---|
| Мост | `bridge/server.js` | `start-bridge.js` (задача Планировщика / ярлык, P-4, D-25.4) или `node server.js` (отладка) | HTTPS/WSS `127.0.0.1:port` + LAN-адрес, UDP-маяк `:port+1`, вход туннеля `127.0.0.1:port+2`; сессии, сопряжение, `/hook`, `/stt`, статика web-UI |
| Запускатель | `bridge/start-bridge.js` | действие автозапуска | поднимает `server.js` `detached` + `windowsHide`, `stdio:'ignore'`, сразу выходит |
| Keeper | `bridge/keeper.js` | мост (`createSession`), по процессу на сессию | владеет ConPTY агента и scrollback, переживает рестарт моста; канал — named pipe с HMAC (D-11) |
| `claude-mobile` | `bridge/attach.js` (шим `bridge/claude-mobile.cmd`) | консоль владельца | WSS-клиент с токеном владельца и пиннингом: новая сессия, `-l`, `-a`, `--qr`, `--device`, `--open`, `--rotate-token` |
| Хук | `bridge/hooks/bridge-hook.js` | Claude Code на каждое событие (exec-форма, P-6) | `POST /hook` с токеном хука сессии и пиннингом; всегда exit 0 |
| STT-клиент | `bridge/lib/stt-client.js` | мост, `/stt` | пересылка WAV на STT-сервер `localSTTapplication` (`sttUrl`), очередь, один запрос в полёте, повтор по 429 (D-32) |
| Туннель | `bridge/bin/claude-tunnel.exe` | мост, при включённом интернет-доступе | iroh p2p → `127.0.0.1:port+2` (→ [`../tunnel/TUNNEL.md`](../tunnel/TUNNEL.md)) |

Порядок старта сервера: каталог данных → `config.json` → адаптеры → сертификат → listen на всех
хостах → только затем `onListening` (маяк, туннель, mDNS, `restoreSessions`). Повторный экземпляр
падает по `EADDRINUSE`, не тронув keeper'ов и туннель первого.

### Конфиг `config.json`

Живёт в каталоге данных; при первом старте копируется из `bridge/config.example.json`. Файл
`bridge/config.json` в рабочей копии мост не читает (D-9, без миграции).

| Поле | Без ключа | Смысл |
|---|---|---|
| `port` | 8790 | целое 1..65533 (port+1 — маяк, port+2 — туннель); env `CLAUDE_BRIDGE_LISTEN_PORT` важнее конфига |
| `host` | `auto` | `auto` — loopback + выбранный частный LAN-адрес (P-7, D-17); иначе этот адрес + loopback |
| `defaultAgent` | первый доступный | id агента по умолчанию (D-5) |
| `agents` | `{claude:{}, opencode:{}}` | `{id: {type, name, command, prefixArgs, args, scroll, serviceFile}}` (D-15.4) |
| `defaultCwd` | домашний каталог | каталог по умолчанию и неявный корень устройства (D-21) |
| `projects` | `[]` | разрешённые корни cwd с телефона (D-7); относительные пути отбрасываются |
| `env` | `{}` | целиком в окружение сессий (каталог данных под ACL профиля, D-8) |
| `scrollbackBytes` | 262144 (в примере 1048576) | буфер сессии в мосте и в keeper'е |
| `maxSessions` | 24 | потолок живых сессий |
| `mdnsName` | `claude-bridge` | имя mDNS-сервиса (не имя хоста, D-18.1) |
| `sttUrl`, `sttLanguage`, `sttTimeoutMs`, `sttMaxBytes`, `sttMaxQueue` | `http://127.0.0.1:5001/api/v1/commands/transcribe`, `ru`, 170000, 10485760, 4 | голосовой ввод через STT-сервер (D-32); `sttPython*`/`sttModel`/`sttPrompt` больше не читаются |

`claudeCommand`/`claudeArgs` не читаются — мост пишет предупреждение в лог (M-7).

## 2. Критические правила (сжато; детали — по ссылкам)

| # | Правило | Почему | ❌ / ✅ | Эталон · детали |
|---|---|---|---|---|
| 1 | Пути — только `lib/paths.js`: cwd устройства — `resolveRemoteCwd(cwd, projects, fallback)`, владельца — `resolveLocalCwd` | D-7: одна тестируемая граница; Windows-семантика | ❌ `startsWith`, `path.resolve` на сетевом пути — ✅ `P.canonicalDir`, `P.isInside` | `bridge/server.js:494` · [WINDOWS_PLATFORM](patterns/WINDOWS_PLATFORM.md) |
| 2 | Любой spawn команды из PATH/конфига — `which.resolveSpawn`; Claude/opencode — реальный `.exe` за шимом | P-4, поправка 7 подплана 1: node-pty ломает кавычки `.cmd` | ❌ `spawn('claude.cmd', [...])` — ✅ `resolveSpawn(cmd, args)` | `bridge/keeper.js:61` · [WINDOWS_PLATFORM](patterns/WINDOWS_PLATFORM.md) |
| 3 | Состояние и секреты — только в каталоге данных (`ensureDataDirs`) | P-1, M-1: секреты вне рабочей копии git | ❌ файлы рядом с `server.js` — ✅ `DATA.sessions`, `DATA.certs` | `bridge/server.js:31` · [`../shared/REPO_MAP.md`](../shared/REPO_MAP.md) |
| 4 | Канал мост↔keeper — только `lib/keeper-channel.js`; до HMAC keeper ничего не отдаёт | D-11: pipe доступен по SMB (P-5 шаг 6) | ❌ `net.connect(pipe)` без рукопожатия — ✅ `K.connectAuthenticated` | `bridge/server.js:406` · [SESSIONS_KEEPER](modules/SESSIONS_KEEPER.md) |
| 5 | Окружение сессии в meta-файл не пишется; собственные переменные моста агенту не передаются | `OPENCODE_PASSWORD` и `process.env` — секреты; M-11 | ❌ `meta.env = childEnv` — ✅ env только процессу keeper'а | `bridge/server.js:536` · [SESSIONS_KEEPER](modules/SESSIONS_KEEPER.md) |
| 6 | Устройство передаёт только id агента и id опций; сырые `args` и `command` — только владельцу | P-3, D-5, M-7 | ❌ `args` с телефона — ✅ `normalizeOptions` | `bridge/server.js:1351` · [AGENT_ADAPTERS](modules/AGENT_ADAPTERS.md) |
| 7 | События агента — только через `emitEvents` → `session-events.applyEvents`; ответ — семантический `reply` | D-4, P-2 | ❌ рассылка `notify` мимо `SE` — ✅ `emitEvents(s, adapterCall(...))` | `bridge/server.js:350` · [`../shared/PROTOCOL.md`](../shared/PROTOCOL.md) |
| 8 | Исключение адаптера или кривой вход не роняют мост: `adapterCall`, `V.*` на каждое поле, try/catch на WS-сообщение | P-10, контракт P-2 | ❌ прямой `s.adapter.onHook(...)` — ✅ `adapterCall(s, 'onHook', fn, [])` | `bridge/server.js:340` |
| 9 | Авторизация и Origin — до апгрейда WS; токены сравниваются только `safeEq` | P-1, H-1, M-3, m-1 | ❌ проверка после `handleUpgrade` — ✅ `principal(req)` + `originAllowed` | `bridge/server.js:1198` · [AUTH_PAIRING](modules/AUTH_PAIRING.md), [`../shared/SECURITY_MODEL.md`](../shared/SECURITY_MODEL.md) |
| 10 | Текст агента для человека — через `lib/display-text.js` | D-19.2: хвост команды не прячется | ❌ `p.tool_input.command` как есть — ✅ `displayText(...)` | `bridge/agents/claude.js:73` |
| 11 | Побочные эффекты во внешнем мире (маяк, туннель, mDNS, keeper'ы) — только в `onListening` | поправка 15 подплана 1: второй экземпляр гасил туннель первого | ❌ `restoreSessions()` до listen — ✅ в `onListening` | `bridge/server.js:1624` · [NETWORK_DISCOVERY](modules/NETWORK_DISCOVERY.md) |
| 12 | Тестовый режим `CLAUDE_BRIDGE_TEST` — без mDNS, QR, файлового лога и туннеля | тесты не трогают реальную систему (PROCESS) | ❌ запуск туннеля в тесте — ✅ ранний `return` по `TEST_MODE` | `bridge/server.js:715` · [TESTING](patterns/TESTING.md) |

## 3. Переиспользуемое: `bridge/lib/*` (обязан использовать)

| Модуль | Ответственность | Когда использовать |
|---|---|---|
| `datadir.js` | каталог данных `%LOCALAPPDATA%\ClaudeBridge` / `CLAUDE_BRIDGE_HOME`, подкаталоги `sessions`, `logs`, `certs` | любой путь к состоянию моста |
| `paths.js` | канонизация, вложенность, `~`/`%VAR%`, отказ UNC/устройств (D-7) | любой путь из конфига или с телефона |
| `which.js` | поиск по PATH/PATHEXT, `.cmd` через `cmd.exe` с экранированием cross-spawn | любой spawn команды |
| `agent-exe.js` | реальный `.exe` за npm-шимом (`npmShimExe`) | адаптеры агентов |
| `win32-input.js` | Esc, `CONSOLE_RESET`, распознавание Ctrl+\ в win32-input-mode (D-23, D-25.5) | клавиши в ConPTY, выход `claude-mobile` |
| `keeper-channel.js` | имя pipe, HMAC-рукопожатие, JSON-строки с лимитами, `fitHello` | только канал мост↔keeper |
| `tokens.js` | токен владельца, одноразовые ott, `safeEq` | любое сравнение секрета |
| `cert.js` | сертификат через PowerShell, `pinnedTlsOptions` (P-4, M-8) | TLS сервера; любой клиент к мосту |
| `origin.js` | allowlist `Origin` (P-1, m-1) | HTTP и WS-апгрейд |
| `validate.js` | проверка типов входов, `cleanTitle` (P-10, L-8) | каждое WS-сообщение и HTTP-тело |
| `session-events.js` | статус, `pending`, `notify`/`requestClosed` из событий адаптера | только из `emitEvents`/`dropSession` |
| `display-text.js` | очистка невидимых/bidi, «начало…конец», подписи кнопок ≤ 40 (D-19.2, D-23.6) | любой недоверенный текст для человека |
| `confirmations.js` | ожидающие подтверждения D-13 с `checkCode` и паузой (D-22.3) | `pairinfo`, `setInternet` |
| `lan.js` | частный LAN-адрес (P-7, D-17, m-5) | `host:"auto"` |
| `mdns.js` | mDNS без имени ПК и чужих адресов (D-18.1) | объявление моста |
| `log.js` | `console.*` → `logs\bridge.log`, ротация 5 МБ, экранирование переводов строк | только сервер вне тестового режима |
| `open-url.js` | ссылка входа и запуск браузера | `claude-mobile --open` |

Адаптеры агентов — `bridge/agents/*` (→ [AGENT_ADAPTERS](modules/AGENT_ADAPTERS.md)).

## 4. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| Отсоединённый скрытый запуск моста | `bridge/start-bridge.js:10` |
| Каталог данных с переопределением для тестов | `bridge/lib/datadir.js:8` |
| Порт: env поверх конфига, строгая проверка | `bridge/server.js:55` |
| Реестр адаптеров из конфига | `bridge/server.js:75` |
| Создание сессии (агент → cwd → spawnSpec → meta → keeper) | `bridge/server.js:473` |
| Изоляция исключений адаптера | `bridge/server.js:340` |
| Кто это: владелец / устройство | `bridge/server.js:241` |
| Апгрейд WS: Origin → principal → лимит | `bridge/server.js:1183` |
| Обработка WS-сообщения (валидация + try/catch) | `bridge/server.js:1326` |
| Старт побочных эффектов после listen | `bridge/server.js:1609` |

## 5. Текущее состояние / долг

- **Нет перезапуска после падения (m-4):** `lib/log.js` вешает `uncaughtException` → `FATAL` в лог и
  `exit(1)` (`bridge/lib/log.js:33`); задача Планировщика и `start-bridge.js` процесс не контролируют.
- Мост работает только в сеансе пользователя (не служба: session 0 ломает ConPTY) — до входа в
  Windows недоступен.
- Установка на реальном ПК и 16 ручных сценариев на телефоне не выполнялись (ARCHITECTURE §12).
- Детали ограничений модулей — §5 дочерних спеков.

## 6. Open Questions

Открытых вопросов уровня ядра в inventory нет. OT-11 (📋 тихий откат cwd) — в
[SESSIONS_KEEPER](modules/SESSIONS_KEEPER.md) §6. Новое — к оператору (PROCESS, arch-approval).

## 7. Навигация

> ⬆ Родитель: [`../README.md`](../README.md)
> ⬇ Дети: [`./patterns/WINDOWS_PLATFORM.md`](./patterns/WINDOWS_PLATFORM.md), [`./patterns/TESTING.md`](./patterns/TESTING.md), [`./modules/SESSIONS_KEEPER.md`](./modules/SESSIONS_KEEPER.md), [`./modules/AGENT_ADAPTERS.md`](./modules/AGENT_ADAPTERS.md), [`./modules/CLAUDE_HOOK.md`](./modules/CLAUDE_HOOK.md), [`./modules/AUTH_PAIRING.md`](./modules/AUTH_PAIRING.md), [`./modules/NETWORK_DISCOVERY.md`](./modules/NETWORK_DISCOVERY.md), [`./modules/INSTALLER_RELEASE.md`](./modules/INSTALLER_RELEASE.md), [`../web/WEB_UI.md`](../web/WEB_UI.md)
> ↔ Related: [`../PROCESS.md`](../PROCESS.md), [`../shared/SECURITY_MODEL.md`](../shared/SECURITY_MODEL.md), [`../shared/PROTOCOL.md`](../shared/PROTOCOL.md), [`../shared/REPO_MAP.md`](../shared/REPO_MAP.md)
> 📎 Pointers: `ARCHITECTURE.md §3` (мост), `§12` (ограничения), `docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md` (D-N, P-N), `docs/superpowers/plans/2026-10-31-windows-bridge-core.md` («Поправки»), `mem:core`
