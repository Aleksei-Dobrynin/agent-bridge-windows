---
title: "REPO_MAP — карта репозитория, каталог данных, артефакты сборки, тулчейны"
level: L1
type: architecture
stack: shared
parent: ../README.md
related: [../PROCESS.md, ./SECURITY_MODEL.md, ./PROTOCOL.md]
sources:
  - ARCHITECTURE.md
  - .gitignore
  - bridge/lib/datadir.js
  - install.ps1
  - tools/release.ps1
  - android/app/build.gradle
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
  - mem:ops/machine-toolchains
status: draft
updated: 2026-12-10
last-reviewed: 2026-12-09
---

# REPO_MAP — что где лежит

> **Когда читать:** когда нужно найти файл/каталог, понять, где мост хранит состояние, что не попадает
> в git, где лежат артефакты сборки и тулчейны этой машины. Родитель: [`../README.md`](../README.md) · стек: `shared`.

Состояние моста живёт **вне** репозитория — в профиле пользователя; тулчейны ставятся в профиль без прав
администратора. Путь рабочей копии, версии тулчейнов, PATH и состояние установки на конкретной машине —
`mem:ops/machine-toolchains`.

## 1. Правила

> **Правило (каталог данных).** Любой путь к состоянию моста — только через `ensureDataDirs()`
> (`%LOCALAPPDATA%\ClaudeBridge`, переопределение — `CLAUDE_BRIDGE_HOME`); тесты и пробы — только во
> временном каталоге через `CLAUDE_BRIDGE_HOME`, никогда в реальном каталоге оператора.
> **Почему.** P-1/D-9: секреты в профиле (ACL, D-8), не в рабочей копии (M-1); реальная установка
> оператора — под запретом (см. [`../PROCESS.md`](../PROCESS.md)). Мост не передаёт `CLAUDE_BRIDGE_HOME` агентам (M-11).
> ✅ `const DATA = ensureDataDirs()` / `fs.mkdtempSync` + `CLAUDE_BRIDGE_HOME` — ❌ `path.join(__dirname, 'pairings.json')`.
> **Эталон:** `bridge/lib/datadir.js:8`, `bridge/server.js:544`.

> **Правило (тулчейны — по полным путям).** Rust, JDK 17, Android SDK/NDK вызывать по полным путям или через
> User-env `JAVA_HOME`/`ANDROID_HOME`, не полагаясь на PATH; PATH и переменные окружения системы не менять.
> **Почему.** Ставятся в профиль без прав администратора и в PATH могут отсутствовать; PATH оператора — под запретом (PROCESS).
> ✅ `& "$env:USERPROFILE\.cargo\bin\cargo.exe" build` — ❌ «cargo не найден» → правка PATH.
> **Эталон:** `tools/release.ps1:29`, `tools/release.ps1:21`.

> **Правило (артефакты сборки не в git).** `bridge/bin/claude-tunnel.exe`, `jniLibs/**/libclaudetunnel.so`,
> `dist/`, `tunnel/target/`, `*.apk` — только собираются (`tools/release.ps1`), не коммитятся.
> **Почему.** P-8: бинари собираются из исходников, распространяются через GitHub Releases с SHA-256 (D-25.1).
> ✅ `.\tools\release.ps1 -SkipApk` — ❌ `git add -f bridge/bin/claude-tunnel.exe`.
> **Эталон:** `tools/release.ps1:62`, `tools/release.ps1:86`.

> **Правило (web-ассеты APK).** UI телефона правится в `bridge/web/`; `android/app/src/main/assets/web/`
> — копия, которую `preBuild` перезаписывает (`syncWebAssets`, `syncVendorAssets` — xterm из `bridge/node_modules`).
> **Почему.** Единый web-UI для ПК и WebView (ARCHITECTURE §6); правка копии потеряется при сборке.
> ✅ правка `bridge/web/app.js` + `gradlew assembleDebug` — ❌ правка только `assets/web/app.js`.
> **Эталон:** `android/app/build.gradle:67`.

### 1.1 Карта каталогов (в git)

| Путь | Что |
|---|---|
| `bridge/server.js` | Ядро моста: HTTPS/WSS, авторизация, сопряжение, сессии, подтверждения, туннель, маяк |
| `bridge/keeper.js` | Хранитель сессии (ConPTY, pipe + HMAC) |
| `bridge/attach.js`, `bridge/claude-mobile.cmd` | CLI `claude-mobile` (владелец) и его шим для запуска из репо |
| `bridge/start-bridge.js` | Запуск `server.js` отсоединённым (автозапуск) |
| `bridge/config.example.json` | Шаблон `config.json` каталога данных |
| `bridge/lib/` | `datadir`, `paths`, `tokens`, `cert`, `origin`, `validate`, `keeper-channel`, `session-events`, `confirmations`, `lan`, `mdns`, `log`, `display-text`, `win32-input`, `which`, `agent-exe`, `open-url`, `stt-client` |
| `bridge/agents/` | Адаптеры `claude`, `opencode` (+ `opencode-client`), `generic`, реестр `index.js`, `scroll-step.js` |
| `bridge/hooks/bridge-hook.js` | Хук Claude Code → `POST /hook` |
| `bridge/tools/` | `install-lib.ps1`, `firewall.ps1`, `install-hooks.js`, `hook-settings.js`, `test-install-lib.ps1`, пробы `probe-claude-permission.js`, `ws-watch.js` |
| `bridge/web/` | Web-UI: `index.html`, `app.js`, `lib.js`, `style.css`, `manifest.webmanifest` |
| `bridge/test/` | Тесты `node:test` (`*.test.js`), `fixtures/`, `helpers/` |
| `android/app/src/main/java/com/q/claudebridge/` | `MainActivity`, `BridgeService`, `LocalGateway`, `BridgeStore`, `Tls`, `Protocol`, `RequestNotifications`, `NotifIntents` |
| `android/app/src/main/assets/web/` | Копия `bridge/web` + `vendor/` (синхронизируется `preBuild`) |
| `android/app/src/test/` | JVM-тесты (`ProtocolTest`, `TlsTest`, `LocalGatewayTest`, …) |
| `android/gradle/`, `android/gradlew.bat` | Gradle 8.7 wrapper с `distributionSha256Sum` (S-1) |
| `tunnel/` | Rust-сайдкар `claude-tunnel` (`src/main.rs`, `Cargo.toml`, `Cargo.lock`) |
| `tools/release.ps1` | Релиз в `dist/` |
| `install.ps1`, `uninstall.ps1` | Установщик/деинсталлятор (PowerShell 5.1, `-DryRun`) |
| `docs/specs/…-inventory.md` | Реестр решений D-N/P-N |
| `docs/superpowers/plans/` | Подпланы 1–4 (ядро, адаптеры, клиенты, распространение) |
| `ARCHITECTURE.md`, `README.md`, `README.en.md`, `AUTHORS.md`, `LICENSE`, `assets/` | Документация, иллюстрации README |
| `Specs/` | Система спеков агентов L0–L3 (в git); формат — `Specs/_meta/spec-authoring-guide.md`, проверка — `ks lint` |

### 1.2 Локальное (в `.gitignore`)

| Путь | Что |
|---|---|
| `AGENTS.md`, `CLAUDE.md` | Правила агентов (локальные, не коммитятся) |
| `.claude/`, `.serena/`, `.opencode/`, `.claude-ide/` | Настройки агентов/инструментов |
| `SECURITY_AUDIT_*.md`, `CLAUDE-SECURITY-*/` | Отчёты аудита |
| `android/local.properties` | `sdk.dir` Android SDK этой машины |
| `bridge/config.json`, `bridge/certs/`, `bridge/pairings.json`, `bridge/sessions/` | Страховка от старой раскладки (мост их не читает, D-9) |
| `*.token`, `owner.token`, `*.pfx`, `*.key`, `*.jks`, `*.keystore`, `bridge.pass`, `.env` | Секреты — никогда не коммитить |
| `bridge/bin/`, `android/app/src/main/jniLibs/`, `dist/`, `tunnel/target/`, `*.apk`, `*.aab`, `node_modules/` | Артефакты сборки и зависимости |

### 1.3 Каталог данных `%LOCALAPPDATA%\ClaudeBridge` (переопределение — `CLAUDE_BRIDGE_HOME`)

| Файл | Назначение | Эталон |
|---|---|---|
| `config.json` | Конфиг моста (`port`, `host`, `agents`, `projects`, `env`, STT…); создаётся из `config.example.json` | `bridge/server.js:37` |
| `pairings.json` | Устройства: `tokenHash`, `id`, `name`, `addedAt`, `nodeId`; флаг `phoneRequired` | `bridge/server.js:201` |
| `internet.json` | Флаг интернет-доступа | `bridge/server.js:673` |
| `owner.token` | Токен владельца (64 hex) | `bridge/lib/tokens.js:22` |
| `certs\bridge.pfx`, `bridge.pass`, `bridge.cer` | Ключ+сертификат TLS, пароль PFX, сертификат DER (отпечаток) | `bridge/lib/cert.js:31` |
| `certs\iroh.key`, `certs\tunnel-allow.txt` | p2p-ключ ПК; allowlist NodeId устройств | `bridge/server.js:679` |
| `sessions\<id>.json` | Meta живой сессии: pipe, секрет keeper'а, токен хука, `agentState`, `keeperPid` | `bridge/server.js:554` |
| `logs\bridge.log` (+ `.1`), `logs\keeper-<id>.log` | Лог моста (ротация 5 МБ), причина падения keeper'а | `bridge/lib/log.js:10` |
| `bin\claude-mobile.cmd` | Шим `claude-mobile` (ставит `install.ps1`, каталог — в PATH пользователя) | `install.ps1:49` |

Вне каталога: хук моста в `%USERPROFILE%\.claude\settings.json` (+ `settings.json.bak-*`),
задача Планировщика `ClaudeBridge` / `shell:startup\ClaudeBridge.lnk`, правила брандмауэра
`ClaudeBridge-TCP`/`-UDP`. Порты: 8790 HTTPS/WSS, 8791 UDP-маяк, 8792 loopback-вход туннеля; 38471/38472 — шлюз телефона.

### 1.4 Артефакты сборки

| Артефакт | Кем собирается | Куда |
|---|---|---|
| `claude-tunnel.exe` (x86_64-pc-windows-msvc) | `tools/release.ps1` (`cargo build --release --locked`) | `tunnel/target/release/` → `bridge/bin/` и `dist/` |
| `libclaudetunnel.so` (aarch64-linux-android) | `tools/release.ps1`, NDK `clang.exe --target=aarch64-linux-android26` | `android/app/src/main/jniLibs/arm64-v8a/` и `dist/` |
| Debug-APK | `cd android; .\gradlew.bat assembleDebug` | `android/app/build/outputs/apk/` |
| Release-APK, `SHA256SUMS.txt`, `RELEASE_NOTES.md` | `tools/release.ps1 -KeystorePath <jks>` (ключ — у оператора) | `dist/` (пересоздаётся) |

### 1.5 Тулчейны (требования; что стоит на конкретной машине — `mem:ops/machine-toolchains`)

| Тулчейн | Требование | Где искать по умолчанию |
|---|---|---|
| Node.js | ≥ 20 | `node` из PATH |
| Rust (rustup, stable) | targets `x86_64-pc-windows-msvc` и `aarch64-linux-android` (`tools/release.ps1:55-57`, `tools/release.ps1:76-83`) | `%USERPROFILE%\.cargo\bin\cargo.exe`, иначе `cargo` из PATH (`tools/release.ps1:29-32`) |
| JDK 17 | `JAVA_HOME` = JDK 17 для Gradle и `release.ps1` | `%LOCALAPPDATA%\Programs\Temurin\jdk-17` (`tools/release.ps1:22`) |
| Android SDK | compileSdk/targetSdk 34, minSdk 26 (`android/app/build.gradle:7-12`) | `ANDROID_HOME`, иначе `%LOCALAPPDATA%\Android\Sdk` (`tools/release.ps1:21`); также `android/local.properties` `sdk.dir` |
| Android NDK | `28.2.13676358` — параметр `-NdkVersion` (`tools/release.ps1:20`), `<SDK>\ndk\<версия>` (`tools/release.ps1:71`) | в каталоге SDK |
| Gradle 8.7 | только wrapper `android/gradlew.bat` (версия — `android/gradle/wrapper/gradle-wrapper.properties`) | — |

## 2. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `dataDir` / `ensureDataDirs` | `bridge/lib/datadir.js:14` | Любой путь к состоянию моста |
| `tools/release.ps1` | `tools/release.ps1:20` | Сборка туннеля (ПК/Android), APK, `dist/` — не руками |
| Gradle-таски `syncWebAssets`/`syncVendorAssets` | `android/app/build.gradle:77` | Ассеты WebView (автоматически в `preBuild`) |

## 3. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| Выбор каталога данных + `CLAUDE_BRIDGE_HOME` | `bridge/lib/datadir.js:9` |
| Поиск cargo/SDK/JDK по умолчанию | `tools/release.ps1:29` |
| Путь к NDK-компилятору | `tools/release.ps1:71` |
| Каталоги, создаваемые установщиком (`bin` в т.ч.) | `install.ps1:121` |

## 4. Текущее состояние / долг

- Копия `android/app/src/main/assets/web/` (включая `vendor/`) **отслеживается в git**, хотя перезаписывается
  `preBuild` — возможен дрейф копии относительно `bridge/web`.
- В `bridge/` лежит локальный `config.json` старой раскладки (gitignored) — мост его не читает (D-9).
- `libclaudetunnel.so` на реальном телефоне не запускалась (`ARCHITECTURE.md:1005-1008`).

## 5. Open Questions

- Держать ли `android/app/src/main/assets/web/` в git, если она генерируется `preBuild`, — не обсуждалось.

## Навигация
> ⬆ Родитель: [`../README.md`](../README.md)
> ↔ Related: [`../PROCESS.md`](../PROCESS.md), [`./SECURITY_MODEL.md`](./SECURITY_MODEL.md), [`./PROTOCOL.md`](./PROTOCOL.md)
> 📎 Pointers: `ARCHITECTURE.md §3.1, §9, §10`, `.gitignore`, `docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md` (P-1, P-4, P-8, D-25), `mem:ops/machine-toolchains`
