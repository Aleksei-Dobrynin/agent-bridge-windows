---
title: "Windows-платформа моста: пути, запуск .cmd, ConPTY, pipes, PowerShell, кодировки"
level: L2
type: pattern
stack: bridge
parent: ../BRIDGE_CORE.md
related: [../modules/SESSIONS_KEEPER.md, ./TESTING.md]
sources:
  - bridge/lib/paths.js
  - bridge/lib/which.js
  - bridge/lib/agent-exe.js
  - bridge/lib/win32-input.js
  - bridge/lib/keeper-channel.js
  - bridge/lib/cert.js
  - bridge/lib/open-url.js
  - bridge/keeper.js
  - bridge/attach.js
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
  - docs/superpowers/plans/2026-10-31-windows-bridge-core.md
status: draft
updated: 2026-12-15
last-reviewed: 2026-12-15
---

# Windows-платформа моста

> **Когда читать:** правишь работу с путями, запуск процессов (агент, PowerShell, браузер, `taskkill`),
> запись клавиш в ConPTY, канал keeper'а или чтение потоков/файлов с кодировкой.
> Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md) · стек: `bridge`.

Мост поддерживает только Windows-хост (D-9): ветки под Linux не пишутся. Ниже — нормы, без которых
на Windows ломаются `--resume`, кавычки в аргументах агента, Esc в диалогах Claude и консоль
пользователя после `claude-mobile`.

## 2. Правила

### 2.1 Пути (D-7)

> **Правило.** Любой путь моста проходит через `bridge/lib/paths.js`; своих `startsWith`/`toLowerCase`
> по путям не писать.
> **Почему.** D-7: граница `projects` — в одной тестируемой функции; на Windows пути
> регистронезависимы, бывают 8.3-имена, junction, `subst`, другие диски.
> ✅ `P.isInside(root, p)`, `P.samePath(a, b)` — ❌ `p.startsWith(root + path.sep)`, `a === b`.
> **Эталон:** `bridge/lib/paths.js:42`.

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---|---|---|---|
| 1 | Путь из конфига — `expandConfigPath`: `~`, `%VAR%` (неизвестная остаётся как есть), `/` и `\`; только абсолютный путь с буквой диска, иначе `null` | `projects`, `C:`, `C:foo` молча разрешились бы от `process.cwd()` (поправка 3 подплана 1) | ❌ `path.resolve(cfg)` — ✅ `.map(P.expandConfigPath).filter(Boolean)` | `bridge/lib/paths.js:8` |
| 2 | Путь по сети — только форма `X:\…`, ≤ 1024 символов, без управляющих; отказ UNC (`\\server\share`), `\\?\`, `\\.\`, `C:foo` | D-7; UNC заставил бы ПК ходить по SMB | ❌ принять `\\host\c$` — ✅ `isAcceptableRemoteForm` → fallback | `bridge/lib/paths.js:21` |
| 3 | Канонизация — `fs.realpathSync.native`; cwd — только существующий **каталог** | регистр, 8.3, junction; `--resume` ищет беседы по пути с сохранённым регистром (P-5 шаг 5) | ❌ `fs.realpathSync` (не native), файл как cwd — ✅ `canonicalDir` | `bridge/lib/paths.js:35` |
| 4 | Вложенность — `path.win32.relative` (регистронезависим); другой диск → не внутри | `startsWith` ломается на соседнем префиксе и корне диска | ❌ `'C:\\proj2'.startsWith('C:\\proj')` — ✅ `isInside` | `bridge/lib/paths.js:42` |
| 5 | Равенство путей — `samePath` (normalize, без хвостового `\`, нижний регистр) | D-7: сравнения выполняет мост, клиенты получают готовый признак (`createConflict`) | ❌ сравнение строк cwd на клиенте — ✅ `P.samePath(x.cwd, dir)` | `bridge/lib/paths.js:53` |
| 6 | cwd устройства — `resolveRemoteCwd(cwd, projects, fallback)`, владельца — `resolveLocalCwd` | P-3/D-16.2: для устройства это граница; D-21: вне `projects` → `defaultCwd` | ❌ cwd с телефона в spawn как есть — ✅ эталон | `bridge/server.js:495-498` |

### 2.2 Запуск процессов и `.cmd`-шимов

> **Правило.** Команду из PATH/конфига запускать через `which.resolveSpawn`: `.cmd`/`.bat` — через
> `%ComSpec% /d /v:off /s /c "<строка>"` **одной строкой** аргументов с экранированием cross-spawn;
> CR/LF/NUL в аргументах шима — отказ. Claude Code и opencode — реальный `.exe` за npm-шимом.
> **Почему.** Поправка 7 подплана 1 (ревью C-1): с массивом аргументов node-pty экранирует кавычки как
> `\"`, и шимы не стартуют; метасимволы `& | ^ % !` иначе исполнились бы; cmd молча обрезает строку
> на переводе строки. Живые пробы: шим добавляет лишний процесс и ломает кавычки (`lib/agent-exe.js`).
> ✅ `resolveSpawn(meta.cmd, meta.args)` → `pty.spawn(file, args)` — ❌ `pty.spawn('claude.cmd', [...])`.
> **Эталон:** `bridge/lib/which.js:47`, `bridge/keeper.js:61`.

| # | Правило | Почему | Эталон |
|---|---|---|---|
| 1 | Поиск по PATH — с PATHEXT, относительные элементы PATH пропускаются | иначе результат зависит от текущего каталога моста | `bridge/lib/which.js:16` |
| 2 | Экранирование аргумента: правила MSVCRT + `^` перед метасимволами, для шимов — дважды | `%*` внутри батника разбирает аргументы повторно | `bridge/lib/which.js:33` |
| 3 | `.exe` агента — `npmShimExe(shim, relParts)`: каталог того же шима, что нашла бы консоль | P-4, D-19.5 (без шима — `claude.exe` из PATH) | `bridge/lib/agent-exe.js:11` |
| 4 | Строку для `cmd.exe` через `child_process.spawn` передавать с `windowsVerbatimArguments: true` | Node иначе переэкранирует кавычки (`""` → `\"\"`) | `bridge/agents/opencode.js:57` |
| 5 | Браузер — `cmd.exe /d /s /c "start "" "<url>""` только для URL, прошедшего строгий regex | в ссылке не должно быть метасимволов cmd | `bridge/lib/open-url.js:22` |
| 6 | Фоновые процессы — `windowsHide: true`; долгоживущие — `detached` + `unref()` + `stdio:'ignore'` | у моста и keeper'а нет консоли; без `windowsHide` мелькает окно (P-4) | `bridge/server.js:560` |
| 7 | Убивать только свои процессы: `taskkill /PID <pid> /T /F`; `/IM` — только `claude-tunnel.exe` при старте туннеля | PROCESS: процессы оператора не трогать; P-4: бесхозные туннели с тем же ключом | `bridge/server.js:736` |

### 2.3 ConPTY

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---|---|---|---|
| 1 | Esc в PTY — только `W32.ESC` (нажатие + отпускание в win32-input-mode); одиночный `\x1b` из `in` keeper перекодирует | D-23.1 (B-1): после `\x1b[?9001h` ConPTY теряет одиночный Esc — «Нет» с телефона «успешно» не отвечал | ❌ `io.write('\x1b')` — ✅ `KEYS.reject = W32.ESC` | `bridge/keeper.js:91` |
| 2 | Ctrl+\ распознавать и как `0x1c`, и как нажатие символа 28 в win32-input-mode; эту порцию агенту не пересылать | D-23.2 (B-2) | ❌ `d === '\x1c'` — ✅ `W32.isCtrlBackslash(s)` | `bridge/attach.js:229` |
| 3 | При выходе из raw-режима писать `CONSOLE_RESET` (`?9001l ?1004l ?1000l ?1002l ?1003l ?1006l ?1049l`, обёрнуто в `ESC 7 … ESC 8`) | D-25.5, D-26.5: режимы агента остаются в консоли пользователя; `?1049l` вне альт. экрана уводит курсор | ❌ только `setRawMode(false)` — ✅ эталон | `bridge/attach.js:179` |
| 4 | После `onExit` PTY процесс завершать явно (`process.exit`) | node-pty держит цикл событий (P-5 шаг 1) | — | `bridge/keeper.js:79` |
| 5 | Способ прокрутки объявляет адаптер (`scroll`), а не режим мыши терминала | D-10: системный ConPTY не пересылает включение мыши мини-TUI | ❌ `term.modes.mouseTrackingMode` — ✅ `scroll: 'pageKeys'` у generic | `bridge/agents/generic.js:17` |
| 6 | Изменение размера консоли — событие `process.stdout.on('resize')` | на Windows нет `SIGWINCH` (P-4) | — | `bridge/attach.js:236` |

### 2.4 Named pipes, PowerShell, кодировки

| # | Правило | Почему | Эталон |
|---|---|---|---|
| 1 | Имя pipe — `\\.\pipe\claude-bridge-<32 hex>` из `crypto.randomBytes`; мост и keeper проверяют формат regex до connect/listen | ревью M-3: UNC в `meta.pipe` увёл бы мост по SMB с NTLM; `listen(undefined)` открыл бы TCP | `bridge/lib/keeper-channel.js:17`, `bridge/keeper.js:50`, `bridge/server.js:275` |
| 2 | Pipe доступен по SMB — канал только с HMAC-рукопожатием | D-11, P-5 шаг 6 | `bridge/lib/keeper-channel.js:63` |
| 3 | PowerShell — `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass`, `windowsHide`, таймаут; данные — через env (`$env:CB_*`), не интерполяцией в текст скрипта | P-4 (сертификат без openssl); пароль и пути не попадают в командную строку | `bridge/lib/cert.js:49` |
| 4 | Скрипт PowerShell: `[Console]::OutputEncoding = UTF8`, `$ErrorActionPreference = 'Stop'`, ошибка → stderr + `exit 1` | поправка 5 подплана 1: ошибки PowerShell в UTF-8 | `bridge/lib/cert.js:11` |
| 5 | Файлы `.ps1` — UTF-8 **с BOM** | Windows PowerShell 5.1 читает файл без BOM как ANSI | `bridge/test/install-lib.test.js:22` |
| 6 | Построчные потоки — `setEncoding('utf8')` до разбора; SSE — потоковый `TextDecoder` | многобайтовый символ режется между чанками (IM-1) | `bridge/lib/keeper-channel.js:41`, `bridge/agents/opencode-client.js:390` |
| 7 | JSON-файлы пользователя читать со снятием BOM | редакторы Windows пишут `settings.json` с BOM | `bridge/tools/install-hooks.js:89` |

## 3. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `expandConfigPath`, `isAcceptableRemoteForm`, `canonicalDir`, `isInside`, `samePath`, `resolveRemoteCwd`, `resolveLocalCwd` | `bridge/lib/paths.js:77` | любой путь |
| `resolveSpawn`, `findOnPath`, `escapeArg` | `bridge/lib/which.js:62` | spawn команды |
| `npmShimExe` | `bridge/lib/agent-exe.js:11` | `.exe` агента за шимом |
| `ESC`, `MODE_OFF`, `CONSOLE_RESET`, `isCtrlBackslash` | `bridge/lib/win32-input.js:31` | клавиши ConPTY, выход из raw |
| `pipeName`, `acceptAuthenticated`, `connectAuthenticated` | `bridge/lib/keeper-channel.js:152` | канал keeper'а |
| `buildLoginUrl`, `openInBrowser` | `bridge/lib/open-url.js:30` | запуск браузера |

## 4. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| Канонический cwd устройства внутри корней | `bridge/lib/paths.js:59` |
| `.cmd` через `cmd.exe` одной строкой | `bridge/lib/which.js:50` |
| Запуск агента в ConPTY | `bridge/keeper.js:60` |
| Esc в win32-input-mode | `bridge/lib/win32-input.js:8` |
| Сброс режимов консоли | `bridge/lib/win32-input.js:19` |
| PowerShell без openssl, атомарные имена файлов | `bridge/lib/cert.js:40` |
| Запуск сервиса через шим с `windowsVerbatimArguments` | `bridge/agents/opencode.js:56` |

## 5. Текущее состояние / долг

- Регистронезависимость осознанная: per-directory case sensitivity (WSL) вне модели угроз
  (`bridge/lib/paths.js:41`); TOCTOU между проверкой cwd и spawn принят (D-8, `bridge/lib/paths.js:63`).
- Встроенный `conpty.dll` (`useConptyDll`) не используется: события колеса до приложения не доходят
  (P-5 шаг 2); работаем на системном ConPTY.
- При `kill` вспомогательный процесс node-pty может писать `AttachConsole failed` — безвредный шум (P-5 шаг 1).
- `taskkill /IM claude-tunnel.exe /F` гасит все туннели пользователя, включая чужие копии моста — принято (P-4).
- Мелькание окна консоли при автозапуске не проверено на реальной установке (D-25.3: запасной вариант
  `conhost.exe --headless`, применяется только если мелькание подтвердится).

## 6. Open Questions

Открытых вопросов по платформе в inventory нет.

## 7. Навигация

> ⬆ Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md)
> ↔ Related: [`../modules/SESSIONS_KEEPER.md`](../modules/SESSIONS_KEEPER.md), [`./TESTING.md`](./TESTING.md), [`../../shared/SECURITY_MODEL.md`](../../shared/SECURITY_MODEL.md)
> 📎 Pointers: `ARCHITECTURE.md §3.3–3.5`, inventory (D-7, D-10, D-11, D-23, D-25, D-26, P-4, P-5), `docs/superpowers/plans/2026-10-31-windows-bridge-core.md` («Поправки», задачи 3, 5, 7)
