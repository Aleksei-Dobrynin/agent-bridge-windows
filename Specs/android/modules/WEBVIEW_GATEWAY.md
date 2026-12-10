---
title: "WebView и LocalGateway — локальный шлюз, JS-мосты, биометрия"
level: L3
type: module
stack: android
parent: ../ANDROID_CORE.md
related: [../../web/WEB_UI.md, ../../shared/SECURITY_MODEL.md, ./PAIRING_TLS_STORE.md, ./SERVICE_NOTIFICATIONS.md]
sources:
  - android/app/src/main/java/com/q/claudebridge/LocalGateway.java
  - android/app/src/main/java/com/q/claudebridge/MainActivity.java
  - android/app/src/test/java/com/q/claudebridge/LocalGatewayTest.java
  - bridge/lib/origin.js
  - bridge/web/app.js
  - ARCHITECTURE.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
status: draft
updated: 2026-12-09
last-reviewed: 2026-12-09
---

# WebView и LocalGateway — локальный шлюз, JS-мосты, биометрия

> **Когда читать:** при правке `LocalGateway`, настроек/колбэков WebView в `MainActivity`, JS-интерфейсов
> `AndroidApp`/`AndroidSTT`, экрана блокировки и биометрии, приёма интентов с `session`.
> Родитель: [`../ANDROID_CORE.md`](../ANDROID_CORE.md) · стек: `android`.

Интерфейс терминала — тот же web-UI, что в браузере ПК ([`../../web/WEB_UI.md`](../../web/WEB_UI.md)), вложенный в
APK. `LocalGateway` поднимает на loopback два TCP-сервера: `:38471` — статика из `assets/web`, `:38472` — ws-прокси до
моста по TLS с пиннингом. Поэтому UI живёт даже при выключенном ПК, а токен устройства никогда не попадает в JS.

## 2. Правила

### Локальный шлюз

> **Правило.** Токен к мосту подставляет только нативный ws-прокси: страница получает от `AndroidApp.wsUrl()` лишь
> `ws://127.0.0.1:<wsPort>/ws?cbnonce=<nonce запуска>`; прокси обслуживает только запрос с верным nonce (сверка за
> постоянное время) и переписывает заголовок апгрейда через `upgradeHead`: `Origin` → фиксированный
> `http://127.0.0.1:38471`, входящие `Cookie` и `Authorization` выбрасываются, добавляется `Cookie: bridgeToken=…`.
> **Почему.** Прокси на 127.0.0.1 доступен любому приложению телефона — nonce допускает только наш WebView; XSS в UI
> не утащит токен (ARCH §5.3, §8). `Origin` фиксирован, чтобы запасной случайный порт шлюза не получал 403 от
> allowlist моста (D-15.12); чужие учётные данные к мосту не проходят (M-3). Мост принимает этот Origin только от
> устройств и только на WS-апгрейд (m-1, `bridge/lib/origin.js:12`).
> ✅ новые заголовки — в `upgradeHead` + кейс в `LocalGatewayTest` — ❌ отдать токен в `@JavascriptInterface`,
> ❌ пропускать заголовки клиента как есть, ❌ сравнение nonce через `equals`.
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/LocalGateway.java:178-179`, `:217-232`, `:244-260`; `android/app/src/main/java/com/q/claudebridge/MainActivity.java:776`; тест `android/app/src/test/java/com/q/claudebridge/LocalGatewayTest.java:53`.

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---|---|---|---|
| 1 | Слушать только `127.0.0.1`; порты фиксированные 38471/38472, при занятости — случайный | Стабильный origin → `localStorage` переживает рестарт | ❌ `0.0.0.0` | `LocalGateway.java:53-54`, `:66-71` |
| 2 | nonce — 16 байт `SecureRandom`, новый на каждый запуск процесса | Секрет запуска для ws-прокси | — | `LocalGateway.java:46-50` |
| 3 | Адрес моста, `fp` и токен ws-прокси читает из prefs (`useHost`/`usePort`, зеркало активного ПК) на **каждом** соединении; нет моста/токена — закрыть | Смена ПК и переход на туннель подхватываются сами (путь выбирает сервис) | ❌ кэшировать адрес в шлюзе | `LocalGateway.java:165-170` |
| 4 | TLS до моста — только `Tls.socketFactory(fp)` (тот же пиннинг) | P-7, L-17 | ❌ свой `SSLContext` | `LocalGateway.java:181` |
| 5 | Заголовок запроса читается побайтно до CRLFCRLF, лимит 16 КБ; тело не затрагивается | Аномальный заголовок не съедает память | — | `LocalGateway.java:200-214` |
| 6 | Статика: только из `assets/web`, путь с `..` → 400; заголовки CSP (`frame-ancestors 'none'`, `connect-src 'self' ws://127.0.0.1:*`…), `nosniff`, `X-Frame-Options: DENY`, `no-cache` | Те же защитные заголовки, что у моста (ARCH §5.3) | ❌ отдавать файлы вне `assets/web` | `LocalGateway.java:123`, `:137-147` |

### WebView

> **Правило.** Навигация WebView допускается только на собственный origin шлюза `http://127.0.0.1:<uiPort>`; любой
> другой URL (обе перегрузки `shouldOverrideUrlLoading`) открывается во внешнем браузере (`ACTION_VIEW`).
> **Почему.** Недоверенная страница, открывшись в этом WebView, через `AndroidApp.wsUrl()` выманила бы nonce прокси и
> получила бы доступ к мосту (ARCH §5.1).
> ✅ `handleExternalNav(url)` — ❌ `return false` для внешних ссылок из вывода терминала.
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/MainActivity.java:742-754`, `:804-812`.

| # | Правило | Почему | Эталон |
|---|---|---|---|
| 7 | JS и DOM-storage включены; `AllowFileAccess`, `AllowContentAccess`, `…FromFileURLs` — выключены | Страница грузится по http с loopback, ФС не нужна (защита в глубину) | `MainActivity.java:787-794` |
| 8 | `onReceivedSslError`: `proceed()` только если отпечаток сертификата = запиннингованному `prefs.fp`, иначе `cancel()` | Тот же пиннинг, что у сервиса (L-17) | `MainActivity.java:815-827` |
| 9 | Значение из интента в JS — только через `JSONObject.quote` | Кавычка в `session` иначе исполняла бы чужой JS | `MainActivity.java:834-835`, `:991-992` |
| 10 | `session` из интента принимается только при совпадении секрета `cbAuth` (постоянное время) и после `validSession` | F15: `MainActivity` экспортирована, чужое приложение не должно переключать сессию | `MainActivity.java:973-982`, `:963-965` |
| 11 | `onJsConfirm` — нативный диалог «Да / Отмена»; отмена диалога = `cancel()` | Веб-UI спрашивает `window.confirm` перед завершением сессии и отзывом устройства (`bridge/web/app.js:659`, `:975`) | `MainActivity.java:856-864` |
| 12 | Приём `ACTION_STATE`: API ≥ 33 — `RECEIVER_NOT_EXPORTED`, ниже — `INTERNAL_PERM` (signature) | Подделка состояния чужим приложением | `MainActivity.java:952-958` |

### Мост JS ↔ приложение

| Интерфейс | Методы | Норма | Эталон |
|---|---|---|---|
| `AndroidApp` | `openSettings`, `scrollSensitivity`, `wsUrl`, `copyText`, `pasteText` | Не отдаёт в JS ни токен, ни `fp`, ни адрес моста; буфер обмена — на главном потоке; `scrollSensitivity` — только положения `ScrollPrefs.VALUES`, иначе 1 (D-31) | `MainActivity.java:757-811`, `ScrollPrefs.java:16` |
| `AndroidSTT` | `start`, `stop`, `cancel`, `transcribe` | Запись `AudioRecord` PCM 16 кГц mono через `WavWriter` в `cache/stt.wav`, не дольше 300 с (нужен `RECORD_AUDIO`; поток `stt-rec`, `stopRecording` дожидается закрытия файла); выгрузка на `/stt` (`audio/wav`) клиентом `Tls.buildClient(fp)`, токен — в `Cookie` (F5); результат — `window.sttResult/sttError` через `JSONObject.quote`; файл удаляется (D-32) | `MainActivity.java:1036-1182`, `WavWriter.java:11` |

Новый `@JavascriptInterface` — только с явной нормой в этом файле: каждый метод доступен любому JS страницы.

### Биометрия и экран

> **Правило.** При `biolock` вход требуется, если после последней разблокировки гас экран (`screenOffSinceUnlock`)
> **или** прошло больше 60 с форы с ухода из приложения; свежий процесс всегда запрашивает вход. Гашение экрана
> ловят и сервис, и приёмник на контексте процесса.
> **Почему.** Закрывает «разблокировал → выключил экран → чужой открыл приложение в пределах форы»; в режиме `app`
> сервис в фоне остановлен — дублирующий приёмник нужен (ARCH §5.1).
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/MainActivity.java:146-150`, `:130-141`; `android/app/src/main/java/com/q/claudebridge/BridgeService.java:134-142`.

| # | Правило | Эталон |
|---|---|---|
| 13 | `biolock` → `FLAG_SECURE` на окне (скрыть из «недавних» и скриншотов), применяется сразу при переключении | `MainActivity.java:96-102`, `:656` |
| 14 | API ≥ 28 — `BiometricPrompt` (API ≥ 30: `BIOMETRIC_WEAK \| DEVICE_CREDENTIAL`, ниже — `setDeviceCredentialAllowed`); API 26/27 — `createConfirmDeviceCredentialIntent` | `MainActivity.java:190-220` |
| 15 | Включить `biolock` нельзя без настроенной блокировки экрана (`isDeviceSecure`) | `MainActivity.java:643-652` |
| 16 | `onStart`/`onStop` сообщают сервису видимость (`ACTION_VISIBILITY`) — от неё зависят режимы батареи | `MainActivity.java:228-250` |

## 3. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `LocalGateway.upgradeHead` | `android/app/src/main/java/com/q/claudebridge/LocalGateway.java:244` | Любое изменение заголовков, идущих к мосту |
| `LocalGateway.WEBVIEW_ORIGIN` | `android/app/src/main/java/com/q/claudebridge/LocalGateway.java:236` | Должен совпадать с `bridge/lib/origin.js:3` |
| `handleExternalNav` | `android/app/src/main/java/com/q/claudebridge/MainActivity.java:742` | Любой новый путь навигации WebView |
| `trustedSession` + `validSession` | `android/app/src/main/java/com/q/claudebridge/MainActivity.java:1006` | Любое значение из интента |

## 4. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| ws-прокси: nonce → заголовок → пиннинг → перекачка | `android/app/src/main/java/com/q/claudebridge/LocalGateway.java:164-197` |
| Тест подмены Origin | `android/app/src/test/java/com/q/claudebridge/LocalGatewayTest.java:31` |
| Тест вырезания `Cookie`/`Authorization` | `android/app/src/test/java/com/q/claudebridge/LocalGatewayTest.java:53` |
| Использование `wsUrl` на стороне страницы | `bridge/web/app.js:507-508` |

## 5. Текущее состояние / долг

- **Не проверено на устройстве** (ARCH §12): загрузка UI через шлюз, Origin шлюза у моста, прокрутка/выделение
  пальцем, биометрия, STT — только JVM-тесты `upgradeHead` и отладочная сборка (план подплана 3, задача 11).
- При занятом 38471 шлюз берёт случайный порт: Origin к мосту исправлен (D-15.12), но origin самой страницы другой —
  `localStorage` в этом запуске не тот (следствие кода `LocalGateway.java:66-71`, не проверено).
- На API 26/27 без настроенной блокировки экрана `doBiometric` разблокирует сразу (`MainActivity.java:218`) —
  намеренно «не запирать насмерть»; включение `biolock` без блокировки запрещено (п. 15).
- Два валидатора id сессии (`validSession` и `Protocol.validSessionId`) — см. OQ в [`../ANDROID_CORE.md`](../ANDROID_CORE.md).

## 7. Навигация
> ⬆ Родитель: [`../ANDROID_CORE.md`](../ANDROID_CORE.md)
> ↔ Related: [`../../web/WEB_UI.md`](../../web/WEB_UI.md), [`../../shared/SECURITY_MODEL.md`](../../shared/SECURITY_MODEL.md), [`./PAIRING_TLS_STORE.md`](./PAIRING_TLS_STORE.md), [`./SERVICE_NOTIFICATIONS.md`](./SERVICE_NOTIFICATIONS.md)
> 📎 Pointers: `ARCHITECTURE.md §5.1`, `§5.3`, `§5.6`, `§8`, `§11` («Открытие терминала в приложении»); inventory D-15.12, P-1 (m-1), P-10 (M-3)
