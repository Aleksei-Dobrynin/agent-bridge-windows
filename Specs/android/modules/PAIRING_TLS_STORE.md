---
title: "Сопряжение по QR, пиннинг TLS, реестр компьютеров и секреты телефона"
level: L3
type: module
stack: android
parent: ../ANDROID_CORE.md
related: [../../shared/SECURITY_MODEL.md, ../../shared/PROTOCOL.md, ./SERVICE_NOTIFICATIONS.md, ./WEBVIEW_GATEWAY.md]
sources:
  - android/app/src/main/java/com/q/claudebridge/MainActivity.java
  - android/app/src/main/java/com/q/claudebridge/Tls.java
  - android/app/src/main/java/com/q/claudebridge/BridgeStore.java
  - android/app/src/main/java/com/q/claudebridge/Protocol.java
  - android/app/src/main/AndroidManifest.xml
  - android/app/src/main/res/xml/data_extraction_rules.xml
  - android/app/src/test/java/com/q/claudebridge/TlsTest.java
  - android/app/src/test/java/com/q/claudebridge/ProtocolTest.java
  - ARCHITECTURE.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
status: draft
updated: 2026-12-15
last-reviewed: 2026-12-15
---

# Сопряжение по QR, пиннинг TLS, реестр компьютеров и секреты телефона

> **Когда читать:** при правке экрана сопряжения и диалога «Добавить компьютер», `Tls`, `BridgeStore`, хранения
> токена/отпечатка/секретов на телефоне. Родитель: [`../ANDROID_CORE.md`](../ANDROID_CORE.md) · стек: `android`.

Доверие телефона к ПК держится на одном факте: SHA-256 отпечаток самоподписанного сертификата моста получен **вне
сети** — из QR-кода в консоли `claude-mobile --qr`. Этот отпечаток пиннится сразу, служит id компьютера в
`BridgeStore` и проверяется на каждом TLS-соединении (сервис, ws-прокси шлюза, STT, WebView). Модель угроз и сторона
моста (подтверждение D-13, хэши токенов D-15.7) — [`../../shared/SECURITY_MODEL.md`](../../shared/SECURITY_MODEL.md).

## 2. Правила

### Сопряжение

> **Правило.** Сопряжение — **только по QR** `{cb:1, host, port, code, fp}`, разобранному `Protocol.parsePairingQr`;
> `POST /pair` уходит только на `host:port` из того же QR и только клиентом `Tls.buildClient(fp)` с отпечатком из QR.
> Ручного ввода кода, TOFU и отправки кода на адрес из обнаружения нет.
> **Почему.** P-7 / H-2: в офисной сети коллега мог выдать себя за ПК в обнаружении и получить код; отпечаток вне
> канала исключает подмену. QR без `fp` отвергается («Это не QR-код Agent Bridge»).
> ✅ `parsePairingQr(raw)` → `pair(q.host, q.port, q.code, q.fp)` — ❌ поле ввода кода, ❌ `pair` на адрес из `discovered`.
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/MainActivity.java:309-328`, `:331-343`; `android/app/src/main/java/com/q/claudebridge/Protocol.java:135-161`.

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---|---|---|---|
| 1 | Валидация QR: `cb == 1`; `fp` — ровно 64 hex (в нижний регистр); `code` непустой, ≤ 64; `host` — только `[A-Za-z0-9.-]{1,253}`; `port` — целое 1…65535 (по умолчанию 8790); ошибка — `IllegalArgumentException` с текстом для пользователя | M-2: `host`/`port` попадают в URL `/pair`; отпечаток обязателен (H-2) | ❌ строковый `port`, `host` с `/` или `@` | `Protocol.java:145-160`; тест `ProtocolTest.java:152` |
| 2 | Сканер — ML Kit code-scanner, только `FORMAT_QR_CODE` | Сканер работает в Play Services: в манифесте нет права `CAMERA` | ❌ своё сканирование камерой без нормы |  `MainActivity.java:310-313` |
| 3 | Тело `/pair` — `{code, name: MANUFACTURER + MODEL}`; HTTP 403 → «Код неверный или истёк…»; иные ошибки — текст статуса | Код одноразовый, 10 мин, с лимитом попыток на мосту (ARCH §8) | — | `MainActivity.java:336-348` |
| 4 | Успех → `Bridge{token, fp из QR, host, port и hostname из ответа, nodeTicket если дан}` → `store.addOrUpdate(b, true)` → `ACTION_RECONNECT` → `recreate()` | Новый ПК сразу активный (ARCH §5.1) | ❌ брать `fp` из ответа сервера | `MainActivity.java:350-370` |
| 5 | Несопряжённые ПК из обнаружения в «Добавить компьютер» — только для информации, без действия | H-2 | ❌ кнопка «сопрячь» у найденного ПК | `MainActivity.java:695-717` |
| 6 | Удаление ПК в приложении не отзывает устройство на ПК — диалог прямо говорит об этом (отзыв — `claude-mobile --device`) | Отзыв — операция моста | — | `MainActivity.java:550-558` |

### Пиннинг TLS (`Tls`)

> **Правило.** Любое соединение с мостом строится через `Tls`: `pinnedTrust(fp)` доверяет только листовому
> сертификату, чей SHA-256 от DER совпадает с `fp` (без учёта регистра); пустая цепочка, несовпадение и **отсутствие
> отпечатка** (`null`/пусто) — `CertificateException` (fail-closed). `hostnameVerifier` всегда `true`.
> **Почему.** L-17: TOFU нет нигде; P-7, H-2. Имя хоста не проверяется намеренно: сертификат самоподписан на
> `CN=claude-bridge`, а адрес ПК меняется (LAN, туннель `127.0.0.1`) — доверие определяет пиннинг (ARCH §5.5).
> ✅ `Tls.buildClient(fp)`, `Tls.socketFactory(fp)` — ❌ свой `TrustManager`, ❌ «доверять всем, если `fp` ещё нет».
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/Tls.java:41-64`, `:84`; тесты `android/app/src/test/java/com/q/claudebridge/TlsTest.java:59`, `:69`, `:75`.

| # | Правило | Почему | Эталон |
|---|---|---|---|
| 7 | Отпечаток = SHA-256 hex DER сертификата — так же, как считает мост (`bridge/lib/cert.js`) | Одна формула на обеих сторонах; тест на фикстуре `bridge-test-cert.crt` | `Tls.java:32-38`; `TlsTest.java:39` |
| 8 | Токен без `fp` (данные старой версии) → `Credentials.REPAIR`: не подключаться, просить пересопрячь по QR | L-17 / M-5 | `Protocol.java:168-171`; `ProtocolTest.java:167` |
| 9 | WebView: SSL-ошибку пропускать только для запиннингованного отпечатка | Тот же инвариант для WebView ([WEBVIEW_GATEWAY](./WEBVIEW_GATEWAY.md)) | `MainActivity.java:848-860` |

### Реестр компьютеров (`BridgeStore`)

> **Правило.** Сопряжённые ПК хранятся только через `BridgeStore` (ключ prefs `bridges` — JSON-массив, id ПК = `fp`,
> сравнение без учёта регистра). Плоские ключи `token/fp/port/host` — зеркало **активного** ПК, их пишет только
> `BridgeStore.save`; при отсутствии активного они удаляются.
> **Почему.** Сервис, ws-прокси шлюза и STT читают плоские ключи (ARCH §5.4); ручная запись разошлась бы со списком.
> ✅ `store.addOrUpdate` / `setActive` / `remove` — ❌ `prefs.edit().putString("token", …)` вне `BridgeStore`.
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/BridgeStore.java:169-189`.

| # | Правило | Почему | Эталон |
|---|---|---|---|
| 10 | Адрес известного ПК (`updateHost`) обновляется только после пиннингового рукопожатия по этому адресу, не из обнаружения | F4 — см. [SERVICE_NOTIFICATIONS](./SERVICE_NOTIFICATIONS.md) | `BridgeStore.java:115-125`; `BridgeService.java:533-536` |
| 11 | Удаление активного ПК → активным становится первый оставшийся (или никто) | Отзыв (4401/401) и ручное удаление ведут себя одинаково | `BridgeStore.java:128-136` |
| 12 | `internet` — пользовательский флаг «разрешить через интернет (p2p)» на ПК; `nodeTicket` запоминается из `/pair` или сообщения `internet` | Туннель — только по явному согласию и с известным тикетом | `BridgeStore.java:143-167` |

### Хранение секретов на телефоне

| Секрет | Где | Защита | Эталон |
|---|---|---|---|
| Токен устройства, `fp`, список ПК | `SharedPreferences "bridge"`, `MODE_PRIVATE` | Песочница приложения; без шифрования (L-6, §5) | `BridgeStore.java:55` |
| `notifAuth` (секрет интентов, F15) | те же prefs | 16 байт `SecureRandom`, сверка за постоянное время | `BridgeService.java:925-937` |
| p2p-ключ телефона | `files/iroh_phone.key` | Создаёт сайдкар (`O_NOFOLLOW` + операции по fd, ARCH §8) | `BridgeService.java:705-707` |
| Бэкап / перенос | — | `allowBackup=false`, `fullBackupContent=false`, `data_extraction_rules` исключают `sharedpref`/`file`/`database`/`root` | `android/app/src/main/AndroidManifest.xml:27-29`, `android/app/src/main/res/xml/data_extraction_rules.xml:5-16` |
| Доступ к ответам с локскрина | действия уведомлений | `setAuthenticationRequired(true)` на API ≥ 31 (M-4) — [SERVICE_NOTIFICATIONS](./SERVICE_NOTIFICATIONS.md) | `BridgeService.java:951` |

Токен не пишется в лог и в URL: лог подключения содержит только адрес (`BridgeService.java:522`), токен — в `Cookie`.

## 3. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `Protocol.parsePairingQr` | `android/app/src/main/java/com/q/claudebridge/Protocol.java:135` | Любой разбор QR |
| `Protocol.credentials` | `android/app/src/main/java/com/q/claudebridge/Protocol.java:168` | Решение «можно ли подключаться» |
| `Tls.buildClient` / `socketFactory` / `fingerprint` | `android/app/src/main/java/com/q/claudebridge/Tls.java:77`, `:67`, `:32` | Любой TLS к мосту и сверка сертификата |
| `BridgeStore` | `android/app/src/main/java/com/q/claudebridge/BridgeStore.java:100` | Любая запись о ПК |

## 4. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| Поток сопряжения целиком | `android/app/src/main/java/com/q/claudebridge/MainActivity.java:309-371` |
| Тесты QR: свой / чужой / без `fp` / плохой адрес | `android/app/src/test/java/com/q/claudebridge/ProtocolTest.java:128-165` |
| Тесты пиннинга | `android/app/src/test/java/com/q/claudebridge/TlsTest.java:39-78` |

## 5. Текущее состояние / долг

- **L-6 не исправляется** (P-10, «не исправлять сейчас»): токен в `SharedPreferences` без Keystore; защита — песочница
  приложения и запрет бэкапа.
- **QR-сопряжение на устройстве не проверено** (ARCH §12; план подплана 3, задача 11, сценарии 1–3, 11–13).
- `BridgeStore.list()`/`save()` глотают исключения: повреждённый JSON в `bridges` молча даёт пустой список
  (`BridgeStore.java:78-81`, `:188`) — телефон покажет экран сопряжения.
- `BridgeStore.migrate()` — переезд со старой схемы одного ПК; уместность при D-9 — OQ в [`../ANDROID_CORE.md`](../ANDROID_CORE.md).

## 6. Open Questions

- Когда возвращаться к L-6 (шифрование токена через Android Keystore) — срок в P-10 не определён.

## 7. Навигация
> ⬆ Родитель: [`../ANDROID_CORE.md`](../ANDROID_CORE.md)
> ↔ Related: [`../../shared/SECURITY_MODEL.md`](../../shared/SECURITY_MODEL.md), [`../../shared/PROTOCOL.md`](../../shared/PROTOCOL.md), [`./SERVICE_NOTIFICATIONS.md`](./SERVICE_NOTIFICATIONS.md), [`./WEBVIEW_GATEWAY.md`](./WEBVIEW_GATEWAY.md)
> 📎 Pointers: `ARCHITECTURE.md §5.1` («Сопряжение»), `§5.4`, `§5.5`, `§5.6`, `§8`, `§11` («Сопряжение»); inventory P-7, P-10 (H-2, M-2, M-5, L-6, L-17), D-13, D-15.7
