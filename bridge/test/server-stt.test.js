'use strict';
// D-32: POST /stt моста — проверка WAV и размера, пересылка на STT-сервер из sttUrl,
// понятные отказы телефону, мост переживает недоступный сервер.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const H = require('./helpers/bridge');

const { DEVICE } = H;
const WAV = (n = 100) => Buffer.concat([Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1'), Buffer.alloc(n)]);
const M4A = Buffer.concat([Buffer.from('\x00\x00\x00\x20ftypM4A ', 'latin1'), Buffer.alloc(100)]);

let stt; // поддельный STT-сервер: можно выключить и включить на том же порту
let sttPort;
let b;
function listenStt() {
  stt = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ text: 'привет', language: 'ru' }));
    });
  });
  return new Promise((r) => stt.listen(sttPort || 0, '127.0.0.1', () => { sttPort = stt.address().port; r(); }));
}
const stopStt = () => new Promise((r) => { stt.closeAllConnections(); stt.close(r); });

const health = async () => {
  const r = await H.request(b.port, b.pin, { path: '/health', headers: { Authorization: 'Bearer ' + b.owner } });
  return r && r.statusCode === 200;
};

test.before(async () => {
  await listenStt();
  b = await H.startTestBridge({ prefix: 'cb-stt-', devices: [DEVICE], config: {
    sttUrl: `http://127.0.0.1:${sttPort}/api/v1/commands/transcribe`, sttMaxBytes: 2048,
  } });
  assert.ok(await H.waitFor(health, 30000), 'bridge listens: ' + b.bridge.stderr);
});
test.after(async () => { await stopStt().catch(() => {}); await b.stop(); });

const post = (body, token = DEVICE.token) => H.request(b.port, b.pin, {
  path: '/stt', method: 'POST',
  headers: { 'Content-Type': 'audio/wav', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
}, body);

test('device WAV -> text from the STT server', async () => {
  const r = await post(WAV());
  assert.strictEqual(r.statusCode, 200, r.body);
  assert.deepStrictEqual(JSON.parse(r.body), { text: 'привет' });
});

test('no token -> 401; old m4a -> 415 with a hint; too big -> 413', async () => {
  assert.strictEqual((await post(WAV(), null)).statusCode, 401);
  const old = await post(M4A);
  assert.strictEqual(old.statusCode, 415);
  assert.match(JSON.parse(old.body).error, /WAV/);
  const big = await post(WAV(3000));
  assert.ok(big === null || big.statusCode === 413, big && big.statusCode);
  assert.ok(await health(), 'bridge alive');
});

test('STT server down -> 502 with phone text, bridge alive, next call works again', async () => {
  await stopStt();
  const r = await post(WAV());
  assert.strictEqual(r.statusCode, 502);
  assert.deepStrictEqual(JSON.parse(r.body), { error: 'сервер распознавания недоступен' });
  assert.ok(await health(), 'bridge alive after unavailable STT');
  await listenStt();
  const again = await post(WAV());
  assert.strictEqual(again.statusCode, 200, again.body);
});
