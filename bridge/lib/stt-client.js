'use strict';
// D-32: голосовой ввод — пересылка записи (WAV PCM 16 кГц mono) на STT-сервер localSTTapplication
// (POST /api/v1/commands/transcribe, multipart: file + language). Сервер распознаёт по одной фразе
// и на вторую отвечает 429 — поэтому к нему идёт один запрос за раз, остальные ждут в очереди.
// Авторизации у сервера нет: он остаётся за мостом, телефон ходит только на /stt моста (D-8).
const fs = require('fs');

const DEFAULTS = Object.freeze({
  url: 'http://127.0.0.1:5001/api/v1/commands/transcribe',
  language: 'ru',
  timeoutMs: 170000, // меньше таймаута чтения телефона (180 с)
  maxBytes: 10485760, // как COMMAND_MAX_BYTES сервера
  maxQueue: 4,
});
const LANGUAGES = new Set(['ru', 'en']); // сервер принимает ровно ru или en

const STT_ERRORS = Object.freeze({
  notConfigured: { status: 503, text: 'сервер распознавания не настроен' },
  unavailable: { status: 502, text: 'сервер распознавания недоступен' },
  tooLong: { status: 413, text: 'запись слишком длинная' },
  timeout: { status: 504, text: 'таймаут распознавания' },
  failed: { status: 500, text: 'не удалось распознать запись' },
});

const posInt = (v, d) => (Number.isInteger(v) && v > 0 ? v : d);

/** Параметры STT из config.json моста; невалидное — умолчание (sttUrl — null + строка в лог). */
function readSttConfig(config, log = console.log) {
  const c = config || {};
  let url = DEFAULTS.url;
  if (c.sttUrl !== undefined) {
    url = null;
    try {
      const u = new URL(String(c.sttUrl));
      if (u.protocol === 'http:' || u.protocol === 'https:') url = u.href;
    } catch {}
    if (!url) log('  Конфиг: sttUrl — нужен адрес http(s)://…; голосовой ввод отключён');
  }
  return {
    url,
    language: LANGUAGES.has(c.sttLanguage) ? c.sttLanguage : DEFAULTS.language,
    timeoutMs: posInt(c.sttTimeoutMs, DEFAULTS.timeoutMs),
    maxBytes: posInt(c.sttMaxBytes, DEFAULTS.maxBytes),
    maxQueue: posInt(c.sttMaxQueue, DEFAULTS.maxQueue),
  };
}

function sttError(code, detail) {
  const e = new Error(detail || code);
  e.code = code;
  return e;
}

/** Секунды из Retry-After (по умолчанию 1). */
function retryAfterMs(res) {
  const v = parseFloat(res.headers.get('retry-after'));
  return (Number.isFinite(v) && v >= 0 ? v : 1) * 1000;
}

/**
 * transcribe(filePath) -> Promise<string>; отказ — Error с code из STT_ERRORS и деталью в message
 * (деталь — только в лог ПК). Дедлайн timeoutMs считается от вызова: ожидание очереди + повторы.
 */
function createSttClient(cfg) {
  let chain = Promise.resolve();
  let pending = 0;

  async function send(filePath, deadline) {
    const audio = await fs.promises.readFile(filePath);
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) throw sttError('timeout', 'дедлайн истёк до ответа сервера');
      const form = new FormData();
      form.append('file', new Blob([audio], { type: 'audio/wav' }), 'audio.wav');
      form.append('language', cfg.language);
      let res;
      try {
        res = await fetch(cfg.url, { method: 'POST', body: form, signal: AbortSignal.timeout(left) });
      } catch (e) {
        if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw sttError('timeout', 'сервер не ответил вовремя');
        throw sttError('unavailable', (e && e.cause && e.cause.code) || (e && e.message) || 'fetch failed');
      }
      if (res.status === 429) {
        await res.arrayBuffer().catch(() => {});
        const wait = Math.min(retryAfterMs(res), deadline - Date.now());
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      let body;
      try { body = await res.json(); } catch { body = null; }
      if (res.status === 200 && body && typeof body.text === 'string') return body.text;
      const detail = `HTTP ${res.status}` + (body && body.error ? ': ' + String(body.error).slice(0, 200) : '');
      if (res.status === 503) throw sttError('unavailable', detail);
      if (res.status === 413) throw sttError('tooLong', detail);
      throw sttError('failed', detail);
    }
  }

  return {
    /** Записей в работе: ждущие очереди + отправленная. */
    queued: () => pending,
    transcribe(filePath) {
      if (!cfg.url) return Promise.reject(sttError('notConfigured', 'sttUrl не задан или невалиден'));
      const deadline = Date.now() + cfg.timeoutMs;
      pending++;
      const run = chain.then(() => send(filePath, deadline)).finally(() => { pending--; });
      chain = run.catch(() => {});
      return run;
    },
  };
}

module.exports = { readSttConfig, createSttClient, STT_ERRORS, DEFAULTS };
