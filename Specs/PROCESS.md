---
title: "PROCESS — команды, гейты завершения, гигиена работы"
level: L1
type: process
stack: shared
parent: ./README.md
related: [./shared/REPO_MAP.md, ./shared/SECURITY_MODEL.md, ./bridge/patterns/TESTING.md]
sources:
  - AGENTS.md
  - ARCHITECTURE.md
  - bridge/package.json
  - tools/release.ps1
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
status: stable
updated: 2026-12-15
last-reviewed: 2026-12-15
---

# PROCESS — как работать в проекте

> **Когда читать:** перед первой командой в сессии и перед заявлением «готово»/коммитом. Это L1-владелец
> сквозного процесса: команды, гейты, гигиена коммитов, запреты, secrets, arch-approval.
> Родитель: [`./README.md`](./README.md) · стек: shared.

Система: **Windows 11 / PowerShell 5.1** (есть и Git Bash). В PowerShell 5.1 нет `&&` — цепочка
`cmd1; if ($?) { cmd2 }`. Тулчейны (Rust, JDK 17, Android SDK/NDK) ставятся в профиль пользователя без
прав администратора: в командах — полные пути или `JAVA_HOME`/`ANDROID_HOME`, на PATH не полагаться.
Требования и пути по умолчанию — [`shared/REPO_MAP.md`](shared/REPO_MAP.md) §1.5, состояние конкретной
машины — `mem:ops/machine-toolchains`.

## 1. Команды

| Команда (от корня репо) | Назначение |
|---|---|
| `cd bridge; npm test` | Все тесты моста (`node --test --test-concurrency=1 "test/*.test.js"`) → ожидаем `# fail 0` (live-тест opencode пропускается без `CB_LIVE_OPENCODE=1`) |
| `cd bridge; node --test test/<name>.test.js` | Один файл тестов |
| `cd android; .\gradlew.bat testDebugUnitTest` | JVM-тесты Android (нужен `JAVA_HOME` = JDK 17) |
| `cd android; .\gradlew.bat assembleDebug` | Debug-APK (preBuild синхронизирует web-assets и xterm из `bridge/`) |
| `.\install.ps1 -DryRun` / `.\uninstall.ps1 -DryRun` | Проверка установщика **без изменений системы** |
| `.\tools\release.ps1 -KeystorePath <jks>` | Релиз: туннель (Windows + Android), подписанный APK, `dist/` (ключ — у оператора) |
| `node "%USERPROFILE%/.agents/skills/knowledge-system/bin/ks.mjs" lint` | Линтер спек и памяти проекта (навык knowledge-system) → `RESULT: PASS` |

## 2. Правила процесса

> **Правило (task-completion гейты).** Перед «готово»/коммитом: `cd bridge; npm test` → `# fail 0`;
> при правке `android/` — `gradlew testDebugUnitTest` зелёный; при правке `install.ps1`/`uninstall.ps1`/
> `bridge/tools/*.ps1` — тесты `installer`/`install-lib` в `npm test` и ручной `-DryRun`; при правке `Specs/` — линтер.
> **Почему.** Мост — сеть + PTY + Windows-специфика; регрессии (CR-1 keeper-channel, B-1 Esc в ConPTY)
> ловились только прогоном. Ручные сценарии на телефоне (ARCHITECTURE §12) агент выполнить не может — о
> непроверенном говорить явно.
> ✅ привести итоговую строку `# pass N / # fail 0` — ❌ «готово» без прогона или «должно работать».

> **Правило (реальная система оператора).** Не изменять: `%USERPROFILE%\.claude\settings.json`, PATH,
> Планировщик заданий, папку автозагрузки, правила брандмауэра, `%LOCALAPPDATA%\ClaudeBridge`, `~/.claude.json`.
> Не останавливать/не перезапускать сервис opencode оператора; не `taskkill /IM` (только `/PID` своих процессов).
> **Почему.** Мост ставится на личный рабочий ПК оператора, который им пользуется прямо сейчас; тесты
> обязаны работать во временных каталогах (`CLAUDE_BRIDGE_HOME`, `-SettingsPath`, `-DryRun`).
> ✅ `install.ps1 -DryRun`, тест с `fs.mkdtempSync` — ❌ «реальная» установка ради проверки.
> **Эталон:** `bridge/test/installer.test.js`, `bridge/lib/datadir.js`.

> **Правило (отказы классификатора/прав).** Если инструмент или авто-режим отказал в действии (удаление,
> kill процесса) — не обходить другим способом, а сообщить оператору и предложить команду для `! …`.
> **Почему.** Отказ = решение оператора/политики, а не техническое препятствие.

> **Правило (гигиена коммитов).** Ветка работы — `feature/windows-multi-agent` (или новая от неё).
> Коммитить **только релевантные hunk'и**: `git add <пути>`, НЕ `-A`. Коммиты — разрешены; **push/PR — только
> по явной просьбе**. Сообщение — conventional (`fix(bridge): …`, `docs(inventory): …`), со ссылкой на D-N/P-N.
> **Почему.** Делегирование 2026-10-31: «комитить можно»; push — отдельное решение оператора.
> ✅ `git add bridge/lib/lan.js bridge/test/lan.test.js` — ❌ `git add -A` / `git push`.

> **Правило (secrets).** Не коммитить: `owner.token`, `*.token`, `*.pfx`, `bridge.pass`, `pairings.json`,
> `internet.json`, `*.jks`/`*.keystore`, `config.json` моста, `local.properties`. Правила — в `.gitignore`.
> **Почему.** Утечка токена/ключа подписи из истории git необратима; ключ подписи APK — у оператора.

> **Правило (arch-approval).** Архитектурные / дизайн / планировочные решения — **только с явного «да»**
> оператора: 2–4 опции с trade-offs + рекомендация, один вопрос за раз. Принятое — сразу строкой D-N в
> `docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md` (решение / источник / последствия / статус).
> Мелкие технические развилки внутри уже принятого — по рекомендации с пометкой «делегировано».
> Новая зависимость, отказ от принятого D-N, изменение скоупа D-9 — всегда спрашивать.
> **Почему.** Стратегия оператора против «чёрного ящика» AI-разработки (глобальный CLAUDE.md).

> **Правило (запись файлов с `\`).** После записи файла с регэкспами, `\uXXXX`, путями Windows или BOM —
> перечитать изменённые строки; `no-invisible-chars.test.js` должен быть зелёным.
> **Почему.** Инструмент записи неоднократно портил обратные слэши и `\u`-escape (сессия 2026-10-31).
> **Эталон:** `bridge/test/no-invisible-chars.test.js`.

> **Правило (навигация).** Символьный поиск — MCP serena (`find_symbol`, `get_symbols_overview`,
> `find_referencing_symbols`); текстовый — Grep/Glob. Serena-проект — `claude-bridge` (JS/TS LSP; Java/Rust
> покрываются текстовым поиском).

## 3. Definition of Done (изменение поведения моста)

- [ ] Норма есть в спеке (иначе — вопрос оператору / OQ); решение, если новое, — в inventory.
- [ ] Тест сначала (TDD): новый/изменённый кейс в `bridge/test/*.test.js` во временном каталоге.
- [ ] Инварианты [`shared/SECURITY_MODEL.md`](shared/SECURITY_MODEL.md) не ослаблены; изменение протокола — в [`shared/PROTOCOL.md`](shared/PROTOCOL.md) и в обоих клиентах (web + Android).
- [ ] Гейты §2 прогнаны, вывод приведён.
- [ ] `ARCHITECTURE.md` и затронутые спеки синхронизированы (at-source, в той же правке).

## 4. Документация в конце сессии

Синхронизировать затронутые `Specs/**`, `ARCHITECTURE.md`, `README*.md`, inventory (статусы + коммиты)
под **реально сделанное**. При переименовании/удалении файла — обновлять ссылки и `file:line`-якоря в
той же правке. Перед «готово» — `node "%USERPROFILE%/.agents/skills/knowledge-system/bin/ks.mjs" lint` → `RESULT: PASS`. Current-state —
в `mem:core`; вики (`$OBSIDIAN_VAULT/projects/agent-bridge-windows/`) — только по `Specs/playbooks/TRIGGERS.md` vault'а.

## Навигация
> ⬆ Родитель: [`./README.md`](./README.md)
> ↔ Related: [`./shared/REPO_MAP.md`](shared/REPO_MAP.md), [`./shared/SECURITY_MODEL.md`](shared/SECURITY_MODEL.md), [`./bridge/patterns/TESTING.md`](bridge/patterns/TESTING.md)
> 📎 Pointers: `AGENTS.md`, `ARCHITECTURE.md §12` (ручные сценарии), inventory, `mem:core`
