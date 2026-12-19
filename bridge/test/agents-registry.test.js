'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadAgents, normalizeOptions } = require('../agents');
const generic = require('../agents/generic');

const quiet = { log: () => {} };

test('generic agents from config; unavailable and invalid are skipped', () => {
  const logged = [];
  const reg = loadAgents({ agents: {
    echo: { type: 'generic', name: 'Echo', command: process.execPath, args: ['-v'], scroll: 'wheel' },
    plain: { command: process.execPath },
    missing: { type: 'generic', command: 'definitely-not-a-command-cb' },
    'Bad Id': { command: process.execPath },
    weird: { type: 'nosuchtype', command: process.execPath },
    nocmd: { type: 'generic' },
  } }, { log: (m) => logged.push(m) });
  assert.deepStrictEqual(reg.list().map((a) => a.id), ['echo', 'plain']);
  assert.strictEqual(reg.get('echo').scroll, 'wheel');
  assert.strictEqual(reg.get('plain').scroll, 'pageKeys');
  assert.strictEqual(reg.get('plain').name, 'plain');
  assert.strictEqual(reg.get('missing'), null);
  assert.strictEqual(reg.get(42), null);
  assert.strictEqual(reg.defaultId, 'echo');
  assert.strictEqual(logged.length, 4, logged.join('\n'));
});

test('defaultAgent from config when available, otherwise first', () => {
  const reg = loadAgents({ defaultAgent: 'b', agents: { a: { command: process.execPath }, b: { command: process.execPath } } }, quiet);
  assert.strictEqual(reg.defaultId, 'b');
  const reg2 = loadAgents({ defaultAgent: 'zzz', agents: { a: { command: process.execPath } } }, quiet);
  assert.strictEqual(reg2.defaultId, 'a');
  const empty = loadAgents({ agents: { x: { command: 'definitely-not-a-command-cb' } } }, quiet);
  assert.strictEqual(empty.defaultId, null);
  assert.deepStrictEqual(empty.list(), []);
});

test('list() exposes only public fields', () => {
  const reg = loadAgents({ agents: { echo: { command: process.execPath, name: 'Echo' } } }, quiet);
  assert.deepStrictEqual(reg.list(), [{ id: 'echo', name: 'Echo', options: [], scroll: 'pageKeys', scrollStep: 1, keys: [] }]);
});

test('keys (D-34): adapter default, agents.<id>.keys replaces it; invalid entries skipped with a log line', () => {
  const logged = [];
  const reg = loadAgents({ agents: {
    g: { command: process.execPath, keys: [
      { id: 'next', label: '  вкл\u0007 ▶ ', seq: '\u001b[1;3B' },
      { id: 'Bad Id', label: 'x', seq: 'x' },
      { id: 'nolabel', seq: 'x' },
      { id: 'blank', label: ' ' + String.fromCharCode(0x200b) + ' ', seq: 'x' }, // только невидимое
      { id: 'noseq', label: 'x' },
      { id: 'long', label: 'x', seq: 'x'.repeat(257) },
      { id: 'next', label: 'dup', seq: 'y' },
      'junk',
      { id: 'list', label: 'L'.repeat(60), seq: '\u0018l' },
    ] },
    plain: { command: process.execPath },
    str: { command: process.execPath, keys: 'alt+down' },
    oc: { type: 'opencode', command: process.execPath },
    ocnone: { type: 'opencode', command: process.execPath, keys: [] },
  } }, { log: (m) => logged.push(m) });
  const g = reg.get('g').keys;
  assert.deepStrictEqual(g.map((k) => k.id), ['next', 'list']);
  assert.deepStrictEqual(g[0], { id: 'next', label: 'вкл ▶', seq: '\u001b[1;3B' }, 'label cleaned, seq kept raw');
  assert.ok(g[1].label.length <= 24, 'label clipped: ' + g[1].label);
  assert.strictEqual(logged.filter((m) => /«g»/.test(m)).length, 7, logged.join('\n'));
  assert.ok(!logged.some((m) => m.includes('\u001b') || m.includes('\u0018')), 'sequences are not logged');
  assert.deepStrictEqual(reg.get('plain').keys, [], 'generic: no keys without config');
  assert.deepStrictEqual(reg.get('str').keys, [], 'not an array -> adapter default');
  assert.match(logged.join('\n'), /«str».*keys.*не массив/);
  assert.deepStrictEqual(reg.get('oc').keys.map((k) => k.id), ['tab-prev', 'tab-next', 'sessions']);
  assert.deepStrictEqual(reg.get('ocnone').keys, [], 'empty array = no buttons');
  // клиенту — только id и подпись, без последовательностей; копии
  const listed = reg.list().find((a) => a.id === 'g');
  assert.deepStrictEqual(listed.keys, [{ id: 'next', label: 'вкл ▶' }, { id: 'list', label: g[1].label }]);
  listed.keys[0].label = 'changed';
  assert.strictEqual(reg.get('g').keys[0].label, 'вкл ▶');
});

test('keySeq / publicKeys (D-34): lookup by id only, no seq for clients', () => {
  const { keySeq, publicKeys } = require('../agents/keys');
  const adapter = { keys: [{ id: 'a', label: 'A', seq: 'X' }] };
  assert.strictEqual(keySeq(adapter, 'a'), 'X');
  for (const bad of ['b', null, undefined, 42, '']) assert.strictEqual(keySeq(adapter, bad), null, String(bad));
  assert.strictEqual(keySeq({}, 'a'), null, 'adapter without keys (owner command mirror)');
  assert.deepStrictEqual(publicKeys(adapter.keys), [{ id: 'a', label: 'A' }]);
  assert.deepStrictEqual(publicKeys(undefined), []);
});

test('scrollStep (D-31): integer >= 1 from config, otherwise 1; claude/opencode can be overridden', () => {
  const mkReg = (step) => loadAgents({ agents: { g: { command: process.execPath, scrollStep: step } } }, quiet).get('g').scrollStep;
  assert.strictEqual(mkReg(3), 3);
  assert.strictEqual(mkReg(undefined), 1);
  for (const bad of [0, -2, 2.5, '3', null, NaN]) assert.strictEqual(mkReg(bad), 1, String(bad));
  const reg = loadAgents({ agents: { claude: { command: process.execPath, scrollStep: 4 } } }, quiet);
  assert.strictEqual(reg.get('claude').scrollStep, 4);
  assert.strictEqual(reg.list()[0].scrollStep, 4);
});

test('generic: config args then owner raw args; no events, no replies', async () => {
  const a = generic.create('echo', { command: process.execPath, args: ['a', 5, 'b'] });
  assert.deepStrictEqual(await a.spawnSpec({ cwd: 'C:\\', title: 't', options: {}, rawArgs: ['--x'] }),
    { command: process.execPath, args: ['a', 'b', '--x'], env: {}, state: {} });
  assert.strictEqual(a.events, 'none');
  assert.deepStrictEqual(a.onHook({}, {}), []);
  assert.deepStrictEqual(a.onInput({}, 'x'), []);
  assert.deepStrictEqual(await a.reply({}, { requestId: 'r' }, 'once', { write() { throw new Error('no'); } }),
    { ok: false, events: [] });
  assert.strictEqual(a.isResumeLike({ options: {}, rawArgs: ['--resume'] }), false);
  assert.strictEqual(typeof a.subscribe({}, () => {}), 'function');
  assert.throws(() => generic.create('x', {}), /command/);
});

test('M-7: warning when args/prefixArgs are not arrays or contain non-strings', () => {
  const logged = [];
  const reg = loadAgents({ agents: {
    ok: { command: process.execPath, args: ['a'] },
    nums: { command: process.execPath, args: ['a', 5] },
    str: { command: process.execPath, args: '--x' },
    pre: { type: 'claude', command: process.execPath, prefixArgs: [null, 'x'] },
  } }, { log: (m) => logged.push(m) });
  assert.deepStrictEqual(reg.list().map((a) => a.id), ['ok', 'nums', 'str', 'pre'], 'agents still load');
  assert.strictEqual(logged.length, 3, logged.join('\n'));
  assert.match(logged.join('\n'), /«nums».*args/);
  assert.match(logged.join('\n'), /«str».*args/);
  assert.match(logged.join('\n'), /«pre».*prefixArgs/);
});

test('M-8: list() returns copies — callers cannot mutate adapter options', () => {
  const reg = loadAgents({ agents: { claude: { command: process.execPath } } }, quiet);
  const l = reg.list();
  l[0].options.push({ id: 'evil', type: 'bool' });
  l[0].options[0].label = 'changed';
  l[0].name = 'x';
  const again = reg.list()[0];
  assert.deepStrictEqual(again.options.map((o) => o.id), ['resume', 'skipPermissions']);
  assert.notStrictEqual(again.options[0].label, 'changed');
  assert.strictEqual(reg.get('claude').options[0].label, again.options[0].label);
  assert.strictEqual(again.name, 'Claude Code');
});

test('normalizeOptions keeps only declared bool options, strictly true', () => {
  const fake = { options: [{ id: 'resume', type: 'bool' }, { id: 'skip', type: 'bool' }] };
  assert.deepStrictEqual(normalizeOptions(fake, { resume: true, skip: 'yes', other: true }), { resume: true, skip: false });
  assert.deepStrictEqual(normalizeOptions(fake, null), { resume: false, skip: false });
  assert.deepStrictEqual(normalizeOptions(fake, ['resume']), { resume: false, skip: false });
});

test('M-8: diagnostics — unavailable defaultAgent, agents not an object, command in "not found"', () => {
  let logged = [];
  const log = (m) => logged.push(m);
  const reg = loadAgents({ defaultAgent: 'gone', agents: {
    gone: { type: 'generic', command: 'definitely-not-a-command-cb' },
    a: { command: process.execPath },
  } }, { log });
  assert.strictEqual(reg.defaultId, 'a');
  assert.match(logged.join('\n'), /«gone».*не найден.*definitely-not-a-command-cb/);
  assert.match(logged.join('\n'), /по умолчанию «gone» недоступен.*«a»/);

  logged = [];
  loadAgents({ defaultAgent: 'zzz', agents: { a: { command: process.execPath } } }, { log });
  assert.match(logged.join('\n'), /по умолчанию «zzz» недоступен.*«a»/);

  logged = [];
  const none = loadAgents({ defaultAgent: 'x', agents: { x: { command: 'definitely-not-a-command-cb' } } }, { log });
  assert.strictEqual(none.defaultId, null);
  assert.match(logged.join('\n'), /нет доступных агентов/);

  for (const bad of [[], 'claude', 5, null]) {
    logged = [];
    loadAgents({ agents: bad }, { log });
    assert.match(logged.join('\n'), /agents.*не объект/, JSON.stringify(bad));
  }
  logged = [];
  loadAgents({ defaultAgent: 'a', agents: { a: { command: process.execPath } } }, { log });
  assert.deepStrictEqual(logged, [], 'quiet when everything is fine');
  loadAgents({}, { log });
  assert.ok(!logged.some((m) => /не объект/.test(m)), 'absent agents key is the default, not an error');
});
