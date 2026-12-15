---
title: "Сессии и keeper: жизненный цикл, канал по named pipe, рестарт моста"
level: L3
type: module
stack: bridge
parent: ../BRIDGE_CORE.md
related: [./AGENT_ADAPTERS.md, ../patterns/WINDOWS_PLATFORM.md, ../../shared/PROTOCOL.md]
sources:
  - bridge/server.js
  - bridge/keeper.js
  - bridge/lib/keeper-channel.js
  - bridge/lib/paths.js
  - bridge/attach.js
  - ARCHITECTURE.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
  - docs/superpowers/plans/2026-10-31-windows-bridge-core.md
status: draft
updated: 2026-12-15
last-reviewed: 2026-12-15
---

# Сессии и keeper

> **Когда читать:** правишь создание/восстановление/завершение сессии, `keeper.js`, канал мост↔keeper,
> scrollback, размер PTY, attach или конфликт resume. Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md) ·
> стек: `bridge`.

Сессия = meta-файл `<данные>\sessions\<id>.json` + отсоединённый процесс `keeper.js`, который владеет
ConPTY агента и переживает рестарт моста. Мост держит в памяти объект сессии (`makeSession`) и говорит
с keeper'ом JSON-строками по named pipe после взаимного HMAC-рукопожатия (D-11).

**Цикл:** `create` → `createSession` (агент, cwd, опции, конфликт resume, `spawnSpec`) → meta + spawn
keeper'а → `connectKeeper` → `hello`/`out` → клиенты `attach` → `input`/`resize`/`scroll` → `kill` или
выход агента → `exit` → `dropSession`. Рестарт моста: `restoreSessions` → переподключение к живым keeper'ам.

## 2. Правила

### 2.1 Создание

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---|---|---|---|
| 1 | До создания — потолок `maxSessions` (24) и не более 10 созданий в минуту на устройство | каждая сессия — процесс keeper'а + PTY (защита от исчерпания) | — | `bridge/server.js:1343-1350` |
| 2 | Агент: своя `command` владельца → `generic` «custom»; `agent` не указан или `null` → `defaultAgent`; указан, но не строка/неизвестен → отказ | D-5, M-2, D-22.4; P-3: устройство не выбирает команду | ❌ тихое умолчание при неверном id — ✅ `userError('неизвестный агент')` | `bridge/server.js:481-494` |
| 3 | cwd устройства — `resolveRemoteCwd` (вне `projects` → `defaultCwd`), владельца — `resolveLocalCwd`; всегда канонический | D-7, D-21; `--resume` находит беседы только по каноническому пути | ❌ `cwd` как пришёл — ✅ эталон | `bridge/server.js:495-498` |
| 4 | Опции устройства — `normalizeOptions` (только объявленные адаптером, значение строго `true`); сырые `args` — только владельцу | P-3 | ❌ `options` как есть — ✅ эталон | `bridge/server.js:499-500` |
| 5 | Resume рядом с живой сессией того же агента в том же каталоге (`samePath`) → `createConflict{cwd, live}`; повтор — `force:true` после согласия человека | D-7, D-15.2: resume открытой беседы создаёт её копию; пути сравнивает мост | ❌ сравнение cwd на клиенте — ✅ `isResumeLike` + `P.samePath` | `bridge/server.js:504-507` |
| 6 | У каждой сессии свои секрет канала (32 байта) и токен хука; id — `s<seq>-<6 hex>` | P-1, D-11; `V.sessionId` принимает только эту форму | — | `bridge/server.js:515-519` |
| 7 | Окружение keeper'а: окружение моста без `CLAUDE_BRIDGE_HOME`/`_LISTEN_PORT`/`_TEST` + `config.env` + env адаптера + `CLAUDE_BRIDGE_SESSION`/`_HOOK_TOKEN`/`_PORT`/`_CERT_FP`/`_KEEPER_SECRET`; в meta env не пишется | M-11; `OPENCODE_PASSWORD` и `process.env` — секреты, а meta остаётся на диске | ❌ `meta.env` — ✅ env только процессу | `bridge/server.js:537-554` |
| 8 | Keeper — `spawn(node keeper.js <meta>)` `detached` + `windowsHide` + `stdio:'ignore'` + `unref`; `keeperPid` дописывается в meta через tmp + rename | P-4; M-6: по pid после рестарта видно, жив ли keeper; keeper не должен увидеть полфайла | ❌ `writeFileSync(metaPath)` поверх читаемого — ✅ эталон | `bridge/server.js:560-578` |

### 2.2 Keeper

> **Правило.** Keeper берёт секрет из `CLAUDE_BRIDGE_KEEPER_SECRET` и **удаляет** его из окружения до
> запуска агента; секрет — 64 hex, `meta.pipe` — строго `\\.\pipe\claude-bridge-<32 hex>`; сначала
> `listen` на pipe, затем PTY; любая ошибка — причина в `logs\keeper-<id>.log`, meta удаляется, выход.
> **Почему.** D-11: агент не должен видеть секрет канала; `listen(undefined)` открыл бы TCP-порт;
> pipe занят → агент не стартует (поправка 8 подплана 1).
> ✅ `die(code, reason)` — ❌ запуск агента до `listen`, секрет в env агента.
> **Эталон:** `bridge/keeper.js:42`, `bridge/keeper.js:103`.

| # | Правило | Почему | Эталон |
|---|---|---|---|
| 1 | Не более 16 аутентифицированных клиентов, всего сокетов — 64 | исчерпание ресурсов keeper'а | `bridge/keeper.js:85`, `bridge/keeper.js:101` |
| 2 | Вход после рукопожатия: `in` (одиночный Esc → `W32.ESC`, D-23.1), `resize` (целые 1..1000), `kill`; прочее игнорируется | недоверенный канал не роняет PTY | `bridge/keeper.js:91` |
| 3 | Выход: `hello` (буфер, cols, rows, pid) — через `fitHello` ≤ 6 МБ; `out`; `exit` + удаление meta + явный `process.exit` | M-7; node-pty держит цикл событий | `bridge/keeper.js:88`, `bridge/keeper.js:75` |
| 4 | Scrollback keeper'а — `meta.scrollbackBytes` (без ключа 256 КБ), обрезка по кускам с головы | после рестарта моста экран берётся из буфера keeper'а | `bridge/keeper.js:69` |

### 2.3 Канал `lib/keeper-channel.js` (D-11)

| # | Правило | Почему | Эталон |
|---|---|---|---|
| 1 | Взаимный HMAC-SHA256 challenge-response: keeper шлёт `challenge{nonce}`, мост — `auth{mac('client'), nonce}`, keeper — `auth-ok{mac('server')}`; nonce — 32 байта, сравнение `timingSafeEqual` | pipe доступен по SMB (P-5 шаг 6); мост должен знать, что говорит с настоящим keeper'ом | `bridge/lib/keeper-channel.js:74`, `bridge/lib/keeper-channel.js:116` |
| 2 | До рукопожатия keeper ничего не отдаёт (даже `hello`), строка ≤ 4 КБ, таймаут 2 с; после — лимит 8 МБ на строку | D-11; ревью I-1, M-1, M-2 | `bridge/lib/keeper-channel.js:8` |
| 3 | Лимит проверяется на **каждую** законченную строку по текущему значению; `setLimit` синхронно из обработчика | CR-1: `auth-ok` + большой `hello` в одном чанке | `bridge/lib/keeper-channel.js:48` |
| 4 | `socket.setEncoding('utf8')` до разбора | IM-1: многобайтовый символ режется между чанками | `bridge/lib/keeper-channel.js:41` |
| 5 | Ошибка/мусор до аутентификации — `destroy`, не исключение | keeper падал от `{"nonce":{"toString":1}}` (поправка 6) | `bridge/lib/keeper-channel.js:83` |

### 2.4 Мост: подключение, рестарт, клиенты

| # | Правило | Почему | Эталон |
|---|---|---|---|
| 1 | `hello` заменяет буфер моста и досылается уже подключённым клиентам как `scrollback` | создатель делает `attach` раньше `hello` — иначе пустой экран до первой клавиши | `bridge/server.js:416-433` |
| 2 | `out` — в буфер (обрезка по `scrollbackBytes`) и `output` клиентам сессии; `exit` и обрыв канала → `dropSession` | один путь завершения | `bridge/server.js:435-444`, `bridge/server.js:412-413` |
| 3 | `restoreSessions` — только из `onListening`; meta принимается, если имя файла = `id`, `pipe` и `secret` проходят regex; сессия помечается `restored` | поправка 11 (UNC → NTLM), поправка 15; D-23.4 | `bridge/server.js:595-602` |
| 4 | Переподключение: быстрые повторы (20 при создании, 3 при восстановлении), затем, пока жив `keeperPid`, — с паузой ×2 до 4 с, всего до 30 с; keeper мёртв → meta удаляется; жив, но молчит → сессия скрыта, meta остаётся | M-6: зомби-сессии не восстанавливаются вечно; живой keeper не теряется | `bridge/server.js:447-469` |
| 5 | `agentState` после `onHook` переписывается в meta (tmp + rename), только если meta существует | M-6: состояние адаптера переживает рестарт; keeper удаляет meta при выходе | `bridge/server.js:360` |
| 6 | Одно WS-соединение — одна сессия: `attach` к другой убирает клиента из старой; отдельного `detach` нет — отсоединение = закрытие WS | OT-8 вне скоупа (D-9) | `bridge/server.js:1378`, `bridge/server.js:1559` |
| 7 | Размер PTY «следует за тем, кто печатает»: зритель не меняет размер; при `attach` — только если клиент один | несколько клиентов разного размера | `bridge/server.js:1387`, `bridge/server.js:1396-1398` |
| 8 | `input` → keeper; `onInput` адаптера — только если ввод ушёл (`keeperSend` true); `scroll` — в PTY без `onInput` и без смены «владельца размера» | M-9, D-15.9 | `bridge/server.js:1404`, `bridge/server.js:1440-1445` |
| 9 | `kill` — только живой сессии, через keeper (`term.kill`); закрытие → `requestClosed` по всем ожидающим, `exit` всем, сессия из списка | D-4: висячие запросы не остаются | `bridge/server.js:386` |

`claude-mobile`: создание и повтор с `force` — `bridge/attach.js:213`, вопрос о конфликте —
`bridge/attach.js:347`, отсоединение Ctrl+\ (сессия живёт) — `bridge/attach.js:229`.

## 3. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `pipeName`, `connectAuthenticated`, `acceptAuthenticated`, `fitHello` | `bridge/lib/keeper-channel.js:152` | любой обмен мост↔keeper |
| `keeperSend` / `keeperWrite` (false — канала нет) | `bridge/server.js:328` | запись в PTY из моста и адаптера |
| `emitEvents`, `dropSession` | `bridge/server.js:351`, `bridge/server.js:386` | события и завершение сессии |
| `resolveRemoteCwd`, `resolveLocalCwd`, `samePath` | `bridge/lib/paths.js:59` | cwd и конфликт resume |
| `V.sessionId`, `V.int`, `V.str`, `V.cleanTitle` | `bridge/lib/validate.js:13` | поля WS-сообщений |

## 4. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| `createSession` целиком | `bridge/server.js:474` |
| Подключение к keeper'у с повторами | `bridge/server.js:406` |
| Восстановление после рестарта | `bridge/server.js:589` |
| Keeper: listen → PTY | `bridge/keeper.js:103` |
| Рукопожатие (сторона моста) | `bridge/lib/keeper-channel.js:91` |
| Тест переживания рестарта и подделанного meta | `bridge/test/server-sessions.test.js:48` |

## 5. Текущее состояние / долг

- Обрыв канала при живом keeper'е (`close` сокета) сразу вызывает `dropSession`: переподключения нет,
  сессия пропадает из списка до следующего рестарта моста (meta остаётся) — `bridge/server.js:412`.
- После рестарта моста экран TUI может восстановиться только после следующей перерисовки (O-5, гипотеза,
  D-23.7); при открытом диалоге Claude кнопок нет — уведомление информационное (D-23.4).
- Если создание сорвалось после `spawnSpec` (предел, запись meta, spawn), сессия opencode остаётся в
  сервисе без TUI — принято (M-1, D-15.11).
- Поправка 8 подплана 1 называет `srv.maxConnections = 16`; в коде 16 — предел аутентифицированных
  клиентов, а `maxConnections` = 64 (`bridge/keeper.js:101`). Источник истины — код.
- Агент той же учётной записи может прочитать meta других сессий (`secret`, `hookToken`) — вне модели
  D-8 (D-16.3); секрет в meta — техническое решение D-11, «пересмотреть, если пользователь против».
- Обрезка scrollback — по кускам: единственный кусок больше лимита не режется (`bridge/keeper.js:72`).

## 6. Open Questions

- **OT-11 (📋 defer):** каталог устройства вне `projects` или несуществующий молча заменяется на
  `defaultCwd` без сообщения пользователю. Пользователь отложил как устраивающее; D-21 фиксирует
  поведение. Менять — только по решению оператора.

## 7. Навигация

> ⬆ Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md)
> ↔ Related: [`./AGENT_ADAPTERS.md`](./AGENT_ADAPTERS.md), [`../patterns/WINDOWS_PLATFORM.md`](../patterns/WINDOWS_PLATFORM.md), [`../../shared/PROTOCOL.md`](../../shared/PROTOCOL.md), [`../../shared/SECURITY_MODEL.md`](../../shared/SECURITY_MODEL.md)
> 📎 Pointers: `ARCHITECTURE.md §3.3` («Сессии и keeper'ы»), `§3.4`, `§7.2`, inventory (D-7, D-11, D-21, D-23.4, P-3, P-5), `docs/superpowers/plans/2026-10-31-windows-bridge-core.md` («Поправки» 6, 8, 11, 15)
