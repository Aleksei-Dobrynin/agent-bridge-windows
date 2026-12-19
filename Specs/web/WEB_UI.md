---
title: "Web-UI терминала (bridge/web) — общий клиент для браузера ПК и WebView телефона"
level: L2
type: pattern
stack: web
parent: ../bridge/BRIDGE_CORE.md
related: [../android/ANDROID_CORE.md, ../shared/PROTOCOL.md, ../shared/SECURITY_MODEL.md]
sources:
  - bridge/web/index.html
  - bridge/web/app.js
  - bridge/web/lib.js
  - bridge/web/style.css
  - android/app/build.gradle
  - bridge/test/web-lib.test.js
  - bridge/test/web-app-wiring.test.js
  - ARCHITECTURE.md
  - docs/specs/2026-10-31-windows-opencode-adaptation-inventory.md
status: draft
updated: 2026-12-09
last-reviewed: 2026-12-09
---

# Web-UI терминала (`bridge/web/`)

> **Когда читать:** когда трогаешь `bridge/web/*` (терминал xterm, прокрутку и выделение пальцем, вкладки,
> ввод, уведомления, полосу запросов, диалог подтверждения, диалог новой сессии) или его копию в Android
> assets. Родитель: [`../bridge/BRIDGE_CORE.md`](../bridge/BRIDGE_CORE.md) · стек: `web`.

Один и тот же клиент работает в двух окружениях: в браузере ПК (страница с моста после входа по одноразовой
ссылке, владелец) и в WebView приложения (страница из assets через `LocalGateway`, устройство). Окружение
определяется по `window.AndroidApp`. Файлы: `index.html` (разметка, CSP), `app.js` (DOM + WebSocket),
`lib.js` (чистые функции `window.CB`), `style.css`. Протокол WS — [`../shared/PROTOCOL.md`](../shared/PROTOCOL.md).

## 2. Правила

> **Правило.** Источник правды — `bridge/web/`; `android/app/src/main/assets/web/` — копия, которую Gradle
> перезаписывает на `preBuild` (`syncWebAssets` — `bridge/web`, `syncVendorAssets` — xterm из `node_modules`).
> Копию руками не править; после правки `bridge/web` копия обновится сборкой Android.
> **Почему.** ARCHITECTURE §6: интерфейс приложения живёт и при выключенном ПК; один код — одно поведение.
> ✅ правка `bridge/web/app.js` + `gradlew assembleDebug` — ❌ правка `assets/web/app.js`.
> **Эталон:** `android/app/build.gradle:67-77`.

> **Правило.** Логика без DOM — в `lib.js` (UMD: `window.CB` в браузере, `require()` в `node:test`) с тестом
> в `web-lib.test.js`; `app.js` — только DOM, WebSocket и связывание; связка с DOM проверяется заглушкой в
> `web-app-wiring.test.js`.
> **Почему.** Ручные сценарии на телефоне агент не выполнит (PROCESS) — проверяемое должно быть в node.
> ✅ новая чистая функция → `lib.js` + экспорт в `return { … }` + тест — ❌ логика разбора в обработчике `onmessage`.
> **Эталон:** `bridge/web/lib.js:3-7`, `bridge/web/lib.js:212-215`.

| # | Правило | Почему | ❌ / ✅ | Эталон |
|---|---------|--------|--------|--------|
| 1 | Окружение — только по `window.AndroidApp`: WS-адрес `AndroidApp.wsUrl()` (локальный ws-прокси с пиннингом), иначе `wss://<location.host>/ws`; копирование/вставка — `AndroidApp.copyText/pasteText`, иначе `navigator.clipboard`; настройки — `AndroidApp.openSettings()`, иначе WS-диалог `devices` | ARCHITECTURE §6, §11 «Открытие терминала»; токен в WebView подставляет прокси | ❌ ветвление по User-Agent, токен в JS — ✅ `bridgeWsUrl()` | `bridge/web/app.js:504-512`, `bridge/web/app.js:432-435`, `bridge/web/app.js:953-962` |
| 2 | Любой вводимый человеком текст — вставка (кнопка, поле, терминал), поле сообщения, результат голосового ввода — через `CB.filterPaste` (вырезает C0/C1, `\p{Cf}`, нормализует переводы строк) | L-10 (ESC/CSI из буфера не должны управлять TUI), ревью M-2 | ❌ `send({type:'input', data: inp.value})` — ✅ `CB.filterPaste(inp.value)` | `bridge/web/lib.js:10-17`, `bridge/web/app.js:459`, `bridge/web/app.js:814` |
| 3 | Пока xterm проигрывает `scrollback`, `term.onData` ничего не отправляет (`replayGate`, страховочный таймер 15 с) | D-19.1: автоответы xterm (DA, CPR, OSC…) из буфера закрывали бы запрос разрешения | ❌ отправлять `onData` безусловно — ✅ `if (replay.active()) return` | `bridge/web/app.js:43-47`, `bridge/web/app.js:549-558` |
| 4 | Размер PTY: клиент только **предлагает** `resize`; локальный терминал следует `resized`/`scrollback` от моста | ARCHITECTURE §6.1: «владелец размера» — тот, кто печатает | ❌ `term.resize` по своему окну — ✅ `refit()` → `send({type:'resize'})` | `bridge/web/app.js:69-75`, `bridge/web/app.js:559-561` |
| 5 | Прокрутка альтернативного экрана — способом из `sessions[].scroll` (`wheel` → SGR 64/65 в центр экрана, иначе PageUp/PageDown), ≤ 10 шагов, сообщением `scroll` (не `input`); число шагов от пальца — только `CB.scrollPlan` (строка = высота ячейки / чувствительность; шаг колеса = `sessions[].scrollStep` строк, PageUp/PageDown = экран; остаток копится, без инерции); чувствительность — `AndroidApp.scrollSensitivity()` в `touchstart`, в браузере 1 | D-10 (ConPTY не пересылает режим мыши); `scroll` не меняет владельца размера; D-31 | ❌ `Math.trunc(dy / ch)` в обработчике — ✅ `CB.scrollPlan({…})` + `CB.scrollSequence(mode, …)` | `bridge/web/app.js:82-103`, `bridge/web/app.js:400-410`, `bridge/web/lib.js:23-49` |
| 6 | Новая сессия — `CB.buildCreate`: только id агента (`null` = по умолчанию) и id опций со значением `true`; `createConflict` → вопрос и `attach` к живой или повтор с `force:true` | P-3 (телефон не передаёт команду/`args`), D-5, D-7, D-22.4 | ❌ `args`/`command` с клиента — ✅ `buildCreate(agent, checked, cwd)` | `bridge/web/lib.js:55-59`, `bridge/web/app.js:1050-1073` |
| 7 | Ответ на запрос разрешения — только семантический `reply` (`CB.buildReply`) из `#reqbar`: кнопки — только у `notify{event:'request'}` с непустым `choices`, подписи — как прислал мост; кнопки «взводятся» через 500 мс после смены верхнего запроса; один `reply` в полёте | D-4, D-23.6, D-24, ревью I-1 (двойной тап) | ❌ слать клавиши `1`/`2`/Esc за ответ — ✅ `requests.top(current)` + `reqArm.accept` | `bridge/web/app.js:677-723`, `bridge/web/lib.js:139-189` |
| 8 | После обрыва WS открытые запросы забываются (`requests.reconnect()`), кнопки прячутся; мост повторит запросы после переподключения, повтор не сигналит | D-20, ревью M-3 | ❌ показывать кнопки без связи — ✅ `onclose` → `reconnect()` | `bridge/web/app.js:518-525`, `bridge/web/app.js:600-609` |
| 9 | Диалог подтверждения (`confirmRequest`, только у устройства): крупный 4-значный `checkCode`, фокус на «Отклонить», «Разрешить» активна через 700 мс, Esc/«назад» = отказ; `confirmClosed` и обрыв WS закрывают диалог | D-13, D-22.3, D-22.5, ревью I-2 | ❌ молча закрыть диалог по Esc — ✅ `answerConfirm(false)` | `bridge/web/app.js:750-791`, `bridge/web/lib.js:93-97` |
| 10 | Выделение пальцем: долгое нажатие 500 мс, `preventDefault` на `touchstart` (иначе нативный long-press Android съедает жест), два ползунка `selh`, автоскролл у краёв (`AUTOSCROLL_ZONE = 48`), в альтернативном экране — `detectShift` | ARCHITECTURE §6.2 | ❌ `{ passive: true }` на `touchstart` терминала — ✅ перехват жеста целиком | `bridge/web/app.js:355-382`, `bridge/web/app.js:182-196`, `bridge/web/app.js:225` |
| 11 | Данные моста в DOM — только через `textContent` (`innerHTML = ''` — лишь очистка контейнера) | ARCHITECTURE §8 «Кража токена через XSS в WebView» | ❌ `el.innerHTML = m.message` — ✅ `el.textContent = …` | `bridge/web/app.js:691`, `bridge/web/app.js:980` |
| 12 | Скрипты — только `'self'` (CSP в `<meta>` и заголовком моста): без inline-скриптов и CDN; xterm — из `/vendor/*`, который мост отдаёт из `node_modules` | P-10 (защита в глубину), ARCHITECTURE §3.3 «Заголовки безопасности» | ❌ `<script>…</script>`, `onclick="…"` в HTML — ✅ `addEventListener` в `app.js` | `bridge/web/index.html:8`, `bridge/server.js:95-110` |
| 13 | Кнопки агента (D-34) — строка `#agentKeys` над панелью клавиш из `sessions[].keys` текущей сессии (`CB.agentKeys`), без кнопок скрыта, много — листается вбок; нажатие — только `key{id, keyId}`, последовательности у клиента нет; строка рисуется до `viewport()` в `attach`, смена её видимости по `sessions` → `refit()` | D-34: знание об агенте — в адаптере, клиент от агента не зависит; строка отнимает высоту у терминала | ❌ `if (s.agent === 'opencode')`, `input` с байтами кнопки — ✅ `renderAgentKeys()` | `bridge/web/app.js:639`, `bridge/web/lib.js:63` |

## 3. Переиспользуемое (обязан использовать)

| Компонент | Где | Когда |
|---|---|---|
| `filterPaste` | `bridge/web/lib.js:10` | любой текст человека → PTY |
| `scrollSequence` | `bridge/web/lib.js:23` | прокрутка альтернативного экрана |
| `scrollPlan` | `bridge/web/lib.js:36` | шаги прокрутки от сдвига пальца (D-31) |
| `VOICE_MAX_SECONDS` | `bridge/web/lib.js:51` | предел записи голоса (300 с, D-32) |
| `buildCreate`, `buildReply` | `bridge/web/lib.js:55`, `bridge/web/lib.js:187` | сообщения `create` и `reply` |
| `requestStore`, `armGuard`, `boundedSet` | `bridge/web/lib.js:139`, `bridge/web/lib.js:195`, `bridge/web/lib.js:78` | открытые запросы, защита от двойного тапа, память о виденных id |
| `replayGate` | `bridge/web/lib.js:122` | подавление ввода при проигрывании буфера |
| `agentKeys` | `bridge/web/lib.js:63` | кнопки агента текущей сессии (D-34) |
| `confirmPrompt`, `confirmStatusText`, `isCheckCode`, `errorText`, `notifyTitle` | `bridge/web/lib.js:62-117` | тексты диалогов, баннеров и уведомлений |
| `send()` (тип без `id` — только из `NO_ID_TYPES`) | `bridge/web/app.js:613-618` | любая отправка в WS |

## 4. Эталонные реализации

| Паттерн | Эталон (`file:line`) |
|---|---|
| Полоса запросов `#reqbar` | `bridge/web/app.js:683-710` |
| Диалог подтверждения с «вооружением» | `bridge/web/app.js:755-787` |
| Голосовой ввод: долгое нажатие 350 мс, захват указателя, автостоп на `VOICE_MAX_SECONDS` | `bridge/web/app.js:841-850`, `bridge/web/app.js:929-949` |
| Уведомление: баннер, вибрация, бип, Web Notification при скрытой вкладке | `bridge/web/app.js:725-744` |
| Тесты | `bridge/test/web-lib.test.js`, `bridge/test/web-app-wiring.test.js` |

## 5. Текущее состояние / долг

- `@xterm/addon-fit` не подключается (`bridge/web/index.html:106-108`):
  размер считает свой `viewport()` через внутреннее `term._core._renderService` с запасным 8×17
  (`bridge/web/app.js:53-67`); мост и Gradle при этом отдают/копируют `addon-fit.js`.
- CSP: заголовок моста — `connect-src 'self'` (`bridge/server.js:105`), а `<meta>` в `index.html` разрешает
  `ws://127.0.0.1:*` и `wss://127.0.0.1:*` (для шлюза WebView).
- Копия в `android/app/src/main/assets/web/` отслеживается git: после правки `bridge/web` без сборки Android
  копии расходятся (на 2026-10-31 файлы идентичны).
- Известные ограничения (ARCHITECTURE §12): два одновременных подтверждения — показывается последнее (D-22.5);
  в `#reqbar` — кнопки одного верхнего запроса, остальные счётчиком «+N» (D-24).
- Ручные сценарии на телефоне (выделение, подтверждения, кнопки запросов) не пройдены на устройстве
  (подплан 3, задача 11; ARCHITECTURE §12) — проверено только тестами node и отладочной сборкой. Прокрутка
  пальцем с регулятором чувствительности (D-31) и кнопки агента (D-34) проверены пользователем на телефоне
  2026-12-19 (debug-APK).

## 6. Open Questions

- Необсуждённых вопросов по срезу в источниках не зафиксировано.

## 7. Навигация

> ⬆ Родитель: [`../bridge/BRIDGE_CORE.md`](../bridge/BRIDGE_CORE.md)
> ↔ Related: [`../android/ANDROID_CORE.md`](../android/ANDROID_CORE.md), [`../shared/PROTOCOL.md`](../shared/PROTOCOL.md), [`../shared/SECURITY_MODEL.md`](../shared/SECURITY_MODEL.md)
> 📎 Pointers: `ARCHITECTURE.md §6` (терминал, прокрутка, сессии, голос), `§7.1`, `§11`, `§12`;
> `docs/superpowers/plans/2026-10-31-clients.md` (подплан 3); inventory D-4, D-10, D-13, D-19.1, D-20, D-22, D-24, P-3, L-10
