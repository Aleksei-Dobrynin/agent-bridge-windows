# Плавная прокрутка и голос через STT-сервер — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Прокрутка пальцем «сдвиг пальца ≈ сдвиг текста» с регулятором чувствительности (D-31) и голосовой ввод через `localSTTapplication` с пересылкой мостом (D-32).

**Architecture:** Прокрутка — чистая функция `CB.scrollPlan` в `lib.js`, адаптеры объявляют `scrollStep`, чувствительность приходит из нативных настроек через `AndroidApp.scrollSensitivity()`. Голос — телефон пишет WAV 16 кГц через `AudioRecord`, мост проверяет WAV и пересылает его модулем `bridge/lib/stt-client.js` (очередь, один запрос в полёте, повтор по 429) на `sttUrl`; `stt.py` удаляется.

**Tech Stack:** Node ≥ 20 (`node:test`, глобальные `fetch`/`FormData`/`Blob`), xterm.js, Android Java (`AudioRecord`, JUnit).

**Spec:** `docs/superpowers/specs/2026-12-09-mobile-scroll-voice-design.md`; решения D-31/D-32 в `docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md`.

## Global Constraints

- Новых зависимостей нет (npm и Gradle).
- Логика без DOM — в `bridge/web/lib.js` с тестом в `web-lib.test.js`; `assets/web` руками не править (WEB_UI правило 1–2).
- Чувствительность: значения `0.5, 0.75, 1, 1.5, 2`, по умолчанию `1`, ключ `SharedPreferences` `scrollSensitivity`; в браузере ПК — `1`.
- `scrollStep` — целое ≥ 1; generic — `agents.<id>.scrollStep`, по умолчанию 1.
- Конфиг STT: `sttUrl` = `http://127.0.0.1:5001/api/v1/commands/transcribe`, `sttLanguage` ∈ {`ru`,`en`} (иначе `ru`), `sttTimeoutMs` = 170000, `sttMaxBytes` = 10485760, `sttMaxQueue` = 4.
- WAV: PCM signed 16 бит, mono, 16000 Гц; предел 300 с.
- Тексты ошибок телефону: «сервер распознавания недоступен», «запись слишком длинная», «не удалось распознать запись», «сервер распознавания не настроен», «очередь распознавания переполнена, повторите позже», «таймаут распознавания».
- Удаляются: `bridge/stt.py`, `sttPython`, `sttPythonArgs`, `sttModel`, `sttPrompt`.
- Гейты: `cd bridge; npm test` → `# fail 0`; `cd android; .\gradlew.bat testDebugUnitTest` зелёный; `assembleDebug` собирается; `node tools/check-specs.mjs` → `RESULT: PASS`.

## Review Focus

1. Палец ведёт вверх-вниз без отрыва — остаток не теряется и не удваивается при смене направления (тест в задаче 2: `+0.6 строки, затем −1.2`).
2. Чувствительность меняется в настройках при открытом терминале — применяется со следующего жеста без перезагрузки (задача 3: чтение в `touchstart`).
3. STT-сервер выключен — телефон получает «сервер распознавания недоступен», мост жив и следующий запрос снова пробует (задача 5 + 6).
4. Две записи подряд, сервер отвечает 429 на вторую — вторая ждёт и распознаётся, а не падает (задача 5: один запрос в полёте + повтор).
5. Старый APK шлёт m4a новому мосту — 415 с понятным текстом, без падения (задача 6).

---

### Task 1: `scrollStep` у адаптеров и в списках

**Files:**
- Modify: `bridge/agents/claude.js:289`, `bridge/agents/opencode.js:74`, `bridge/agents/generic.js:16`, `bridge/agents/index.js:8,92`, `bridge/server.js:630`
- Test: `bridge/test/agents-registry.test.js`, `bridge/test/agent-claude.test.js`, `bridge/test/agent-opencode.test.js`, `bridge/test/server-agents.test.js`

**Interfaces:**
- Produces: адаптер `{ …, scroll, scrollStep: number }`; `AGENTS.list()[i].scrollStep`; `sessions[i].scrollStep`.

- [ ] **Step 1: Замер.** Запустить Claude Code (полноэкранный TUI) и opencode в PTY (`node-pty`, 100×30), дождаться экрана с прокручиваемой историей, послать один `\x1b[<64;50;15M`, сравнить снимки экрана (xterm headless или сравнение строк) → число строк сдвига. Скрипт — во временный каталог, в git не идёт. Не удалось — `3` и пометка «не проверено» в комментарии адаптера и в отчёте.
- [ ] **Step 2: Тесты.** `agent-claude`: `a.scrollStep === <замер claude>`; `agent-opencode`: `a.scrollStep === <замер opencode>`; `agents-registry`: `echo` с `scrollStep: 3` → `3`, без поля → `1`, `scrollStep: 0`/`'x'`/`2.5` → `1`, `list()` содержит `scrollStep`; `server-agents`: `sessions[].scrollStep` и `agents[].scrollStep` присутствуют.
- [ ] **Step 3:** прогнать — падают.
- [ ] **Step 4:** реализовать: константы в claude/opencode; generic — `Number.isInteger(cfg.scrollStep) && cfg.scrollStep >= 1 ? cfg.scrollStep : 1`; поле в `list()` и `sessionList()`; строка контракта в комментарии `index.js`.
- [ ] **Step 5:** `node --test test/agents-registry.test.js test/agent-claude.test.js test/agent-opencode.test.js test/server-agents.test.js` → pass.
- [ ] **Step 6: Commit** `feat(bridge): scrollStep адаптера в agents и sessions (D-31)`.

### Task 2: `CB.scrollPlan`

**Files:** Modify `bridge/web/lib.js` (рядом с `scrollSequence`, экспорт); Test `bridge/test/web-lib.test.js`.

**Interfaces:**
- Produces: `scrollPlan({ dy, cellHeight, sensitivity, buffer: 'normal'|'alternate', mode: 'wheel'|'pageKeys', scrollStep, rows }) -> { steps: number, consumedPx: number }`. `steps` > 0 — палец вниз (к началу истории), знак как у `dy`. Невалидные `sensitivity`/`scrollStep`/`rows`/`cellHeight` → 1/1/1/17.

- [ ] **Step 1: Тесты** `scrollPlan: …`:
  - normal, cellHeight 20, sens 1, dy 45 → `{steps:2, consumedPx:40}`; dy −45 → `{steps:-2, consumedPx:-40}`;
  - sens 2: dy 45 → steps 4 (10 px на строку); sens 0.5: dy 45 → steps 1 (40 px на строку);
  - alternate + wheel, scrollStep 3, dy 59 → steps 0, consumedPx 0; dy 60 → steps 1, consumedPx 60;
  - alternate + pageKeys, rows 30, dy 599 → 0; dy 600 → 1;
  - Review Focus 1: dy 12 → steps 0 (остаток 12 сохраняет вызывающий); затем dy 12−36 = −24 → steps −1, consumedPx −20;
  - невалидные: sensitivity 0 / NaN → как 1; scrollStep 0 → как 1.
- [ ] **Step 2:** прогнать — падают.
- [ ] **Step 3:** реализовать: `pxPerLine = cellHeight / sensitivity`; `linesPerStep = buffer==='normal' ? 1 : mode==='wheel' ? scrollStep : rows`; `steps = Math.trunc(dy / (pxPerLine*linesPerStep))`; `consumedPx = steps*pxPerLine*linesPerStep`.
- [ ] **Step 4:** `node --test test/web-lib.test.js` → pass.
- [ ] **Step 5: Commit** `feat(web): scrollPlan - калибровка прокрутки пальцем (D-31)`.

### Task 3: связка прокрутки в `app.js`

**Files:** Modify `bridge/web/app.js:82-91, 341-392`; Test `bridge/test/web-app-wiring.test.js`.

**Interfaces:**
- Consumes: `CB.scrollPlan` (задача 2), `sessions[].scrollStep` (задача 1), `AndroidApp.scrollSensitivity()` (задача 4, может отсутствовать).
- Produces: `sendScroll(steps)` шлёт `CB.scrollSequence(mode, steps, col, row)` — без изменения формата.

- [ ] **Step 1: Тест связки:** заглушка `AndroidApp.scrollSensitivity = () => 2`; alt-буфер, сессия `scroll:'wheel', scrollStep:3`, cellHeight заглушки; `touchstart` y=100 → `touchmove` y=100+(3×h/2) → отправлен ровно один `scroll` с одним SGR 64; без `AndroidApp` тот же жест — ничего не отправлено; после смены заглушки на `() => 1` следующий жест использует 1 (Review Focus 2).
- [ ] **Step 2:** прогнать — падает.
- [ ] **Step 3:** реализовать: в `touchstart` — `sens = readSensitivity()` (`window.AndroidApp && typeof AndroidApp.scrollSensitivity === 'function'` → `Number(...)`, иначе 1, ошибка → 1); в `touchmove` — `CB.scrollPlan({ dy, cellHeight: cellSize().height, sensitivity: sens, buffer: term.buffer.active.type, mode, scrollStep, rows: term.rows })`; normal → `term.scrollLines(-steps)`, alternate → `sendScroll(steps)`; `ty += consumedPx`. `scrollStep`/`mode` — из `sessions.find(current)`.
- [ ] **Step 4:** `node --test test/web-app-wiring.test.js test/web-lib.test.js` → pass.
- [ ] **Step 5: Commit** `feat(web): прокрутка пальцем по scrollPlan и чувствительности (D-31)`.

### Task 4: настройка чувствительности в Android

**Files:** Create `android/app/src/main/java/com/q/claudebridge/ScrollPrefs.java`; Modify `MainActivity.java` (`showPcSettings` после блока «Фоновая связь», `AppBridge`); Test `android/app/src/test/java/com/q/claudebridge/ScrollPrefsTest.java`.

**Interfaces:**
- Produces: `ScrollPrefs.KEY = "scrollSensitivity"`, `ScrollPrefs.VALUES = {0.5f,0.75f,1f,1.5f,2f}`, `ScrollPrefs.LABELS = {"Очень низкая","Низкая","Обычная","Высокая","Очень высокая"}`, `static float sanitize(float v)` (не из VALUES → 1f); `AppBridge.scrollSensitivity()` → `double`.

- [ ] **Step 1: Тест** `ScrollPrefsTest`: `sanitize(1.5f)==1.5f`, `sanitize(0f)==1f`, `sanitize(3f)==1f`, `sanitize(Float.NaN)==1f`, длины VALUES и LABELS равны 5.
- [ ] **Step 2:** `.\gradlew.bat testDebugUnitTest --tests *ScrollPrefsTest` — падает.
- [ ] **Step 3:** реализовать `ScrollPrefs`; блок «Чувствительность прокрутки» (RadioGroup по образцу «Фоновая связь», подпись «Обычная — 1×», id до `addView`), `prefs.edit().putFloat(KEY, v)`; `@JavascriptInterface public double scrollSensitivity()` → `ScrollPrefs.sanitize(prefs.getFloat(KEY, 1f))`.
- [ ] **Step 4:** `testDebugUnitTest` → зелёный.
- [ ] **Step 5: Commit** `feat(android): регулятор чувствительности прокрутки (D-31)`.

### Task 5: `bridge/lib/stt-client.js`

**Files:** Create `bridge/lib/stt-client.js`; Test `bridge/test/stt-client.test.js`.

**Interfaces:**
- Produces:
  - `readSttConfig(config, log) -> { url: string|null, language: 'ru'|'en', timeoutMs, maxBytes, maxQueue }` (невалидный/не http(s) `sttUrl` → `url:null` + строка в log; числа — целые > 0, иначе дефолт).
  - `createSttClient(cfg) -> { queued(): number, transcribe(filePath): Promise<string> }`; отказ — `Error` с `code` ∈ `'notConfigured'|'unavailable'|'tooLong'|'timeout'|'failed'`.
  - `STT_ERRORS: { [code]: { status, text } }` — `notConfigured` 503 / «сервер распознавания не настроен», `unavailable` 502 / «сервер распознавания недоступен», `tooLong` 413 / «запись слишком длинная», `timeout` 504 / «таймаут распознавания», `failed` 500 / «не удалось распознать запись».

- [ ] **Step 1: Тесты** с поддельным сервером `http.createServer` на `127.0.0.1:0` (разбор multipart — поиск `name="file"` и `name="language"` в теле):
  - 200 `{"text":"привет"}` → `'привет'`; сервер получил `language=ru` и файл с байтами WAV;
  - первый ответ 429 `Retry-After: 1`, второй 200 → результат, два запроса, пауза ≥ 900 мс;
  - два `transcribe` одновременно → сервер видит не более одного запроса одновременно (счётчик активных);
  - сервер закрыт (порт без слушателя) → `code 'unavailable'`;
  - 503 → `'unavailable'`; 413 → `'tooLong'`; 500 → `'failed'`;
  - сервер не отвечает, `timeoutMs: 300` → `'timeout'`;
  - `readSttConfig({ sttUrl: 'ftp://x' })` → `url:null`; `{}` → дефолты Global Constraints; `sttLanguage:'de'` → `'ru'`.
- [ ] **Step 2:** прогнать — падают.
- [ ] **Step 3:** реализовать: FIFO-цепочка промисов (один в полёте); `fetch(url, { method:'POST', body: FormData(file=Blob(readFile, 'audio/wav'), 'audio.wav'; language), signal: AbortSignal.timeout(остаток) })`; 429 → `Retry-After` (секунды, по умолчанию 1, не дальше дедлайна); дедлайн отсчитывается от вызова `transcribe`; `queued()` — ожидающие + в полёте.
- [ ] **Step 4:** `node --test test/stt-client.test.js` → pass.
- [ ] **Step 5: Commit** `feat(bridge): stt-client - пересылка записи на STT-сервер (D-32)`.

### Task 6: `/stt` моста на `stt-client`, удаление `stt.py`

**Files:** Modify `bridge/server.js:641-702, 959-1009`, `bridge/config.example.json`; Delete `bridge/stt.py`; Test `bridge/test/server-robust.test.js:34-71`, `bridge/test/server-net.test.js:52-57`, new `bridge/test/server-stt.test.js`.

**Interfaces:**
- Consumes: `readSttConfig`, `createSttClient`, `STT_ERRORS` (задача 5).

- [ ] **Step 1: Тесты** `server-stt.test.js` (мост через `helpers/bridge`, поддельный STT-сервер, `sttUrl` в конфиге): WAV от устройства → 200 `{text}`; без токена → 401; тело `ftyp…` (m4a) → 415 `{error}` (Review Focus 5); тело > `sttMaxBytes` (конфиг 2048) → 413; STT-сервер выключен → 502 «сервер распознавания недоступен», затем `/health` жив и после запуска сервера следующий запрос → 200 (Review Focus 3). `server-robust`: заменить python-кейс на «`sttUrl` указывает на закрытый порт → 502, мост жив». `server-net`: `cfg.sttUrl` = дефолт, ключей `sttPython*` нет.
- [ ] **Step 2:** прогнать — падают.
- [ ] **Step 3:** реализовать: удалить воркер (`sttProc`, `ensureStt`, `transcribe`, `STT_PYTHON*`) и `stt.py`; `const STT = readSttConfig(CONFIG, console.log)`, `const sttClient = createSttClient(STT)`; в `/stt`: 401 → `queued() >= maxQueue` 503 → запись во временный файл `cb-stt-*.wav` с лимитом `maxBytes` (413) → проверка первых 12 байт `RIFF`+`WAVE` (415 «нужна запись WAV — обновите приложение») → `transcribe` → 200 / `STT_ERRORS[code]`; лог `[stt] …` с деталью; временный файл удаляется всегда. `config.example.json`: ключи из Global Constraints вместо python-ключей.
- [ ] **Step 4:** `cd bridge; npm test` → `# fail 0`.
- [ ] **Step 5: Commit** `feat(bridge): /stt через STT-сервер, stt.py удалён (D-32)`.

### Task 7: запись WAV на телефоне и предел 300 с

**Files:** Create `android/app/src/main/java/com/q/claudebridge/WavWriter.java`; Modify `MainActivity.java:1003-1084` (`SttBridge`); Modify `bridge/web/lib.js` (константа), `bridge/web/app.js:821-853`; Test `android/app/src/test/java/com/q/claudebridge/WavWriterTest.java`, `bridge/test/web-app-wiring.test.js`.

**Interfaces:**
- Produces: `WavWriter(File f, int sampleRate, int channels)` + `write(byte[] buf, int len)` + `close()` (дописывает размеры RIFF/data); `static final int SAMPLE_RATE = 16000`; `CB.VOICE_MAX_SECONDS = 300`.

- [ ] **Step 1: Тесты.** `WavWriterTest`: после `write` 3200 байт и `close` файл = 44 + 3200 байт; байты 0–3 `RIFF`, 4–7 = 36+3200 (LE), 8–15 `WAVEfmt `, audioFormat 1, channels 1, sampleRate 16000, byteRate 32000, blockAlign 2, bits 16, `data`, размер 3200. Wiring: при `Date.now()` заглушки ≥ старт + 300 с тик вызывает `AndroidSTT.stop()` и показывает кнопки, подсказка содержит «5 минут».
- [ ] **Step 2:** прогнать оба — падают.
- [ ] **Step 3:** реализовать `WavWriter` (`RandomAccessFile`); `SttBridge.start()` — `AudioRecord(MIC, 16000, CHANNEL_IN_MONO, ENCODING_PCM_16BIT, max(minBuf, 3200))`, поток «stt-rec» читает и пишет в `WavWriter` до `stop`/`cancel` или 300 с данных; `stop()` — флаг + `join` потока + `close()`; `cancel()` — то же + удалить файл; `transcribe()` — `cache/stt.wav`, `MediaType.get("audio/wav")`. `voiceTick` в `app.js`: `≥ CB.VOICE_MAX_SECONDS` → `voiceRelease()` + подсказка «Достигнут предел записи — 5 минут. «Принять» — …».
- [ ] **Step 4:** `testDebugUnitTest` зелёный, `node --test test/web-app-wiring.test.js` → pass.
- [ ] **Step 5: Commit** `feat(android): запись WAV 16 кГц для STT-сервера (D-32)`.

### Task 8: документация, сборка, гейты

**Files:** `README.md`, `README.en.md`, `ARCHITECTURE.md` (§1, схема, §2 конфиг, `/stt`, §3.6, §5 SttBridge, §6.1–6.4), `Specs/bridge/BRIDGE_CORE.md` (таблица конфига), `Specs/shared/PROTOCOL.md` (`/stt`, `scrollStep`), `Specs/web/WEB_UI.md` (правило 5, переиспользуемое), `Specs/bridge/modules/AGENT_ADAPTERS.md` (`scrollStep`), `Specs/android/modules/WEBVIEW_GATEWAY.md` (`scrollSensitivity`, `SttBridge`), inventory «Статус реализации» (D-31, D-32 + коммиты), `mem:core`/`mem:windows-fork-status`.

- [ ] **Step 1:** обновить документы под сделанное (ссылки `file:line` — по факту).
- [ ] **Step 2:** `cd bridge; npm test` → `# fail 0`; `cd android; .\gradlew.bat testDebugUnitTest assembleDebug` → BUILD SUCCESSFUL; `node tools/check-specs.mjs` → `RESULT: PASS`; `node "%USERPROFILE%/.agents/skills/knowledge-system/bin/ks.mjs" lint` — без новых ошибок.
- [ ] **Step 3: Commit** `docs: прокрутка D-31 и голос D-32 - README, ARCHITECTURE, статус` (только отслеживаемые файлы).
