'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { broker } = require('../server/broker.cjs');
const { Link, roomId, token } = require('../signal.cjs');
const quick = require('../quick.cjs');
test('local IDs are self-contained and cannot address public hosts', () => {
  for (const ip of [
    '10.0.0.0',
    '10.255.255.255',
    '172.16.0.0',
    '172.31.255.255',
    '192.168.11.44',
    '192.168.255.255',
    '100.64.0.2',
    '100.127.255.255',
    '169.254.0.1',
    '127.0.0.1',
  ]) {
    const code = quick.localId(ip);
    assert.match(code, /^\d{12}$/);
    assert.equal(quick.parseId(code.match(/.../g).join(' ')).url, 'ws://' + ip + ':49371');
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '127.0.0.2', 'example.org'])
    assert.throws(() => quick.localId(ip));
  for (const code of ['9', '000000000000', '999999999999', 'abc.123456789', '1234567890'])
    assert.throws(() => quick.parseId(code));
  const id = quick.internetId();
  assert.equal(id.length, 9);
  assert.equal(quick.parseId(id).url, quick.endpoint);
});
test(
  'ID peers display the same number and rejoin with their original identities',
  { timeout: 10000 },
  async (t) => {
    const key = token(),
      secret = quick.localId('127.0.0.1');
    const service = await broker({ admin: key, port: 0, onlyRoom: roomId(secret) });
    const opts = { secret, url: 'ws://127.0.0.1:' + service.port, quick: true };
    const host = new Link({ ...opts, role: 'host', key });
    const view = new Link({ ...opts, role: 'view' });
    t.after(() => {
      host.close();
      view.close();
      service.close();
    });
    host.connect();
    await once(host, 'ready');
    let pair = Promise.all([once(host, 'pair'), once(view, 'pair')]);
    view.connect();
    await pair;
    assert.match(host.check, /^\d{4} \d{4}$/);
    assert.equal(view.check, host.check);
    host.pinned = host.remoteKey;
    view.pinned = view.remoteKey;
    pair = Promise.all([once(host, 'pair'), once(view, 'pair')]);
    view.ws.terminate();
    await pair;
    assert.equal(host.remoteKey, host.pinned);
    assert.equal(view.check, host.check);
    const got = once(view, 'data');
    host.send({ t: 'ok' });
    assert.deepEqual((await got)[0], { t: 'ok' });
    const left = once(host, 'left');
    view.close();
    await left;
    const other = new Link({ ...opts, role: 'view' });
    t.after(() => other.close());
    const denied = once(host, 'fatal');
    other.connect();
    await denied;
    assert.equal(host.channel, null);
  },
);
