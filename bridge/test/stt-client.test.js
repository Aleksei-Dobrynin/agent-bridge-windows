'use strict';
// D-32: пересылка записи на STT-сервер localSTTapplication — очередь, один запрос в полёте,
// повтор по 429, коды отказов для телефона.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { readSttConfig, createSttClient, STT_ERRORS } = require('../lib/stt-client');

const quiet = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function wavFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-sttc-'));
  const f = path.join(dir, 'a.wav');
  fs.writeFileSync(f, Buffer.concat([Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt '), Buffer.alloc(32)]));
  return f;
}

/** Поддельный gateway: handler(req, body, n) решает ответ; считает одновременные запросы. */
async function fakeServer(handler) {
  const st = { requests: [], active: 0, maxActive: 0 };
  const srv = http.createServer((req, res) => {
    st.active++; st.maxActive = Math.max(st.maxActive, st.active);
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1');
      st.requests.push({ at: Date.now(), body, type: req.headers['content-type'] });
      res.on('close', () => { st.active--; });
      handler(req, res, body, st.requests.length);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  st.url = `http://127.0.0.1:${srv.address().port}/api/v1/commands/transcribe`;
  st.close = () => { srv.closeAllConnections(); srv.close(); };
  return st;
}
const json = (res, status, obj, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(obj));
};
const client = (url, extra = {}) => createSttClient({ ...readSttConfig({ sttUrl: url }, quiet), ...extra });

test('readSttConfig: defaults, validation of url, language and numbers', () => {
  assert.deepStrictEqual(readSttConfig({}, quiet), {
    url: 'http://127.0.0.1:5001/api/v1/commands/transcribe', language: 'ru',
    timeoutMs: 170000, maxBytes: 10485760, maxQueue: 4,
  });
  const logged = [];
  const c = readSttConfig({ sttUrl: 'ftp://x/y', sttLanguage: 'de', sttTimeoutMs: -5, sttMaxBytes: 1.5, sttMaxQueue: '9' },
    (m) => logged.push(m));
  assert.deepStrictEqual(c, { url: null, language: 'ru', timeoutMs: 170000, maxBytes: 10485760, maxQueue: 4 });
  assert.ok(logged.some((m) => /sttUrl/.test(m)), logged.join('\n'));
  assert.strictEqual(readSttConfig({ sttUrl: 'not a url' }, quiet).url, null);
  const ok = readSttConfig({ sttUrl: 'https://10.0.0.5:5002/x', sttLanguage: 'en', sttTimeoutMs: 1000, sttMaxBytes: 2048, sttMaxQueue: 2 }, quiet);
  assert.deepStrictEqual(ok, { url: 'https://10.0.0.5:5002/x', language: 'en', timeoutMs: 1000, maxBytes: 2048, maxQueue: 2 });
});

test('transcribe: multipart with file and language, text returned', async (t) => {
  const s = await fakeServer((req, res) => json(res, 200, { text: 'привет', language: 'ru' }));
  t.after(s.close);
  assert.strictEqual(await client(s.url).transcribe(wavFile()), 'привет');
  const r = s.requests[0];
  assert.match(r.type, /^multipart\/form-data; boundary=/);
  assert.match(r.body, /name="language"\r\n\r\nru\r\n/);
  assert.match(r.body, /name="file"; filename="audio\.wav"\r\nContent-Type: audio\/wav\r\n\r\nRIFF/);
});

test('429 with Retry-After: waits and retries, then succeeds', async (t) => {
  const s = await fakeServer((req, res, body, n) => (n === 1
    ? json(res, 429, { error: 'busy' }, { 'Retry-After': '1' })
    : json(res, 200, { text: 'ok' })));
  t.after(s.close);
  assert.strictEqual(await client(s.url).transcribe(wavFile()), 'ok');
  assert.strictEqual(s.requests.length, 2);
  assert.ok(s.requests[1].at - s.requests[0].at >= 900, 'waited Retry-After');
});

test('one request in flight: concurrent calls are serialized, queued() counts them', async (t) => {
  const s = await fakeServer((req, res, body, n) => setTimeout(() => json(res, 200, { text: 't' + n }), 150));
  t.after(s.close);
  const c = client(s.url);
  const f = wavFile();
  const all = Promise.all([c.transcribe(f), c.transcribe(f), c.transcribe(f)]);
  assert.strictEqual(c.queued(), 3);
  assert.deepStrictEqual(await all, ['t1', 't2', 't3']);
  assert.strictEqual(s.maxActive, 1);
  assert.strictEqual(c.queued(), 0);
});

test('server errors map to codes; unavailable server does not break the next call', async (t) => {
  const answers = { 1: 503, 2: 413, 3: 500 };
  const s = await fakeServer((req, res, body, n) => json(res, answers[n] || 200, answers[n] ? { error: 'x' } : { text: 'back' }));
  t.after(s.close);
  const c = client(s.url);
  const f = wavFile();
  for (const code of ['unavailable', 'tooLong', 'failed']) {
    await assert.rejects(c.transcribe(f), (e) => e.code === code);
  }
  assert.strictEqual(await c.transcribe(f), 'back');

  const dead = await fakeServer(() => {});
  dead.close();
  await sleep(50);
  await assert.rejects(client(dead.url).transcribe(f), (e) => e.code === 'unavailable');
});

test('deadline: silent server -> timeout; no url -> notConfigured', async (t) => {
  const s = await fakeServer(() => { /* не отвечает */ });
  t.after(s.close);
  await assert.rejects(client(s.url, { timeoutMs: 300 }).transcribe(wavFile()), (e) => e.code === 'timeout');
  await assert.rejects(createSttClient(readSttConfig({ sttUrl: 'ftp://x' }, quiet)).transcribe(wavFile()),
    (e) => e.code === 'notConfigured');
});

test('STT_ERRORS: status and phone text per code', () => {
  assert.deepStrictEqual(STT_ERRORS, {
    notConfigured: { status: 503, text: 'сервер распознавания не настроен' },
    unavailable: { status: 502, text: 'сервер распознавания недоступен' },
    tooLong: { status: 413, text: 'запись слишком длинная' },
    timeout: { status: 504, text: 'таймаут распознавания' },
    failed: { status: 500, text: 'не удалось распознать запись' },
  });
});
