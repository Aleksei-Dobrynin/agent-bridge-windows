'use strict';
// Адаптер opencode v2 (D-2, D-12, D-14). Сессия создаётся через API фонового сервиса,
// keeper запускает TUI `opencode.exe --server <url> --session <id>` с OPENCODE_PASSWORD
// в окружении (keeper наследует childEnv моста), события — SSE, ответы — через API.
const os = require('os');
const { spawn } = require('child_process');
const { npmShimExe } = require('../lib/agent-exe');
const { findOnPath, resolveSpawn } = require('../lib/which');
const { scrollStepFrom } = require('./scroll-step');
const { cleanText, clipMiddle, displayText, labelText } = require('../lib/display-text');
const { OpencodeClient } = require('./opencode-client');

const EXE_REL = ['node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'];
const OPTIONS = [{ id: 'askShell', label: 'Спрашивать разрешение на команды', type: 'bool' }];
const ASK_SHELL = [{ action: 'shell', resource: '*', effect: 'ask' }];
const DECISIONS = new Set(['once', 'always', 'reject']);
const SESSION_ID = /^ses_[A-Za-z0-9_-]{1,128}$/;
const MAX_CLOSED = 256;
// D-19 п. 2 (общий санитайзер): длинное значение — «начало…конец (N симв.)»
const ACTION_CLIP = { max: 40, head: 24, tail: 10 };
const MESSAGE_CLIP = { max: 120, head: 60, tail: 40 };

/** sub — запрос субагента (дочерней сессии, D-23.3). */
function describe(p, sub = false) {
  const action = (typeof p.action === 'string' && displayText(p.action, ACTION_CLIP)) || 'действие';
  const res = Array.isArray(p.resources) ? p.resources.filter((x) => typeof x === 'string').map(cleanText).filter(Boolean) : [];
  let text = `opencode${sub ? ' (субагент)' : ''} просит разрешение — ${action}`;
  if (res.length) text += ': ' + clipMiddle(res.join(', '));
  // необязательный текст запроса для человека (в v2.1.4 его нет, D-12 «Живая проба»)
  const message = typeof p.message === 'string' ? displayText(p.message, MESSAGE_CLIP) : '';
  if (message) text += ' — ' + message;
  return text;
}

function choicesFor(p) {
  const out = [{ id: 'once', label: 'Да' }];
  // «Всегда» сохраняет шаблоны save[]; без них сохранять нечего. D-23.6: подпись — сами шаблоны
  const save = Array.isArray(p.save) ? p.save.filter((x) => typeof x === 'string').map(cleanText).filter(Boolean) : [];
  if (save.length) out.push({ id: 'always', label: labelText('Всегда: ', save.join(', ')) });
  out.push({ id: 'reject', label: 'Нет' });
  return out;
}

function create(id, cfg, opts = {}) {
  const findExe = opts.findExe || (() => npmShimExe('opencode', EXE_REL));
  const now = opts.now || (() => performance.now());
  const command = typeof cfg.command === 'string' && cfg.command ? cfg.command : findExe();
  const prefixArgs = Array.isArray(cfg.prefixArgs) ? cfg.prefixArgs.filter((a) => typeof a === 'string') : [];
  const client = opts.opencodeClient || new OpencodeClient({
    file: typeof cfg.serviceFile === 'string' && cfg.serviceFile ? cfg.serviceFile : undefined,
    start: () => {
      if (!command) return;
      try {
        // M-3: как keeper — через resolveSpawn (.cmd-шим и голое имя из PATH); каталог — домашний,
        // а не текущий каталог моста
        const { file, args } = resolveSpawn(command, [...prefixArgs, 'service', 'start']);
        const verbatim = typeof args === 'string'; // .cmd: одна строка для cmd.exe /s /c
        const child = spawn(file, verbatim ? [args] : args, {
          cwd: os.homedir(), detached: true, windowsHide: true, stdio: 'ignore', windowsVerbatimArguments: verbatim,
        });
        child.on('error', (e) => console.error('[opencode] opencode service start:', e.message));
        child.unref();
      } catch (e) {
        console.error('[opencode] opencode service start:', e.message);
      }
    },
  });

  return {
    id,
    name: typeof cfg.name === 'string' && cfg.name ? cfg.name.slice(0, 40) : 'opencode',
    command,
    client,
    options: OPTIONS,
    scroll: 'wheel',
    // D-31: умолчание opencode (cli.json scroll.speed) в документации не указано, вживую не замерено —
    // 3 строки; при другом scroll.speed — agents.opencode.scrollStep
    scrollStep: scrollStepFrom(cfg, 3),
    // D-34: вкладки сессий (session.tab.previous/next = alt+up/down) и список сессий (<leader>l,
    // leader = ctrl+x) — keybinds opencode по умолчанию; живая проба 2.6.4 в ConPTY. Переназначили
    // клавиши — agents.opencode.keys
    keys: [
      { id: 'tab-prev', label: '◀ вкл', seq: '\u001b[1;3A' },
      { id: 'tab-next', label: 'вкл ▶', seq: '\u001b[1;3B' },
      { id: 'sessions', label: '☰ сессии', seq: '\u0018l' },
    ],
    events: 'sse',
    available: () => !!command && !!findOnPath(command),

    async spawnSpec({ cwd, title, options }) {
      let info;
      let sid;
      try {
        info = await client.ensure();
        sid = await client.createSession({
          title, directory: cwd, permissions: options && options.askShell ? ASK_SHELL : undefined,
        });
      } catch (e) {
        // M-3: клиент моста видит причину; свои тексты клиента сервиса безопасны (userMessage),
        // прочие (сетевые: адрес сервиса и т.п.) — общим текстом, подробность — в лог моста
        const err = new Error(e && e.message);
        err.userMessage = (e && typeof e.userMessage === 'string' && e.userMessage) || 'сервис opencode недоступен';
        throw err;
      }
      return {
        command,
        args: [...prefixArgs, '--server', info.url, '--session', sid],
        env: { OPENCODE_PASSWORD: info.password },
        state: { opencodeSessionId: sid },
      };
    },

    isResumeLike: () => false,
    onHook: () => [],
    // ответ в самом TUI придёт как permission.replied из SSE
    onInput: () => [],

    subscribe(session, emit) {
      const sid = session && session.agentState && session.agentState.opencodeSessionId;
      if (typeof sid !== 'string') return () => {};
      const known = new Map(); // requestId -> момент, когда запрос стал известен (now())
      let lastStatusAt = -Infinity; // момент последнего события, влияющего на статус (now())
      const closed = new Set(); // id запросов закрыты навсегда (id не переиспользуются)
      const markClosed = (rid) => {
        known.delete(rid);
        closed.add(rid);
        if (closed.size > MAX_CLOSED) closed.delete(closed.values().next().value);
      };
      // D-23.3: запрос дочерней сессии (субагента) — ответ пойдёт по её пути (agentSessionId в pending)
      const opened = (p) => {
        known.set(p.id, now());
        const target = typeof p.sessionID === 'string' && SESSION_ID.test(p.sessionID) ? p.sessionID : sid;
        return [{ kind: 'request', requestId: p.id, message: describe(p, target !== sid), choices: choicesFor(p),
          agentSessionId: target },
        { kind: 'status', status: 'waiting' }];
      };
      const finished = (message) => [{ kind: 'status', status: 'idle' }, { kind: 'notify', message, done: true }];
      return client.subscribe(sid, (evt) => {
        const d = evt.data || {};
        // D-23.3: события дочерних сессий, кроме запросов разрешений, статус не меняют
        if (d.sessionID !== sid && !String(evt.type).startsWith('permission.')) return;
        if (evt.type !== 'bridge.resync') lastStatusAt = now();
        switch (evt.type) {
          case 'permission.asked':
            if (typeof d.id === 'string' && !known.has(d.id) && !closed.has(d.id)) emit(opened(d));
            break;
          case 'permission.replied':
            if (typeof d.requestID === 'string') {
              markClosed(d.requestID);
              const out = [{ kind: 'requestClosed', requestId: d.requestID }];
              if (!known.size) out.push({ kind: 'status', status: 'working' });
              emit(out);
            }
            break;
          case 'session.execution.started':
            emit([{ kind: 'status', status: 'working' }]);
            break;
          case 'session.execution.succeeded':
            emit(finished('opencode завершил ответ'));
            break;
          case 'session.execution.failed':
            emit(finished('opencode: выполнение завершилось с ошибкой'));
            break;
          case 'session.execution.interrupted':
            emit(finished('opencode: выполнение прервано'));
            break;
          case 'bridge.resync': {
            // список отражает только события, полученные до запроса списка (startedAt):
            // ответ на запрос мог прийти по SSE раньше, чем устаревший список
            const startedAt = typeof d.startedAt === 'number' ? d.startedAt : Infinity;
            const listed = new Set();
            const out = [];
            for (const p of Array.isArray(d.permissions) ? d.permissions : []) {
              if (!p || typeof p.id !== 'string') continue;
              listed.add(p.id);
              if (!known.has(p.id) && !closed.has(p.id)) out.push(...opened(p));
            }
            let closedAny = false;
            for (const [k, at] of [...known]) {
              if (!listed.has(k) && at < startedAt) {
                markClosed(k);
                closedAny = true;
                out.push({ kind: 'requestClosed', requestId: k });
              }
            }
            // M-5: открытых запросов не осталось — статус по списку активных сессий (running);
            // без него — как в ветке permission.replied. Событие новее запроса списков не откатываем.
            if (!known.size && lastStatusAt < startedAt) {
              if (d.running === true || d.running === false) out.push({ kind: 'status', status: d.running ? 'working' : 'idle' });
              else if (closedAny) out.push({ kind: 'status', status: 'working' });
            }
            if (out.length) emit(out);
            break;
          }
          default:
            break;
        }
      });
    },

    /** Не бросает: сбой связи с сервисом -> { ok:false, error:'failed' }, запрос остаётся открытым. */
    async reply(session, request, decision) {
      const sid = session && session.agentState && session.agentState.opencodeSessionId;
      const rid = request && request.requestId;
      // D-23.3: запрос субагента — по пути его (дочерней) сессии
      const target = request && request.agentSessionId !== undefined ? request.agentSessionId : sid;
      if (!DECISIONS.has(decision) || typeof sid !== 'string' || typeof rid !== 'string' || !rid ||
        typeof target !== 'string' || (target !== sid && !SESSION_ID.test(target))) {
        return { ok: false, events: [] };
      }
      let r;
      try {
        r = await client.replyPermission(target, rid, decision);
      } catch (e) {
        console.error('[opencode] ответ на разрешение:', e.message);
        return { ok: false, error: 'failed', events: [] };
      }
      const events = [{ kind: 'requestClosed', requestId: rid }];
      return r === 'ok' ? { ok: true, events } : { ok: false, stale: true, events };
    },
  };
}

module.exports = { create, describe };
