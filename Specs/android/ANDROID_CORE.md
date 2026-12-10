---
title: "ANDROID_CORE — quick-ref Android-приложения"
level: L1
type: architecture
stack: android
parent: ../README.md
related: [../shared/PROTOCOL.md, ../shared/SECURITY_MODEL.md, ../web/WEB_UI.md]
sources:
  - ARCHITECTURE.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
  - docs/superpowers/plans/2026-10-31-clients.md
  - android/app/build.gradle
  - android/app/src/main/AndroidManifest.xml
  - android/gradle/wrapper/gradle-wrapper.properties
  - android/app/src/main/java/com/q/claudebridge/
  - android/app/src/test/java/com/q/claudebridge/
status: draft
updated: 2026-12-10
last-reviewed: 2026-12-09
---

# ANDROID_CORE — quick-ref Android-приложения

> **Когда читать:** перед любой правкой в `android/` (Java, Gradle, манифест, ресурсы) — сразу после
> `README.md`/`PROCESS.md`. Отсюда — спуск в модуль. Родитель: [`../README.md`](../README.md) · стек: `android`.

Пакет `com.q.claudebridge`, Java 17, `minSdk 26` / `targetSdk 34` / `compileSdk 34`. Зависимости —
OkHttp 4.12 (TLS/WSS) и Play Services code-scanner (QR); нативный UI собирается кодом (без layout-XML).
Терминал — общий web-UI из `bridge/web`, вложенный в APK и показанный в WebView через локальный шлюз.
Связь с мостом на ПК — только TLS с пиннингом отпечатка, полученного из QR при сопряжении.

## Классы и ответственность

| Класс | Ответственность | Android API | Модуль-спек | Эталон |
|---|---|---|---|---|
| `MainActivity` | Экраны (блокировка / сопряжение / основной), WebView, JS-мосты `AndroidApp`/`AndroidSTT`, настройки ПК, батареи и чувствительности прокрутки (`ScrollPrefs`); запись голоса — `WavWriter` | да | [WEBVIEW_GATEWAY](./modules/WEBVIEW_GATEWAY.md), [PAIRING_TLS_STORE](./modules/PAIRING_TLS_STORE.md) | `android/app/src/main/java/com/q/claudebridge/MainActivity.java:52` |
| `BridgeService` | Foreground-сервис `dataSync`: обнаружение, выбор пути LAN/туннель, WSS, реконнект, отзыв, уведомления, быстрые ответы | да | [SERVICE_NOTIFICATIONS](./modules/SERVICE_NOTIFICATIONS.md) | `android/app/src/main/java/com/q/claudebridge/BridgeService.java:44` |
| `LocalGateway` | Loopback-шлюз: статика из assets (`:38471`) и ws-прокси до моста (`:38472`) с подстановкой токена | да (assets/prefs) | [WEBVIEW_GATEWAY](./modules/WEBVIEW_GATEWAY.md) | `android/app/src/main/java/com/q/claudebridge/LocalGateway.java:27` |
| `BridgeStore` | Реестр сопряжённых ПК в `SharedPreferences`, активный ПК, зеркало в плоских ключах | да (prefs) | [PAIRING_TLS_STORE](./modules/PAIRING_TLS_STORE.md) | `android/app/src/main/java/com/q/claudebridge/BridgeStore.java:20` |
| `Tls` | Пиннинг SHA-256 отпечатка, fail-closed без отпечатка | нет | [PAIRING_TLS_STORE](./modules/PAIRING_TLS_STORE.md) | `android/app/src/main/java/com/q/claudebridge/Tls.java:41` |
| `Protocol` | Чистые функции протокола: `choices`, `reply`/`confirm`, M-4, QR, `credentials`, `isRevoked` | нет (JVM) | [SERVICE_NOTIFICATIONS](./modules/SERVICE_NOTIFICATIONS.md) | `android/app/src/main/java/com/q/claudebridge/Protocol.java:18` |
| `RequestNotifications` | Учёт событийных уведомлений (запрос / сессия / done) | нет (JVM) | [SERVICE_NOTIFICATIONS](./modules/SERVICE_NOTIFICATIONS.md) | `android/app/src/main/java/com/q/claudebridge/RequestNotifications.java:24` |
| `NotifIntents` | data-URI PendingIntent уведомлений (C-1) | нет (JVM) | [SERVICE_NOTIFICATIONS](./modules/SERVICE_NOTIFICATIONS.md) | `android/app/src/main/java/com/q/claudebridge/NotifIntents.java:13` |

## Сборка

| Аспект | Факт | Почему | Эталон |
|---|---|---|---|
| Wrapper | Официальный Gradle 8.7, `distributionSha256Sum` сверен с services.gradle.org | S-1 / P-8: прежний `gradle-wrapper.jar` был от 4.4.1 | `android/gradle/wrapper/gradle-wrapper.properties` (стр. 3) |
| Версия | `versionName "0.2.0"`, `versionCode 2` | D-25.2 — первая сборка форка | `android/app/build.gradle:14-15` |
| Release-подпись | Только из свойств Gradle `cbReleaseStoreFile`/`cbReleaseKeyAlias`/`cbReleaseStorePassword`/`cbReleaseKeyPassword` (передаёт `tools/release.ps1` через `ORG_GRADLE_PROJECT_*`); без них — `app-release-unsigned.apk` | P-8: ключ команды — у владельца, вне репо | `android/app/build.gradle:22-31` |
| Отладка | `debuggable false` в release явно | M-5 | `android/app/build.gradle:36` |
| Web-assets | `preBuild` → `syncWebAssets` (копия `bridge/web`) + `syncVendorAssets` (xterm из `bridge/node_modules`) в `src/main/assets/web`; копия коммитится | UI живёт в APK даже при выключенном ПК (ARCH §5) | `android/app/build.gradle:67-77` |
| Туннель | `libclaudetunnel.so` в `src/main/jniLibs/arm64-v8a/` (в `.gitignore`), `useLegacyPackaging = true` — `.so` распаковывается для `exec` | P-8, подплан 4 задача 9 (NDK 28.2) | `android/app/build.gradle:50-54` |
| Тесты | `testImplementation` junit 4.13.2 + `org.json` 20240303 (в APK не попадают) | D-15.8: `org.json` из `android.jar` в JVM-тестах — заглушки | `android/app/build.gradle:61-62` |

Команды и тулчейны (JDK 17, SDK — по полным путям / `JAVA_HOME`) — [`../PROCESS.md`](../PROCESS.md), [`../shared/REPO_MAP.md`](../shared/REPO_MAP.md).

## 2. Правила (критические)

> **Правило.** Новую логику, не требующую Android API (разбор сообщений, валидация, учёт, кодирование
> интентов), выносить в package-private класс без импорта `android.*` и покрывать JVM-тестом в
> `android/app/src/test/java/com/q/claudebridge/`.
> **Почему.** Агент не может прогнать приложение на телефоне (ARCH §12: 16 ручных сценариев не выполнены);
> JVM-тесты — единственный автоматический гейт Android-кода (ARCH §5.7, D-15.8).
> ✅ новое поле `notify` → функция в `Protocol` + кейс в `ProtocolTest` — ❌ разбор и ветвления прямо в
> `BridgeService.onMessage` без теста.
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/Protocol.java:180` ↔ `android/app/src/test/java/com/q/claudebridge/ProtocolTest.java:177`.

> **Правило.** При правке `android/` гейт — `cd android; .\gradlew.bat testDebugUnitTest` зелёный (нужен
> `JAVA_HOME` = JDK 17); о непроверенном на устройстве говорить явно.
> **Почему.** PROCESS §2 (task-completion гейты); сборка и JVM-тесты проверены (план подплана 3,
> «Сборка Android на этой машине»), устройство — нет.
> ✅ привести итог `BUILD SUCCESSFUL` и число тестов — ❌ «должно работать на телефоне».

> **Правило.** Web-интерфейс править только в `bridge/web/`; `android/app/src/main/assets/web/` — производная
> копия, обновляемая сборкой (и коммитом копии вместе с исходником).
> **Почему.** `syncWebAssets` перезаписывает каталог на каждом `preBuild`; правка копии теряется и
> расходится с ПК-браузером (один UI на оба клиента, ARCH §6).
> ✅ правка `bridge/web/app.js` → `assembleDebug` → коммит обеих копий — ❌ правка `assets/web/app.js`.
> **Эталон:** `android/app/build.gradle:67-70`.

> **Правило.** Доверие к мосту — только по отпечатку из QR; никакого TOFU, отпечаток не берётся из сети.
> **Почему.** P-7, H-2, L-17. Детали — [PAIRING_TLS_STORE](./modules/PAIRING_TLS_STORE.md).
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/Tls.java:47`.

> **Правило.** Токен устройства не попадает ни в JS страницы, ни в URL: WebView ходит через ws-прокси
> шлюза (токен вставляет нативная часть), сервис и загрузка аудио шлют его заголовком `Cookie: bridgeToken=…`.
> **Почему.** XSS в UI не должен утащить bearer полного доступа; query-строка оседает в логах (F5, F16).
> ✅ `.header("Cookie", "bridgeToken=" + token)` — ❌ `wss://host/ws?token=…`, ❌ токен в `@JavascriptInterface`.
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/BridgeService.java:524`, `android/app/src/main/java/com/q/claudebridge/MainActivity.java:1149`, `android/app/src/main/java/com/q/claudebridge/LocalGateway.java:244`.

> **Правило.** Ответ на запрос агента и подтверждение операции владельца — только семантические `reply`/`confirm`
> (D-4, D-13); значения кнопки — только из data-URI (C-1); кнопки — с `setAuthenticationRequired(true)` на API ≥ 31 (M-4).
> **Почему.** Защита от устаревших ответов и от ответа с заблокированного телефона; детали —
> [SERVICE_NOTIFICATIONS](./modules/SERVICE_NOTIFICATIONS.md).
> **Эталон:** `android/app/src/main/java/com/q/claudebridge/BridgeService.java:951`.

> **Правило.** Изменение WS/HTTP-контракта делается одновременно в мосту, web-клиенте и Android
> (`Protocol` + `BridgeService`) и отражается в [`../shared/PROTOCOL.md`](../shared/PROTOCOL.md).
> **Почему.** PROCESS §3 DoD; совместимости со старыми версиями нет (D-9, OT-3 вне скоупа).

> **Правило.** Не коммитить `*.jks`/`*.keystore`, `android/local.properties`, `jniLibs/` (бинарь туннеля),
> `android/app/release/`; ключ подписи не передавать агенту.
> **Почему.** PROCESS (secrets), P-8. **Эталон:** `.gitignore` (секция `# --- Android ---`).

## Манифест и сетевой конфиг

| Элемент | Значение / смысл | Эталон |
|---|---|---|
| `INTERNAL_PERM` | `signature`-право на broadcast сервис→активность (защита от подделки на API < 33) | `android/app/src/main/AndroidManifest.xml:18-21` |
| Бэкап | `allowBackup=false`, `fullBackupContent=false`, `data_extraction_rules` исключают всё | `android/app/src/main/AndroidManifest.xml:27-29`, `android/app/src/main/res/xml/data_extraction_rules.xml:4` |
| Cleartext | Только `127.0.0.1`/`localhost` (шлюз), `base-config` — запрет | `android/app/src/main/res/xml/network_security_config.xml:7-11` |
| `MainActivity` | `exported=true`, `singleTask` (интенты из уведомлений; extras проверяются, F15) | `android/app/src/main/AndroidManifest.xml:32-35` |
| `BridgeService` | `exported=false`, `foregroundServiceType=dataSync` | `android/app/src/main/AndroidManifest.xml:44-47` |

## 3. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `Tls.buildClient(fp)` / `Tls.socketFactory(fp)` | `android/app/src/main/java/com/q/claudebridge/Tls.java:77`, `:67` | Любое соединение с мостом (OkHttp / сырой TLS-сокет) |
| `Protocol.*` (`validSessionId`, `validRequestId`, `replyJson`, `confirmJson`, `parsePairingQr`, `isRevoked`) | `android/app/src/main/java/com/q/claudebridge/Protocol.java:34` | Любой разбор/сборка сообщений моста и QR |
| `NotifIntents` | `android/app/src/main/java/com/q/claudebridge/NotifIntents.java:42` | Любой новый PendingIntent уведомления |
| `RequestNotifications` | `android/app/src/main/java/com/q/claudebridge/RequestNotifications.java:59` | Выдача id и снятие событийных уведомлений |
| `BridgeStore` | `android/app/src/main/java/com/q/claudebridge/BridgeStore.java:100` | Любая запись о ПК (не писать `bridges`/плоские ключи вручную) |

## 4. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| Чистая функция + JVM-тест | `android/app/src/main/java/com/q/claudebridge/NotifIntents.java:48` ↔ `android/app/src/test/java/com/q/claudebridge/NotifIntentsTest.java:38` |
| Тест пиннинга на фикстуре сертификата | `android/app/src/test/java/com/q/claudebridge/TlsTest.java:59` |
| Тест заголовка апгрейда шлюза | `android/app/src/test/java/com/q/claudebridge/LocalGatewayTest.java:53` |

## 5. Текущее состояние / долг

- **На реальном устройстве не проверено ничего** (ARCH §12): 16 ручных сценариев подплана 3 (задача 11 —
  уведомления с кнопками, разблокировка, подтверждения, QR, прокрутка, Origin шлюза) пройдены только
  JVM-/node-тестами и отладочной сборкой; телефона на машине нет.
- **Android-туннель не запускался:** `.so` собрана (NDK `28.2.13676358`, ELF AArch64) и входит в debug-APK,
  но `id`/`connect` на телефоне не выполнялись; APK без `.so` работает только в LAN.
- **Release ключом команды не собран** (подплан 4, задача 10 — у владельца ключа); подпись проверена
  временным ключом, в README — заглушка `{{APK_CERT_SHA256}}`.
- **L-6 не исправляется** (P-10, «не сейчас»): токен лежит в приватных `SharedPreferences` без Keystore.

## 6. Open Questions

- Унаследованные ветки совместимости — `BridgeStore.migrate()` (старая схема одного ПК) и «мост без `fp`
  считаем активным» (`android/app/src/main/java/com/q/claudebridge/BridgeService.java:283-284`) — при D-9
  («без обратной совместимости») удалять или оставить? Не обсуждалось.
- Два разных валидатора id сессии: `Protocol.validSessionId` (`s\d{1,9}-[0-9a-f]{6}`) и
  `MainActivity.validSession` (`[A-Za-z0-9_-]{1,64}`) — унифицировать? Не обсуждалось.

## 7. Навигация
> ⬆ Родитель: [`../README.md`](../README.md)
> ⬇ Дети: [`./modules/SERVICE_NOTIFICATIONS.md`](./modules/SERVICE_NOTIFICATIONS.md), [`./modules/WEBVIEW_GATEWAY.md`](./modules/WEBVIEW_GATEWAY.md), [`./modules/PAIRING_TLS_STORE.md`](./modules/PAIRING_TLS_STORE.md)
> ↔ Related: [`../shared/PROTOCOL.md`](../shared/PROTOCOL.md), [`../shared/SECURITY_MODEL.md`](../shared/SECURITY_MODEL.md), [`../web/WEB_UI.md`](../web/WEB_UI.md), [`../PROCESS.md`](../PROCESS.md), [`../shared/REPO_MAP.md`](../shared/REPO_MAP.md)
> 📎 Pointers: `ARCHITECTURE.md §5` (Android), `§9.3` (сборка), `§12` (ограничения); `docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md` (D-4, D-9, D-13, D-15, D-25, P-7, P-8, P-10); `docs/superpowers/plans/2026-10-31-clients.md` (поправки, задача 11)
