---
title: "Модуль установщика и релиза (install.ps1, uninstall.ps1, install-lib.ps1, release.ps1)"
level: L3
type: module
stack: bridge
parent: ../BRIDGE_CORE.md
related: [../../PROCESS.md, ./NETWORK_DISCOVERY.md, ./CLAUDE_HOOK.md, ../../tunnel/TUNNEL.md, ../../shared/REPO_MAP.md]
sources:
  - install.ps1
  - uninstall.ps1
  - bridge/tools/install-lib.ps1
  - bridge/tools/firewall.ps1
  - bridge/tools/install-hooks.js
  - bridge/start-bridge.js
  - tools/release.ps1
  - ARCHITECTURE.md
  - docs/superpowers/plans/2026-10-31-distribution.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
status: draft
updated: 2026-10-31
last-reviewed: 2026-12-15
---

# Модуль установщика и релиза

> **Когда читать:** когда трогаешь `install.ps1`, `uninstall.ps1`, `bridge/tools/*.ps1`, автозапуск, шим
> `claude-mobile`, регистрацию хука установщиком или `tools/release.ps1` (артефакты, подпись APK, `dist/`).
> Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md) · стек: `bridge`.

Установщик — тонкие сценарии PowerShell 5.1 в корне репо поверх чистых функций `bridge/tools/install-lib.ps1`;
слияние хука — `bridge/tools/install-hooks.js` (детали — [`./CLAUDE_HOOK.md`](./CLAUDE_HOOK.md)). Повторный
запуск `install.ps1` безопасен и служит обновлением после `git pull`. Релиз — `tools/release.ps1` → `dist/` (P-8).

> ⚠ **Реальную систему оператора не трогать** ([`../../PROCESS.md`](../../PROCESS.md)): агент запускает
> сценарии только с `-DryRun` или на временных каталогах с полным набором защитных ключей (правило 2).

## 2. Правила

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---------|--------|--------|--------|
| 1 | Установщик только **проверяет** окружение: Node.js ≥ 20 обязателен (иначе отказ), `claude`/`opencode` — предупреждение; Node/агентов не ставит | P-8; план «Не делаем» | ❌ `winget install` из сценария — ✅ `Test-CbNodeVersion` | `install.ps1:66-80` |
| 2 | Нестандартный `-DataRoot` без `-DryRun` принимается только с `-SkipPath`, `-SkipTask` (или `-StartupShortcut` + нестандартный `-StartupDir`), нестандартным `-SettingsPath`, `-SkipNpm` (в `uninstall.ps1` шага npm нет) и без `-Firewall`; мост тогда не запускается, чужие процессы не трогаются | D-26.4: проверочные запуски не должны задеть реальную систему | ❌ `install.ps1 -DataRoot $tmp` — ✅ набор `s.safe` из `installer.test.js` | `install.ps1:54-62`, `bridge/tools/install-lib.ps1:189-200`, `uninstall.ps1:47-55` |
| 3 | Перед `npm ci`: живые keeper'ы этого репо → отказ (в `-DryRun` — предупреждение); сбой WMI/CIM → отказ; «наш» мост (`server.js` этого репо, слушающий порт моста) останавливается | Keeper'ы держат файлы `node-pty`; ревью I-6 — мосты тестов на других портах не трогаются | ❌ `Stop-Process -Name node` / `taskkill /IM node.exe` — ✅ `Find-CbOurBridge` | `install.ps1:99-117`, `bridge/tools/install-lib.ps1:162-178` |
| 4 | Каталог данных: подкаталоги `sessions`, `logs`, `certs`, `bin`; `config.json` — копия `bridge\config.example.json`, существующий **не изменяется** | P-1 (данные в `%LOCALAPPDATA%\ClaudeBridge`); настройки пользователя не затираются | ❌ перезаписывать `config.json` — ✅ `Test-Path` → копия | `install.ps1:121-132` |
| 5 | Шим `claude-mobile.cmd` в `<данные>\bin` пишется в OEM-кодировке; каталог добавляется в PATH **пользователя** через реестр `HKCU\Environment` без раскрытия `%VAR%`, тип значения сохраняется (новое — `REG_EXPAND_SZ`), затем `WM_SETTINGCHANGE` | P-4; ревью M-12 (запись назад не должна терять `%VAR%`) | ❌ `[Environment]::SetEnvironmentVariable(... 'User')` с раскрытым PATH, `setx` — ✅ `Get-/Set-CbUserPath` | `install.ps1:135-149`, `bridge/tools/install-lib.ps1:271-296` |
| 6 | Хук Claude Code — только `node bridge\tools\install-hooks.js install --settings <путь>` (`--dry-run` в `-DryRun`): слияние с хуками пользователя, бэкап `settings.json.bak-<время>` (5 последних), запись через временный файл и `rename` с повтором; код ≠ 0 → отказ установки | P-6 | ❌ правка `settings.json` из PowerShell — ✅ `install-hooks.js` | `install.ps1:153-158`, `bridge/tools/install-hooks.js:100-150` |
| 7 | Автозапуск — задача Планировщика `ClaudeBridge`: `AtLogOn` текущего пользователя, `Interactive`, `Limited`, без ограничения времени, `IgnoreNew`, **приоритет 4**; действие `node "<bridge>\start-bridge.js"`. Не служба | P-4 (session 0 ломает ConPTY), D-26.3 (по умолчанию 7 = BELOW_NORMAL унаследовали бы агенты) | ❌ `New-Service`, приоритет по умолчанию — ✅ `New-CbTaskSettings` | `install.ps1:163-190`, `bridge/tools/install-lib.ps1:52-66` |
| 8 | Задачу не удалось зарегистрировать или задан `-StartupShortcut` → ярлык `ClaudeBridge.lnk` в `shell:startup` (окно свёрнуто) с тем же действием; при переходе на один механизм другой удаляется (Планировщик — не при нестандартном `-DataRoot`) | D-25.4, D-26.1, ревью M-8 (иначе мост стартовал бы дважды) | ❌ задача и ярлык одновременно — ✅ `Get-CbStartupShortcutSpec` | `install.ps1:181-206`, `bridge/tools/install-lib.ps1:70-94` |
| 9 | Брандмауэр — только по `-Firewall`: порт из `config.json`, повышение прав (UAC) только для этого шага, `firewall.ps1 -PauseOnError`; ошибка — предупреждение | P-4, D-26.2, ревью M-11; детали правил — [`./NETWORK_DISCOVERY.md`](./NETWORK_DISCOVERY.md) | ❌ требовать запуск всего установщика от администратора — ✅ `Invoke-CbFirewall` | `install.ps1:210-214`, `bridge/tools/install-lib.ps1:247-267` |
| 10 | В конце работающий мост **перезапускается** (и с `-SkipNpm`); с `-NoStart` — только предупреждение; запуск через задачу (или `start-bridge.js`) и ожидание порта до 30 с | Ревью M-13: иначе мост остался бы со старым кодом | ❌ «мост уже работает — пропустить» — ✅ `Stop-OurBridge` + `Start-ScheduledTask` | `install.ps1:216-244` |
| 11 | `node.exe` из `fnm_multishells` или `%TEMP%` → предупреждение (автозапуск после перезагрузки не сработает) | Ревью M-14 | ❌ молча зарегистрировать временный путь — ✅ `Test-CbEphemeralNodePath` | `install.ps1:71-75`, `bridge/tools/install-lib.ps1:222-228` |

> **Правило (`uninstall.ps1`).** Обратные шаги: задача и ярлык, процесс «нашего» моста, хук (`install-hooks.js
> uninstall`), PATH и шим, `-Firewall` (правила по имени). `-RemoveData` проверяется **до любых изменений**:
> удаляется только распознанный каталог данных (не корень диска, не каталог профиля; имя `ClaudeBridge` либо
> `config.json` + `certs\`/`sessions\`) и только без живых keeper'ов **этого** каталога. Живые сессии не завершаются.
> **Почему.** D-26.4, ревью I-4/I-6: опечатка в `-DataRoot` не должна стереть профиль; ревью I-2 — испорченный
> конфиг не мешает удалению.
> ✅ `Get-CbDataDirRefusal` + `Find-CbKeeperForData` перед шагом 1 — ❌ `Remove-Item -Recurse` по любому пути.
> **Эталон:** `uninstall.ps1:57-68`, `bridge/tools/install-lib.ps1:203-219`, `uninstall.ps1:132-139`.

> **Правило (гигиена `.ps1`).** Каждый `.ps1` — UTF-8 **с BOM**; нативные программы (`npm`, `node`, `netsh`, `cargo`,
> `gradle`) вызывать через `Invoke-CbNative` / `Invoke-Checked` и проверять `$LASTEXITCODE`; ошибка печатается
> своим сообщением, пока вывод в UTF-8, затем кодировка консоли восстанавливается и `exit 1`. Логика без побочных
> эффектов — функцией в `install-lib.ps1` с проверкой в `test-install-lib.ps1`.
> **Почему.** PowerShell 5.1 читает файл без BOM как ANSI (кириллица ломается); stderr нативной программы при
> `$ErrorActionPreference='Stop'` становится `NativeCommandError` (план, допущение 5).
> ✅ `Invoke-CbNative { & npm ci }; if ($LASTEXITCODE -ne 0) { throw … }` — ❌ `& npm ci` под `Stop` без обёртки.
> **Эталон:** `bridge/tools/install-lib.ps1:233-238`, `install.ps1:252-260`, `bridge/test/install-lib.test.js:22`.

> **Правило (`tools/release.ps1`).** Релиз собирать только этим сценарием: без `-SkipApk` нужен `-KeystorePath`;
> `dist\` пересоздаётся; туннель — `cargo build --release --locked` (ПК → `dist\` и `bridge\bin\claude-tunnel.exe`;
> Android — `clang.exe` NDK `-NdkVersion` (по умолчанию `28.2.13676358`) с `--target=aarch64-linux-android26`
> → `jniLibs\arm64-v8a\libclaudetunnel.so` и `dist\`; нет NDK — предупреждение, `-SkipAndroidTunnel` — явный
> пропуск). Пароль ключа — `Read-Host -AsSecureString`, передаётся только `gradlew --no-daemon` через
> `ORG_GRADLE_PROJECT_cbReleaseStoreFile/KeyAlias/StorePassword/KeyPassword` и стирается из окружения;
> APK проверяется `aapt dump badging` (нет `application-debuggable`) и `apksigner verify --print-certs`;
> итог — `SHA256SUMS.txt` и `RELEASE_NOTES.md` (коммит, версии инструментов, SHA-256 сертификата подписи).
> **Почему.** P-8 (подпись ключом команды, бинари из исходников с SHA-256, M-5 `debuggable false`), D-25.1
> (канал — GitHub Releases форка), PROCESS (ключ и пароль не попадают в репозиторий).
> ✅ `.\tools\release.ps1 -SkipApk` для проверки сборки туннеля — ❌ ключ/пароль в `gradle.properties`, `--locked` убрать.
> **Эталон:** `tools/release.ps1:44-51`, `tools/release.ps1:57-63`, `tools/release.ps1:71-92`, `tools/release.ps1:102-117`, `tools/release.ps1:120-127`, `tools/release.ps1:134-150`.

## 3. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `Test-CbSamePath`, `Add-/Remove-CbPathEntry` | `bridge/tools/install-lib.ps1:21-43` | сравнение путей Windows, правка PATH-строки |
| `Get-CbGuardViolations`, `Get-CbDataDirRefusal` | `bridge/tools/install-lib.ps1:189`, `bridge/tools/install-lib.ps1:203` | защита проверочных запусков и `-RemoveData` |
| `Find-CbOurBridge`, `Find-CbBridgeProcess`, `Find-CbKeeperForData` | `bridge/tools/install-lib.ps1:166-184` | поиск процессов моста/keeper'ов (без `taskkill /IM`) |
| `Get-CbTaskSpec`, `New-CbTaskSettings`, `Get-CbStartupShortcutSpec` | `bridge/tools/install-lib.ps1:52-82` | автозапуск |
| `Get-CbBridgePort` / `Get-CbBridgePortOrDefault` | `bridge/tools/install-lib.ps1:112-126` | порт из `config.json` (как `server.js`: 1..65533) |
| `Invoke-CbNative`, `Invoke-CbFirewall`, `Get-/Set-CbUserPath` | `bridge/tools/install-lib.ps1:233-296` | нативные вызовы, брандмауэр, PATH |
| `install-hooks.js` (`install`/`uninstall`/`status`, `--dry-run`) | `bridge/tools/install-hooks.js:156` | хук в `settings.json` |

## 4. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| `start-bridge.js`: отсоединённый скрытый `server.js` и выход | `bridge/start-bridge.js:10-17` |
| Поиск «нашего» моста по порту и командной строке | `bridge/tools/install-lib.ps1:129-151`, `bridge/tools/install-lib.ps1:172-178` |
| Регистрация задачи с запасным ярлыком | `install.ps1:174-190` |
| Тесты сценариев на временных каталогах / чистых функций / BOM | `bridge/test/installer.test.js:40`, `bridge/tools/test-install-lib.ps1`, `bridge/test/install-lib.test.js:22-28` |

## 5. Текущее состояние / долг

- **Задача 10 подплана 4 открыта (ждёт владельца):** ключ подписи команды не создан, подписанный release не
  собран; в `README.md:117` и `README.en.md:117` вместо SHA-256 сертификата — заглушка `{{APK_CERT_SHA256}}`;
  подпись проверена только временным ключом (ARCHITECTURE §12). Агент ключ не создаёт и пароль не вводит.
- **Задача 16 (реальная установка) не выполнялась:** мелькание консоли при автозапуске и регистрация задачи без
  прав администратора не проверены. Запасные пути приняты: D-25.3 (`conhost.exe --headless node start-bridge.js` —
  **только если** мелькание подтвердится; в коде не реализовано), D-25.4 (ярлык — реализован).
- **Нет перезапуска после падения (m-4):** задача без `RestartCount`, `start-bridge.js` процесс не контролирует;
  мост поднимется только при следующем входе или вручную (ARCHITECTURE §12).
- Мост работает только в сеансе пользователя: до входа в Windows недоступен.
- `release.ps1`: `build-tools\34.0.0` и путь JDK по умолчанию (`%LOCALAPPDATA%\Programs\Temurin\jdk-17`) зашиты
  (`tools/release.ps1:22`, `tools/release.ps1:34`); `claude-tunnel.exe`, занятый работающим туннелем, не копируется в
  `bridge\bin` — только предупреждение (`tools/release.ps1:62-63`).
- В плане `docs/superpowers/plans/2026-10-31-distribution.md` раздела «Поправки» нет (вопреки
  [`../../_meta/sources-and-references.md`](../../_meta/sources-and-references.md)); отклонения от плана — D-25/D-26 в inventory.

## 6. Open Questions

- Где хранится ключ подписи команды и его резервная копия, кто ещё имеет к нему доступ — решает пользователь
  (D-25 «Открыто»; самопроверка плана, вопрос 1).

## 7. Навигация

> ⬆ Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md)
> ↔ Related: [`../../PROCESS.md`](../../PROCESS.md), [`./NETWORK_DISCOVERY.md`](./NETWORK_DISCOVERY.md), [`./CLAUDE_HOOK.md`](./CLAUDE_HOOK.md), [`../../tunnel/TUNNEL.md`](../../tunnel/TUNNEL.md), [`../../shared/REPO_MAP.md`](../../shared/REPO_MAP.md)
> 📎 Pointers: `ARCHITECTURE.md §3.2`, `§3.7`, `§9.2–9.4`, `§10`, `§12`; `docs/superpowers/plans/2026-10-31-distribution.md`
> (задачи 3–5, 8–10, «Самопроверка плана»); inventory P-4, P-6, P-8, D-25, D-26; `README.md` «Установка», «Удаление»
