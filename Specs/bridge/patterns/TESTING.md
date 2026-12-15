---
title: "Тесты моста: node:test, изоляция, фейки, PowerShell, Android JVM"
level: L2
type: pattern
stack: bridge
parent: ../BRIDGE_CORE.md
related: [../../PROCESS.md, ./WINDOWS_PLATFORM.md]
sources:
  - bridge/package.json
  - bridge/test/helpers/bridge.js
  - bridge/test/helpers/fake-opencode.js
  - bridge/test/fixtures/fake-agent.js
  - bridge/test/no-invisible-chars.test.js
  - bridge/test/install-lib.test.js
  - bridge/test/installer.test.js
  - bridge/test/opencode.live.test.js
  - bridge/tools/test-install-lib.ps1
  - android/app/build.gradle
  - docs/superpowers/plans/2026-10-31-windows-bridge-core.md
  - docs/superpowers/plans/2026-10-31-agent-adapters.md
status: draft
updated: 2026-12-15
last-reviewed: 2026-12-15
---

# Тесты моста

> **Когда читать:** пишешь или меняешь тест в `bridge/test/`, правишь PowerShell-скрипты установщика
> или собираешься прогнать гейты перед «готово». Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md) ·
> стек: `bridge`. Команды и гейты — [`../../PROCESS.md`](../../PROCESS.md).

Тесты — `node:test` + `node:assert` без внешних тестовых зависимостей; интеграционные тесты поднимают
настоящий мост, keeper'ы и ConPTY во временных каталогах. Тесты работают только на Windows (`netsh`,
`powershell.exe`, CIM, `taskkill`, node-pty).

## 2. Правила

> **Правило (реальная система).** Тест не трогает систему оператора: только временный каталог
> данных (`CLAUDE_BRIDGE_HOME`), свой порт (`CLAUDE_BRIDGE_LISTEN_PORT`), `CLAUDE_BRIDGE_TEST=1`;
> установщик — только с `-DataRoot`/`-SettingsPath`/`-SkipTask`/`-SkipPath` во временном каталоге;
> настройки Claude — только `--settings <tmp>`; убивать — только свои процессы по PID.
> **Почему.** PROCESS: мост стоит на рабочем ПК оператора, который им пользуется; `CLAUDE_BRIDGE_TEST`
> отключает туннель, чей `taskkill /IM` погасил бы туннель настоящего моста (`bridge/server.js:716`).
> ✅ `H.startTestBridge({ config, devices })` → `b.stop()` — ❌ `node server.js` на реальном каталоге,
> `install.ps1` без `-DryRun`/временных путей, `taskkill /IM node.exe`.
> **Эталон:** `bridge/test/helpers/bridge.js:52`, `bridge/test/installer.test.js:32`.

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---|---|---|---|
| 1 | Прогон — `cd bridge; npm test` = `node --test --test-concurrency=1 "test/*.test.js"`; запуск последовательный, скрипт не менять без обсуждения | поправка 1 подплана 1: Node 24 трактует каталог `test/` как модуль — нужен glob | ❌ `node --test test/` — ✅ `npm test`, один файл — `node --test test/<name>.test.js` | `bridge/package.json:9` |
| 2 | Файл теста — `bridge/test/<модуль>.test.js`; помощники — `test/helpers/` (не `*.test.js`), фейковые процессы — `test/fixtures/` | glob подхватывает только `*.test.js`; помощники сами не запускаются | ❌ общий код в `*.test.js` — ✅ `require('./helpers/bridge')` | `bridge/test/helpers/bridge.js:2` |
| 3 | Временный каталог — `fs.mkdtempSync(path.join(os.tmpdir(), 'cb-<тема>-'))`, удаление в `t.after` | изоляция и уборка даже при падении теста | ❌ фиксированный путь в `%TEMP%` — ✅ эталон | `bridge/test/keeper.test.js:25` |
| 4 | Интеграционный мост — только `startTestBridge`: конфиг с `host:'127.0.0.1'`, `projects:[cwd]`, сопряжённые устройства — хэшами (D-15.7); `stop()` гасит мосты, keeper'ы этого каталога и удаляет его | единый стенд (поправка 3 подплана 2) | ❌ свой `spawn(server.js)` — ✅ эталон | `bridge/test/helpers/bridge.js:202` |
| 5 | Порт — `pickPort(base)`: тройка port..port+2 вне диапазонов, зарезервированных Windows (`netsh … excludedportrange`) | Hyper-V/WSL резервируют порты — `bind` даёт `EACCES` | ❌ фиксированный 8790 — ✅ `pickPort(22000)` | `bridge/test/helpers/bridge.js:39` |
| 6 | Агент в тестах — фейк: `fixtures/fake-agent.js` через `command: process.execPath` + `args`/`prefixArgs`; opencode — `helpers/fake-opencode.js` (повторяет факты живой пробы v2.1.4) | без реальных `claude.exe`/`opencode.exe` и токенов модели | ❌ реальный Claude в `npm test` — ✅ `agents: { claude: { command: process.execPath, prefixArgs: [FAKE_AGENT] } }` | `bridge/test/server-agents.test.js:17` |
| 7 | Live-тест opencode — только при `CB_LIVE_OPENCODE=1`, иначе `skip`; сервис не останавливает и не перезапускает, созданную сессию удаляет | общий фоновый сервис оператора (D-12) | ❌ безусловный live-тест — ✅ `{ skip: !LIVE && '…' }` | `bridge/test/opencode.live.test.js:20` |
| 8 | Проверки «на этой машине» (реальный `claude.exe`, 8.3-имена) — `skip`, если среды нет | тест не должен падать на ПК без агента/без 8.3 | — | `bridge/test/agent-exe.test.js:71` |
| 9 | Ожидание — опросом (`waitFor`, `c.wait(pred, timeout, since)`), а не фиксированным `sleep` | поправка 8 подплана 1; асинхронные keeper'ы и PTY | ❌ `await sleep(3000); assert(...)` — ✅ `assert.ok(await waitFor(...))` | `bridge/test/helpers/bridge.js:15` |
| 10 | Рестарт моста в тесте — `b.restart()` без `/T`: keeper'ы переживают его, как в жизни | проверка D-11/M-6 восстановления сессий | ❌ `killTree(bridge.pid)` — ✅ `restart(beforeStart)` | `bridge/test/helpers/bridge.js:230` |
| 11 | Процессы теста гасить по PID с `/T`; keeper'ы искать по каталогу данных в командной строке | PROCESS: только свои процессы | ❌ `taskkill /IM node.exe` — ✅ `keeperPids(home)` + `killTree` | `bridge/test/helpers/bridge.js:110` |
| 12 | Невидимые/bidi символы (U+200B–200F, U+202A–202E, U+2066–2069, U+FEFF) в исходниках — только экранами `\u…`; ведущий BOM допустим лишь в `.ps1` | m-2, Trojan Source; инструмент записи портил `\u` (PROCESS) | ❌ литеральный U+200B в тесте — ✅ `'\u200b'` | `bridge/test/no-invisible-chars.test.js:14` |
| 13 | `.cmd`-запуск проверять реальным spawn через node-pty (аргументы приходят буквально, лишнее не исполняется) | поправка 7 подплана 1: юнит-проверки строки не ловят поломку кавычек | — | `bridge/test/which.test.js:54` |
| 14 | Сначала тест (TDD), затем код; новый кейс — во временном каталоге | DoD [`../../PROCESS.md`](../../PROCESS.md) §3 | — | — |

### PowerShell-скрипты

| # | Правило | Почему | Эталон |
|---|---|---|---|
| 1 | Логику установщика выносить в чистые функции `bridge/tools/install-lib.ps1`; проверять их в `bridge/tools/test-install-lib.ps1` (`Check '<что>' <факт> <ожидание>`, exit 0/1, строка `passes: N, fails: 0`) | сценарий `install.ps1` нельзя прогнать на реальной системе | `bridge/tools/test-install-lib.ps1:9` |
| 2 | Запуск PowerShell-проверок — из `node:test` (`powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File …`), с таймаутом | единый гейт `npm test` | `bridge/test/install-lib.test.js:28` |
| 3 | Каждый `.ps1` — UTF-8 с BOM (тест проверяет корень, `bridge/tools`, `tools`) | PowerShell 5.1 читает файл без BOM как ANSI | `bridge/test/install-lib.test.js:22` |
| 4 | Сценарии `install.ps1`/`uninstall.ps1` — только на временных каталогах (`-DataRoot`, `-SettingsPath`, `-SkipTask`, `-SkipPath`, `-SkipNpm`, `-NoStart`, `-StartupDir`); вручную — `-DryRun` | D-26.4, PROCESS | `bridge/test/installer.test.js:40` |

### Android (JVM)

Чистая логика без Android API — JVM-тесты `android/app/src/test/java/com/q/claudebridge/*Test.java`
(junit 4.13.2, org.json — только `testImplementation`, D-15.8; `android/app/build.gradle:61`), прогон
`cd android; .\gradlew.bat testDebugUnitTest` с `JAVA_HOME` = JDK 17. Нормы —
[`../../android/ANDROID_CORE.md`](../../android/ANDROID_CORE.md).

## 3. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `startTestBridge`, `connectClient`, `createAndAttach`, `postHook` | `bridge/test/helpers/bridge.js:202` | любой интеграционный тест моста |
| `pickPort`, `tempHome`, `waitFor`, `cleanup`, `keeperPids`, `killTree` | `bridge/test/helpers/bridge.js:319` | порты, каталоги, уборка |
| `DEVICE`, `pairingRecord` (только хэш токена) | `bridge/test/helpers/bridge.js:142` | сопряжённое устройство в тесте |
| `FAKE_AGENT` (печатает ARGV, `HOOKTOKEN`, `OCPW`, эхо; `--w32-input` включает `?9001h`) | `bridge/test/fixtures/fake-agent.js:6` | агент в ConPTY |
| `runAttach` (CLI `claude-mobile` без консоли), `runAttachTty` (в ConPTY), `tcpProxy` (прокси «вместо туннеля») | `bridge/test/helpers/bridge.js:262`, `:281`, `:295` | тесты CLI владельца и удалённого клиента (`attach.test.js`, `attach-remote.test.js`) |
| `startFakeOpencode` | `bridge/test/helpers/fake-opencode.js:9` | адаптер/клиент opencode |
| поддельный DOM для `bridge/web/app.js` | `bridge/test/helpers/fakedom.js:1` | проводка web-UI (`web-app-wiring.test.js`) |

## 4. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| Keeper отдельно: временный meta, kill в `t.after` | `bridge/test/keeper.test.js:24` |
| Канал keeper'а: атаки до рукопожатия | `bridge/test/keeper-channel.hardening.test.js:46` |
| Переживание рестарта моста и подделанный meta | `bridge/test/server-sessions.test.js:48` |
| Запрос → `notify` → `reply` → клавиша в PTY | `bridge/test/server-requests.test.js:47` |
| Хук: пиннинг и молчаливый выход | `bridge/test/hook.test.js:32` |
| settings.json во временном файле, бэкапы | `bridge/test/install-hooks.test.js:99` |
| Отсоединение `claude-mobile` в настоящем ConPTY | `bridge/test/attach-detach.test.js:25` |

## 5. Текущее состояние / долг

- На финальном ревью: node — 335 тестов (334 pass, 1 skip — live opencode), JVM — 38 (inventory,
  строка «Финальное ревью ветки»). Последний записанный прогон (D-33, 2026-12-09): node — 392 (391 pass,
  1 skip), JVM — 43 (inventory, «Статус реализации»).
- 16 ручных сценариев на телефоне и реальная установка (подплан 4, задача 16) не выполнялись — тесты их
  не заменяют (ARCHITECTURE §12); о непроверенном говорить явно.
- Тест 8.3-имён пропускается, если 8.3 отключены на томе (`bridge/test/paths.test.js:110`).
- Интеграционные тесты медленные (таймауты до 120 с) и требуют Windows-окружения.

## 6. Open Questions

- Можно ли агенту включать `CB_LIVE_OPENCODE=1` без отдельной просьбы: тест работает с фоновым сервисом
  opencode оператора (создаёт и удаляет свою сессию, сервис не трогает). Норма не зафиксирована —
  спрашивать оператора.

## 7. Навигация

> ⬆ Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md)
> ↔ Related: [`../../PROCESS.md`](../../PROCESS.md), [`./WINDOWS_PLATFORM.md`](./WINDOWS_PLATFORM.md), [`../../android/ANDROID_CORE.md`](../../android/ANDROID_CORE.md)
> 📎 Pointers: `ARCHITECTURE.md §9.1` (изолированный запуск), `§12`, `docs/superpowers/plans/2026-10-31-windows-bridge-core.md` («Поправки» 1, 7, 8), `docs/superpowers/plans/2026-10-31-agent-adapters.md` (поправка 3)
