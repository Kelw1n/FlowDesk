'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { open, normalizeId } = require('../device.cjs');

test('permanent device ID persists across restarts and regenerates on demand', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowdesk-device-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const first = open(dir);
  const info1 = first.info();
  assert.match(info1.id, /^\d{9}$/);
  assert.equal(normalizeId(info1.id.match(/.../g).join(' ')), info1.id);
  first.setName('Домашний ПК');
  const second = open(dir);
  assert.equal(second.info().id, info1.id);
  assert.equal(second.info().name, 'Домашний ПК');
  assert.equal(second.info().publicKey, info1.publicKey);
  assert.equal('signPrivateKey' in second.info(), false);
  const regen = second.regenerateId();
  assert.match(regen.id, /^\d{9}$/);
  assert.equal(open(dir).info().id, regen.id);
});

test('Ed25519 trust proof verifies only matching ID, check number and signature', (t) => {
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'flowdesk-a-'));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'flowdesk-b-'));
  t.after(() => {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  });
  const host = open(dirA);
  const viewer = open(dirB);
  viewer.setName('Ноутбук друга');
  const code = host.info().id;
  const check = '1234 5678';
  const proof = viewer.signProof(code, check);
  assert.ok(proof);
  const verified = host.verifyProof(proof, code, check);
  assert.equal(verified.valid, true);
  assert.equal(verified.name, 'Ноутбук друга');
  assert.equal(host.verifyProof(proof, code, '9999 0000').valid, false);
  assert.equal(host.verifyProof(proof, '999999999', check).valid, false);
  assert.equal(host.verifyProof({ ...proof, peerSig: 'A'.repeat(86) }, code, check).valid, false);
  assert.equal(host.isTrusted(verified.key), null);
  host.trustPeer(verified.key, verified.name);
  assert.equal(host.isTrusted(verified.key)?.name, 'Ноутбук друга');
  host.untrustPeer(verified.key);
  assert.equal(host.isTrusted(verified.key), null);
});

test('saved contacts sort favorites first and preserve custom names on touchOnly', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowdesk-contacts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = open(dir);
  store.saveContact({ id: '111222333', name: 'Обычный', favorite: false });
  store.saveContact({ id: '444555666', name: 'Избранный', favorite: true });
  store.saveContact({ id: '111222333', name: 'АвтоИмя', touchOnly: true });
  const list = store.info().contacts;
  assert.equal(list[0].id, '444555666');
  assert.equal(list[1].id, '111222333');
  assert.equal(list[1].name, 'Обычный');
  store.saveContact({ id: '777888999', touchOnly: true });
  store.saveContact({ id: '777888999', name: 'ПК на работе', touchOnly: true });
  assert.equal(store.info().contacts.find((c) => c.id === '777888999').name, 'ПК на работе');
  store.removeContact('444555666');
  assert.equal(
    store.info().contacts.some((c) => c.id === '444555666'),
    false,
  );
});

test('custom TURN validates URLs, expands TCP transport, hides credential and clears cleanly', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowdesk-turn-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = open(dir);
  assert.equal(store.info().turn, null);
  assert.deepEqual(store.turnIce(), []);
  assert.ok(store.setTurn({ urls: 'https://bad.example', username: 'u', credential: 'p' }).error);
  const saved = store.setTurn({
    urls: 'relay1.expressturn.com:3478, turns:turn.example.com:443?transport=tcp',
    username: 'user1',
    credential: 'secret-pass',
  });
  assert.equal(saved.error, undefined);
  assert.equal(saved.device.turn.configured, true);
  assert.equal('credential' in saved.device.turn, false);
  assert.deepEqual(store.turnIce(), [
    {
      urls: [
        'turn:relay1.expressturn.com:3478',
        'turn:relay1.expressturn.com:3478?transport=tcp',
        'turns:turn.example.com:443?transport=tcp',
      ],
      username: 'user1',
      credential: 'secret-pass',
    },
  ]);
  const updated = store.setTurn({
    urls: 'turn:relay2.expressturn.com:3478',
    username: 'user2',
    credential: '',
  });
  assert.equal(updated.device.turn.username, 'user2');
  assert.equal(store.turnIce()[0].credential, 'secret-pass');
  const cleared = store.setTurn({ clear: true });
  assert.equal(cleared.device.turn, null);
  assert.deepEqual(store.turnIce(), []);
});

test('custom ID server accepts WSS origin, rejects insecure or path URLs, and clears to empty', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowdesk-idserver-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = open(dir);
  assert.equal(store.info().idServer, '');
  const ok = store.setIdServer('wss://my-flowdesk.onrender.com/');
  assert.equal(ok.error, undefined);
  assert.equal(ok.device.idServer, 'wss://my-flowdesk.onrender.com');
  assert.equal(open(dir).info().idServer, 'wss://my-flowdesk.onrender.com');
  for (const bad of [
    'ws://my-flowdesk.onrender.com',
    'https://my-flowdesk.onrender.com',
    'wss://my-flowdesk.onrender.com/sub',
    'wss://user:pass@my-flowdesk.onrender.com',
  ]) {
    assert.ok(store.setIdServer(bad).error, bad);
  }
  const cleared = store.setIdServer('');
  assert.equal(cleared.error, undefined);
  assert.equal(cleared.device.idServer, '');
  assert.equal(open(dir).info().idServer, '');
});
