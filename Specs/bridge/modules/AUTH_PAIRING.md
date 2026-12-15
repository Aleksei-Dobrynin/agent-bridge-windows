---
title: "Модуль аутентификации и сопряжения (токены, Origin, TLS-пиннинг, подтверждения)"
level: L3
type: module
stack: bridge
parent: ../BRIDGE_CORE.md
related: [../../shared/SECURITY_MODEL.md, ../../shared/PROTOCOL.md, ./NETWORK_DISCOVERY.md]
sources:
  - bridge/lib/tokens.js
  - bridge/lib/origin.js
  - bridge/lib/cert.js
  - bridge/lib/confirmations.js
  - bridge/server.js
  - bridge/attach.js
  - bridge/lib/pair-client.js
  - ARCHITECTURE.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
status: draft
updated: 2026-12-15
last-reviewed: 2026-12-15
---

# Модуль аутентификации и сопряжения

> **Когда читать:** когда трогаешь токены (владелец, браузер, устройство), проверку `Origin`, сертификат
> TLS и пиннинг, `POST /pair`, QR, подтверждения D-13 (`confirmRequest`/`checkCode`/пауза) или отзыв
> устройства. Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md) · стек: `bridge`.

Кто есть кто в мосте определяет одна функция `principal(req)`: **владелец** (loopback + основной порт +
токен владельца или браузерный токен), **устройство** (токен из сопряжения, на ПК — только SHA-256),
иначе — никто. Хук сессии ходит со своим узким токеном (см. [`./CLAUDE_HOOK.md`](./CLAUDE_HOOK.md)).
Модель угроз и инварианты — [`../../shared/SECURITY_MODEL.md`](../../shared/SECURITY_MODEL.md).

## 2. Правила

> **Правило.** Права запроса определять только через `principal(req)` / `isOwner(req)`: владелец —
> `ownerSocket` (loopback + `localPort === CONFIG.port`) **и** Bearer токена владельца или cookie
> `bridgeToken` с браузерным токеном; иначе — устройство по хэшу токена; иначе 401.
> **Почему.** D-1/P-1: токен вместо доверия по UID/адресу закрывает H-1 (CSWSH). Трафик туннеля приходит на
> порт+2 и владельцем не считается, даже будучи loopback.
> ✅ `const who = principal(req); if (!who) return reject(401)` — ❌ доверять адресу, `Host` или порту без токена.
> **Эталон:** `bridge/server.js:227-245`.

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---------|--------|--------|--------|
| 1 | Токен владельца — 32 случайных байта hex в `owner.token`; создаётся только `loadOrCreateOwnerToken` (эксклюзивно, флаг `wx`; ошибка чтения кроме `ENOENT` — исключение, не перезапись) | P-1; гонка двух процессов; нельзя молча затереть токен | ❌ `writeFileSync` без `wx` при первом создании — ✅ `T.loadOrCreateOwnerToken` | `bridge/lib/tokens.js:22-40` |
| 2 | Перевыпуск — только WS `rotateOwnerToken` от владельца: новый файл, новый браузерный токен, `loginTokens.clear()`, `close(4401)` всем соединениям владельца | P-1 (ротация командой `claude-mobile --rotate-token`), M-2 | ❌ перевыпускать на каждом старте — ✅ `T.rotateOwnerToken` | `bridge/server.js:1533-1542` |
| 3 | Браузер ПК получает **отдельный** браузерный токен (только в памяти, новый при старте и ротации); вход — одноразовый токен 60 с, только `GET` + loopback + основной порт, cookie `HttpOnly; Secure; SameSite=Strict`, redirect на `/` | D-16.1 (cookie не изолируются по порту), L-9 | ❌ токен владельца в cookie/URL — ✅ `OneTimeTokens` + `BROWSER_TOKEN` | `bridge/server.js:131-134`, `bridge/server.js:1011-1025` |
| 4 | Токен устройства (24 случайных байта hex) отдаётся телефону один раз в ответе `/pair`; в `pairings.json` — только `tokenHash` (SHA-256), публичный `id` — первые 12 hex хэша; записи без `tokenHash` отбрасываются с перезаписью файла | D-15.7: агент той же учётки не должен получить токен и подтвердить D-13 «сам себе» | ❌ хранить `token` в файле — ✅ `tokenHashOf(token)` | `bridge/server.js:887-898`, `bridge/server.js:184-199` |
| 5 | Токены и коды сравнивать только `safeEq` (`timingSafeEqual`); поиск устройства — без раннего выхода | ARCHITECTURE §8 «Тайминг-атаки» | ❌ `===` по секрету — ✅ `T.safeEq` | `bridge/lib/tokens.js:6`, `bridge/server.js:219-226` |

> **Правило.** `Origin` проверять только `originAllowed(origin, port, { device })`: допустимы
> `https://127.0.0.1:<port>`, `https://localhost:<port>` и отсутствие `Origin` (CLI); `http://127.0.0.1:38471`
> (WebView) — **только** на WS-апгрейде устройства. HTTP — всегда без `device`; на апгрейде — сначала
> `device: true` (чтобы неизвестный токен получил 401), после `principal` — `device: who !== 'owner'`.
> **Почему.** P-1 (второй слой против H-1), финальное ревью m-1; 401 до апгрейда телефон трактует как отзыв (I-1).
> Allowlist `Host` не вводится (D-16.4).
> ✅ новый клиентский Origin — через решение оператора — ❌ расширять allowlist или вводить проверку `Host` самому.
> **Эталон:** `bridge/lib/origin.js:10`, `bridge/server.js:823`, `bridge/server.js:1205-1210`.

> **Правило.** Сертификат моста — только `loadOrCreateCert`: PowerShell `New-SelfSignedCertificate`
> (`Cert:\CurrentUser\My`, 10 лет) → PFX со случайным паролем + CER (DER) **во временные `.tmp`** →
> переименование в итоговые имена; ключ удаляется из хранилища Windows; `load` сверяет, что `.cer` —
> тот же сертификат, что в PFX. Отпечаток = SHA-256 от DER.
> **Почему.** P-4: без openssl и новых зависимостей; атомарность — нет «половинчатого» состояния; по `.cer`
> пиннят телефон, хук и `claude-mobile`, а мост отвечает сертификатом из PFX — расхождение сломало бы пиннинг.
> ✅ `loadOrCreateCert(DATA.certs)` — ❌ `openssl`/npm `selfsigned`, запись сразу в `bridge.pfx`.
> **Эталон:** `bridge/lib/cert.js:40-65`, `bridge/lib/cert.js:78`, `bridge/lib/cert.js:88-98`.

> **Правило.** Node-клиенты моста доверяют только отпечатку: `pinnedTlsOptions(certPem, fingerprint)`
> (`ca` + `rejectUnauthorized` + `checkServerIdentity` по SHA-256), всегда новое TLS-соединение.
> **Почему.** M-8 (пиннинг у `claude-mobile` и хука), L-17 (без отпечатка — никому, TOFU нет).
> ✅ `new WebSocket(url, { ...pinnedTlsOptions(pem, fp) })` — ❌ `rejectUnauthorized:false` без сверки отпечатка.
> **Эталон:** `bridge/lib/cert.js:103-113`, `bridge/attach.js:155-157`.

| # | Правило (сопряжение) | Почему | ❌ / ✅ | Эталон |
|---|---------|--------|--------|--------|
| 6 | Код сопряжения выпускает только WS `pairinfo` от владельца, после `ownerConfirmed` и только при наличии LAN-адреса; при старте код не выпускается; 5 байт (10 hex), 10 минут, гасится сразу после успешного `/pair` | P-9, D-15.6 (подтверждение кода = подтверждение сопряжения), D-18.3 | ❌ код в лог/при старте — ✅ `regenPairCode()` в `sendPairinfo` | `bridge/server.js:1499-1506`, `bridge/server.js:164-174`, `bridge/server.js:884-886` |
| 7 | `POST /pair` — только основной порт (на туннельном — 404), тело ≤ 4 КБ, разбор `V.pairBody`; 5 ошибок с адреса → блок 15 мин; 50 ошибок на код → 429 до нового кода | P-7/P-10 (M-2), F11/F14 — перебор | ❌ `/pair` через туннель — ✅ проверка `localPort` до чтения тела | `bridge/server.js:828-882` |
| 8 | Сопряжение — **только QR** `{cb:1, host, port, code, fp}`; код текстом в консоль не печатается; `--qr`/`--device` работают только в интерактивной консоли (TTY) | P-7 (H-2: отпечаток вне канала), D-18.2, P-9 | ❌ ручной ввод кода, печать кода — ✅ `qrcode.generate(JSON.stringify({cb:1,…}))` | `bridge/attach.js:421-430`, `bridge/attach.js:112` |
| 9 | Успешное сопряжение ставит `phoneRequired:true` и рассылает `notify{event:'info'}` остальным устройствам | D-22.2, D-15.6 | ❌ молчаливое добавление устройства | `bridge/server.js:899-914` |
| 10 | ПК-клиент (D-29) сопрягается как устройство: QR из PNG, **до** `POST /pair` клиент получает сертификат моста, сверяет SHA-256 с `fp` из QR и при несовпадении отменяет сопряжение, ничего не сохраняя; профиль (`profile.json`, `bridge.cer`, `device.token`, `iroh.key`) — в `<данные>\remote`, токен — отдельным файлом; при повторном сопряжении того же NodeId мост перевыпускает токен существующей записи (`upsertDevice`, `bridge/lib/pairings.js:5-18`), а не добавляет дубликат, а `nodeId` из тела `/pair` сразу попадает в allowlist туннеля (P2: отдельный `registerNode` для ПК-клиента не нужен) | TOFU нет: отпечаток приходит по доверенному каналу (файл, перенесённый человеком); D-8 — секреты в каталоге данных профиля | ❌ `rejectUnauthorized:false` без сверки `fp` — ✅ `fetchPeerCert` + сверка, затем `pinnedTlsOptions` | `bridge/lib/pair-client.js:87` |

> **Правило.** Операции владельца `pairinfo` и `setInternet`(вкл.) — только через `ownerConfirmed`:
> устройств нет и `phoneRequired` не стоит → консольный путь (`confirmRequired` → повтор с `confirmed:true`);
> `phoneRequired` и устройств нет → ошибка; иначе — пауза (`confirmResult reason:'cooldown'`), одно ожидающее
> подтверждение на действие, `confirmPending{checkCode}` запросившему и `confirmRequest{checkCode}` устройствам.
> Ответ `confirm` принимается только от сопряжённого, не отозванного устройства с открытым WS.
> **Почему.** D-13 (агент с токеном владельца не должен сам себе подтвердить), D-22.2 (консольный путь закрыт
> навсегда), D-22.3 (4-значный код, пауза 1 мин ×2 до 15 мин; отключение запросившего = отказ).
> ✅ `ownerConfirmed(ws, m, 'pairinfo', run)` — ❌ выполнять `run()` по флагу `confirmed` при сопряжённых устройствах.
> **Эталон:** `bridge/server.js:1266-1291`, `bridge/server.js:1492-1506`, `bridge/server.js:1507-1515`, `bridge/lib/confirmations.js:15-81`.

> **Правило.** `pairings.json` читать fail-closed: файл есть, но не читается или имеет неверную форму —
> мост **не стартует** (`process.exit(1)`); `phoneRequired` выводится как `phoneRequired === true || есть устройства`.
> Сброс `phoneRequired` — только вручную (удалить `pairings.json` при остановленном мосте).
> **Почему.** D-22.2/D-22.3: пустой список с потерянным флагом снова открыл бы консольный путь подтверждения.
> ✅ отказ старта с понятным сообщением — ❌ «починить» файл, начав с пустого списка.
> **Эталон:** `bridge/server.js:136-157`, `bridge/server.js:193`.

> **Правило.** Отзыв устройства — только `revokeDeviceById` и только от владельца (WS `revokeDevice`):
> удалить запись, сохранить файл, переписать allowlist туннеля, `close(4401)` его соединений, разослать
> `notify info` остальным, перезапустить туннель (живое iroh-соединение само не рвётся).
> **Почему.** D-22.2 (оставшиеся устройства узнают об отзыве), F12 (список и отзыв — не устройствам), I-1.
> ✅ `revokeDeviceById(devId)` — ❌ правка `pairings.devices` в обход (allowlist и соединения останутся).
> **Эталон:** `bridge/server.js:246-265`, `bridge/server.js:1516-1526`.

## 3. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `safeEq`, `newToken`, `loadOrCreateOwnerToken`, `rotateOwnerToken`, `OneTimeTokens` | `bridge/lib/tokens.js:6-72` | любой токен/секрет и его сравнение; одноразовый вход браузера |
| `originAllowed`, `WEBVIEW_ORIGIN` | `bridge/lib/origin.js:3-15` | каждый HTTP-запрос и WS-апгрейд |
| `loadOrCreateCert`, `pinnedTlsOptions` | `bridge/lib/cert.js:88`, `bridge/lib/cert.js:103` | сертификат моста; TLS-клиент к мосту |
| `Confirmations`, `confirmView`, `MESSAGES` | `bridge/lib/confirmations.js:15`, `bridge/lib/confirmations.js:83` | новое действие, требующее подтверждения человеком |
| `principal`, `isOwner`, `deviceByToken`, `tokenHashOf` | `bridge/server.js:180`, `bridge/server.js:219-245` | авторизация в `server.js` |
| `V.pairBody`, `V.cookieToken` | `bridge/lib/validate.js:27-31` | разбор тела `/pair` и cookie |

## 4. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| Авторизация до WS-апгрейда (Origin → principal → Origin → лимит) | `bridge/server.js:1192-1222` |
| Атомарная генерация сертификата через `.tmp` | `bridge/lib/cert.js:40-65` |
| Пауза после отказа с удвоением | `bridge/lib/confirmations.js:32-38` |
| Снятие подтверждений отключившегося | `bridge/lib/confirmations.js:41-45`, `bridge/server.js:1551-1558` |
| Тесты | `bridge/test/{tokens,cert,confirmations,server-auth,server-origin,server-pairing,server-confirm}.test.js` |

## 5. Текущее состояние / долг

- **Хук пиннит своим кодом**, а не `pinnedTlsOptions`: отпечаток из env, сверка в `secureConnect`
  (`bridge/hooks/bridge-hook.js:43`) — у хука нет файла сертификата. Норма хука — [`./CLAUDE_HOOK.md`](./CLAUDE_HOOK.md).
- **Повреждённый сертификат пересоздаётся автоматически** с предупреждением в лог: отпечаток меняется,
  все устройства надо сопрячь заново (`bridge/lib/cert.js:91-93`).
- Ответы `/pair` (после верного кода) и `/health` (владельцу/устройству) содержат `os.hostname()`
  (`bridge/server.js:917`, `bridge/server.js:1007`); P-7 запрещает имя ПК только в обнаружении (маяк, mDNS).
- Состояние подтверждений, пауз, кода сопряжения и блокировок `/pair` — только в памяти моста: рестарт
  моста их сбрасывает (`bridge/server.js:158-165`, `bridge/server.js:1247`).
- **Граница модели (D-16.3, D-22.1):** агент под той же учётной записью читает `owner.token`; агент, который
  правит файлы моста и перезапускает его, — вне модели D-8 (ARCHITECTURE §12).
- Веб-клиент при двух одновременных подтверждениях показывает последнее (D-22.5); Android API < 31 —
  подтверждение только в открытом приложении (D-15.10).
- L-6 (шифрование токена на телефоне через Keystore) — не исправляется сейчас (P-10).
- ПК-клиент (D-29/D-30): web-UI с домашнего ПК не поддерживается (нужен новый `Origin`); удалённо доступны
  только `-l`/`-a`. Политика пути — как у телефона: `lastVia` (LAN/туннель), ticket обновляется по LAN при
  каждом старте и сохраняется в `profile.json` (`bridge/lib/client-session.js`), обрыв — переподключение
  с backoff 2→30 с. Если мост перезапустил туннель, а ноутбук вне LAN, свежий ticket получить негде —
  нужен хотя бы разовый LAN.
- Экран подтверждения на телефоне не может сообщить, что при повторном сопряжении будет **заменено**
  существующее устройство: `nodeId` приходит только в теле `/pair`, то есть уже после подтверждения кода
  (D-30, осознанно; отличить замену от нового устройства до сопряжения нечем).
- QR-PNG ПК-клиента (`pairing-qr.png`) остаётся в каталоге данных после сопряжения или истечения TTL:
  перезаписывается следующим `--qr`, отдельной очистки нет (файл — секрет на время жизни кода, 10 мин).
- QR-сопряжение и подтверждения на реальном телефоне не проверены (ARCHITECTURE §12, 16 сценариев).

## 6. Open Questions

- D-22 помечен «затрагивает модель угроз — пересмотр по желанию пользователя»: пересмотр не проводился.
- Автоматическая регенерация повреждённого сертификата (вместо отказа старта, как у `pairings.json`)
  как решение не обсуждалась — это поведение кода, не D-N/P-N.

## 7. Навигация

> ⬆ Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md)
> ↔ Related: [`../../shared/SECURITY_MODEL.md`](../../shared/SECURITY_MODEL.md), [`../../shared/PROTOCOL.md`](../../shared/PROTOCOL.md), [`./NETWORK_DISCOVERY.md`](./NETWORK_DISCOVERY.md), [`./CLAUDE_HOOK.md`](./CLAUDE_HOOK.md), [`../../android/ANDROID_CORE.md`](../../android/ANDROID_CORE.md)
> 📎 Pointers: `ARCHITECTURE.md §3.3` («Кто есть кто», «Сопряжение», «Отзыв устройства», TLS), `§8`, `§11`;
> inventory D-1, D-13, D-15.6/.7, D-16, D-18.2, D-22, P-1, P-4, P-7, P-9; `README.md` «Сопряжение»
