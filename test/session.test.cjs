'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const { Link, roomId, token, box, parseInvite, address, privateIP } = require('../signal.cjs');
const { controller } = require('../input.cjs');
const { broker } = require('../server/broker.cjs');

test('only private LAN endpoints or WSS at root; no credentials inside URLs', () => {
  const secret = token();
  for (const url of ['ws://192.168.10.2:49371', 'ws://100.64.0.5:49371', 'wss://desk.example.org']) {
    assert.deepEqual(parseInvite('FD1|' + url + '|' + secret), { url, secret });
  }
  for (const url of [
    'ws://example.org',
    'ws://192.168.1.1:8080',
    'https://x',
    'wss://u:p@x',
    'wss://a/b',
    'file:///a',
  ])
    assert.throws(() => address(url));
  assert.equal(privateIP('100.128.1.1'), false);
  assert.throws(() => parseInvite('FD1|wss://example.org|1234'));
});
test('encrypted packets reject damage, reflection, replay and a different session', () => {
  const secret = token(),
    h = 'a'.repeat(64),
    v = 'b'.repeat(64);
  const a = box(secret, 'host', h, v),
    b = box(secret, 'view', h, v);
  const data = { t: 'offer', sdp: 'example video session' };
  const msg = a.seal(data);
  assert.throws(() => a.open(msg));
  assert.throws(() => b.open('_' + msg));
  assert.throws(() => box(secret, 'view', h, 'c'.repeat(64)).open(msg));
  assert.throws(() => box(token(), 'view', h, v).open(msg));
  assert.deepEqual(b.open(msg), data);
  assert.throws(() => b.open(msg));
  assert.deepEqual(a.open(b.seal({ ok: 1 })), { ok: 1 });
});
test(
  'two peers exchange signaling and re-pair after an interrupted socket',
  { timeout: 10000 },
  async (t) => {
    const key = token(),
      secret = token();
    const server = await broker({ admin: key, onlyRoom: roomId(secret), port: 0 });
    const url = 'ws://127.0.0.1:' + server.port;
    const host = new Link({ role: 'host', key, url, secret });
    const view = new Link({ role: 'view', url, secret });
    t.after(() => {
      host.close();
      view.close();
      server.close();
    });
    host.connect();
    await once(host, 'ready');
    let paired = Promise.all([once(host, 'pair'), once(view, 'pair')]);
    view.connect();
    await paired;
    const data = once(host, 'data');
    view.send({ t: 'request', value: 42 });
    assert.deepEqual((await data)[0], { t: 'request', value: 42 });
    const before = host.channel;
    paired = Promise.all([once(host, 'pair'), once(view, 'pair')]);
    view.ws.terminate();
    await paired;
    assert.notEqual(before, host.channel);
    const reply = once(view, 'data');
    host.send({ t: 'answer', value: 77 });
    assert.deepEqual((await reply)[0], { t: 'answer', value: 77 });
  },
);
test('broker requires server key and denies extra viewers', { timeout: 5000 }, async (t) => {
  const key = token(),
    id = roomId(token()),
    s = await broker({ admin: key, port: 0 });
  t.after(() => s.close());
  const open = async (role, pass) => {
    const ws = new WebSocket('ws://127.0.0.1:' + s.port);
    await once(ws, 'open');
    ws.send(JSON.stringify({ role, id, key: pass }));
    return ws;
  };
  assert.equal((await once(await open('host', 'invalid'), 'close'))[0], 4003);
  assert.equal((await once(await open('view'), 'close'))[0], 4004);
  await once(await open('host', key), 'message');
  await once(await open('view'), 'message');
  assert.equal((await once(await open('view'), 'close'))[0], 4009);
});
test('Windows x64 INPUT layout, coordinates, scan codes and release', () => {
  const out = [],
    c = controller((b) => {
      out.push(b);
      return true;
    });
  c.input({ t: 'key', code: 'ArrowRight', down: true });
  c.input({ t: 'button', x: 1, y: 0.5, i: 0, down: true });
  c.input({ t: 'move', x: Infinity, y: 0 });
  c.input({ t: 'button', x: 0, y: 0, i: 5, down: true });
  c.input({ t: 'key', code: '__proto__', down: true });
  c.release();
  c.release();
  assert.equal(out.length, 4);
  assert.ok(out.every((b) => b.length === 40));
  assert.equal(out[0].readUInt32LE(0), 1);
  assert.equal(out[0].readUInt16LE(10), 77);
  assert.equal(out[0].readUInt32LE(12), 9);
  assert.equal(out[1].readUInt32LE(8), 65535);
  assert.equal(out[1].readUInt32LE(12), 32768);
  assert.equal(out[1].readUInt32LE(20), 0x8003);
  assert.equal(out[2].readUInt32LE(12), 11);
  assert.equal(out[3].readUInt32LE(20), 4);
  assert.equal(c.elevated(), false);
  let allow = true,
    releases = 0;
  const sticky = controller((b) => {
    if (allow && b.readUInt32LE(20) === 4) releases++;
    return allow;
  });
  sticky.input({ t: 'button', x: 0.5, y: 0.5, i: 0, down: true });
  allow = false;
  sticky.input({ t: 'button', x: 0.5, y: 0.5, i: 0, down: false });
  allow = true;
  sticky.release();
  assert.equal(releases, 0);
  const mapped = [];
  const multi = controller((b) => {
    mapped.push(b);
    return true;
  });
  multi.setRegion({ x: 0.5, y: 0, width: 0.5, height: 1 });
  multi.input({ t: 'button', x: 0.5, y: 0.5, i: 0, down: true });
  assert.equal(mapped[0].readUInt32LE(20), 0xc003);
  assert.equal(mapped[0].readInt32LE(8), Math.round(0.75 * 65535));
  multi.setRegion(null);
  multi.input({ t: 'button', x: 0.5, y: 0.5, i: 0, down: false });
  assert.equal(mapped[1].readUInt32LE(20), 0x8005);
  const ext = [];
  const extra = controller((b) => {
    ext.push(b);
    return true;
  });
  extra.input({ t: 'wheel', x: 0.5, y: 0.5, delta: 0, deltaX: 120 });
  extra.input({ t: 'button', x: 0.5, y: 0.5, i: 3, down: true });
  extra.input({ t: 'button', x: 0.5, y: 0.5, i: 5, down: true });
  extra.input({ t: 'key', code: 'PrintScreen', down: true });
  extra.release();
  assert.equal(ext.length, 5);
  assert.equal(ext[0].readUInt32LE(20), 0x9001);
  assert.equal(ext[0].readInt32LE(16), 120);
  assert.equal(ext[1].readUInt32LE(20), 0x8081);
  assert.equal(ext[1].readInt32LE(16), 1);
  assert.equal(ext[2].readUInt16LE(10), 55);
  assert.equal(ext[2].readUInt32LE(12), 9);
  assert.equal(ext[3].readUInt32LE(12), 11);
  assert.equal(ext[4].readUInt32LE(20), 0x0100);
  assert.equal(ext[4].readInt32LE(16), 1);
});
test('Cloudflare adapter exposes only temporary credentials and approved TURN addresses', async () => {
  const { cloudflare } = require('../server/turn.cjs');
  const issue = cloudflare('key-id', 'server-only', async (uri, options) => {
    assert.match(uri, /\/key-id\/credentials\/generate-ice-servers$/);
    assert.equal(options.headers.Authorization, 'Bearer server-only');
    assert.equal(JSON.parse(options.body).ttl, 14400);
    return {
      ok: true,
      json: async () => ({
        iceServers: [
          { urls: ['stun:stun.cloudflare.com:3478'] },
          {
            urls: [
              'turns:turn.cloudflare.com:443?transport=tcp',
              'turn:turn.cloudflare.com:53?transport=udp',
              'turn:bad.example:443',
            ],
            username: 'short',
            credential: 'temporary',
            ignored: 'server-only',
          },
        ],
      }),
    };
  });
  assert.deepEqual(await issue(), [
    {
      urls: [
        'turns:turn.cloudflare.com:443?transport=tcp',
        'turn:turn.cloudflare.com:53?transport=udp',
      ],
      username: 'short',
      credential: 'temporary',
    },
  ]);
  await assert.rejects(cloudflare('key-id', 'secret', async () => ({ ok: false }))());
});
test(
  'LAN refusal, automatic retry and immediate port reuse on a new invitation',
  { timeout: 10000 },
  async (t) => {
    const secret = token(),
      key = token(),
      options = { admin: key, onlyRoom: roomId(secret), port: 0 };
    const first = await broker(options);
    const url = 'ws://127.0.0.1:' + first.port;
    const host = new Link({ role: 'host', key, url, secret }),
      view = new Link({ role: 'view', url, secret });
    first.close(180);
    let replacement;
    t.after(() => {
      host.close();
      view.close();
      replacement?.close();
    });
    replacement = await broker({ ...options, port: first.port });
    replacement.close();
    replacement = null;
    const failure = once(view, 'state');
    view.connect();
    const [message] = await failure;
    assert.match(message, /^L01/);
    assert.doesNotMatch(message, /Восстанавливаю|сервер/);
    replacement = await broker({ ...options, port: first.port });
    const ready = once(view, 'pair');
    host.connect();
    await ready;
    const lost = once(view, 'state');
    view.ws.terminate();
    assert.match((await lost)[0], /^L05/);
  },
);
test(
  'expired LAN invitation reports a specific error without disclosing the code',
  { timeout: 5000 },
  async (t) => {
    const server = await broker({ admin: token(), onlyRoom: roomId(token()), port: 0 });
    const secret = token(),
      view = new Link({ role: 'view', url: 'ws://127.0.0.1:' + server.port, secret });
    t.after(() => {
      view.close();
      server.close();
    });
    const fatal = once(view, 'fatal');
    view.connect();
    const [message] = await fatal;
    assert.match(message, /^L04/);
    assert.equal(message.includes(secret), false);
  },
);
test(
  'quick.cjs serves health headers, expands TURN TCP, advertises relay and forwards backup',
  { timeout: 10000 },
  async (t) => {
    const { startQuickServer } = require('../server/quick.cjs');
    const server = await startQuickServer({
      host: '127.0.0.1',
      port: 0,
      relayFallback: true,
      staticTurn: {
        urls: ['turn:relay1.expressturn.com:3478'],
        username: 'u',
        credential: 'p',
      },
    });
    const base = 'http://127.0.0.1:' + server.port;
    const url = 'ws://127.0.0.1:' + server.port;
    const secret = '655949762';
    const host = new Link({ role: 'host', quick: true, url, secret });
    const view = new Link({ role: 'view', quick: true, url, secret });
    t.after(() => {
      host.close();
      view.close();
      server.close();
    });
    const health = await fetch(base + '/health');
    assert.equal(health.status, 200);
    assert.equal(await health.text(), 'ok');
    assert.equal(health.headers.get('x-flowdesk-relay'), '1');
    assert.equal(health.headers.get('x-flowdesk-turn'), 'static');

    const rawId = roomId('raw-turn-check');
    const rawHost = new WebSocket(url);
    const rawView = new WebSocket(url);
    t.after(() => {
      rawHost.terminate();
      rawView.terminate();
    });
    await Promise.all([once(rawHost, 'open'), once(rawView, 'open')]);
    const hostMsgs = [];
    rawHost.on('message', (d) => hostMsgs.push(JSON.parse(d.toString())));
    const hostReady = once(rawHost, 'message');
    rawHost.send(JSON.stringify({ role: 'host', id: rawId }));
    assert.deepEqual(JSON.parse((await hostReady)[0].toString()), { t: 'ready', relay: true });
    const rawPair = new Promise((resolve) => {
      rawHost.on('message', (d) => {
        const msg = JSON.parse(d.toString());
        if (msg.t === 'pair') resolve(msg);
      });
    });
    rawView.send(JSON.stringify({ role: 'view', id: rawId }));
    const pairMsg = await rawPair;
    assert.ok(pairMsg.ice[0].urls.includes('turn:relay1.expressturn.com:3478?transport=tcp'));
    assert.equal(pairMsg.ice[0].username, 'u');
    assert.equal(pairMsg.ice[0].credential, 'p');

    host.connect();
    await once(host, 'ready');
    assert.equal(host.relay, true);
    const paired = Promise.all([once(host, 'pair'), once(view, 'pair')]);
    view.connect();
    await paired;
    assert.equal(view.relay, true);
    const forwarded = once(host, 'data');
    view.send({ t: 'backup', sid: '1' });
    assert.deepEqual((await forwarded)[0], { t: 'backup', sid: '1' });
  },
);
