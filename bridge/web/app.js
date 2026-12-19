'use strict';
/* global Terminal, FitAddon, CB */

const $ = (s) => document.querySelector(s);
const ESC = '\x1b';
const KEYS = {
  esc: ESC,
  tab: '\t',
  shifttab: ESC + '[Z',
  up: ESC + '[A',
  down: ESC + '[B',
  left: ESC + '[D',
  right: ESC + '[C',
  enter: '\r',
  ctrlc: '\x03',
};

let ws = null;
let sessions = [];
let projects = [];
let agents = [];          // D-5: [{ id, name, options:[{id,label,type}], scroll }] от моста
let defaultAgent = null;
let lastCreate = null;    // последний create — для повтора с force после createConflict
// M-8: localStorage может быть недоступен (приватный режим, запрет хранилища) — без исключений
function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch { /* нет хранилища */ } }
let current = lsGet('currentSession') || null;
let reconnectDelay = 500;
let audioCtx = null;

// ------------------------------------------------------------ terminal

const term = new Terminal({
  fontSize: 13,
  fontFamily: 'Menlo, monospace',
  theme: { background: '#0b1120' },
  cursorBlink: true,
  scrollback: 10000,
});
term.open($('#terminal'));

// D-19.1: ответы xterm на запросы терминала из проигрываемого буфера — не ввод человека
const replay = CB.replayGate();
term.onData((data) => {
  if (replay.active()) return;
  send({ type: 'input', id: current, data });
});

// Локальный терминал зеркалит фактический размер PTY (сообщает сервер).
// Свои размеры мы только "предлагаем" — сервер применит их, когда мы печатаем.
const wrap = $('#termwrap');

function cellSize() {
  try {
    const c = term._core._renderService.dimensions.css.cell;
    if (c.width && c.height) return c;
  } catch {}
  return { width: 8, height: 17 };
}

function viewport() {
  const c = cellSize();
  return {
    cols: Math.max(20, Math.floor((wrap.clientWidth - 8) / c.width)),
    rows: Math.max(8, Math.floor((wrap.clientHeight - 8) / c.height)),
  };
}

const refit = () => {
  if (!current) return;
  const v = viewport();
  send({ type: 'resize', id: current, cols: v.cols, rows: v.rows });
};
window.addEventListener('resize', refit);
if (window.visualViewport) window.visualViewport.addEventListener('resize', refit);

// Прокрутка пальцем.
// Обычный буфер (bash и т.п.) — листаем scrollback xterm.
// Альтернативный экран (TUI агента) — способ объявляет адаптер агента в sessions[].scroll
// (D-10): системный ConPTY не пересылает включение режима мыши, поэтому
// term.modes.mouseTrackingMode здесь не годится.
function currentScroll() {
  const s = current && sessions.find((x) => x.id === current);
  return { mode: s && s.scroll === 'wheel' ? 'wheel' : 'pageKeys', scrollStep: s && s.scrollStep };
}

function sendScroll(steps) {
  if (!current) return;
  const col = Math.max(1, Math.round(term.cols / 2));
  const row = Math.max(1, Math.round(term.rows / 2));
  const data = CB.scrollSequence(currentScroll().mode, steps, col, row);
  // 'scroll' — как input, но не переключает "владельца размера" PTY
  if (data) send({ type: 'scroll', id: current, data });
}

// D-31: чувствительность прокрутки — из нативных настроек телефона; в браузере ПК — 1
function readSensitivity() {
  try {
    const app = window.AndroidApp;
    if (app && typeof app.scrollSensitivity === 'function') return Number(app.scrollSensitivity());
  } catch {}
  return 1;
}

// ------------------------------------------- выделение текста в терминале
// Как в текстовых полях: долгое нажатие выделяет слово под пальцем, по краям
// появляются два ползунка — каждый можно тянуть отдельно, посимвольно.

const sel = {
  active: false,
  a: null, // {line, col} — начало (инвариант: a <= b)
  b: null, // {line, col} — конец (включительно)
};
const handleEnd = { A: 'a', B: 'b' }; // какой ползунок ведёт какой конец

function cmpPos(p, q) { return (p.line - q.line) || (p.col - q.col); }

// позиция ячейки буфера под координатами экрана
function posAt(clientX, clientY) {
  const rect = term.element.getBoundingClientRect();
  const c = cellSize();
  const col = Math.max(0, Math.min(Math.floor((clientX - rect.left) / c.width), term.cols - 1));
  const bu = term.buffer.active;
  const line = Math.max(0, Math.min(
    bu.viewportY + Math.floor((clientY - rect.top) / c.height), bu.length - 1));
  return { line, col };
}

// слово (непрерывный непробельный кусок) вокруг позиции
function wordAt(pos) {
  const lineObj = term.buffer.active.getLine(pos.line);
  const text = lineObj ? lineObj.translateToString() : '';
  const isW = (ch) => !!ch && /\S/.test(ch);
  let s = pos.col;
  let e = pos.col;
  if (isW(text[pos.col])) {
    while (s > 0 && isW(text[s - 1])) s--;
    while (e < term.cols - 1 && isW(text[e + 1])) e++;
  }
  return { a: { line: pos.line, col: s }, b: { line: pos.line, col: e } };
}

// Перетаскивание ползунков — через document: события не теряются,
// даже если палец уехал с ползунка или под другие элементы.
let dragH = null; // { h, id }

function makeHandle() {
  const h = document.createElement('div');
  h.className = 'selh hidden';
  wrap.appendChild(h);
  h.addEventListener('pointerdown', (e) => {
    if (!sel.active) return;
    e.preventDefault();
    e.stopPropagation();
    dragH = { h, id: e.pointerId };
    try { h.setPointerCapture(e.pointerId); } catch {}
  });
  return h;
}
const selhA = makeHandle();
const selhB = makeHandle();

function dragMoveTo(clientX, clientY) {
  // ползунок висит под строкой: целимся на строку выше пальца
  const p = posAt(clientX, clientY - 12 - cellSize().height / 2);
  const key = dragH.h === selhA ? 'A' : 'B';
  sel[handleEnd[key]] = p;
  if (cmpPos(sel.a, sel.b) > 0) {
    // концы поменялись местами — палец теперь ведёт другой конец
    const t = sel.a; sel.a = sel.b; sel.b = t;
    const o = handleEnd.A; handleEnd.A = handleEnd.B; handleEnd.B = o;
  }
  applySelection();
}

// Автоскролл: палец/ползунок у верхнего или нижнего края терминала листает
// историю, выделение тянется следом. Работает и при растягивании тем же
// пальцем после долгого нажатия, и при перетаскивании ползунков.
// В обычном буфере листаем scrollback xterm; в альтернативном экране
// (Claude Code TUI) шлём приложению колесо мыши — контент прокручивается
// под выделением, копируется то, что подсвечено на экране.
const AUTOSCROLL_ZONE = 48;
let autoTimer = null;
let lastDragXY = null;
let autoMode = null; // 'handle' — тянем ползунок, 'press' — палец после long-press

function stopAutoScroll() {
  if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
  autoMode = null;
  altBusy = false;
}

function autoScrollDir(y) {
  const r = wrap.getBoundingClientRect();
  if (y < r.top + AUTOSCROLL_ZONE) return -1;
  if (y > r.bottom - AUTOSCROLL_ZONE) return 1;
  return 0;
}

// растягивание выделения пальцем после долгого нажатия.
// Якорь — исходное слово (pressWord); палец лишь расширяет выделение в свою
// сторону, само слово всегда остаётся внутри. Так при автоскролле вверх
// нижняя граница (якорь) не теряется.
let pressWord = null;
function pressMoveTo(x, y) {
  if (!pressWord) return;
  const p = posAt(x, y);
  sel.a = cmpPos(p, pressWord.a) < 0 ? p : { line: pressWord.a.line, col: pressWord.a.col };
  sel.b = cmpPos(p, pressWord.b) > 0 ? p : { line: pressWord.b.line, col: pressWord.b.col };
  applySelection();
}

// снимок видимых строк — чтобы понять, на сколько TUI сдвинул контент
function viewportSnapshot() {
  const b = term.buffer.active;
  const out = [];
  for (let i = 0; i < term.rows; i++) {
    const l = b.getLine(b.viewportY + i);
    out.push(l ? l.translateToString().trim() : '');
  }
  return out;
}

// на сколько строк сместился контент между снимками (0 — не понять)
function detectShift(prev, next, dir) {
  let best = 0;
  let bestScore = 0;
  for (let s = 1; s <= 6; s++) {
    let match = 0;
    let total = 0;
    for (let i = 0; i < prev.length; i++) {
      const j = dir < 0 ? i + s : i - s;
      if (j < 0 || j >= next.length || !prev[i]) continue;
      total++;
      if (prev[i] === next[j]) match++;
    }
    const score = total ? match / total : 0;
    if (score > bestScore) { bestScore = score; best = s; }
  }
  return bestScore >= 0.5 ? best : 0;
}

let altBusy = false; // ждём перерисовку TUI после посланного колеса

function followFinger() {
  if (!lastDragXY || !sel.active) return;
  if (autoMode === 'handle' && dragH) dragMoveTo(lastDragXY.x, lastDragXY.y);
  else if (autoMode === 'press') pressMoveTo(lastDragXY.x, lastDragXY.y);
}

function autoStep() {
  if (!sel.active || !lastDragXY) { stopAutoScroll(); return; }
  if (autoMode === 'handle' && !dragH) { stopAutoScroll(); return; }
  const d = autoScrollDir(lastDragXY.y);
  if (!d) { stopAutoScroll(); return; }
  if (term.buffer.active.type === 'alternate') {
    // Историей управляет сам TUI (Claude Code): шлём колесо, а после его
    // перерисовки сдвигаем выделение на столько же строк — оно остаётся
    // «приклеенным» к тексту, пока тот не уедет за пределы экрана.
    if (altBusy) return;
    altBusy = true;
    const prev = viewportSnapshot();
    sendScroll(-d);
    setTimeout(() => {
      altBusy = false;
      if (!sel.active) return;
      const s = detectShift(prev, viewportSnapshot(), d);
      if (s) {
        const shift = d < 0 ? s : -s;
        const maxL = term.buffer.active.length - 1;
        const mv = (p) => { p.line = Math.max(0, Math.min(p.line + shift, maxL)); };
        mv(sel.a);
        mv(sel.b);
        if (pressWord) { mv(pressWord.a); mv(pressWord.b); }
      }
      followFinger();
      applySelection();
    }, 250);
    return;
  }
  term.scrollLines(d);
  followFinger(); // конец выделения остаётся под пальцем, захватывая прокрученное
}

function ensureAutoScroll(mode, x, y) {
  lastDragXY = { x, y };
  autoMode = mode;
  const dir = autoScrollDir(y);
  if (dir && !autoTimer) autoTimer = setInterval(autoStep, 100);
  else if (!dir) stopAutoScroll();
}

document.addEventListener('pointermove', (e) => {
  if (!dragH || e.pointerId !== dragH.id || !sel.active) return;
  e.preventDefault();
  dragMoveTo(e.clientX, e.clientY);
  ensureAutoScroll('handle', e.clientX, e.clientY);
}, { passive: false });
document.addEventListener('pointerup', (e) => {
  if (dragH && e.pointerId === dragH.id) { dragH = null; stopAutoScroll(); }
});
document.addEventListener('pointercancel', (e) => {
  if (dragH && e.pointerId === dragH.id) { dragH = null; stopAutoScroll(); }
});

function applySelection() {
  if (!sel.active) return;
  const len = (sel.b.line - sel.a.line) * term.cols + (sel.b.col - sel.a.col) + 1;
  term.select(sel.a.col, sel.a.line, Math.max(1, len));
  positionHandles();
}

function positionHandles() {
  const c = cellSize();
  const termRect = term.element.getBoundingClientRect();
  const wrapRect = wrap.getBoundingClientRect();
  const vy = term.buffer.active.viewportY;
  const baseX = termRect.left - wrapRect.left + wrap.scrollLeft;
  const baseY = termRect.top - wrapRect.top + wrap.scrollTop;
  const place = (h, p, endEdge) => {
    const vis = sel.active && p.line >= vy && p.line < vy + term.rows;
    h.classList.toggle('hidden', !vis);
    if (!vis) return;
    h.style.left = (baseX + (p.col + (endEdge ? 1 : 0)) * c.width) + 'px';
    h.style.top = (baseY + (p.line - vy + 1) * c.height) + 'px';
  };
  const hStart = handleEnd.A === 'a' ? selhA : selhB;
  const hEnd = hStart === selhA ? selhB : selhA;
  place(hStart, sel.a, false);
  place(hEnd, sel.b, true);
}

function clearSel() {
  sel.active = false;
  term.clearSelection();
  selhA.classList.add('hidden');
  selhB.classList.add('hidden');
  hideSelBar();
}

// выделение «едет» вместе с прокруткой и пересчётом размера
term.onScroll(() => { if (sel.active) positionHandles(); });
term.onResize(() => { if (sel.active) clearSel(); });

// Прокрутка пальцем + долгое нажатие (выделение слова).
(() => {
  let ty = null;
  let tx = null;
  let sy = null; // точка касания: порог «палец поехал» — от неё, а не от сдвигаемого якоря ty
  let selTimer = null;
  let dragSel = false; // тем же пальцем после долгого нажатия тянем конец
  let sens = 1; // D-31: читается в начале жеста — смена настройки действует со следующего
  const el = term.element;

  el.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    // перехватываем жест целиком: иначе нативный long-press Android
    // «съедает» палец (touchcancel) и растягивание выделения обрывается
    e.preventDefault();
    ty = e.touches[0].clientY;
    tx = e.touches[0].clientX;
    sy = ty;
    sens = readSensitivity();
    if (sel.active) clearSel(); // тап по терминалу снимает выделение
    dragSel = false; // прошлый жест мог оборваться без touchend
    clearTimeout(selTimer);
    const x = tx;
    const y = ty;
    selTimer = setTimeout(() => {
      dragSel = true;
      sel.active = true;
      handleEnd.A = 'a';
      handleEnd.B = 'b';
      const w = wordAt(posAt(x, y));
      sel.a = w.a;
      sel.b = w.b;
      pressWord = { a: w.a, b: w.b }; // фиксированный якорь на всё время жеста
      applySelection();
      showSelBar();
      if (navigator.vibrate) navigator.vibrate(30);
    }, 500);
  }, { passive: false });

  el.addEventListener('touchmove', (e) => {
    if (ty == null) return;
    const cy = e.touches[0].clientY;
    const cx = e.touches[0].clientX;
    const dy = cy - ty;
    const dx = cx - tx;
    if (dragSel && sel.active) {
      // продолжение долгого нажатия: ведём конец выделения (+автоскролл у краёв)
      pressMoveTo(cx, cy);
      ensureAutoScroll('press', cx, cy);
      e.preventDefault();
      return;
    }
    // палец ощутимо поехал — это скролл, а не долгое нажатие
    // ty сдвигается после каждой строки (D-31: при высокой чувствительности строка < 12 px) —
    // поэтому вертикальный порог считается от точки касания
    if (Math.abs(dx) > 12 || Math.abs(cy - sy) > 12) clearTimeout(selTimer);
    if (Math.abs(dx) > Math.abs(dy)) return;
    const alt = term.buffer.active.type === 'alternate';
    const { mode, scrollStep } = currentScroll();
    const plan = CB.scrollPlan({ dy, cellHeight: cellSize().height, sensitivity: sens,
      buffer: alt ? 'alternate' : 'normal', mode, scrollStep, rows: term.rows });
    if (plan.steps) {
      if (alt) sendScroll(plan.steps);
      else term.scrollLines(-plan.steps);
      ty += plan.consumedPx; // остаток пути копится
    }
    e.preventDefault();
  }, { passive: false });

  const endTouch = () => {
    clearTimeout(selTimer);
    ty = null;
    if (dragSel) stopAutoScroll();
    dragSel = false;
  };
  el.addEventListener('touchend', endTouch, { passive: true });
  el.addEventListener('touchcancel', endTouch, { passive: true });
})();

// -------------------------------------------------- копирование и вставка

function showSelBar() { $('#selbar').classList.remove('hidden'); }
function hideSelBar() { $('#selbar').classList.add('hidden'); }

$('#selCopy').addEventListener('click', () => {
  const text = term.getSelection();
  if (text) {
    if (typeof window.AndroidApp !== 'undefined' && window.AndroidApp.copyText) {
      window.AndroidApp.copyText(text);
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    banner('📋 Скопировано: ' + text.length + ' симв.');
  }
  clearSel();
});
$('#selCancel').addEventListener('click', clearSel);

function insertAtCursor(inp, text) {
  const s = inp.selectionStart == null ? inp.value.length : inp.selectionStart;
  const e = inp.selectionEnd == null ? inp.value.length : inp.selectionEnd;
  inp.value = inp.value.slice(0, s) + text + inp.value.slice(e);
  const np = s + text.length;
  try { inp.setSelectionRange(np, np); } catch { /* не критично */ }
  inp.focus();
}

$('#pasteBtn').addEventListener('click', async () => {
  let text = '';
  if (typeof window.AndroidApp !== 'undefined' && window.AndroidApp.pasteText) {
    text = window.AndroidApp.pasteText() || '';
  } else if (navigator.clipboard) {
    try { text = await navigator.clipboard.readText(); } catch { /* нет доступа */ }
  }
  text = CB.filterPaste(text); // L-10
  if (!text) { banner('📋 Буфер обмена пуст'); return; }
  // вставляем в поле ввода (в позицию курсора) — отправка отдельной кнопкой
  insertAtCursor($('#msg'), text);
});

// L-10: штатная вставка в поле ввода (меню долгого нажатия, Ctrl+V)
$('#msg').addEventListener('paste', (e) => {
  const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
  const clean = CB.filterPaste(text);
  if (clean === text) return;
  e.preventDefault();
  insertAtCursor(e.target, clean);
});

// L-10: вставка прямо в терминал (Ctrl+V / меню браузера на ПК): перехватываем
// на фазе захвата, до обработчика xterm, и вставляем очищенный текст
term.element.addEventListener('paste', (e) => {
  e.preventDefault();
  e.stopPropagation();
  const clean = CB.filterPaste(e.clipboardData ? e.clipboardData.getData('text/plain') : '');
  if (clean && current) term.paste(clean);
}, true);

// Кнопка «в конец»: появляется, когда мы пролистали вверх
const toBottom = $('#toBottom');
toBottom.addEventListener('click', () => term.scrollToBottom());
term.onScroll(() => {
  const b = term.buffer.active;
  toBottom.classList.toggle('hidden', b.viewportY >= b.baseY);
});
term.onWriteParsed(() => {
  const b = term.buffer.active;
  toBottom.classList.toggle('hidden', b.viewportY >= b.baseY);
});

// ------------------------------------------------------------ websocket

let reconnectTimer = null;
function scheduleReconnect() {
  if (reconnectTimer) return; // один цикл переподключения, не несколько
  reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, 10_000);
}

function bridgeWsUrl() {
  // внутри приложения страница живёт локально (assets), а к мосту ведёт
  // локальный ws-прокси с пиннингом TLS — адрес выдаёт приложение
  if (typeof window.AndroidApp !== 'undefined' && window.AndroidApp.wsUrl) {
    return window.AndroidApp.wsUrl();
  }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws`;
}

function connect() {
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) return; // уже подключаемся/подключены
  ws = new WebSocket(bridgeWsUrl());

  ws.onopen = () => {
    reconnectDelay = 500;
    setStatus('🟢'); // в панели показываем только индикатор, чтобы не занимать место
    // D-20: открытые запросы мост пришлёт заново сразу после sessions
    requests.reconnect();
    replying = null;
    renderRequest();
    if (current) attach(current, false);
  };

  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    switch (m.type) {
      case 'sessions':
        sessions = m.sessions;
        projects = m.projects || [];
        agents = Array.isArray(m.agents) ? m.agents : [];
        defaultAgent = m.defaultAgent || (agents[0] && agents[0].id) || null;
        requests.retain(sessions.filter((s) => s.alive).map((s) => s.id));
        renderRequest();
        renderTabs();
        if (current && !sessions.find((s) => s.id === current)) {
          current = sessions.length ? sessions[0].id : null;
          if (current) attach(current, true);
          else { document.body.classList.remove('has-session'); term.clear(); }
        }
        if (!current && sessions.length) attach(sessions[0].id, true);
        // D-34: набор кнопок мог смениться и без смены сессии — высота терминала тоже
        if (renderAgentKeys()) refit();
        break;
      case 'created':
        attach(m.id, true);
        break;
      case 'scrollback':
        term.reset();
        if (m.cols && m.rows) term.resize(m.cols, m.rows);
        {
          // колбэк — после разбора всего буфера; таймер — страховка, чтобы ввод не заблокировался
          const end = replay.begin();
          setTimeout(end, 15000);
          term.write(m.data, end);
        }
        break;
      case 'resized':
        if (m.id === current) term.resize(m.cols, m.rows);
        break;
      case 'output':
        if (m.id === current) term.write(m.data);
        break;
      case 'exit':
        if (m.id === current) term.write(`\r\n\x1b[31m[процесс завершён, код ${m.exitCode}]\x1b[0m\r\n`);
        break;
      case 'notify':
        onNotify(m);
        break;
      case 'requestClosed':
        onRequestClosed(m);
        break;
      case 'replyResult':
        onReplyResult(m);
        break;
      case 'devices':
        renderDevices(m);
        break;
      case 'createConflict':
        onCreateConflict(m);
        break;
      case 'error':
        banner(CB.errorText(m)); // M-7
        break;
      case 'confirmRequest':
        onConfirmRequest(m);
        break;
      case 'confirmClosed':
        if (m.confirmId === confirmShown) { confirmShown = null; $('#confirmDialog').close(); }
        break;
      case 'confirmPending':
      case 'confirmRequired':
      case 'confirmResult':
        banner(CB.confirmStatusText(m));
        break;
    }
  };

  ws.onclose = () => {
    setStatus('🔴 реконнект…');
    // ответить без связи нельзя; ожидающее подтверждение мост повторит после переподключения
    if (confirmShown) { confirmShown = null; $('#confirmDialog').close(); }
    // M-3: без связи кнопки запроса не работают — прячем; открытые запросы мост повторит (D-20)
    requests.reconnect();
    replying = null;
    renderRequest();
    scheduleReconnect();
  };
  ws.onerror = () => ws.close();
}

const NO_ID_TYPES = ['create', 'list', 'devices', 'confirm'];
function send(obj) {
  if (ws && ws.readyState === 1 && (obj.id || NO_ID_TYPES.includes(obj.type))) {
    ws.send(JSON.stringify(obj));
  }
}

function setStatus(t) { $('#status').textContent = t; }

// ------------------------------------------------------------ sessions ui

function attach(id, save) {
  current = id;
  if (save) lsSet('currentSession', id);
  document.body.classList.add('has-session');
  renderAgentKeys(); // до viewport(): строка кнопок агента отнимает высоту у терминала
  const v = viewport();
  send({ type: 'attach', id, cols: v.cols, rows: v.rows });
  renderTabs();
  renderRequest(); // запрос текущей сессии — в приоритете
}

/** D-34: строка кнопок агента текущей сессии над панелью клавиш; без кнопок — скрыта.
 *  true — строка появилась или исчезла (высота терминала изменилась). */
function renderAgentKeys() {
  const row = $('#agentKeys');
  const keys = CB.agentKeys(sessions, current);
  const wasShown = !row.classList.contains('hidden');
  row.innerHTML = '';
  for (const k of keys) {
    const b = document.createElement('button');
    b.textContent = k.label;
    b.addEventListener('click', () => { if (current) send({ type: 'key', id: current, keyId: k.id }); });
    row.appendChild(b);
  }
  row.classList.toggle('hidden', keys.length === 0);
  return wasShown !== keys.length > 0;
}

function renderTabs() {
  const tabs = $('#tabs');
  tabs.innerHTML = '';
  for (const s of sessions) {
    const b = document.createElement('button');
    b.className = 'tab' + (s.id === current ? ' active' : '') + (s.alive ? '' : ' dead');
    b.textContent = s.title;
    if (s.alive && (s.status === 'waiting' || s.status === 'working')) {
      const dot = document.createElement('span');
      dot.className = 'dot ' + s.status; // 🟠 ждёт ответа / 🔵 работает
      dot.textContent = ' ●';
      b.appendChild(dot);
    }
    b.onclick = () => { s.lastNotify = null; attach(s.id, true); };
    let t;
    b.oncontextmenu = (e) => { e.preventDefault(); askKill(s); };
    b.addEventListener('touchstart', () => { t = setTimeout(() => askKill(s), 700); }, { passive: true });
    b.addEventListener('touchend', () => clearTimeout(t));
    tabs.appendChild(b);
  }
}

function askKill(s) {
  // завершённые сессии мост сразу убирает из списка (dropSession) — предлагать нечего
  if (!s.alive) return;
  if (window.confirm(`Завершить сессию «${s.title}»?`)) send({ type: 'kill', id: s.id });
}

// ------------------------------------------------------------ notifications

function beep() {
  try {
    if (!audioCtx) return;
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.connect(g); g.connect(audioCtx.destination);
    o.frequency.value = 880; g.gain.value = 0.06;
    o.start(); o.stop(audioCtx.currentTime + 0.18);
  } catch {}
}

// ---- запросы разрешений агента: кнопки по choices → reply (D-4)

const requests = CB.requestStore();
let replying = null; // requestId, на который ушёл reply и ещё нет replyResult
// I-1: новый запрос под пальцем не одобряется вторым касанием двойного нажатия
const REQ_ARM_MS = 500;
const reqArm = CB.armGuard(REQ_ARM_MS);

function renderRequest() {
  const bar = $('#reqbar');
  const r = requests.top(current);
  if (!r) { reqArm.arm(null, Date.now()); bar.classList.add('hidden'); return; }
  if (reqArm.arm(r.requestId, Date.now())) setTimeout(renderRequest, REQ_ARM_MS + 20);
  const armed = reqArm.ready(Date.now());
  const more = requests.count() > 1 ? ` (+${requests.count() - 1})` : '';
  const text = $('#reqText');
  text.textContent = (r.title ? r.title + ': ' : '') + r.message + more;
  text.onclick = () => { if (r.id !== current) attach(r.id, true); };
  const box = $('#reqBtns');
  box.innerHTML = '';
  for (const c of r.choices) {
    const b = document.createElement('button');
    b.textContent = c.label; // подпись — как прислал мост (D-23.6)
    b.dataset.decision = c.id;
    b.disabled = !armed || replying === r.requestId;
    b.addEventListener('click', () => {
      if (replying) return; // двойное нажатие
      if (!reqArm.accept(r.requestId, Date.now())) return; // I-1: кнопки другого/только что показанного запроса
      replying = r.requestId;
      send(CB.buildReply(r, c.id));
      renderRequest();
    });
    box.appendChild(b);
  }
  bar.classList.remove('hidden');
}

function onRequestClosed(m) {
  if (requests.close(m.id, m.requestId) && replying === m.requestId) replying = null;
  renderRequest();
}

function onReplyResult(m) {
  if (m.requestId === replying) replying = null;
  if (m.ok) requests.close(m.id, m.requestId);
  else if (m.error === 'stale') { requests.close(m.id, m.requestId); banner('⚠ Запрос уже закрыт'); }
  else banner('⚠ Не удалось ответить — попробуйте ещё раз');
  renderRequest();
}

function onNotify(m) {
  // D-20: повтор открытого запроса (после переподключения) — только кнопки, без сигнала
  const r = requests.add(m);
  if (r) renderRequest();
  if (r === 'dup' || r === 'replayed') return;
  const text = m.title ? `${m.title}: ${m.message}` : m.message;
  const banner = $('#banner');
  banner.textContent = '🔔 ' + text;
  banner.classList.remove('hidden');
  banner.onclick = () => { banner.classList.add('hidden'); if (m.id) attach(m.id, true); };
  setTimeout(() => banner.classList.add('hidden'), 15_000);

  if (navigator.vibrate) navigator.vibrate([120, 60, 120]);
  beep();

  if (window.Notification && Notification.permission === 'granted' && document.hidden) {
    try { new Notification(CB.notifyTitle(sessions, m.id), { body: text }); } catch {} // M-9
  }
  renderTabs();
}

// ------------------------------------------------------------ подтверждения D-13
// Веб-интерфейс в WebView телефона — клиент сопряжённого устройства: получает confirmRequest.
// Браузеру владельца на ПК мост их не шлёт.

let confirmShown = null; // confirmId открытого диалога
const CONFIRM_ARM_MS = 700;
const confirmArm = CB.armGuard(CONFIRM_ARM_MS);
const confirmSeen = CB.boundedSet(500); // повтор после переподключения — без сигнала (M-5: последние 500)

function onConfirmRequest(m) {
  if (typeof m.confirmId !== 'string') return;
  confirmShown = m.confirmId;
  const p = CB.confirmPrompt(m);
  $('#confirmText').textContent = p.text;
  $('#confirmCode').textContent = p.code;
  $('#confirmCodeBox').classList.toggle('hidden', !p.code);
  const d = $('#confirmDialog');
  const wasOpen = d.open;
  if (!wasOpen) d.showModal();
  // I-2: «Разрешить» — не раньше чем через 700 мс после показа или смены запроса; фокус — на «Отклонить»
  if (confirmArm.arm(m.confirmId, Date.now(), !wasOpen)) {
    $('#confirmAllow').disabled = true;
    $('#confirmDeny').focus();
    setTimeout(updateConfirmAllow, CONFIRM_ARM_MS + 20);
  }
  if (confirmSeen.has(m.confirmId)) return;
  confirmSeen.add(m.confirmId);
  if (navigator.vibrate) navigator.vibrate([120, 60, 120]);
  beep();
}

function updateConfirmAllow() {
  $('#confirmAllow').disabled = !confirmArm.ready(Date.now());
}

function answerConfirm(allow) {
  // I-2: одобрение только вооружённого (показанного не менее 700 мс) запроса; отказ — всегда
  if (allow && !confirmArm.accept(confirmShown, Date.now())) return;
  if (confirmShown) send({ type: 'confirm', confirmId: confirmShown, allow });
  confirmShown = null;
  $('#confirmDialog').close();
}
$('#confirmAllow').addEventListener('click', () => answerConfirm(true));
$('#confirmDeny').addEventListener('click', () => answerConfirm(false));
// Esc / «назад» — отказ, а не «молча закрыть»
$('#confirmDialog').addEventListener('cancel', (e) => { e.preventDefault(); answerConfirm(false); });

// первый тап: разрешаем звук и спрашиваем разрешение на уведомления
document.body.addEventListener('pointerdown', function once() {
  document.body.removeEventListener('pointerdown', once);
  try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch {}
  if (window.Notification && Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
}, { once: true });

// ------------------------------------------------------------ controls

for (const btn of document.querySelectorAll('#keys button')) {
  btn.addEventListener('click', () => {
    const seq = KEYS[btn.dataset.key];
    if (seq && current) send({ type: 'input', id: current, data: seq });
  });
}

function sendMessage() {
  const inp = $('#msg');
  if (!current) return;
  const text = CB.filterPaste(inp.value); // M-2: поле могли заполнить в обход фильтра вставки
  if (text) send({ type: 'input', id: current, data: text });
  send({ type: 'input', id: current, data: '\r' });
  inp.value = '';
}
$('#msg').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sendMessage(); } });

// ------------------------------------------------------------ голосовой ввод
// Долгое нажатие на кнопку отправки: запись через нативный мост (AndroidSTT),
// распознавание — STT-сервер, куда запись пересылает мост (D-32). «Принять» кладёт
// текст в поле для правки, «Ввод» отправляет его в Claude сразу.

const voice = {
  el: $('#voice'),
  mic: $('#voiceMic'),
  timer: $('#voiceTimer'),
  hint: $('#voiceHint'),
  btns: $('#voiceBtns'),
  recording: false,
  pressTimer: null,
  suppressClick: false,
  tickTimer: null,
  startedAt: 0,
};

function voiceAvailable() { return typeof window.AndroidSTT !== 'undefined'; }

function voiceTick() {
  const s = Math.floor((Date.now() - voice.startedAt) / 1000);
  voice.timer.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  // D-32: предел STT-сервера — запись останавливается, как будто кнопку отпустили
  if (voice.recording && s >= CB.VOICE_MAX_SECONDS) {
    voiceRelease();
    voice.hint.textContent = 'Достигнут предел записи — 5 минут. «Принять» — текст в поле ввода, «Ввод» — сразу в Claude';
  }
}

function voiceBegin() {
  if (!voiceAvailable() || voice.recording) return;
  if (!window.AndroidSTT.start()) {
    banner('🎤 Нет доступа к микрофону — разрешите и попробуйте ещё раз');
    return;
  }
  voice.recording = true;
  voice.suppressClick = true;
  voice.startedAt = Date.now();
  voice.el.classList.remove('hidden');
  voice.el.classList.add('rec');
  voice.el.classList.remove('busy');
  voice.btns.classList.add('hidden');
  voice.hint.textContent = 'Говорите… отпустите кнопку, когда закончите';
  voiceTick();
  voice.tickTimer = setInterval(voiceTick, 500);
  if (navigator.vibrate) navigator.vibrate(40);
}

function voiceRelease() {
  if (!voice.recording) return;
  voice.recording = false;
  clearInterval(voice.tickTimer);
  window.AndroidSTT.stop();
  voice.el.classList.remove('rec');
  voice.hint.textContent = '«Принять» — текст в поле ввода, «Ввод» — сразу в Claude';
  voice.btns.classList.remove('hidden');
}

function voiceClose() {
  clearInterval(voice.tickTimer);
  voice.recording = false;
  voice.el.classList.add('hidden');
}

let voiceMode = 'accept';
function voiceTranscribe(mode) {
  voiceMode = mode;
  voice.btns.classList.add('hidden');
  voice.el.classList.add('busy');
  voice.hint.textContent = 'Аудио обрабатывается…';
  voice.mic.textContent = '⏳';
  window.AndroidSTT.transcribe();
}

window.sttResult = (text) => {
  voice.mic.textContent = '🎤';
  voiceClose();
  text = CB.filterPaste(text || '').trim(); // M-2: распознанный текст фильтруется, как вставка
  if (!text) { banner('🎤 Речь не распознана'); return; }
  if (voiceMode === 'send' && current) {
    send({ type: 'input', id: current, data: text });
    send({ type: 'input', id: current, data: '\r' });
  } else {
    const inp = $('#msg');
    inp.value = text;
    inp.focus();
  }
};

window.sttError = (msg) => {
  voice.mic.textContent = '🎤';
  voiceClose();
  banner('🎤 Ошибка распознавания: ' + msg);
};

function banner(text) {
  const b = $('#banner');
  b.textContent = text;
  b.classList.remove('hidden');
  b.onclick = () => b.classList.add('hidden');
  setTimeout(() => b.classList.add('hidden'), 6000);
}

$('#voiceCancel').addEventListener('click', () => { window.AndroidSTT.cancel(); voiceClose(); });
$('#voiceAccept').addEventListener('click', () => voiceTranscribe('accept'));
$('#voiceSend').addEventListener('click', () => voiceTranscribe('send'));

const sendBtn = $('#send');
sendBtn.addEventListener('contextmenu', (e) => e.preventDefault());
sendBtn.addEventListener('pointerdown', (e) => {
  voice.suppressClick = false;
  if (!voiceAvailable()) return;
  // захват указателя: палец может дрожать и уезжать с кнопки —
  // события всё равно приходят сюда, запись не оборвётся
  try { sendBtn.setPointerCapture(e.pointerId); } catch {}
  voice.pressTimer = setTimeout(voiceBegin, 350);
});
const endPress = (e) => {
  clearTimeout(voice.pressTimer);
  try { sendBtn.releasePointerCapture(e.pointerId); } catch {}
  if (voice.recording) voiceRelease();
};
sendBtn.addEventListener('pointerup', endPress);
sendBtn.addEventListener('pointercancel', endPress);
sendBtn.addEventListener('click', (e) => {
  if (voice.suppressClick) { e.preventDefault(); return; }
  sendMessage();
});

// ------------------------------------------------------------ devices dialog

$('#devBtn').addEventListener('click', () => {
  // в приложении все настройки (компьютеры + устройства) — нативный экран
  if (typeof window.AndroidApp !== 'undefined') {
    window.AndroidApp.openSettings();
    return;
  }
  $('#devList').textContent = 'Загрузка…';
  send({ type: 'devices' });
  $('#devDialog').showModal();
});
$('#devClose').addEventListener('click', () => $('#devDialog').close());

function renderDevices(m) {
  const box = $('#devList');
  box.innerHTML = '';
  if (!m.devices.length) {
    box.textContent = 'Нет сопряжённых устройств.';
    return;
  }
  for (const d of m.devices) {
    const row = document.createElement('div');
    row.className = 'dev';

    const info = document.createElement('div');
    info.className = 'info';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = d.name + ' ';
    if (d.id === m.self) {
      const self = document.createElement('span');
      self.className = 'self';
      self.textContent = '● это устройство';
      name.appendChild(self);
    }
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = 'добавлено ' + new Date(d.addedAt).toLocaleString();
    info.appendChild(name);
    info.appendChild(meta);
    row.appendChild(info);

    const btn = document.createElement('button');
    btn.textContent = 'Отозвать';
    btn.onclick = () => {
      const warn = d.id === m.self
        ? `Отозвать ЭТО устройство? Понадобится повторное сопряжение.`
        : `Отозвать «${d.name}»? Устройство потеряет доступ немедленно.`;
      if (window.confirm(warn)) send({ type: 'revokeDevice', id: d.id });
    };
    row.appendChild(btn);
    box.appendChild(row);
  }
}

// ------------------------------------------------------------ new session dialog

function renderAgentOptions() {
  const box = $('#agentOpts');
  box.innerHTML = '';
  const a = agents.find((x) => x.id === $('#agentSel').value);
  for (const o of (a && a.options) || []) {
    if (o.type !== 'bool') continue;
    const label = document.createElement('label');
    label.className = 'chk';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.dataset.opt = o.id;
    label.appendChild(cb);
    label.appendChild(document.createTextNode(' ' + o.label));
    box.appendChild(label);
  }
}

$('#newBtn').addEventListener('click', () => {
  if (!agents.length) { banner('⚠ На ПК нет доступных агентов'); return; }
  const psel = $('#projectSel');
  psel.innerHTML = '';
  for (const p of projects) {
    const o = document.createElement('option');
    o.value = p; o.textContent = p;
    psel.appendChild(o);
  }
  const asel = $('#agentSel');
  asel.innerHTML = '';
  const remembered = lsGet('lastAgent');
  for (const a of agents) {
    const o = document.createElement('option');
    o.value = a.id; o.textContent = a.name;
    asel.appendChild(o);
  }
  asel.value = agents.some((a) => a.id === remembered) ? remembered : defaultAgent;
  renderAgentOptions();
  $('#projectCustom').value = '';
  $('#newDialog').showModal();
});
$('#agentSel').addEventListener('change', renderAgentOptions);
$('#createCancel').addEventListener('click', () => $('#newDialog').close());
$('#createOk').addEventListener('click', () => {
  const cwd = $('#projectCustom').value.trim() || $('#projectSel').value;
  const checked = [...document.querySelectorAll('#agentOpts input[data-opt]')]
    .filter((x) => x.checked).map((x) => x.dataset.opt);
  const msg = CB.buildCreate($('#agentSel').value, checked, cwd);
  if (msg.agent) lsSet('lastAgent', msg.agent);
  lastCreate = msg;
  send(msg);
  $('#newDialog').close();
});

// D-7: живую сессию в том же каталоге находит мост (сравнение путей — только на мосту)
function onCreateConflict(m) {
  const live = Array.isArray(m.live) ? m.live : [];
  if (!live.length || !lastCreate) return;
  if (window.confirm(
      `В «${m.cwd}» уже есть живая сессия: ${live[0].title}.\n` +
      `Если беседа ещё открыта в ней, resume создаст копию беседы.\n\n` +
      `Открыть живую сессию вместо этого?`)) {
    attach(live[0].id, true);
  } else {
    send({ ...lastCreate, force: true });
  }
}

connect();
