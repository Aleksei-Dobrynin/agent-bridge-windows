---
title: "BridgeService — связь с мостом, уведомления, быстрые ответы"
level: L3
type: module
stack: android
parent: ../ANDROID_CORE.md
related: [../../shared/PROTOCOL.md, ../../shared/SECURITY_MODEL.md, ./PAIRING_TLS_STORE.md, ./WEBVIEW_GATEWAY.md]
sources:
  - android/app/src/main/java/com/q/claudebridge/BridgeService.java
  - android/app/src/main/java/com/q/claudebridge/Protocol.java
  - android/app/src/main/java/com/q/claudebridge/RequestNotifications.java
  - android/app/src/main/java/com/q/claudebridge/NotifIntents.java
  - android/app/src/test/java/com/q/claudebridge/
  - ARCHITECTURE.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
  - docs/superpowers/plans/2026-10-31-clients.md
status: draft
updated: 2026-12-15
last-reviewed: 2026-12-15
---

# BridgeService — связь с мостом, уведомления, быстрые ответы

> **Когда читать:** при правке обнаружения ПК, выбора пути LAN/туннель, WebSocket-цикла, отзыва устройства,
> p2p-личности телефона, уведомлений и кнопок ответа, режимов экономии батареи.
> Родитель: [`../ANDROID_CORE.md`](../ANDROID_CORE.md) · стек: `android`.

`BridgeService` — постоянно живущий foreground-сервис (`dataSync`): держит WSS с активным ПК, находит мосты в
сети, поднимает сайдкар `libclaudetunnel.so`, показывает уведомления и шлёт мосту `reply`/`confirm` прямо из
кнопок, не открывая приложение. Чистая логика вынесена в `Protocol`, `RequestNotifications`, `NotifIntents`
(JVM-тесты). Контракт сообщений — [`../../shared/PROTOCOL.md`](../../shared/PROTOCOL.md).

## 2. Правила

### Обнаружение и выбор пути

> **Правило.** Адрес из обнаружения (mDNS/UDP) — непроверенный кандидат (`candHost`): подключаться к нему можно,
> записывать в `BridgeStore` — только в `onOpen`, после успешного пиннингового рукопожатия; при обрыве кандидат сбрасывается.
> **Почему.** Обнаружение не аутентифицировано: любой хост в LAN, назвав публичный `fp` моста, перезаписал бы
> сохранённый адрес и увёл/оборвал связь (F4).
> ✅ `candHost = h` → `onOpen` → `store.updateHost(afp, eh, epn, null)` — ❌ `store.updateHost` в `onBridgeFound`.
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/BridgeService.java:301`, `:533-536`, `:648`.

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---|---|---|---|
| 1 | Обнаружение — mDNS `_claude-bridge._tcp.` (`fp` из TXT) + UDP-проба `CLAUDE_BRIDGE?` broadcast на 8791 (маяк моста отвечает unicast JSON); ПК опознаётся только по `fp`, незнакомые — в `discovered` для экрана «Добавить» | Мост публикует порт и `fp` без имени ПК (P-7, D-18.1); `fp` = id компьютера | ✅ `store.byFp(fp)` — ❌ опознание по IP/имени | `BridgeService.java:346`, `:309`, `:265` |
| 2 | LAN приоритетен: туннель — только если ПК не виден в LAN > 15 с и истекла фора 12 с (старт / появление Wi-Fi), у ПК `internet=true` и есть `nodeTicket` | ARCH §5.2, §11 «Уход из сети ПК»; туннель — запасной путь | ❌ туннель при свежем LAN | `BridgeService.java:489-492`, `:154`, `:671` |
| 3 | Активный ПК появился в LAN, а связь через туннель → `forceReconnect`; LAN победил → `stopTunnel` | LAN важнее | — | `BridgeService.java:297`, `:538` |
| 4 | В фоне при `!allowedNow()` сеть не опрашивается (проба спит 8 с); подключены — опрос раз в 12 с | Экономия батареи | — | `BridgeService.java:313`, `:336` |
| 5 | `MulticastLock` держится всё время жизни сервиса, снимается в `onDestroy` | Удерживается ради mDNS (ARCH §5.2) | — | `BridgeService.java:157-159`, `:1101` |

### WebSocket, реконнект, отзыв

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---|---|---|---|
| 6 | `connect()` идемпотентен и перечитывает `token/host/port/fp` из prefs; при смене `fp` пересоздаёт OkHttp-клиент | Активный ПК/учётные данные меняются в настройках и при сопряжении | ❌ кэшировать клиент со старым `fp` | `BridgeService.java:462`, `:471-474` |
| 7 | Токен без `fp` (`Credentials.REPAIR`) — не подключаться, статус «Сопрягите заново (QR)» | L-17 / M-5: без отпечатка доверять некому | ❌ подключение без пиннинга | `BridgeService.java:478-484` |
| 8 | Эффективный адрес пути пишется в `useHost`/`usePort` — их читают ws-прокси шлюза и загрузка аудио | Один выбранный путь на всё приложение | ❌ шлюз выбирает путь сам | `BridgeService.java:517` |
| 9 | Токен — заголовком `Cookie: bridgeToken=…`, не в URL | F16: query-строка оседает в логах | ✅ `.header("Cookie", …)` — ❌ `?token=` | `BridgeService.java:521-524` |
| 10 | В `onOpen`: сброс учёта уведомлений, `{"type":"internet"}` (узнать тикет ПК), `registerNode` | Мост сразу повторит открытые запросы (D-20); тикет нужен для отъезда из LAN | — | `BridgeService.java:541-545` |
| 11 | Обрыв → backoff 2 с ×2 до 30 с; сброс на 2 с при `onOpen`, появлении сети, открытии приложения | ARCH §5.2 | — | `BridgeService.java:654-655`, `:530`, `:665` |
| 12 | После `onDestroy` (`destroyed`) — ни переподключений, ни `notify()` статуса | `ws.cancel()` порождает `onFailure` → иначе реконнект мёртвого сервиса и вечное уведомление-сирота | — | `BridgeService.java:463`, `:639`, `:867` |

> **Правило.** Отзыв устройства распознаётся только через `Protocol.isRevoked(closeCode, httpCode)`: close-код
> `4401` (живое соединение) **или** HTTP `401` в `onFailure` (новое соединение отклонено до WS-апгрейда). Реакция —
> `onRevoked`: удалить активный ПК из `BridgeStore`, обнулить токен, статус «Доступ отозван», затем обычный `onDown`
> (активным становится следующий ПК).
> **Почему.** I-1: мост рвёт сокет отозванного устройства кодом 4401 (`bridge/server.js:256`), а авторизация идёт до
> апгрейда (M-3, P-7), поэтому новое подключение отозванного устройства получает HTTP 401 ещё до WS (ARCH §5.2).
> ✅ обе ветки через `isRevoked` — ❌ `if (code == 4401)` в одном колбэке.
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/BridgeService.java:608`, `:619`, `:629`; тест `android/app/src/test/java/com/q/claudebridge/ProtocolTest.java:177`.

### Постоянная p2p-личность телефона

> **Правило.** И `id`, и `connect` сайдкара вызываются с одним и тем же `--secret-file files/iroh_phone.key`;
> NodeId вычисляется один раз, хранится в prefs `phoneNodeId` и сообщается мосту `registerNode` при каждом `onOpen`.
> Тикет передаётся одним аргументом `--ticket=<value>`, процесс — `ProcessBuilder` без shell.
> **Почему.** Мост пускает в туннель только NodeId из allowlist (fail-closed, ARCH §8); NodeId должен быть стабилен и
> зарегистрирован по LAN заранее. `--ticket=` не даёт значению, начинающемуся с `--`, стать флагом.
> ✅ `"connect", "--ticket=" + ticket` — ❌ `"--ticket", ticket`; ❌ новый ключ на каждый запуск.
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/BridgeService.java:705`, `:712-721`, `:749`, `:776-778`.

### Уведомления и быстрые ответы

> **Правило (C-1).** Всё значимое для кнопки и тапа — сессия/запрос/решение, `confirmId`/`allow`, эпоха процесса/id
> уведомления — кодируется в data-URI интента через `NotifIntents` (схемы `cbreply`/`cbconfirm`/`cbopen`/`cbdismiss`);
> обработчик читает значения **только из data**, extras не читает; `requestCode` — лишь различитель.
> **Почему.** Система различает PendingIntent по action/data/component, не по extras: после рестарта процесса
> `FLAG_UPDATE_CURRENT` с тем же номером переписал бы extras кнопки старого уведомления — «Нет» старого запроса
> отправило бы «Да» новому, «Разрешить» одобрило бы новую операцию владельца.
> ✅ `setData(Uri.fromParts(NotifIntents.REPLY, NotifIntents.replySsp(…), null))` — ❌ `putExtra("decision", …)`.
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/BridgeService.java:943-944`, `:201-204`; `android/app/src/main/java/com/q/claudebridge/NotifIntents.java:42`; тест `android/app/src/test/java/com/q/claudebridge/NotifIntentsTest.java:24`.

> **Правило (M-4).** На API ≥ 31 **каждая** кнопка ответа и подтверждения — `setAuthenticationRequired(true)`, всегда
> (не только при биометрии). На API < 31: без «Всегда» (`Protocol.visibleChoices`), при биометрии — без кнопок
> (`Protocol.canShowActions`), уведомление с кнопками скрыто на локскрине (`VISIBILITY_SECRET`); у подтверждений D-13
> кнопок нет — только диалог в открытом приложении (D-15.10).
> **Почему.** P-10 M-4: ответ агенту и одобрение операции владельца — только с разблокированного телефона.
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/BridgeService.java:951`, `:1021`, `:986-989`, `:1053`; `android/app/src/main/java/com/q/claudebridge/Protocol.java:70`, `:78`.

| # | Правило | Почему | Эталон |
|---|---|---|---|
| 13 | Кнопки — только для `event=request` с валидными `sessionId`/`requestId` и непустыми `choices`; `choices` разбирает `Protocol.parseChoices` (только `once/always/reject`, ≤ 3, подпись ≤ 40 — как прислал мост, D-23.6) | D-4; `info` без `choices` и `generic` — без кнопок (D-23.4, D-15.5) | `BridgeService.java:973-974`, `Protocol.java:52` |
| 14 | Нажатие → `sendToBridge(Protocol.replyJson(…))`; принято в очередь WS → снять уведомление; нет связи → тост, уведомление остаётся | I-2: пользователь может нажать снова | `BridgeService.java:207-211`, `:876` |
| 15 | `replyResult{ok:false}` → тост («Запрос уже закрыт…» при `stale`, иначе «Ответ не доставлен») | Мост отвергает устаревший ответ (D-4) | `BridgeService.java:563-568` |
| 16 | Учёт — только `RequestNotifications`: одно уведомление на (сессия, `requestId`), повтор — на месте без звука (`setOnlyAlertOnce`); `info/done` — одно на сессию; `done` устаревает при любом событии | D-20, D-23.3 (несколько запросов в сессии — субагенты opencode) | `RequestNotifications.java:59`, `BridgeService.java:979`, `:997` |
| 17 | `requestClosed` снимает ровно этот запрос; `status: working` — только info-уведомление сессии; `sessions` → `retainSessions` снимает уведомления исчезнувших сессий | Ответили на ПК/в другом клиенте; I-1 | `BridgeService.java:560-562`, `:577-578`, `:591` |
| 18 | Сироты: при старте сервиса, в `onOpen` и `forceReconnect` снимаются все уведомления, кроме статусного, учёт обнуляется; смахивание уведомления прошлого процесса (чужая эпоха) учёт не трогает | C-1, D-20: мост пришлёт открытые запросы и подтверждения заново | `BridgeService.java:132`, `:882-893`, `NotifIntents.java:78` |
| 19 | `confirmRequest` → уведомление «нужно подтверждение» с `Protocol.confirmText` (контрольный код D-22.3), повтор того же `confirmId` — на месте; ответ — `confirm{confirmId, allow}`; `confirmClosed` снимает | D-13, D-22.3 | `BridgeService.java:1029-1037`, `Protocol.java:103` |
| 20 | Тап по уведомлению несёт `session` + секрет `cbAuth` из приватных prefs; активность принимает `session` только при совпадении секрета | F15: `MainActivity` экспортирована | `BridgeService.java:905`, `:925` |
| 21 | Каналы: `bridge_status` (MIN, ongoing) и `claude_events` (HIGH, вибрация, локскрин `VISIBILITY_PRIVATE`) | Текст запроса агента не виден на локскрине по умолчанию | `BridgeService.java:836-847` |

### Экономия батареи (`bgMode`)

| # | Правило | Эталон |
|---|---|---|
| 22 | Режимы `always` / `wifi` (в фоне только по Wi-Fi) / `app` (только при открытом приложении); при открытом приложении связь есть всегда; решение — только `allowedNow()` | `BridgeService.java:407-427` |
| 23 | `app`: уход в фон → `stopSelf(startId)` + `START_NOT_STICKY`; после обработки кнопки/смахивания в фоне сервис тоже останавливается | `BridgeService.java:185-190`, `:215`, `:416-418` |
| 24 | Запрет связи → `pauseConnection()` (рвёт WS, гасит туннель и цикл реконнекта); смена сети в `wifi`-режиме пересматривает связь | `BridgeService.java:437-446`, `:674` |

## 3. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `Protocol.replyJson` / `confirmJson` | `android/app/src/main/java/com/q/claudebridge/Protocol.java:82`, `:92` | Любая отправка ответа/подтверждения |
| `Protocol.isRevoked` | `android/app/src/main/java/com/q/claudebridge/Protocol.java:180` | Любая обработка закрытия/ошибки WS |
| `NotifIntents.*Ssp` / `parse*` | `android/app/src/main/java/com/q/claudebridge/NotifIntents.java:42-82` | Любой PendingIntent уведомления и его обработчик |
| `RequestNotifications` | `android/app/src/main/java/com/q/claudebridge/RequestNotifications.java:24` | id и снятие событийных уведомлений |
| `sendToBridge` | `android/app/src/main/java/com/q/claudebridge/BridgeService.java:876` | Отправка из кнопок (возвращает, ушло ли) |

## 4. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| Кнопка ответа (data-URI + разблокировка) | `android/app/src/main/java/com/q/claudebridge/BridgeService.java:939-953` |
| Уведомление запроса (учёт, M-4, видимость) | `android/app/src/main/java/com/q/claudebridge/BridgeService.java:970-1006` |
| Разбор входящих сообщений | `android/app/src/main/java/com/q/claudebridge/BridgeService.java:549-602` |
| Сайдкар туннеля (события `ready`/`path`/`error`) | `android/app/src/main/java/com/q/claudebridge/BridgeService.java:762-822` |

## 5. Текущее состояние / долг

- **Не проверено на устройстве** (ARCH §12, план подплана 3, задача 11): кнопки с разблокировкой (сценарии 5–8),
  подтверждения (11–14), Android ≤ 11 (16). Допущение плана 3 — `setAuthenticationRequired` требует разблокировки и
  в шторке заблокированного телефона — не подтверждено.
- **Туннель на телефоне не запускался:** `ensurePhoneNodeId`/`ensureTunnel` проверены только сборкой.
  Флаг `tunnelBinMissing` выставляется навсегда до перезапуска процесса (`BridgeService.java:766`).
- **Допущение 7 плана:** в режиме `app` `stopSelf` сразу после `ws.send` может потерять ответ (унаследовано от
  прежнего `ACTION_INPUT`) — не проверено.
- Повтор `confirmRequest` с тем же `confirmId` заменяет уведомление (`confirmNids`) — проверено только чтением кода.

## 6. Open Questions

- Нужна ли надёжная доставка ответа из кнопки в режиме `app` (допущение 7) — решать после ручной проверки
  сценария 6 в этом режиме; не обсуждалось.

## 7. Навигация
> ⬆ Родитель: [`../ANDROID_CORE.md`](../ANDROID_CORE.md)
> ↔ Related: [`../../shared/PROTOCOL.md`](../../shared/PROTOCOL.md), [`../../shared/SECURITY_MODEL.md`](../../shared/SECURITY_MODEL.md), [`./PAIRING_TLS_STORE.md`](./PAIRING_TLS_STORE.md), [`./WEBVIEW_GATEWAY.md`](./WEBVIEW_GATEWAY.md)
> 📎 Pointers: `ARCHITECTURE.md §5.2`, `§7.1`, `§11`, `§12`; inventory D-4, D-13, D-15.10, D-20, D-22.3, D-23.3–6, P-7, P-10 (M-4); `docs/superpowers/plans/2026-10-31-clients.md` (задачи 8, 9, 11; допущения 3, 6, 7)
