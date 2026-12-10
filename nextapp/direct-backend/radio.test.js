'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { WebSocket } = require('ws');

const port = process.env.TEST_PORT || '18137';
const base = process.env.TEST_URL || ('http://127.0.0.1:' + port);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function start(database) {
  const processHandle = spawn(process.execPath, ['server.js'], {
    cwd: __dirname, env: { ...process.env, PORT: port, NEXTAPP_DB: database }, stdio: 'inherit'
  });
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      if ((await fetch(base + '/health')).ok) return processHandle;
    } catch {}
    if (processHandle.exitCode !== null) break;
    await delay(100);
  }
  processHandle.kill();
  throw new Error('Radio server did not start');
}

async function stop(child) {
  const exit = once(child, 'exit');
  child.kill();
  await exit;
}

async function joinRadio(name, key = randomBytes(32).toString('hex')) {
  const ws = new WebSocket(base.replace(/^http/, 'ws') + '/radio');
  const messages = [];
  const audio = [];
  ws.on('message', (data, binary) => (binary ? audio : messages).push(binary ? data : JSON.parse(data)));
  await once(ws, 'open');
  const send = packet => ws.send(JSON.stringify(packet));
  const expect = async (type, match = () => true) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const index = messages.findIndex(item => item.type === type && match(item));
      if (index !== -1) return messages.splice(index, 1)[0];
      await delay(30);
    }
    assert.fail('Missing ' + type + ' for ' + name);
  };
  send({ type: 'join', key, name });
  const { id } = await expect('joined');
  return { id, ws, key, audio, send, expect };
}

test('direct radio assigns stable IDs and routes audio only to the intended peer', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nextapp-test-'));
  const database = join(directory, 'radio.sqlite');
  let server = process.env.TEST_URL ? null : await start(database);
  const clients = [];
  t.after(async () => {
    for (const peer of clients) peer.ws.terminate();
    if (server) await stop(server);
    await rm(directory, { recursive: true, force: true });
  });
  const a = await joinRadio('Teste Eric');
  clients.push(a);
  const b = await joinRadio('Teste Ryan');
  clients.push(b);
  const c = await joinRadio('Teste Ouvidor');
  clients.push(c);
  assert.equal(new Set([a.id, b.id, c.id]).size, 3);
  assert.match(String(a.id), /^\d{5}$/);

  a.send({ type: 'lookup', id: b.id, request: 1 });
  assert.equal((await a.expect('contact', item => item.request === 1)).online, true);
  a.send({ type: 'talk', target: b.id, sequence: 1 });
  await a.expect('granted', item => item.sequence === 1);
  await b.expect('speaker', item => item.incoming);
  c.send({ type: 'lookup', id: b.id, request: 2 });
  await c.expect('contact', item => item.request === 2);
  c.send({ type: 'talk', target: b.id, sequence: 2 });
  await c.expect('busy', item => item.sequence === 2);
  const sample = Buffer.from([1, 2, 3, 4]);
  a.ws.send(sample);
  await delay(250);
  assert.deepEqual(b.audio, [sample]);
  assert.deepEqual(c.audio, []);
  assert.deepEqual(a.audio, []);
  a.send({ type: 'release' });
  await b.expect('speaker', item => item.name === null);

  b.send({ type: 'talk', target: a.id, sequence: 3 });
  await b.expect('granted', item => item.sequence === 3);
  await a.expect('speaker', item => item.incoming);
  b.ws.send(sample);
  await delay(250);
  assert.deepEqual(a.audio, [sample]);
  assert.deepEqual(c.audio, []);
  b.send({ type: 'release' });
  await a.expect('speaker', item => item.name === null);
  b.ws.close();
  await a.expect('contact', item => item.id === b.id && item.online === false);

  if (server) {
    await stop(server);
    server = null;
    server = await start(database);
  }
  const returning = await joinRadio('Teste Ryan', b.key);
  clients.push(returning);
  assert.equal(returning.id, b.id);
});
