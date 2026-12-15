---
title: "Хук Claude Code: bridge-hook.js, /hook, установка в settings.json"
level: L3
type: module
stack: bridge
parent: ../BRIDGE_CORE.md
related: [./AGENT_ADAPTERS.md, ./INSTALLER_RELEASE.md, ../../shared/SECURITY_MODEL.md]
sources:
  - bridge/hooks/bridge-hook.js
  - bridge/tools/hook-settings.js
  - bridge/tools/install-hooks.js
  - bridge/server.js
  - install.ps1
  - uninstall.ps1
  - ARCHITECTURE.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
status: draft
updated: 2026-12-15
last-reviewed: 2026-12-15
---

# Хук Claude Code

> **Когда читать:** правишь `bridge/hooks/bridge-hook.js`, обработчик `POST /hook`, набор событий хука
> или установку/удаление хука в `settings.json`. Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md) ·
> стек: `bridge`.

Хук — единственный источник событий адаптера `claude` (`events:'hook'`). Он зарегистрирован **один
раз** в пользовательском `%USERPROFILE%\.claude\settings.json` (P-6), запускается Claude Code на каждое
событие любой сессии на ПК, вне bridge-сессии молча выходит, а в ней пересылает JSON события мосту
(`POST /hook`) с токеном хука сессии и пиннингом сертификата (P-4, M-8).

## 2. Правила

### 2.1 Хук (`bridge/hooks/bridge-hook.js`)

> **Правило.** Хук никогда не мешает Claude: код выхода всегда 0, stdout пуст, любые ошибки
> (`uncaughtException`, `unhandledRejection`, сеть, таймаут) — тихий выход; общий предохранитель 5 с.
> **Почему.** P-4/P-6: хук стоит в настройках пользователя и работает во **всех** сессиях Claude на ПК;
> непустой stdout или ненулевой код меняли бы поведение агента. Хук не принимает решений — только
> сообщает; ответ на диалог идёт клавишами через PTY (D-4).
> ✅ `process.exit(0)` в каждой ветке — ❌ вывод в stdout, `exit 2`, ожидание моста без таймаута.
> **Эталон:** `bridge/hooks/bridge-hook.js:10`, `bridge/hooks/bridge-hook.js:21`.

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---|---|---|---|
| 1 | Нет `CLAUDE_BRIDGE_SESSION` / `CLAUDE_BRIDGE_HOOK_TOKEN`, отпечаток не 64 hex или порт вне 1..65535 → немедленный `exit 0` | вне bridge-сессии хук молчит (переменные задаёт мост в env PTY) | — | `bridge/hooks/bridge-hook.js:18` |
| 2 | stdin — `setEncoding('utf8')`, тело > 1e6 символов → выход | недоверенный объём; кириллица в событии | — | `bridge/hooks/bridge-hook.js:24` |
| 3 | Запрос — `https://127.0.0.1:<CLAUDE_BRIDGE_PORT>/hook`, `agent:false` (новое соединение), таймаут 2 с | M-8: keep-alive переиспользовал бы сокет без проверки отпечатка | ❌ общий `https.Agent` — ✅ `agent: false` | `bridge/hooks/bridge-hook.js:28` |
| 4 | Доверие — только по SHA-256 отпечатку (`CLAUDE_BRIDGE_CERT_FP`) на `secureConnect`; тело и заголовок с токеном уходят только после совпадения | P-4, M-8, без TOFU; `rejectUnauthorized:false` компенсирован ручной проверкой | ❌ `req.end(body)` сразу — ✅ `end` внутри `secureConnect` | `bridge/hooks/bridge-hook.js:41` |
| 5 | Заголовки: `Authorization: Bearer <hook token>`, `X-Bridge-Session: <id>` | P-1: токен хука даёт право только на `/hook` своей сессии | — | `bridge/hooks/bridge-hook.js:35` |
| 6 | Регистрация — только exec-форма `{type:'command', command:'node', args:['<…>\bridge-hook.js']}` | живая проба 2.1.284: строковая форма идёт через Git Bash; exec — родитель `claude.exe` | ❌ `"command": "node C:\\…\\bridge-hook.js"` — ✅ `hookSettings()` | `bridge/tools/hook-settings.js:14` |
| 7 | События: `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `PermissionDenied` (с `matcher:'*'`); `Notification`, `UserPromptSubmit`, `Stop` (без matcher) | ровно то, что разбирает адаптер `claude` | — | `bridge/tools/hook-settings.js:10` |

### 2.2 Мост: `POST /hook` (`bridge/server.js`)

| # | Правило | Почему | Эталон |
|---|---|---|---|
| 1 | Авторизация до чтения тела: `V.sessionId(X-Bridge-Session)`, сессия существует, `safeEq(Bearer, session.hookToken)`; иначе 403 | P-1; узкий токен на сессию (агент видит своё окружение) | `bridge/server.js:979-982` |
| 2 | Тело ≤ 1e6, не JSON или не объект → 400; мост не падает | P-10 | `bridge/server.js:985-989` |
| 3 | Событие применяется адаптером **до** ответа хуку; изменившийся `agentState` переписывается в meta | поправка 8 подплана 2: Claude ждёт окончания хука, поэтому `PermissionRequest` не обгонит `PreToolUse`; M-6 | `bridge/server.js:993-997` |
| 4 | Токен хука — свой у каждой сессии (`T.newToken()`), передаётся агенту только через env; живёт, пока жива сессия | P-1 (ротация токенов хука) | `bridge/server.js:519` |

### 2.3 Установка в `settings.json` (`bridge/tools/install-hooks.js`, P-6)

> **Правило.** Хук ставится и снимается только `install-hooks.js` (`install` / `uninstall` / `status`,
> `--settings <файл>`, `--dry-run`); установщик вызывает его с явным `--settings`. Агент в работе и
> тесты реальный `%USERPROFILE%\.claude\settings.json` не трогают — только временный файл или `--dry-run`.
> **Почему.** P-6: один раз, слиянием, с бэкапом; PROCESS: реальная система оператора неприкосновенна.
> ✅ `node tools/install-hooks.js install --settings <tmp>\settings.json` — ❌ правка `settings.json` руками
> или без `--settings` в тесте.
> **Эталон:** `bridge/tools/install-hooks.js:156`, `install.ps1:154`, `uninstall.ps1:104`.

| # | Правило | Почему | Эталон |
|---|---|---|---|
| 1 | «Установлен» = на каждом событии моста ровно одна запись моста, exec-форма, путь совпадает без учёта регистра и вида слэшей | идемпотентность: повторная установка — no-op | `bridge/tools/install-hooks.js:42` |
| 2 | Запись моста узнаётся по basename `bridge-hook.js` в `args` (каталог любой); при установке записи со старым путём заменяются, хуки пользователя остаются первыми | репозиторий переносили; хуки пользователя не трогаем | `bridge/tools/install-hooks.js:74` |
| 3 | Удаление снимает только записи моста; группа только из хука моста удаляется целиком, пустая группа пользователя остаётся; пустой `hooks` удаляется | прочие ключи и хуки пользователя не меняются | `bridge/tools/install-hooks.js:52` |
| 4 | Кривой файл (корень не объект, `hooks` не объект, событие не массив, битый JSON) — отказ, код 1, файл не изменён; ведущий BOM снимается | не портить настройки пользователя | `bridge/tools/install-hooks.js:30` |
| 5 | Запись: временный файл → бэкап существующего `settings.json.bak-<ISO-время>` (`COPYFILE_EXCL`) → `rename` с повтором при EPERM/EBUSY (3 раза); любая ошибка — временный файл и бэкап удаляются | ревью M-1: антивирус/редактор держат файл; атомарность | `bridge/tools/install-hooks.js:134` |
| 6 | Хранятся 5 последних бэкапов установщика (распознаются строгим regex имени); чужие файлы не трогаются | ревью M-5 | `bridge/tools/install-hooks.js:104` |
| 7 | `status`: код 0 — установлен, 2 — нет, 1 — ошибка | проверка установщиком и человеком | `bridge/tools/install-hooks.js:169` |

Ручная проверка без установки: фрагмент `node bridge/tools/hook-settings.js` в проектный
`.claude\settings.json` временного проекта или `claude-mobile --settings <файл>` (аргумент уходит агенту).

## 3. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `hookSettings`, `TOOL_EVENTS`, `OTHER_EVENTS` | `bridge/tools/hook-settings.js:23` | набор событий и форма записи |
| `mergeBridgeHooks`, `removeBridgeHooks`, `isInstalled`, `readSettings`, `writeSettings` | `bridge/tools/install-hooks.js:199` | любая правка `settings.json` |
| `T.safeEq`, `V.sessionId` | `bridge/lib/tokens.js:6`, `bridge/lib/validate.js:13` | проверка `/hook` |

## 4. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| Пиннинг до отправки тела | `bridge/hooks/bridge-hook.js:40` |
| Обработчик `/hook` | `bridge/server.js:977` |
| Атомарная запись с бэкапом | `bridge/tools/install-hooks.js:134` |
| Тест: вне сессии и мост недоступен → exit 0 без вывода | `bridge/test/hook.test.js:14` |
| Тест: токен и пиннинг | `bridge/test/hook.test.js:32` |
| Тест: слияние, замена старого пути, бэкапы | `bridge/test/install-hooks.test.js:24` |

## 5. Текущее состояние / долг

- Хук в пользовательских настройках запускает `node` на каждое событие в каждой сессии Claude на ПК;
  вне сессий моста сразу выходит (ARCHITECTURE §12, P-6).
- Сбой хука (мост недоступен, отпечаток не совпал) молча теряет событие: статус/запрос в мосте не
  обновятся; страховка — запасной путь через `Notification[permission_prompt]` и закрытие запроса
  вводом в PTY (AGENT_ADAPTERS §2.2).
- После ручного отказа (Esc) Claude не шлёт ни одного хука (живая проба) — закрытие только по вводу.
- Отвергнутая альтернатива P-6 — хуки на сессию через `--settings` (риск заменить хуки репозитория);
  вернуться — только с прототипом и решением оператора.

## 6. Open Questions

Открытых вопросов по хуку в inventory нет.

## 7. Навигация

> ⬆ Родитель: [`../BRIDGE_CORE.md`](../BRIDGE_CORE.md)
> ↔ Related: [`./AGENT_ADAPTERS.md`](./AGENT_ADAPTERS.md), [`./INSTALLER_RELEASE.md`](./INSTALLER_RELEASE.md), [`../../shared/SECURITY_MODEL.md`](../../shared/SECURITY_MODEL.md)
> 📎 Pointers: `ARCHITECTURE.md §3.3` («Хук Claude Code»), inventory (P-1, P-4, P-6, «Живая проба Claude Code 2.1.284»), `docs/superpowers/plans/2026-10-31-agent-adapters.md` (поправка 8)
