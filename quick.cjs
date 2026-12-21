'use strict';
const {
  randomInt,
  generateKeyPairSync,
  createPublicKey,
  diffieHellman,
  createHmac,
} = require('node:crypto');
const { isIPv4 } = require('node:net');
const endpoint = 'wss://flowdesk-id-production.up.railway.app';
// A local ID contains a compact address and a random suffix. IDs are public locators, not passwords.
const ranges = [
  [10, 0, 0, 0, 2 ** 24],
  [172, 16, 0, 0, 2 ** 20],
  [192, 168, 0, 0, 65536],
  [100, 64, 0, 0, 2 ** 22],
  [169, 254, 0, 0, 65536],
  [127, 0, 0, 1, 1],
];
const n = (parts) => parts.slice(0, 4).reduce((a, v) => a * 256 + Number(v), 0);
function localId(ip) {
  if (!isIPv4(ip)) throw Error('Выбери IPv4 своей сети');
  let base = 10000000;
  for (const entry of ranges) {
    const offset = n(ip.split('.')) - n(entry);
    if (offset >= 0 && offset < entry[4])
      return String(base + offset) + String(randomInt(10000)).padStart(4, '0');
    base += entry[4];
  }
  throw Error('Выбери адрес локальной сети');
}
function parseId(value) {
  const code = value.replace(/[ -]/g, '');
  if (/^\d{9}$/.test(code)) return { secret: code, quick: true, url: endpoint };
  if (/^\d{12}$/.test(code)) {
    let offset = Number(code.slice(0, 8)) - 10000000;
    for (const entry of ranges) {
      if (offset >= 0 && offset < entry[4]) {
        const v = n(entry) + offset;
        const ip = [24, 16, 8, 0].map((shift) => (v >>> shift) & 255).join('.');
        return { secret: code, quick: true, url: 'ws://' + ip + ':49371' };
      }
      offset -= entry[4];
    }
  }
  throw Error('Проверь ID. Нужно 9 цифр для интернета или 12 для локальной сети.');
}
function identity() {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  const key = publicKey.export({ format: 'jwk' }).x;
  return {
    key,
    derive(remote, code, hostNonce, viewNonce) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(remote) || key === remote) throw Error('Invalid public key');
      const peer = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: remote }, format: 'jwk' });
      if (peer.export({ format: 'jwk' }).x !== remote) throw Error('Invalid public key');
      const shared = diffieHellman({ privateKey, publicKey: peer });
      const derive = (label) =>
        createHmac('sha256', shared)
          .update(['FlowDesk-ID/1', label, code, hostNonce, viewNonce].join('|'))
          .digest();
      const digits = (derive('compare').readUInt32BE(0) % 100000000).toString().padStart(8, '0');
      return {
        secret: derive('session').toString('base64url'),
        check: digits.slice(0, 4) + ' ' + digits.slice(4),
      };
    },
  };
}
module.exports = {
  identity,
  localId,
  parseId,
  internetId: () => String(randomInt(100000000, 1000000000)),
  endpoint,
};
