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
    return check(JSON.parse(brotliDecompressSync(bytes, { maxOutputLength: 52000 }).toString()), role);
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
