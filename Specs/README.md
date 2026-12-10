---
title: "Specs — единый источник истины по работе в agent-bridge-windows"
level: L0
type: index
stack: shared
related: [./PROCESS.md, ./shared/SECURITY_MODEL.md, ./shared/PROTOCOL.md, ./shared/REPO_MAP.md, ./bridge/BRIDGE_CORE.md, ./android/ANDROID_CORE.md, ./tunnel/TUNNEL.md, ./_meta/spec-authoring-guide.md, ./_meta/sources-and-references.md]
sources:
  - mem:core
  - AGENTS.md
  - ARCHITECTURE.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
status: draft
updated: 2026-12-10
last-reviewed: 2026-10-31
---

# Specs — читай это первым

> **Когда читать:** В САМОМ НАЧАЛЕ любой работы над проектом, до чтения кода. Это L0-вход в систему
> спеков — единый источник истины для инструкций по работе в agent-bridge-windows.

## Что это за проект

**agent-bridge-windows** — внутренний форк `claude-bridge` (origin `github.com/Aleksei-Dobrynin/agent-bridge-windows`)
для автора и его команды. Позволяет с
Android-телефона видеть и вести сессии ИИ-агентов, запущенных на **Windows-ПК**: терминал, быстрые ответы
на запросы разрешений, голосовой ввод, уведомления. Каждый сотрудник ставит его на свой **личный ПК**
(модель угроз D-8: один пользователь — один ПК). Только Windows, без Linux-режима и обратной
совместимости, UI/поведение исходника — с минимумом изменений (D-9).

**Стек.**
- **Мост** `bridge/` — Node.js ≥ 20 (CommonJS), `ws`, `node-pty` (ConPTY), `bonjour-service`; HTTPS/WSS
  с самоподписанным сертификатом (PowerShell, без openssl); тесты — `node:test`.
- **Агенты** — Claude Code (хуки `PermissionRequest` и др.), opencode (фоновый сервис, SSE + REST),
  generic TUI (только зеркало).
- **Android** `android/` — Java, minSdk/targetSdk из `android/app/build.gradle`, WebView + foreground-сервис,
  Gradle 8.7 wrapper, JVM-тесты (junit + org.json).
- **Web-UI** `bridge/web/` — xterm.js, общий для ПК-браузера и WebView телефона.
- **Туннель** `tunnel/` — Rust, iroh p2p; бинарь для Windows и `.so` для Android (NDK 28.2).
- **Установка** — `install.ps1`/`uninstall.ps1` (PowerShell 5.1), релиз — `tools/release.ps1`.

## Как пользоваться системой (спуск по уровням)

1. **L0** — этот README + [`_meta/`](_meta/spec-authoring-guide.md) (контракт формата, реестр источников).
2. **L1** — процесс и сквозные контракты: [`PROCESS.md`](PROCESS.md), [`shared/`](shared/SECURITY_MODEL.md),
   ядра стеков [`bridge/BRIDGE_CORE.md`](bridge/BRIDGE_CORE.md), [`android/ANDROID_CORE.md`](android/ANDROID_CORE.md).
3. **L2** — паттерны и срезы: `bridge/patterns/*`, [`web/WEB_UI.md`](web/WEB_UI.md), [`tunnel/TUNNEL.md`](tunnel/TUNNEL.md).
4. **L3** — модули: `bridge/modules/*`, `android/modules/*`.

**Рабочий цикл:** README → `PROCESS` → `SECURITY_MODEL` (если участок касается сети/токенов/подтверждений) →
`<STACK>_CORE` → pattern → module. Формат замораживает [`_meta/spec-authoring-guide.md`](_meta/spec-authoring-guide.md).

> **Правило принуждения.** Ни одной строки кода без соответствия цепочке спеков. Если норма отсутствует
> или противоречит задаче — остановиться и спросить оператора.

## 🔑 Золотые правила (must-know)

1. **Спеки — первыми.** Читать `Specs/` до кода; спуск L0→L3. → [`_meta/spec-authoring-guide.md`](_meta/spec-authoring-guide.md)
2. **Арх-решения — только с явного «да» оператора.** Опции + trade-offs + рекомендация, ждать выбор; принятое — строкой D-N в inventory. → [`PROCESS.md`](PROCESS.md)
3. **Модель угроз D-8 и инварианты безопасности не ослаблять** (токены только хэшем, Origin-allowlist, пиннинг без TOFU, подтверждение на телефоне, LAN-only bind). → [`shared/SECURITY_MODEL.md`](shared/SECURITY_MODEL.md)
4. **Реальную систему оператора не трогать.** `settings.json` Claude, PATH, Планировщик, автозагрузка, брандмауэр, `%LOCALAPPDATA%\ClaudeBridge`, его сервис opencode — только `-DryRun`/временные каталоги. → [`PROCESS.md`](PROCESS.md)
5. **Пути — только через `bridge/lib/paths.js`**, Windows-семантика (регистронезависимо, `realpathSync.native`, отказ UNC). → [`bridge/patterns/WINDOWS_PLATFORM.md`](bridge/patterns/WINDOWS_PLATFORM.md)
6. **Протокол WS — семантический** (`notify`/`reply`/`replyResult`, `requestId`), клиенты не шлют сырые клавиши за ответ на запрос. → [`shared/PROTOCOL.md`](shared/PROTOCOL.md)
7. **Гейты:** `cd bridge; npm test` → `fail 0`; при правке `android/` — `gradlew testDebugUnitTest`. → [`PROCESS.md`](PROCESS.md)
8. **Гигиена коммитов:** `git add <пути>`, не `-A`; push только по явной просьбе; секреты не коммитить. → [`PROCESS.md`](PROCESS.md)

## Навигация ко всем L1

| Файл | О чём |
|---|---|
| [`PROCESS.md`](PROCESS.md) | Команды test/build/release, гейты, коммит-гигиена, запреты на реальную систему, arch-approval, secrets |
| [`shared/SECURITY_MODEL.md`](shared/SECURITY_MODEL.md) | Модель угроз D-8, зоны (сеть / внутри ПК / браузер), инварианты безопасности |
| [`shared/PROTOCOL.md`](shared/PROTOCOL.md) | HTTP/WS-контракт моста ↔ клиенты (телефон, браузер, CLI, хук) |
| [`shared/REPO_MAP.md`](shared/REPO_MAP.md) | Карта репо, каталог данных, тулчейны машины, артефакты сборки |
| [`bridge/BRIDGE_CORE.md`](bridge/BRIDGE_CORE.md) | Мост: устройство `server.js`, keeper'ы, адаптеры, критические правила |
| [`android/ANDROID_CORE.md`](android/ANDROID_CORE.md) | Android-приложение: сервис, WebView, сопряжение, уведомления |

## Навигация
> ⬇ Дети: [`_meta/spec-authoring-guide.md`](_meta/spec-authoring-guide.md), [`_meta/sources-and-references.md`](_meta/sources-and-references.md), [`PROCESS.md`](PROCESS.md), [`shared/SECURITY_MODEL.md`](shared/SECURITY_MODEL.md), [`shared/PROTOCOL.md`](shared/PROTOCOL.md), [`shared/REPO_MAP.md`](shared/REPO_MAP.md), [`bridge/BRIDGE_CORE.md`](bridge/BRIDGE_CORE.md), [`android/ANDROID_CORE.md`](android/ANDROID_CORE.md), [`tunnel/TUNNEL.md`](tunnel/TUNNEL.md)
> 📎 Pointers: `mem:core` (Serena entry-point), `AGENTS.md` (правила агентов), `ARCHITECTURE.md`, inventory
