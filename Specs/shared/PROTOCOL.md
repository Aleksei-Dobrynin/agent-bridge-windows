---
title: "PROTOCOL — HTTP-эндпоинты и WS-протокол мост ↔ клиенты"
level: L1
type: architecture
stack: shared
parent: ../README.md
related: [./SECURITY_MODEL.md, ./REPO_MAP.md, ../bridge/BRIDGE_CORE.md, ../android/ANDROID_CORE.md]
sources:
  - bridge/server.js
  - bridge/lib/session-events.js
  - bridge/lib/confirmations.js
  - bridge/web/app.js
  - bridge/attach.js
  - bridge/lib/pair-client.js
  - bridge/hooks/bridge-hook.js
  - android/app/src/main/java/com/q/claudebridge/Protocol.java
  - android/app/src/main/java/com/q/claudebridge/BridgeService.java
  - ARCHITECTURE.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
status: draft
updated: 2026-12-09
last-reviewed: 2026-12-15
---

# PROTOCOL — контракт мост ↔ клиенты

> **Когда читать:** перед добавлением/правкой HTTP-маршрута, WS-сообщения или его поля, перед правкой
> разбора сообщений в `bridge/web/app.js`, `bridge/attach.js`, хуке или Android (`Protocol.java`,
> `BridgeService.java`). Родитель: [`../README.md`](../README.md) · стек: `shared`.

Клиенты: **Android** (нативный `BridgeService` + WebView через `LocalGateway`), **web-UI** (`bridge/web`,
в браузере ПК и в WebView), **CLI** `claude-mobile` (`attach.js`), **ПК-клиент** (`bridge/lib/pair-client.js` —
сопряжение по QR и `nodeRegistered` для D-29), **хук** Claude Code (`bridge-hook.js`).
Транспорт — HTTPS/WSS с пиннингом (см. [`./SECURITY_MODEL.md`](./SECURITY_MODEL.md)); WS — JSON-объекты
со строковым `type` на пути `/ws`.

## 1. Правила

### 1.1 Общие нормы

> **Правило (синхронное изменение).** Любое изменение протокола (новый `type`, поле, значение, код
> закрытия) делается в одной правке: мост (`bridge/server.js` / `lib/*`) + `bridge/web` (`app.js`, `lib.js`)
> + Android (`Protocol.java`, `BridgeService.java`) + `attach.js`, если касается владельца; + этот спек.
> **Почему.** D-9: версионирования и обратной совместимости нет (OT-3 ❌) — старый клиент просто сломается;
> DoD в [`../PROCESS.md`](../PROCESS.md). Web-ассеты копируются в APK (`syncWebAssets`), т.е. web — тоже клиент телефона.
> ✅ поле `checkCode` (D-22.3): мост + `lib.js isCheckCode` + `Protocol.validCheckCode` — ❌ «Android поправим потом».
> **Эталон:** `bridge/lib/confirmations.js:54`, `android/app/src/main/java/com/q/claudebridge/Protocol.java:47`.

> **Правило (семантический ответ).** Ответ на запрос разрешения — только `reply{id, requestId, decision}`,
> `decision ∈ once|always|reject` и обязательно из `choices` запроса; клиент не шлёт сырые клавиши за
> ответ. Мост отвечает `replyResult{id, requestId, ok, error?}`: `stale` — запрос закрыт или на него уже
> отвечают; `failed` — решение не из `choices`, ошибка адаптера или клавиша не дошла до PTY (запрос
> остаётся открытым, ответ можно повторить).
> **Почему.** D-4 (защита от «Всегда» из старого уведомления), D-15.1, M-4/M-5, D-19.6.
> ✅ `CB.buildReply(r, c.id)` / `Protocol.replyJson(...)` — ❌ `input` с `"1"` по кнопке уведомления.
> **Эталон:** `bridge/server.js:1400`, `bridge/web/lib.js:187`, `android/app/src/main/java/com/q/claudebridge/Protocol.java:82`.

> **Правило (повтор при реконнекте).** Новому WS-соединению мост сразу шлёт `sessions`, затем
> `notify{event:'request', ...}` по всем ожидающим запросам и (устройствам) все живые `confirmRequest`.
> Поле `pending` в `sessions` не вводится. Клиент при (пере)подключении сбрасывает локальные кнопки и
> ждёт повтора; повтор не даёт звука/вибрации.
> **Почему.** D-20: переподключившийся телефон иначе остаётся без кнопок.
> ✅ `requests.reconnect()` в `onopen`/`onclose` — ❌ хранить кнопки запросов между соединениями.
> **Эталон:** `bridge/server.js:1314`, `bridge/web/app.js:522`.

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---------|--------|--------|--------|
| 1 | Вход WS — только объект со строковым `type` (`V.wsMessage`); строки/числа — через `V.str`/`V.int` с лимитами; неизвестный `type` и неразрешённая роль — тихо игнорируются | P-10, M-2 | ❌ `m.cols` без проверки — ✅ `V.int(m.cols, 1, 1000)` | `bridge/server.js:1326` |
| 2 | Конфликт resume решает мост: `createConflict{reason:'resumeLive', cwd, live:[{id,title}]}`, клиент повторяет `create` с `force:true` после согласия человека | D-7, D-15.2 | ❌ сравнение путей в клиенте — ✅ признак от моста | `bridge/server.js:1357` |
| 3 | `create` от устройства: `cwd`, `title`, `agent` (`null`/нет = умолчание), `options` (id → `true`), `force`; `args`/`command` — только владельцу | P-3, D-5, D-22.4 | ❌ сырые флаги с телефона — ✅ `buildCreate` | `bridge/server.js:1351`, `bridge/web/lib.js:55` |
| 4 | `confirmRequest`/`confirmClosed` — только устройствам; `confirm` принимается только от живого неотозванного устройства | D-13, m-1 | ❌ подтверждение из браузера ПК — ✅ `broadcastToDevices` | `bridge/server.js:1241`, `bridge/server.js:1496` |
| 5 | Отзыв/ротация: мост закрывает WS кодом **4401**; новое подключение с неизвестным токеном — **HTTP 401** до апгрейда; клиент трактует оба одинаково | I-1 | ❌ ретраи с отозванным токеном — ✅ `Protocol.isRevoked` | `android/app/src/main/java/com/q/claudebridge/Protocol.java:180` |

### 1.2 Аутентификация по каналам

| Канал | Как предъявляет | Роль | Эталон |
|---|---|---|---|
| `claude-mobile` → `wss://127.0.0.1:<port>/ws` | `Authorization: Bearer <owner.token>` + пиннинг `bridge.cer` | владелец (`deviceId='local'`) | `bridge/attach.js:150` |
| Браузер ПК → статика + `/ws` | cookie `bridgeToken=<browser token>` после `GET /?ott=` | владелец | `bridge/server.js:1013` |
| Телефон (нативно) → `wss://<host>:<port>/ws`, `/stt` | заголовок `Cookie: bridgeToken=<device token>` (не в URL, F16) + пиннинг | устройство | `android/app/src/main/java/com/q/claudebridge/BridgeService.java:524` |
| WebView → `ws://127.0.0.1:38472/ws?cbnonce=…` → мост | `LocalGateway` сверяет nonce, ставит `Origin: http://127.0.0.1:38471` и `Cookie` устройства | устройство | `android/app/src/main/java/com/q/claudebridge/LocalGateway.java:258` |
| Хук → `POST /hook` | `Authorization: Bearer <hookToken>` + `X-Bridge-Session: <id>` + пиннинг по `CLAUDE_BRIDGE_CERT_FP` | хук своей сессии | `bridge/hooks/bridge-hook.js:35` |
| Телефон → `POST /pair` | без токена: код из QR в теле | — | `android/app/src/main/java/com/q/claudebridge/MainActivity.java:340` |

Мост принимает токен из `Authorization: Bearer [0-9a-f]{48,64}` или cookie `bridgeToken` (48/64 hex);
владелец — только loopback + основной порт (`bridge/server.js:205`, `bridge/server.js:233`).

### 1.3 HTTP-эндпоинты

Все запросы сначала проходят `originAllowed` → 403 (`bridge/server.js:822`).

| Маршрут | Доступ | Вход → ответ | Эталон |
|---|---|---|---|
| `POST /pair` | без авторизации, только основной порт (иначе 404) | `{code, name, nodeId?}` ≤ 4 КБ → 200 `{token, fingerprint, port, hostname, nodeTicket, internet}`; `nodeId` (64 hex) сразу пишется в allowlist (D-30); 400 / 403 (неверный/истёк) / 429 (блок) | `bridge/server.js:828` |
| `POST /stt` | владелец или устройство (401) | WAV PCM 16 кГц mono (не `RIFF…WAVE` → 415) ≤ `sttMaxBytes` (413), очередь ≤ `sttMaxQueue` (503) → пересылка на `sttUrl` → `{text}` / `{error}`: 502 сервер недоступен, 504 таймаут, 503 не настроен, 413 длинная запись, 500 не распознано (D-32) | `bridge/server.js:925` |
| `POST /hook` | токен хука сессии (403) | JSON-объект ≤ 1 МБ (400) → `{"ok":true}`; событие применяется до ответа | `bridge/server.js:977` |
| `GET /health` | владелец или устройство (401) | → `{ok, sessions, host}` | `bridge/server.js:995` |
| `GET /?ott=<t>` | GET + loopback + основной порт (иначе 404) | одноразовый 60 с (401) → 302 `/` + `Set-Cookie` HttpOnly; Secure; SameSite=Strict | `bridge/server.js:1005` |
| статика `/`, `/vendor/*` | владелец или устройство (401) | файлы `bridge/web` + `SEC_HEADERS` | `bridge/server.js:1020` |
| `GET /ws` (upgrade) | 404 не `/ws` → 403 Origin → 401 нет роли → 403 Origin по роли → 503 > 64 клиентов | WebSocket | `bridge/server.js:1183` |

### 1.4 WS: клиент → мост

| `type` | Поля | Кто | Эталон |
|---|---|---|---|
| `create` | `cwd, title, agent, options, force`; владелец: `args, command` | все | `bridge/server.js:1333` |
| `attach` | `id, cols, rows` → `scrollback` | все | `bridge/server.js:1367` |
| `input` / `scroll` | `id, data` ≤ 64 КБ; `scroll` не меняет «владельца размера» и не закрывает запрос | все | `bridge/server.js:1411` |
| `key` | `id, keyId` (≤32) — кнопка агента (D-34): мост берёт последовательность из `keys` адаптера сессии и вводит её как `input`; неизвестный `keyId` — тихо игнорируется; сырых байтов от клиента нет | все | `bridge/server.js:1414` |
| `resize` / `kill` / `list` | `id, cols, rows` / `id` / — | все | `bridge/server.js:1438` |
| `reply` | `id, requestId` (≤128), `decision` | все | `bridge/server.js:1400` |
| `internet` | — → `internet`; ПК-клиент так забирает свежий ticket по LAN (D-30) | все | `bridge/server.js:1468` |
| `registerNode` | `nodeId` (64 hex) — в allowlist туннеля; ответ — nodeRegistered | устройство (телефон; ПК-клиент передаёт nodeId в `/pair`) | `bridge/server.js:1472` |
| `confirm` | `confirmId, allow` | устройство | `bridge/server.js:1493` |
| `devices`, `revokeDevice{id}` | → `devices` | владелец | `bridge/server.js:1502` |
| `setInternet{enabled, confirmed}`, `pairinfo{confirmed}` | через `ownerConfirmed` | владелец | `bridge/server.js:1478` |
| `issueLoginToken` / `rotateOwnerToken` | → `loginToken{token, port}` / `close(4401)` владельцев | владелец | `bridge/server.js:1513` |

### 1.5 WS: мост → клиент

| `type` | Поля | Эталон |
|---|---|---|
| `sessions` | `sessions[{id,title,cwd,pid,alive,status,createdAt,lastNotify,agent,agentName,scroll,scrollStep,keys}]`, `projects`, `agents[{id,name,options,scroll,scrollStep,keys}]`, `defaultAgent` (`scrollStep` — D-31; `keys:[{id,label}]` — D-34, без последовательностей) | `bridge/server.js:640` |
| `created` / `createConflict` | `id` / `reason:'resumeLive', cwd, live` | `bridge/server.js:1357` |
| `scrollback` / `output` / `resized` / `exit` | `id, data, alive, cols, rows` / `id, data` / `id, cols, rows` / `id, exitCode` | `bridge/server.js:1379` |
| `status` | `id, status ∈ idle / working / waiting` | `bridge/lib/session-events.js:32` |
| `notify` | `id, event ∈ request / done / info, message, title, at`; для `request` — `requestId, choices:[{id,label≤40}]`; мостовые `info` (сопряжение/отзыв) — `id:''` | `bridge/lib/session-events.js:45` |
| `requestClosed` | `id, requestId` (ответ с любого клиента, активный ввод в PTY, выход сессии) | `bridge/lib/session-events.js:50` |
| `replyResult` | `id, requestId, ok, error?: stale / failed` | `bridge/server.js:1421` |
| `devices` / `internet` | `self, devices[{id,name,addedAt}]` / `enabled, available, ticket, nodeId, peers` | `bridge/server.js:1226` |
| `pairinfo` | `host, port, code, ttlMin, fp, internet` (QR = `{cb:1,host,port,code,fp}` строит CLI) | `bridge/server.js:1289` |
| `confirmRequired` | `action ∈ pairinfo / setInternet` — консоль, повтор с `confirmed:true` | `bridge/server.js:1264` |
| `confirmPending` | `confirmId, action, checkCode, message` — запросившему | `bridge/server.js:1279` |
| `confirmRequest` | `confirmId, action, message, checkCode, at, expiresAt` — устройствам | `bridge/lib/confirmations.js:85` |
| `confirmResult` | `confirmId, action, allow, reason ∈ allowed / denied / timeout`; при паузе — `action, ok:false, allow:false, reason:'cooldown', retryAfterSec` | `bridge/server.js:1249` |
| `confirmClosed` | `confirmId` — устройствам (решено/истекло/запросивший ушёл) | `bridge/server.js:1248` |
| `error` | `message`; в т.ч. «нужен сопряжённый телефон…» при `phoneRequired` (D-22.2), «подтверждение уже ожидается», «нет LAN-адреса» | `bridge/server.js:1262` |
| `nodeRegistered` | `nodeId, ok` — ответ на registerNode (D-29) | `bridge/server.js:1476` |

**Коды закрытия:** `4401` — устройство отозвано (`revoked`) или токен владельца перевыпущен (`owner token rotated`).

## 2. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `SE.applyEvents` / `closeAllRequests` | `bridge/lib/session-events.js:23` | События адаптера → `status`/`notify`/`requestClosed` |
| `confirmView` | `bridge/lib/confirmations.js:83` | Форма `confirmRequest` |
| `CB.buildCreate`, `buildReply`, `requestStore`, `confirmStatusText` | `bridge/web/lib.js:139` | Web-клиент |
| `Protocol.parseChoices`, `replyJson`, `confirmJson`, `isRevoked` | `android/app/src/main/java/com/q/claudebridge/Protocol.java:52` | Android-клиент |

## 3. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| Диспетчер WS-сообщений моста | `bridge/server.js:1332` |
| Разбор сообщений web-клиента | `bridge/web/app.js:530` |
| Разбор сообщений Android-сервиса | `android/app/src/main/java/com/q/claudebridge/BridgeService.java:549` |
| Владелец: create + `createConflict` → `force` | `bridge/attach.js:204` |
| Тесты контракта | `bridge/test/server-requests.test.js:1`, `bridge/test/server-confirm.test.js:1` |

## 4. Текущее состояние / долг

- Токен телефона идёт заголовком `Cookie` (`BridgeService.java:524`); мост `?token=` не читает.
- `confirmResult` имеет две формы (паузная — без `confirmId`, с `ok:false`); `replyResult` для `stale`
  несёт `id: sid` (может быть `null` при неверном id сессии) — `bridge/server.js:1406`.
- Нативный `BridgeService` разбирает только `notify`, `requestClosed`, `replyResult`, `confirmRequest`,
  `confirmClosed`, `status`, `sessions`, `internet`; остальное — дело WebView (`bridge/web`). Кнопки агента
  (`keys`, сообщение `key`, D-34) — только в WebView: нативной части и `attach.js` (у владельца — настоящая
  клавиатура) правка не нужна.
- `send()` web-клиента пропускает сообщения без `id` только для `create|list|devices|confirm`
  (`bridge/web/app.js:613`).
- Протоколы keeper↔мост (pipe) и stdout туннеля — только в `ARCHITECTURE.md §7.2–7.3`.

## 5. Open Questions

- Унификация форм `confirmResult`/`replyResult` (см. §7) — не обсуждалась.

## Навигация
> ⬆ Родитель: [`../README.md`](../README.md)
> ↔ Related: [`./SECURITY_MODEL.md`](./SECURITY_MODEL.md), [`./REPO_MAP.md`](./REPO_MAP.md), [`../bridge/BRIDGE_CORE.md`](../bridge/BRIDGE_CORE.md), [`../android/ANDROID_CORE.md`](../android/ANDROID_CORE.md)
> 📎 Pointers: `ARCHITECTURE.md §7`, `docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md` (D-4, D-7, D-13, D-15.1, D-19.6, D-20, D-22, P-3), `bridge/test/server-requests.test.js`, `bridge/test/server-confirm.test.js`
