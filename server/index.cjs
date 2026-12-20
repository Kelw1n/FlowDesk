'use strict';
const { broker } = require('./broker.cjs');
const { randomBytes, createHmac } = require('node:crypto');
const { ADMIN_KEY, TURN_SECRET, TURN_URLS, STUN_URL, PORT = '8787', BIND = '127.0.0.1' } = process.env;
if (!ADMIN_KEY || ADMIN_KEY.length < 24)
  throw Error('Set ADMIN_KEY to a long random value (24+ characters)');
if (!!TURN_SECRET !== !!TURN_URLS) throw Error('Set TURN_URLS and TURN_SECRET together');
function ice() {
  const list = [{ urls: STUN_URL || 'stun:stun.l.google.com:19302' }];
  if (TURN_SECRET) {
    const username = Math.floor(Date.now() / 1000 + 86400) + ':' + randomBytes(12).toString('hex');
    const credential = createHmac('sha1', TURN_SECRET).update(username).digest('base64');
    list.push({ urls: TURN_URLS.split(',').map((s) => s.trim()), username, credential });
  }
  return list;
}
broker({ host: BIND, port: Number(PORT), admin: ADMIN_KEY, ice }).then((s) =>
  console.log('FlowDesk signaling ready on', BIND, s.port),
);
