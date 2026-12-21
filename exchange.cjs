'use strict';
// Manual, one-use offer/answer exchange. Compression is for transport in chat, not secrecy.
const { brotliCompressSync, brotliDecompressSync, constants } = require('node:zlib');
const { randomBytes, createHash } = require('node:crypto');
const newId = () => randomBytes(16).toString('hex');
function check(payload, role) {
  const { sdp, id, control } = payload;
  const direction = role === 'offer' ? 'sendonly' : 'recvonly';
  if (
    typeof sdp !== 'string' ||
    sdp.length > 48000 ||
    !/^v=0\r?\n/.test(sdp) ||
    typeof id !== 'string' ||
    !/^[a-f0-9]{32}$/.test(id) ||
    typeof control !== 'boolean' ||
    (sdp.match(/^m=/gm) || []).length !== 2 ||
    !/^m=video \d+ UDP\/TLS\/RTP\/SAVPF /m.test(sdp) ||
    !/^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel/m.test(sdp) ||
    !/^a=fingerprint:sha-256 /m.test(sdp) ||
    !sdp.includes('a=' + direction + '\r\n') ||
    !/^a=candidate:/m.test(sdp)
  )
    throw Error('Неполные параметры соединения. Создай новый код.');
  return { sdp, id, control };
}
function pack(role, payload) {
  const clean = check(payload, role);
  const bytes = brotliCompressSync(Buffer.from(JSON.stringify(clean)), {
    params: { [constants.BROTLI_PARAM_QUALITY]: 5 },
  });
  const code = (role === 'offer' ? 'FD2.' : 'FDR.') + bytes.toString('base64url');
  if (code.length > 8000) throw Error('Код слишком длинный. Выбери другой способ подключения.');
  return code;
}
function unpack(role, code) {
  const prefix = role === 'offer' ? 'FD2.' : 'FDR.';
  try {
    if (
      typeof code !== 'string' ||
      code.length > 8000 ||
      !code.startsWith(prefix) ||
      !/^[a-zA-Z0-9_-]+$/.test(code.slice(4))
    )
      throw Error();
    const bytes = Buffer.from(code.slice(4), 'base64url');
    if (bytes.toString('base64url') !== code.slice(4)) throw Error();
    const { buffer, engine } = brotliDecompressSync(bytes, { maxOutputLength: 52000, info: true });
    // Brotli can decode the first complete stream and silently ignore a suffix.
    if (engine.bytesWritten !== bytes.length) throw Error();
    return check(JSON.parse(buffer.toString()), role);
  } catch {
    throw Error('Код повреждён. Скопируй его целиком, начиная с ' + prefix);
  }
}
function number(offer, answer) {
  const hash = createHash('sha256')
    .update(offer + '|' + answer)
    .digest('hex')
    .slice(0, 8)
    .toUpperCase();
  return hash.slice(0, 4) + ' ' + hash.slice(4);
}
module.exports = { pack, unpack, newId, number };

// Keep raw addresses, ports and ICE credentials out of user-visible diagnostics.
function routes(sdp = '') {
  const lines = String(sdp)
    .split(/\r?\n/)
    .filter((s) => s.startsWith('a=candidate:'));
  if (lines.some((s) => / typ relay(?: |$)/.test(s))) return 'relay';
  if (lines.some((s) => / typ (srflx|prflx)(?: |$)/.test(s))) return 'mapped';
  if (
    lines.some((s) => {
      const ip = s.split(/ +/)[4] || '';
      return require('node:net').isIP(ip) === 6 && /^[23]/i.test(ip);
    })
  )
    return 'ipv6';
  return lines.length ? 'local' : 'none';
}
function failure(offer, answer, phase) {
  if (phase === 'capture')
    return 'D04 · ПК соединились, но экран не захвачен. Проверь доступ к основному монитору.';
  if (phase === 'transport')
    return 'D03 · Сетевой маршрут найден, но канал не открылся. Создайте новые коды на обоих ПК.';
  const a = routes(offer),
    b = routes(answer);
  if (['local', 'none'].includes(a) && ['local', 'none'].includes(b))
    return 'D01 · В кодах нет внешнего адреса от STUN. Используйте Tailscale или WSS с TURN.';
  return 'D02 · Прямое соединение не установлено. Попробуйте другую сеть или Tailscale на обоих ПК.';
}
module.exports.routes = routes;
module.exports.failure = failure;
