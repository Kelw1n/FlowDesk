'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { randomBytes } = require('node:crypto');
const { openTarget, openSource, validate } = require('../files.cjs');
const { fileTransfer } = require('../transfer.js');
async function folder(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flowdesk-files-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
test('only bounded, unambiguous single file names are accepted', () => {
  for (const name of [
    '',
    '../x',
    'x/y',
    'a\\b',
    'name:stream',
    'CON',
    'name.',
    '\u202etxt.exe',
    'a\u0000b',
    'x'.repeat(201),
  ])
    assert.throws(() => validate({ name, size: 1 }));
  for (const size of [-1, 0.5, NaN, Infinity, 4294967297])
    assert.throws(() => validate({ name: 'x', size }));
});
test('zero-byte and multipart files are committed only after verification', async (t) => {
  const dir = await folder(t);
  for (const size of [0, 16384, 50003]) {
    const original = path.join(dir, size + ' тест.bin'),
      dest = original + '.copy',
      data = randomBytes(size);
    await fs.writeFile(original, data);
    const a = await openSource(original),
      b = await openTarget(dest, a.info);
    try {
      while (true) {
        const block = await a.read();
        if (block.digest) {
          await b.finish(block.digest);
          break;
        }
        assert.ok(block.data.length <= 16384);
        await b.write(block.data);
        await assert.rejects(fs.stat(dest));
      }
      assert.deepEqual(await fs.readFile(dest), data);
    } finally {
      await a.close();
      await b.close();
    }
  }
});
test('partial, cancelled and corrupt files leave no final file or scratch data', async (t) => {
  const dir = await folder(t),
    dest = path.join(dir, 'sample');
  const b = await openTarget(dest, { size: 3, name: 'sample' });
  await assert.rejects(b.write(Buffer.alloc(4)));
  await b.write(Buffer.from('abc'));
  await assert.rejects(b.finish('invalid'));
  await b.close();
  const cancelled = await openTarget(dest, { size: 4, name: 'sample' });
  await cancelled.write(Buffer.from('a'));
  await cancelled.close();
  assert.deepEqual(await fs.readdir(dir), []);
});
test('a concurrent save cannot replace a file at the chosen destination', async (t) => {
  const dir = await folder(t),
    dest = path.join(dir, 'saved.txt');
  const meta = { name: 'remote.txt', size: 0 };
  const b = await openTarget(dest, meta);
  await fs.writeFile(dest, 'keep me');
  await assert.rejects(b.finish(require('node:crypto').createHash('sha256').digest('hex')));
  await b.close();
  await assert.rejects(openTarget(dest, meta));
  assert.equal(await fs.readFile(dest, 'utf8'), 'keep me');
});
test('declining an offer prevents any file bytes being read', async () => {
  const ops = [];
  const peers = [0, 1].map((i) =>
    fileTransfer({
      active: () => true,
      show() {},
      api: {
        async file(op) {
          ops.push(op);
          if (op === 'pick') return { name: 'file.txt', size: 90 };
          return null;
        },
      },
    }),
  );
  const links = peers.map((_, i) => ({
    readyState: 'open',
    send(data) {
      queueMicrotask(() => links[1 - i].onmessage({ data }));
    },
  }));
  peers.forEach((p, i) => p.bind(links[i], () => {}));
  await peers[0].send();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(ops, ['pick', 'accept', 'cancel', 'cancel']);
});
test('transfer sends flow-control ACKs even when chunk sizes are not multiples of 256 KiB', async () => {
  const sentControl = [];
  const rx = fileTransfer({
    active: () => true,
    show() {},
    api: {
      async file(op, _id, payload) {
        if (op === 'accept') return { name: payload.name, size: payload.size };
        return true;
      },
    },
  });
  const ch = {
    readyState: 'open',
    send(data) {
      if (typeof data === 'string') sentControl.push(JSON.parse(data));
    },
  };
  rx.bind(ch, () => {});
  const id = 'a'.repeat(32);
  ch.onmessage({ data: JSON.stringify({ t: 'offer', id, name: 'odd.bin', size: 300000 }) });
  await new Promise((r) => setTimeout(r, 10));
  for (let i = 0; i < 20; i++) {
    ch.onmessage({ data: new ArrayBuffer(14000) });
  }
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(sentControl.some((m) => m.t === 'ack' && m.done >= 262144));
});
