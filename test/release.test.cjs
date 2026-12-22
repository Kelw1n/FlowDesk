'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const { Quality, sampleVideo } = require('../quality.js');
const { pack, unpack, newId, number } = require('../exchange.cjs');
const {
  sha,
  runtimeID,
  repository,
  fetchRelease,
  newer,
  policy,
  verifyManifest,
} = require('../updates.cjs');
const payload = Buffer.from('test package');
const manifest = {
  product: 'Kelw1n/FlowDesk',
  target: 'win32-x64',
  version: '0.3.0',
  runtime: runtimeID(),
  size: payload.length,
  sha256: sha(payload),
};
const mockRead = async (url) =>
  url.startsWith('https://api.github.com/')
    ? Buffer.from(JSON.stringify({ tag_name: 'v0.3.0' }))
    : new URL(url).pathname.endsWith('update.json')
      ? Buffer.from(JSON.stringify(manifest))
      : url.endsWith('asar')
        ? payload
        : Buffer.from('{}');
test('manual invitation and response preserve each role and have a shared verification number', () => {
  const id = newId();
  const build = (dir) => ({
    id,
    control: true,
    sdp: [
      'v=0',
      'm=video 9 UDP/TLS/RTP/SAVPF 96',
      'a=fingerprint:sha-256 FF',
      'a=' + dir,
      'a=candidate:1 1 UDP 42 127.0.0.1 80 typ host',
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      '',
    ].join('\r\n'),
  });
  const a = pack('offer', build('sendonly')),
    b = pack('answer', build('recvonly'));
  assert.equal(unpack('answer', b).id, unpack('offer', a).id);
  assert.throws(() => unpack('offer', b));
  assert.throws(() => unpack('answer', b + 'x'));
  for (const [kind, code] of [
    ['offer', a],
    ['answer', b],
  ]) {
    const bytes = Buffer.from(code.slice(4), 'base64url');
    for (const extra of [Buffer.of(1), Buffer.from('suffix'), bytes]) {
      const bad = code.slice(0, 4) + Buffer.concat([bytes, extra]).toString('base64url');
      assert.throws(() => unpack(kind, bad));
    }
  }
  assert.throws(() => unpack('offer', 'FD2.' + 'X'.repeat(8001)));
  assert.match(number(a, b), /^[A-F0-9]{4} [A-F0-9]{4}$/);
});
test('auto mode tolerates spikes and needs a stable recovery window', () => {
  const q = new Quality();
  assert.equal(q.observe(0.12, 50, 5), undefined);
  q.observe(0, 20, 5);
  q.observe(0.05, 50, 1);
  q.observe(0.05, 50, 1);
  assert.equal(q.observe(0.05, 50, 1), 'fast');
  for (let i = 0; i < 15; i++) assert.equal(q.observe(0, 45, 5), undefined);
  assert.equal(q.observe(0, 45, 5), 'normal');
});
test('statistics use interval deltas', () => {
  const before = {
    timestamp: 1000,
    bytesReceived: 200,
    packetsReceived: 100,
    packetsLost: 2,
    framesDecoded: 1,
    totalDecodeTime: 0,
  };
  const after = {
    timestamp: 2000,
    bytesReceived: 125200,
    packetsReceived: 198,
    packetsLost: 4,
    framesDecoded: 11,
    totalDecodeTime: 0.05,
  };
  assert.deepEqual(sampleVideo(after, before), { loss: 0.02, decode: 5, mbps: 1 });
  assert.equal(sampleVideo(before, after), null);
});
test('update signer is restricted to this repository workflow on main', async () => {
  const valid = 'https://github.com/Kelw1n/FlowDesk/.github/workflows/release.yml@refs/heads/main';
  assert.match(valid, new RegExp(policy.certificateIdentityURI));
  assert.doesNotMatch(valid + '-dev', new RegExp(policy.certificateIdentityURI));
  assert.doesNotMatch(valid.replace('Kelw1n', 'fork'), new RegExp(policy.certificateIdentityURI));
  await assert.rejects(verifyManifest(payload, {}));
});
test('version checks, failed signature and corrupt package block updates', async () => {
  assert.equal(newer('0.12.0', '0.9.9'), true);
  assert.equal(newer('../1.0.0', '0.2.0'), false);
  assert.equal((await fetchRelease('0.3.0', mockRead)).state, 'current');
  await assert.rejects(fetchRelease('0.2.0', mockRead), /Sigstore/);
  const tamper = async (url) => (url.endsWith('asar') ? Buffer.from('bad') : mockRead(url));
  await assert.rejects(
    fetchRelease('0.2.0', tamper, async () => {}),
    /mismatch/,
  );
});
test('staged update promotes on healthy start, failed trial rolls back to previous version', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowdesk-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = repository(dir, '0.2.0');
  assert.equal(store.boot(), dir);
  store.stage(manifest, payload, { notes: '- Новый релиз', publishedAt: '2026-12-22T12:00:00Z' });
  assert.equal(store.pending, '0.3.0');
  assert.equal(store.pendingMeta?.notes, '- Новый релиз');
  const current = store.boot();
  store.healthy();
  assert.equal(store.boot(), current);
  assert.throws(() => store.stage(manifest, payload));
  const next = Buffer.from('next release'),
    m = { ...manifest, version: '0.4.0', size: next.length, sha256: sha(next) };
  store.stage(m, next);
  assert.notEqual(store.boot(), current);
  assert.equal(store.boot(), current);
  assert.throws(() => store.stage(m, next));
  fs.writeFileSync(current, 'corrupt');
  assert.equal(store.boot(), dir);
});
test('only fetch the signed update tag matching the latest published release', async () => {
  const read = async (url) => {
    if (url.includes('api.github.com'))
      return Buffer.from(
        JSON.stringify({
          tag_name: 'v0.3.0',
          body: '- Добавлены уведомления\n- Исправлен баг',
          published_at: '2026-12-22T12:00:00Z',
        }),
      );
    assert.ok(
      url.startsWith('https://raw.githubusercontent.com/Kelw1n/FlowDesk/refs/tags/ota-v0.3.0/'),
    );
    return mockRead(url);
  };
  let checked = 0;
  const r = await fetchRelease('0.2.1', read, async (data) => {
    assert.equal(JSON.parse(data).version, '0.3.0');
    checked++;
  });
  assert.equal(checked, 1);
  assert.equal(r.state, 'ready');
  assert.equal(r.notes, '- Добавлены уведомления\n- Исправлен баг');
  assert.equal(r.publishedAt, '2026-12-22T12:00:00Z');
  assert.deepEqual(r.payload, payload);
  await assert.rejects(
    fetchRelease('0.2.1', async (url) =>
      url.includes('api.github.com') ? Buffer.from('{"tag_name":"v0.4.0"}') : mockRead(url),
    ),
    /Unexpected release/,
  );
});
test('route diagnostics distinguish STUN, connectivity, transport and capture without exposing IPs', () => {
  const { failure, routes } = require('../exchange.cjs');
  const local = 'a=candidate:1 1 udp 100 192.168.3.4 52510 typ host';
  const mapped = 'a=candidate:2 1 udp 101 203.0.113.1 38452 typ srflx raddr 0.0.0.0 rport 0';
  assert.equal(routes(local), 'local');
  assert.equal(routes(mapped), 'mapped');
  assert.equal(routes('a=candidate:2 1 udp 101 2001:db8::2 33455 typ host'), 'ipv6');
  assert.match(failure(local, local, 'route'), /^D01/);
  assert.match(failure(local, mapped, 'route'), /^D02/);
  assert.match(failure(local, mapped, 'transport'), /^D03/);
  assert.match(failure(local, local, 'capture'), /^D04/);
  assert.doesNotMatch(failure(local, mapped, 'route'), /192\.168|203\.0/);
});
test('sustained packet loss can lower quality while the decoder is stalled', () => {
  const q = new Quality();
  assert.equal(q.observe(0.1, 50, null), undefined);
  assert.equal(q.observe(0.1, 50, null), undefined);
  assert.equal(q.observe(0.1, 50, null), 'fast');
  for (let i = 0; i < 20; i++) assert.equal(q.observe(null, 0, null), undefined);
});
test('windows icon uses standard BMP DIB entries for small sizes and PNG for 256px', () => {
  const icoPath = path.join(__dirname, '..', 'assets', 'flowdesk.ico');
  if (!fs.existsSync(icoPath)) return;
  const buf = fs.readFileSync(icoPath);
  assert.equal(buf.readUInt16LE(0), 0);
  assert.equal(buf.readUInt16LE(2), 1);
  const count = buf.readUInt16LE(4);
  assert.ok(count >= 6);
  const sizes = new Set();
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    const w = buf[off] || 256;
    const h = buf[off + 1] || 256;
    const size = buf.readUInt32LE(off + 8);
    const poff = buf.readUInt32LE(off + 12);
    assert.equal(w, h);
    assert.ok(poff + size <= buf.length);
    sizes.add(w);
    if (w < 256) {
      assert.equal(buf.readUInt32LE(poff), 40);
      assert.equal(buf.readInt32LE(poff + 4), w);
      assert.equal(buf.readInt32LE(poff + 8), h * 2);
      assert.equal(buf.readUInt16LE(poff + 14), 32);
      assert.equal(buf.readUInt32LE(poff + 16), 0);
    } else {
      assert.deepEqual(buf.subarray(poff, poff + 8), pngSig);
    }
  }
  for (const required of [16, 24, 32, 48, 256]) assert.ok(sizes.has(required));
});
test('main.cjs uses tray balloon instead of WinToast Notification to avoid broken temp shortcuts', () => {
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'main.cjs'), 'utf8');
  assert.doesNotMatch(mainSrc, /\bnew\s+Notification\s*\(/);
  assert.match(mainSrc, /displayBalloon/);
  assert.match(mainSrc, /cleanupBrokenShortcut/);
});
