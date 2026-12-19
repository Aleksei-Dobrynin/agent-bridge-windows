'use strict';
// Чистые функции веб-клиента (без DOM): в браузере — window.CB, в node:test — require().
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CB = api;
})(typeof self !== 'undefined' ? self : this, function () {
  /** L-10: вставляемый текст без управляющих символов — ESC/CSI из буфера обмена
   *  не должны управлять TUI агента. Остаются текст, \t и \n (\r\n -> \n). */
  function filterPaste(text) {
    if (typeof text !== 'string') return '';
    return text
      .replace(/\r\n?|[\p{Zl}\p{Zp}]/gu, '\n') // U+2028/U+2029 — тоже перевод строки
      .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
      // невидимые символы формата (Cf): bidi, нулевой ширины, мягкий перенос, теги U+E0000…
      .replace(/\p{Cf}/gu, '');
  }

  /** D-10: прокрутка альтернативного экрана способом, который объявил адаптер агента:
   *  'wheel' — события колеса мыши SGR в центр экрана, иначе PageUp/PageDown. */
  const MAX_SCROLL_STEPS = 10; // шагов TUI в одном сообщении scroll

  function scrollSequence(mode, lines, col, row) {
    const n = Math.min(Math.abs(Math.trunc(lines)), MAX_SCROLL_STEPS);
    let out = '';
    for (let i = 0; i < n; i++) {
      if (mode === 'wheel') out += `\x1b[<${lines > 0 ? 64 : 65};${col};${row}M`;
      else out += lines > 0 ? '\x1b[5~' : '\x1b[6~';
    }
    return out;
  }

  /** D-31: сколько шагов прокрутки даёт сдвиг пальца dy (px). Палец проходит cellHeight/sensitivity px —
   *  текст сдвигается на строку; шаг — 1 строка в обычном буфере, scrollStep строк колесом TUI,
   *  экран (rows) клавишами PageUp/PageDown. consumedPx — израсходованная часть dy (остаток копится). */
  function scrollPlan({ dy, cellHeight, sensitivity, buffer, mode, scrollStep, rows }) {
    const pos = (v, d) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d);
    const pxPerLine = pos(cellHeight, 17) / pos(sensitivity, 1);
    let lines = 1;
    if (buffer === 'alternate') {
      lines = mode === 'wheel' ? Math.max(1, Math.trunc(pos(scrollStep, 1))) : Math.max(1, Math.trunc(pos(rows, 1)));
    }
    const stepPx = pxPerLine * lines;
    let steps = Math.trunc((Number(dy) || 0) / stepPx) || 0; // || 0: без -0
    // в TUI уходит не больше MAX_SCROLL_STEPS — остаток пальца остаётся на следующее движение
    if (buffer === 'alternate') steps = Math.max(-MAX_SCROLL_STEPS, Math.min(MAX_SCROLL_STEPS, steps));
    return { steps, consumedPx: steps * stepPx };
  }

  /** D-32: предел записи STT-сервера (localSTTapplication: WAV ≤ 300 с); телефон режет запись тем же пределом. */
  const VOICE_MAX_SECONDS = 300;

  /** P-3: с устройства уходят только id агента и id включённых опций — команду строит мост.
   *  Агент не выбран — null: агент по умолчанию (D-22.4). */
  function buildCreate(agent, checkedOptionIds, cwd) {
    const options = {};
    for (const id of checkedOptionIds || []) if (typeof id === 'string' && id) options[id] = true;
    return { type: 'create', agent: typeof agent === 'string' && agent ? agent : null, options, cwd };
  }

  /** D-34: кнопки агента сессии id — только {id, label} с непустыми строками (последовательности
   *  у клиента нет: нажатие — key{id, keyId}, байты подставляет мост). */
  function agentKeys(sessions, id) {
    const s = Array.isArray(sessions) ? sessions.find((x) => x && x.id === id) : null;
    return (s && Array.isArray(s.keys) ? s.keys : [])
      .filter((k) => k && typeof k.id === 'string' && k.id && typeof k.label === 'string' && k.label)
      .map((k) => ({ id: k.id, label: k.label }));
  }

  /** D-22.3: контрольный код — ровно 4 цифры строкой (иное не показываем). */
  function isCheckCode(c) {
    return typeof c === 'string' && /^[0-9]{4}$/.test(c);
  }

  /** M-7: текст ошибки моста для баннера; без текста — общий. */
  function errorText(m) {
    return '⚠ ' + (m && typeof m.message === 'string' && m.message ? m.message : 'Ошибка моста');
  }

  /** M-9: заголовок системного уведомления — имя агента сессии. */
  function notifyTitle(sessions, id) {
    const s = Array.isArray(sessions) && id ? sessions.find((x) => x && x.id === id) : null;
    return s && typeof s.agentName === 'string' && s.agentName ? s.agentName : 'Agent Bridge';
  }

  /** M-5: множество последних limit ключей (старые вытесняются; повторное добавление освежает). */
  function boundedSet(limit) {
    const set = new Set();
    return {
      has: (k) => set.has(k),
      add(k) {
        set.delete(k);
        set.add(k);
        while (set.size > limit) set.delete(set.values().next().value);
      },
      size: () => set.size,
    };
  }

  /** D-13: текст диалога подтверждения операции владельца на телефоне; D-22.3: контрольный код
   *  из 4 цифр человек сверяет с консолью ПК — показывается отдельно и крупно. */
  function confirmPrompt(m) {
    const msg = m && typeof m.message === 'string' && m.message ? m.message : 'Разрешить операцию на ПК?';
    const code = m && isCheckCode(m.checkCode) ? m.checkCode : '';
    return { text: msg + '\n\nЕсли вы этого не запускали — отклоните.', code };
  }

  /** Текст баннера для ответов моста на операцию владельца (confirmPending/Required/Result);
   *  null — не такое сообщение. D-22.3: пауза после отказа — reason 'cooldown', retryAfterSec. */
  function confirmStatusText(m) {
    if (!m) return null;
    if (m.type === 'confirmPending') {
      return '📱 ' + (m.message || 'Подтвердите операцию на телефоне') +
        (isCheckCode(m.checkCode) ? ' Код: ' + m.checkCode : '');
    }
    if (m.type === 'confirmRequired') return '⚠ Операция требует подтверждения в консоли claude-mobile';
    if (m.type !== 'confirmResult') return null;
    if (m.allow === true) return '✔ Подтверждено на телефоне';
    if (m.reason === 'cooldown') {
      const sec = Math.max(1, Math.ceil(Number(m.retryAfterSec) || 0));
      const wait = sec >= 60 ? Math.ceil(sec / 60) + ' мин' : sec + ' с';
      return '⏳ Повторить можно через ' + wait + ' — после отказа на телефоне действует пауза';
    }
    if (m.reason === 'timeout') return '✖ Телефон не ответил — операция отменена';
    return '✖ Отклонено на телефоне';
  }

  /** D-19.1: пока xterm проигрывает буфер scrollback, его ответы на запросы терминала из буфера
   *  (DA, CPR, DECRPM, OSC…) — не ввод человека и в PTY не отправляются. begin() — начало
   *  проигрывания, возвращает функцию завершения (повторный вызов ничего не делает). */
  function replayGate() {
    let n = 0;
    return {
      begin() {
        n++;
        let done = false;
        return () => { if (!done) { done = true; n--; } };
      },
      active: () => n > 0,
    };
  }

  /** D-4: открытые запросы разрешений, на которые можно ответить кнопками. Кнопки — только у
   *  notify{event:'request'} с непустым choices (D-23.4/5: info и waiting без запроса — без кнопок);
   *  подписи — как прислал мост (D-23.6). D-20: после переподключения мост повторяет открытые
   *  запросы — reconnect() забывает прежний список (закрытые за время обрыва уходят), но помнит
   *  requestId, чтобы повтор не сигналил как новый. */
  function requestStore({ seenLimit = 500 } = {}) {
    const map = new Map(); // requestId -> { id, requestId, message, title, at, choices, seq }
    const seen = boundedSet(seenLimit); // M-5: память о виденных requestId ограничена
    let seq = 0;
    return {
      /** 'new' | 'replayed' | 'dup' — запрос с кнопками; null — кнопок нет. */
      add(m) {
        if (!m || m.event !== 'request' || typeof m.id !== 'string' || !m.id ||
            typeof m.requestId !== 'string' || !m.requestId) return null;
        const choices = (Array.isArray(m.choices) ? m.choices : [])
          .filter((c) => c && typeof c.id === 'string' && c.id && typeof c.label === 'string')
          .map((c) => ({ id: c.id, label: c.label }));
        if (!choices.length) return null;
        if (map.has(m.requestId)) return 'dup';
        map.set(m.requestId, { id: m.id, requestId: m.requestId, message: String(m.message || ''),
          title: String(m.title || ''), at: Number(m.at) || 0, choices, seq: ++seq });
        if (seen.has(m.requestId)) return 'replayed';
        seen.add(m.requestId);
        return 'new';
      },
      close(id, requestId) {
        const e = map.get(requestId);
        if (!e || e.id !== id) return false;
        map.delete(requestId);
        return true;
      },
      reconnect() { map.clear(); },
      /** Оставить запросы только этих сессий. */
      retain(ids) {
        const keep = new Set(ids);
        for (const [k, e] of map) if (!keep.has(e.id)) map.delete(k);
      },
      /** Запрос для показа: последний в предпочитаемой сессии, иначе последний вообще. */
      top(preferId) {
        let best = null;
        let bestPref = null;
        const later = (a, b) => !b || a.at > b.at || (a.at === b.at && a.seq > b.seq);
        for (const e of map.values()) {
          if (later(e, best)) best = e;
          if (e.id === preferId && later(e, bestPref)) bestPref = e;
        }
        return bestPref || best;
      },
      count: () => map.size,
    };
  }

  /** D-4: семантический ответ на запрос — мост сам переводит решение в действие агента. */
  function buildReply(req, decision) {
    return { type: 'reply', id: req.id, requestId: req.requestId, decision };
  }

  /** Защита от «нажатия вслепую» (ревью I-1, I-2): только что показанный элемент (запрос
   *  разрешения, диалог подтверждения) принимает нажатие не раньше чем через delayMs и только
   *  для себя — второе касание двойного нажатия не одобрит то, что появилось под пальцем.
   *  arm(key, now, force) — показан key; true, если вооружено заново (новый key или force). */
  function armGuard(delayMs) {
    let armedKey = null;
    let armedAt = 0;
    return {
      arm(key, now, force) {
        if (key === armedKey && !force) return false;
        armedKey = key == null ? null : key;
        armedAt = now;
        return true;
      },
      ready: (now) => armedKey !== null && now - armedAt >= delayMs,
      accept: (key, now) => armedKey !== null && key === armedKey && now - armedAt >= delayMs,
      remaining: (now) => (armedKey === null ? 0 : Math.max(0, delayMs - (now - armedAt))),
      key: () => armedKey,
    };
  }

  return {
    VOICE_MAX_SECONDS, filterPaste, scrollSequence, scrollPlan, buildCreate, confirmPrompt, confirmStatusText, replayGate,
    requestStore, buildReply, armGuard, boundedSet, errorText, notifyTitle, agentKeys,
  };
});
