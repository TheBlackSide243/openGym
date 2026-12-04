import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-loaded-'));
process.env.DATA_DIR = DIR;
fs.writeFileSync(path.join(DIR, 'secret'), 'x'.repeat(64));

const cfgStore = await import('../coach/config.js');
const { psUrl, loadedModel, modelForJob } = await import('../coach/loaded-model.js');
const { warmOnce } = await import('../coach/warmup.js');

const quiet = { log: () => {} };
const ps = (...names) => async url => {
  assert.match(String(url), /\/api\/ps$/);
  return new Response(JSON.stringify({ models: names.map(n => ({ name: n, model: n })) }), { status: 200 });
};
const setup = (extra = {}) => {
  cfgStore.reset();
  cfgStore.save({ enabled: true, provider: 'compatible', models: { compatible: 'chosen' }, providerOptions: { compatible: { baseUrl: 'http://ollama.test:11434/v1' } }, useLoadedModel: false, warmup: true, ...extra });
};

test('psUrl finds Ollama\'s own path whatever prefix the base carries', () => {
  assert.equal(psUrl('http://h:11434'), 'http://h:11434/api/ps');
  assert.equal(psUrl('http://h:11434/'), 'http://h:11434/api/ps');
  assert.equal(psUrl('http://h:11434/v1'), 'http://h:11434/api/ps');
  assert.equal(psUrl('http://h:11434/v1/'), 'http://h:11434/api/ps');
  assert.equal(psUrl('http://h:11434/api'), 'http://h:11434/api/ps');
  assert.equal(psUrl(''), null);
});

test('off by default: the chosen model, and Ollama is not even asked', async t => {
  setup();
  t.after(() => cfgStore.reset());
  let calls = 0;
  assert.equal(await modelForJob(cfgStore.load(), async () => { calls++; return new Response('{}'); }), 'chosen');
  assert.equal(calls, 0);
});

test('on: the model Ollama has in memory wins over the chosen one', async t => {
  setup({ useLoadedModel: true });
  t.after(() => cfgStore.reset());
  assert.equal(await modelForJob(cfgStore.load(), ps('loaded:7b')), 'loaded:7b');
  assert.equal(await loadedModel(cfgStore.load(), ps('a', 'b')), 'a');
});

test('on, but nothing loaded, not Ollama or no answer: back to the chosen model', async t => {
  setup({ useLoadedModel: true });
  t.after(() => cfgStore.reset());
  assert.equal(await modelForJob(cfgStore.load(), ps()), 'chosen', 'nothing in memory');
  assert.equal(await modelForJob(cfgStore.load(), async () => new Response('nope', { status: 404 })), 'chosen', 'not an Ollama server');
  assert.equal(await modelForJob(cfgStore.load(), async () => { throw new Error('ECONNREFUSED'); }), 'chosen', 'unreachable');
  assert.equal(await modelForJob(cfgStore.load(), async () => new Response('<html>', { status: 200 })), 'chosen', 'not JSON');
});

test('only a compatible endpoint is ever asked for its loaded model', async t => {
  setup({ useLoadedModel: true, provider: 'anthropic', models: { anthropic: 'claude-x' } });
  t.after(() => cfgStore.reset());
  let calls = 0;
  assert.equal(await modelForJob(cfgStore.load(), async () => { calls++; return new Response('{}'); }), 'claude-x');
  assert.equal(calls, 0);
});

test('warmup switched off sends nothing', async t => {
  setup({ warmup: false });
  t.after(() => cfgStore.reset());
  let calls = 0;
  const r = await warmOnce({ log: quiet, fetch: async () => { calls++; return new Response('{}'); } });
  assert.equal(r.skipped, true);
  assert.equal(calls, 0);
});

test('warmup with "use the loaded model" warms what is in memory and never loads one', async t => {
  setup({ useLoadedModel: true });
  t.after(() => cfgStore.reset());
  const chat = [];
  let loaded = [];
  const fakeFetch = async (url, init) => {
    if (/\/api\/ps$/.test(String(url))) return new Response(JSON.stringify({ models: loaded.map(n => ({ name: n })) }), { status: 200 });
    chat.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"coach_contract":1}' }, finish_reason: 'stop' }] }), { status: 200 });
  };

  assert.equal((await warmOnce({ log: quiet, fetch: fakeFetch })).skipped, true, 'nothing loaded: nothing is loaded just to warm it');
  assert.equal(chat.length, 0);

  loaded = ['in-memory'];
  const warm = await warmOnce({ log: quiet, fetch: fakeFetch });
  assert.equal(warm.ok, true, JSON.stringify(warm));
  assert.equal(chat.length, 2);
  assert.ok(chat.every(b => b.model === 'in-memory'));
});
