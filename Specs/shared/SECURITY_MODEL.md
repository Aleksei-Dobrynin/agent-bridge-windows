---
title: "SECURITY_MODEL — модель угроз D-8 и инварианты безопасности моста"
level: L1
type: architecture
stack: shared
parent: ../README.md
related: [./PROTOCOL.md, ./REPO_MAP.md, ../PROCESS.md, ../bridge/modules/AUTH_PAIRING.md, ../android/ANDROID_CORE.md]
sources:
  - ARCHITECTURE.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
  - bridge/server.js
  - bridge/lib/origin.js
  - bridge/lib/tokens.js
  - bridge/lib/confirmations.js
  - bridge/lib/keeper-channel.js
  - android/app/src/main/java/com/q/claudebridge/Tls.java
status: draft
updated: 2026-12-15
last-reviewed: 2026-12-15
---

# SECURITY_MODEL — модель угроз и инварианты

> **Когда читать:** перед любой правкой, касающейся сети, токенов, сопряжения, подтверждений, Origin,
> TLS/пиннинга, bind-адресов, канала keeper'а, туннеля или заголовков статики. Родитель:
> [`../README.md`](../README.md) · стек: `shared`.

Модель угроз **D-8**: личный ПК, одна учётная запись Windows, физический доступ только у владельца;
утилита для команды, каждый ставит себе (D-9). Инварианты ниже — **не ослаблять**; любое их изменение —
арх-решение (только с явного «да» оператора, строкой D-N в inventory).

## 1. Правила

### 1.1 Зоны модели (D-8)

| Зона | Что защищаем | Чем |
|---|---|---|
| **Сеть** (телефон ↔ ПК, LAN и интернет) | MITM, подмена ПК, чужие устройства, коллеги в офисной сети (P-7) | TLS + пиннинг, сопряжение только по QR, device token, bind только LAN/loopback, firewall, allowlist туннеля |
| **Внутри ПК** | Агент (prompt injection) с правами учётки: самоподтверждение, выпуск кода, SMB-доступ к pipe | Подтверждение на телефоне (D-13/D-22), хэши device token (D-15.7), токен хука на сессию, HMAC на pipe (D-11) |
| **Браузер** на ПК | CSWSH/CSRF с чужой страницы (H-1), XSS в WebView | Owner/browser token вместо доверия адресу, Origin-allowlist, HttpOnly-cookie, CSP; токен телефона не попадает в JS |

**Вне модели (D-8, D-16.3, D-22.1):** вредоносная программа под учётной записью владельца; агент,
который правит файлы моста (`pairings.json` и т.п.) и перезапускает мост. Агент **может прочитать**
`owner.token` и meta сессий — от «самоподтверждения» защищают D-13 и хэши токенов устройств, а не ACL.

### 1.2 Инварианты

> **Правило (owner token).** Локальный клиент-владелец аутентифицируется токеном из файла
> `%LOCALAPPDATA%\ClaudeBridge\owner.token` (32 байта hex) **и** loopback + основной порт; браузеру ПК —
> отдельный браузерный токен в памяти (HttpOnly-cookie по одноразовому `ott`, 60 с), не сам owner token.
> **Почему.** D-1 + P-1 (закрывает H-1); D-16.1 — cookie не изолируются по порту; L-9 — токен не в URL.
> ✅ `isOwner`: `ownerSocket(req)` + `safeEq(bearer, OWNER_TOKEN)` — ❌ доверие по адресу/UID, owner token в cookie.
> **Эталон:** `bridge/server.js:234`, `bridge/lib/tokens.js:22`, `bridge/server.js:1013`.

> **Правило (device token).** Токен устройства (24 байта hex) отдаётся телефону **один раз** в ответе
> `/pair`; на ПК хранится только SHA-256 (`tokenHash`), сверка — за постоянное время по хэшам. Записи
> с открытым токеном отбрасываются при старте.
> **Почему.** D-15.7: агент той же учётки, прочитав `pairings.json`, не должен получить токен телефона
> и подтвердить запрос D-13 «сам себе».
> ✅ `tokenHashOf(token)` → `pairings.devices[].tokenHash` — ❌ хранить/логировать токен открыто.
> **Эталон:** `bridge/server.js:888`, `bridge/server.js:219`.

> **Правило (Origin-allowlist).** Каждый HTTP-запрос и WS-апгрейд проходит `originAllowed`: без `Origin`
> (CLI) или `https://127.0.0.1:<port>` / `https://localhost:<port>`. `http://127.0.0.1:38471` (WebView) —
> **только** на WS-апгрейде устройства; владельцу и любому HTTP с ним — 403, неизвестному токену — 401.
> **Почему.** P-1 (второй слой против H-1), сужено финальным ревью m-1; 401 нужен телефону для
> распознавания отзыва (I-1). Allowlist `Host` не вводится (D-16.4).
> ✅ `originAllowed(origin, port, { device: who !== 'owner' })` — ❌ добавлять origin'ы «для удобства».
> **Эталон:** `bridge/lib/origin.js:10`, `bridge/server.js:823`, `bridge/server.js:1210`.

> **Правило (пиннинг без TOFU).** Каждый клиент моста (телефон, ws-прокси WebView, `claude-mobile`,
> хук) доверяет **только** SHA-256-отпечатку самоподписанного сертификата моста, полученному вне канала
> (QR / файл `bridge.cer` / env `CLAUDE_BRIDGE_CERT_FP`); без отпечатка — не доверяет никому; новое
> TLS-соединение на запрос (без keep-alive пула).
> **Почему.** M-8, P-4; L-17 — TOFU нет нигде; H-2 — отпечаток только из QR.
> ✅ `pinnedTrust(fp)` с отказом при пустом `fp` — ❌ `rejectUnauthorized:false` без сверки отпечатка, «доверять первому».
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/Tls.java:47`, `bridge/lib/cert.js:103`, `bridge/hooks/bridge-hook.js:45`.

> **Правило (сопряжение).** Код сопряжения выпускается **только по запросу владельца** (`pairinfo`, не при
> старте), 40 бит, 10 мин, одноразовый; `/pair` — только основной порт; перебор: 5 ошибок с адреса →
> блок 15 мин, ≤ 50 ошибок на код. Телефон принимает только QR `{cb:1,host,port,code,fp}`.
> **Почему.** P-9 (код не висит), F11/F14 (перебор), P-7/H-2 (ручного ввода кода нет).
> ✅ `regenPairCode()` из `sendPairinfo` после подтверждения — ❌ код при старте, поле ручного ввода.
> **Эталон:** `bridge/server.js:169`, `bridge/server.js:832`, `bridge/server.js:884-886`, `android/app/src/main/java/com/q/claudebridge/Protocol.java:145`.

> **Правило (подтверждение человеком).** `pairinfo` и включение интернета (`setInternet:true`) идут через
> `ownerConfirmed`: нет устройств и `phoneRequired=false` → консоль (`confirmRequired` → `confirmed:true`);
> иначе — **только** сопряжённый телефон: `confirmRequest` с 4-значным `checkCode` (тот же в
> `confirmPending`), TTL 2 мин, пауза после отказа/истечения/ухода запросившего 1 мин ×2 до 15 мин.
> После первого сопряжения `phoneRequired:true` закрывает консольный путь навсегда; отвечать `confirm`
> может только живое не отозванное устройство. Повреждённый `pairings.json` — мост не стартует.
> **Почему.** D-13 (уточняет P-9), D-22.2 (отзыв всех телефонов не открывает консоль), D-22.3 (агент
> не подсовывает свой запрос и не давит повторами), D-15.6 (подтверждение кода = подтверждение сопряжения).
> ✅ новая чувствительная операция — через `ownerConfirmed` — ❌ выполнять её по одному owner token.
> **Эталон:** `bridge/server.js:1268`, `bridge/lib/confirmations.js:48`, `bridge/server.js:1510`, `bridge/server.js:148-153`.

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---------|--------|--------|--------|
| 1 | Токен хука — свой на сессию (`T.newToken()`), агенту только через env; даёт лишь `POST /hook` своей сессии (`X-Bridge-Session`) | P-1: агент с узким токеном может только подделать события своей сессии | ❌ owner token в env агента — ✅ `CLAUDE_BRIDGE_HOOK_TOKEN` | `bridge/server.js:519`, `bridge/server.js:982` |
| 2 | Bind: loopback `127.0.0.1` + один частный адрес RFC 1918 (`host:"auto"`), не `0.0.0.0`; нет частного адреса — «LAN нет», QR не выпускается | P-7/L-11, D-17, D-18.3, m-5 (не публичный/CGNAT) | ❌ `0.0.0.0` по умолчанию — ✅ `pickLanAddress` | `bridge/server.js:1067`, `bridge/lib/lan.js:21` |
| 3 | UDP-маяк и mDNS: только частным адресам, без имени ПК (`{claudeBridge,port,fp}`, хост `claude-bridge-<fp8>.local`), без `reuseAddr` | P-7, D-18.1 | ❌ `os.hostname()` в ответе — ✅ только `fp` | `bridge/server.js:1608`, `bridge/lib/mdns.js:29` |
| 4 | Firewall (по `-Firewall`): только профиль «Частная» и `remoteip=localsubnet` | P-4, D-26.2 | ❌ правило на все профили — ✅ `profile=private` | `bridge/tools/install-lib.ps1:105` |
| 5 | Канал мост↔keeper — named pipe `\\.\pipe\claude-bridge-<32 hex>` с взаимным HMAC-рукопожатием по секрету сессии до любого обмена; секрет удаляется из env агента | D-11 (pipe доступен по SMB, P-5); M-3 (UNC в meta) | ❌ `hello` до рукопожатия — ✅ `acceptAuthenticated` | `bridge/lib/keeper-channel.js:74`, `bridge/server.js:275`, `bridge/keeper.js:44` |
| 6 | Статика и `/health` — только владельцу/устройству; заголовки `SEC_HEADERS` (CSP, `X-Frame-Options: DENY`, `nosniff`, `no-referrer`); путь — `normalize` + `startsWith(WEB_DIR + sep)` | H-1, кликджекинг, path traversal | ❌ статика без `principal` — ✅ `...SEC_HEADERS` | `bridge/server.js:103`, `bridge/server.js:1029`, `bridge/server.js:1042` |
| 7 | Отзыв устройства: удалить из `pairings.json`, переписать allowlist туннеля, `close(4401)` его WS, перезапустить туннель, уведомить остальных; новое подключение с отозванным токеном — HTTP 401 до апгрейда | I-1, D-22.2 | ❌ ждать реконнекта — ✅ `revokeDeviceById` | `bridge/server.js:247`, `android/app/src/main/java/com/q/claudebridge/Protocol.java:180` |
| 8 | Операции управления (`devices`, `revokeDevice`, `pairinfo`, `setInternet`, `issueLoginToken`, `rotateOwnerToken`) — только `deviceId === 'local'`; сырые `args`/`command` в `create` — только владельцу | F12, P-3 (закрывает M-7) | ❌ устройство отзывает другие — ✅ проверка роли в `switch` | `bridge/server.js:1463-1466`, `bridge/server.js:1351` |
| 9 | Авторизация и лимиты — **до** WS-апгрейда; `maxPayload` 4 МБ, ≤ 64 клиента; все входы через `lib/validate.js` | M-3, M-2, P-10 | ❌ `close` после открытия — ✅ `reject(401)` в `handleUpgrade` | `bridge/server.js:1209`, `bridge/server.js:1189-1191` |
| 10 | Туннель: fail-closed без `--allow-file`; allowlist NodeId сопряжённых устройств, проверка на соединение и каждый поток; вход только на loopback `port+2`, `/pair` там — 404 | аудит, P-4 | ❌ `--allow-any` — ✅ `writeAllowFile` | `tunnel/src/main.rs:387`, `bridge/server.js:682` |
| 11 | WebView: токен устройства не отдаётся в JS — его подставляет ws-прокси `LocalGateway` (nonce запуска, сверка за постоянное время; входящие `Cookie`/`Authorization` выбрасываются) | XSS в UI, чужое приложение на телефоне (M-3) | ❌ токен в JS-интерфейсе — ✅ `nonceOk` + `upgradeHead` | `android/app/src/main/java/com/q/claudebridge/LocalGateway.java:217`, `android/app/src/main/java/com/q/claudebridge/LocalGateway.java:244` |
| 12 | Секреты — только в каталоге данных профиля (ACL профиля, D-8), не в рабочей копии; `.gitignore` — страховка | P-1, M-1 | ❌ токен/ключ в `bridge/` — ✅ `ensureDataDirs()` | `bridge/lib/datadir.js:8` |

## 2. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `safeEq`, `newToken`, `OneTimeTokens` | `bridge/lib/tokens.js:6` | Любое сравнение/выпуск токена или кода |
| `originAllowed` | `bridge/lib/origin.js:10` | Новый HTTP-маршрут или WS-путь |
| `principal` / `isOwner` / `deviceByToken` | `bridge/server.js:234` | Авторизация запроса |
| `ownerConfirmed` + `Confirmations` | `bridge/server.js:1268` | Новая чувствительная операция владельца |
| `pinnedTlsOptions` (node), `Tls.buildClient` (Android) | `bridge/lib/cert.js:103` | Новый клиент моста |
| `connectAuthenticated` / `acceptAuthenticated` | `bridge/lib/keeper-channel.js:91` | Любой обмен с keeper'ом |
| `V.*` (`wsMessage`, `str`, `int`, `sessionId`, `pairBody`, `cleanTitle`) | `bridge/lib/validate.js:4` | Любой вход из сети |

## 3. Эталонные реализации: угроза → защита → эталон

| Угроза | Защита | Эталон |
|---|---|---|
| MITM телефон↔ПК | TLS + пиннинг SHA-256, без TOFU (M-8, L-17) | `android/app/src/main/java/com/q/claudebridge/Tls.java:54` |
| Подмена ПК при сопряжении (H-2) | Только QR с `fp`, код не уходит на адрес из обнаружения | `android/app/src/main/java/com/q/claudebridge/Protocol.java:135` |
| Чужая страница в браузере ПК → мост (H-1) | Owner/browser token, Origin-allowlist, HttpOnly+SameSite=Strict cookie, ott 60 с | `bridge/server.js:1013` |
| Агент выпускает код / включает интернет (M-6) | `ownerConfirmed`: телефон + `checkCode` + cooldown, `phoneRequired` | `bridge/server.js:1276-1290` |
| Агент «подтверждает сам себе» | Токены устройств только хэшем; `confirm` — только от устройства | `bridge/server.js:1510` |
| Агент без TTY получает права через ott (D-18.2) | `--open`/`--qr`/`--device` печатают/работают только в TTY | `bridge/attach.js:112` |
| Флаги агента с телефона (M-7) | Только id опций адаптера (P-3) | `bridge/server.js:1358-1362` |
| SMB-доступ к pipe keeper'а | HMAC-рукопожатие (D-11); `PIPE_RE` отвергает UNC в meta | `bridge/lib/keeper-channel.js:116` |
| Коллеги в офисной сети (P-7) | Bind LAN+loopback, маяк/mDNS без имени, firewall localsubnet | `bridge/server.js:1582` |
| Перебор кода сопряжения | 40 бит, 5/адрес → 15 мин, 50/код, одноразовость | `bridge/server.js:854-878` |
| Тайминг-атаки | Сравнение за постоянное время (`timingSafeEqual`, `MessageDigest.isEqual`) | `bridge/lib/tokens.js:6` |
| Отозванное устройство продолжает работу | `close(4401)` + 401 до апгрейда + перезапуск туннеля | `bridge/server.js:256` |
| Ротация owner token | Новый токен в файл, новый browser token, сброс ott, `close(4401)` владельцев | `bridge/server.js:1533` |
| Любой узел интернета → порт моста | Туннель fail-closed, allowlist NodeId на каждый поток | `tunnel/src/main.rs:130` |
| Кража p2p-ключа подменой пути | Windows `FILE_FLAG_OPEN_REPARSE_POINT`, Android `O_NOFOLLOW` + fd | `tunnel/src/main.rs:189` |
| Падение моста от мусорного входа (M-2, L-1, L-2) | Проверка типов, авторизация до апгрейда, `maxPayload`, лимиты | `bridge/server.js:1335` |
| Секреты агенту через meta/env | env не пишется в meta; `CLAUDE_BRIDGE_*` моста не наследуются (M-11) | `bridge/server.js:545` |

## 4. Текущее состояние / долг

- **До первого сопряжения** консольный путь (`confirmed:true`) проверяется только клиентом (TTY в
  `claude-mobile`, `bridge/attach.js:247-251`); мост принимает `confirmed:true` от любого владельца
  (`bridge/server.js:1272`) — это известная граница P-9/D-13, закрываемая `phoneRequired` после сопряжения.
- **D-21:** каталог устройства вне `projects` → `defaultCwd`; настоящая граница — опции адаптера (с
  `skipPermissions` агент не ограничен каталогом).
- **Туннель через relay n0** (L-15): содержимое не видно, метаданные (IP, NodeId, время, объём) — видит оператор relay.
- **Не исправлено по P-10:** L-3/L-4 (DoS туннеля), L-6 (токен на телефоне без Keystore), L-12, L-13, L-14.
- **Нет перезапуска после падения** (m-4): необработанное исключение завершает мост до следующего входа в Windows.
- **Android < 12 (API < 31):** без «Всегда», подтверждение D-13 — только в открытом приложении (M-4, D-15.10);
  веб-диалог подтверждения показывает только последнее из двух одновременных (D-22.5).
- **Не проверено вживую:** 16 сценариев на телефоне (QR, подтверждения, Origin шлюза), Android-туннель,
  release-APK ключом команды (`{{APK_CERT_SHA256}}` в README) — ARCHITECTURE §12.
- **Устаревший текст inventory:** формулировка D-17 («любой оставшийся адрес») и пункт D-8
  «pipe без рукопожатия» заменены m-5 и D-11 соответственно.
- Owner token из файла мост перечитывает только при рестарте; штатная смена — `claude-mobile --rotate-token`.

## 5. Open Questions

- D-22 помечен «затрагивает модель угроз — пересмотр по желанию пользователя»: пересмотр не проводился.
- D-11: хранение секрета keeper'а в meta-файле выбрано технически («пересмотреть, если пользователь против»).
- Ответ `POST /pair` содержит `hostname: os.hostname()` (`bridge/server.js:917`) — с P-7 (без имени ПК
  в обнаружении) отдельно не сверялось.
- D-17 📋 альтернатива: выбор интерфейса по маршруту по умолчанию — если ранжирование ошибётся у команды.

## Навигация
> ⬆ Родитель: [`../README.md`](../README.md)
> ↔ Related: [`./PROTOCOL.md`](./PROTOCOL.md), [`./REPO_MAP.md`](./REPO_MAP.md), [`../PROCESS.md`](../PROCESS.md), [`../bridge/modules/AUTH_PAIRING.md`](../bridge/modules/AUTH_PAIRING.md), [`../android/ANDROID_CORE.md`](../android/ANDROID_CORE.md)
> 📎 Pointers: `ARCHITECTURE.md §3.3, §8, §12`, `docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md` (D-1, D-8, D-11, D-13, D-15.7, D-16, D-22, P-1, P-7, P-9, P-10), `README.md` (раздел о безопасности)
