'use strict';

const { createServer } = require('node:http');
const { createHash } = require('node:crypto');
const { WebSocket, WebSocketServer } = require('ws');
const { openStorage } = require('./storage');
const { openEvolution } = require('./evolution/http');
const { addRadio } = require('./evolution/radio');
let storage, evolution, upgradeV11;

const peers = new Map();
const limits = new Map();
const accountLimits = new Map();
const server = createServer((request, response) => {
  if (evolution && (request.url === '/v11' || request.url.startsWith('/v11/'))) return evolution.handle(request,response);
  const health = request.url === '/health';
  response.writeHead(health ? 200 : 404, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(health ? { ok: true } : { error: 'not_found' }));
});
const radio = new WebSocketServer({ noServer: true, maxPayload: 8192 });
server.on('upgrade',(r,s,h)=>{
  if(r.url==='/radio') return radio.handleUpgrade(r,s,h,p=>radio.emit('connection',p,r));
  if(r.url==='/v11/radio' && upgradeV11) return upgradeV11(r,s,h);
  s.destroy();
});

function send(peer, message) {
  if (peer.readyState === WebSocket.OPEN) peer.send(JSON.stringify(message));
}

function presence(peer) {
  return { id: peer.id, name: peer.name, online: peers.has(peer.id) };
}

function publishPresence(changed) {
  for (const peer of peers.values()) {
    if (peer.selected === changed.id) send(peer, { type: 'contact', ...presence(changed) });
  }
}

function finish(burst) {
  if (!burst) return;
  const { sender, receiver, timer } = burst;
  clearTimeout(timer);
  sender.burst = receiver.burst = null;
  send(sender, { type: 'speaker', name: null });
  send(receiver, { type: 'speaker', name: null });
}

async function register(peer, message) {
  if (typeof message.key !== 'string' || !/^[a-f0-9]{64}$/.test(message.key)) {
    peer.close(4003, 'Invalid credential');
    return;
  }
  const credential = createHash('sha256').update(message.key).digest('hex');
  let record = await storage.byCredential(credential);
  if (!record) {
    let attempts = limits.get(peer.address);
    if (!attempts) limits.set(peer.address, attempts = { expires: Date.now() + 600000, count: 0 });
    if (attempts.count++ >= 40) {
      peer.close(4003, 'Registration limit');
      return;
    }
    const name = String(message.name || '').trim().slice(0, 28);
    record = await storage.create(credential, name);
    if (!record) {
      peer.close(4003, 'No IDs available');
      return;
    }
  }
  if (peer.readyState !== WebSocket.OPEN) return;
  attach(peer, record);
}

function attach(peer, record) {
  const previous = peers.get(record.id);
  if (previous) {
    finish(previous.burst);
    previous.close(4003, 'Session replaced');
  }
  if (peer.id && peer.id !== record.id) {
    finish(peer.burst);
    peers.delete(peer.id);
    publishPresence(peer);
    peer.selected = null;
  }
  peer.id = record.id;
  peer.name = record.name;
  peers.set(peer.id, peer);
  clearTimeout(peer.deadline);
  send(peer, { type: 'joined', ...record });
  publishPresence(peer);
}

const accountActions = new Set(['register', 'verify', 'login', 'recover', 'reset']);

async function accountRequest(peer, message) {
  const action = message.action;
  if (!accountActions.has(action)) return;
  const reply = (ok, error) => send(peer, { type: 'account', action, ok, error });
  const accounts = storage.accounts;
  if (!accounts) return reply(false, 'unavailable');
  const now = Date.now();
  let limit = accountLimits.get(peer.address);
  if (!limit || limit.expires <= now) {
    if (accountLimits.size >= 10000 && !limit) return reply(false, 'rate_limit');
    limit = { expires: now + 60000, count: 0 };
    accountLimits.set(peer.address, limit);
  }
  if (++limit.count > 10) return reply(false, 'rate_limit');

  try {
    switch (action) {
      case 'register':
        return reply(!!peer.id && await accounts.register(peer.id, message.email, message.password));
      case 'verify':
        return reply(await accounts.verify(message.token));
      case 'recover':
        return reply(await accounts.recover(message.email));
      case 'reset':
        return reply(await accounts.reset(message.token, message.password));
      case 'login': {
        if (!await accounts.login(message.id, message.password)) return reply(false);
        const record = await storage.byId(message.id);
        if (!record || peer.readyState !== WebSocket.OPEN) return reply(false);
        attach(peer, record);
        return reply(true);
      }
    }
  } catch {
    console.error('NEXTAPP account operation failed');
    reply(false, 'unavailable');
  }
}

function transmit(peer, sequence) {
  const receiver = peers.get(peer.selected);
  if (!receiver) {
    send(peer, { type: 'unavailable', sequence });
    return;
  }
  if (peer.burst || receiver.burst) {
    send(peer, { type: 'busy', sequence });
    return;
  }
  const burst = { sender: peer, receiver, timer: setTimeout(() => finish(burst), 60000) };
  peer.burst = receiver.burst = burst;
  receiver.selected = peer.id;
  send(receiver, { type: 'contact', ...presence(peer) });
  send(receiver, { type: 'speaker', name: peer.name, incoming: true });
  send(peer, { type: 'granted', sequence });
}

radio.on('connection', (peer, request) => {
  peer.address = request.socket.remoteAddress;
  if (process.env.NEXTAPP_TRUST_PROXY === '1' && request.headers['x-forwarded-for']) {
    const forwarded = request.headers['x-forwarded-for'].split(',').map(value => value.trim());
    peer.address = forwarded[forwarded.length - 1];
  }
  peer.deadline = setTimeout(() => peer.close(4003, 'Handshake timeout'), 8000);
  peer.alive = true;
  peer.on('pong', () => { peer.alive = true; });
  peer.on('error', () => peer.terminate());
  peer.on('close', () => {
    clearTimeout(peer.deadline);
    finish(peer.burst);
    if (peers.get(peer.id) === peer) {
      peers.delete(peer.id);
      publishPresence(peer);
    }
  });
  let controls = Promise.resolve();
  peer.on('message', (data, isAudio) => {
    if (isAudio) {
      const burst = peer.burst;
      if (burst?.sender === peer && data.length <= 2048 &&
          burst.receiver.readyState === WebSocket.OPEN && burst.receiver.bufferedAmount < 131072) {
        burst.receiver.send(data, { binary: true });
      }
      return;
    }
    controls = controls.then(async () => {
      if (peer.readyState !== WebSocket.OPEN) return;
      let message;
      try { message = JSON.parse(data); } catch { return; }
      if (!message || typeof message !== 'object') return;
      if (message.type === 'account') {
        await accountRequest(peer, message);
        return;
      }
      if (!peer.id) {
        if (message.type === 'join') await register(peer, message);
        return;
      }
      if (peer.readyState !== WebSocket.OPEN || peers.get(peer.id) !== peer) return;
      switch (message.type) {
        case 'lookup': {
          const now = Date.now();
          if (!peer.lookupWindow || now - peer.lookupWindow > 60000) {
            peer.lookupWindow = now;
            peer.lookups = 0;
          }
          if (++peer.lookups > 25) {
            send(peer, { type: 'lookup_limited', request: message.request });
            break;
          }
          if (peer.burst) {
            send(peer, { type: 'lookup_limited', request: message.request });
            break;
          }
          if (!Number.isInteger(message.id) || message.id === peer.id) break;
          const known = await storage.byId(message.id);
          if (peer.readyState !== WebSocket.OPEN || peers.get(peer.id) !== peer) break;
          if (peer.burst) {
            send(peer, { type: 'lookup_limited', request: message.request });
            break;
          }
          const target = known ? { ...known, online: peers.has(known.id) } : { id: message.id, missing: true };
          peer.selected = target.missing ? null : target.id;
          send(peer, { type: 'contact', ...target, request: message.request });
          break;
        }
        case 'rename': {
          const name = String(message.name || '').trim().slice(0, 28);
          if (!name) break;
          await storage.rename(peer.id, name);
          if (peers.get(peer.id) !== peer) break;
          peer.name = name;
          send(peer, { type: 'joined', id: peer.id, name });
          publishPresence(peer);
          break;
        }
        case 'talk':
          if (Number.isSafeInteger(message.sequence) && message.target === peer.selected) {
            transmit(peer, message.sequence);
          } else {
            send(peer, { type: 'unavailable', sequence: message.sequence });
          }
          break;
        case 'release':
          if (peer.burst?.sender === peer) finish(peer.burst);
          break;
      }
    }).catch(() => {
      console.error('Radio control failed');
      peer.close(1011, 'Service unavailable');
    });
  });
});

setInterval(() => {
  for (const peer of radio.clients) {
    if (!peer.alive) peer.terminate();
    else {
      peer.alive = false;
      peer.ping();
    }
  }
  for (const [address, limit] of limits) if (limit.expires <= Date.now()) limits.delete(address);
  for (const [address, limit] of accountLimits) {
    if (limit.expires <= Date.now()) accountLimits.delete(address);
  }
}, 30000).unref();

async function start(options = {}) {
  storage = await openStorage(options);
  evolution = await openEvolution(storage);
  upgradeV11 = addRadio(evolution);
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(options.port ?? Number(process.env.PORT || 3000), options.host || '0.0.0.0',ok);});
  return {server,storage,evolution};
}
if (require.main === module) start().catch(() => {
  console.error('Could not start the radio database');
  process.exitCode = 1;
});
module.exports = { start };
