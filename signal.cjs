'use strict';
const { EventEmitter } = require('node:events');
const { createHash, hkdfSync, randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { isIPv4 } = require('node:net');
const token = () => randomBytes(32).toString('base64url');
const roomId = (secret) =>
  createHash('sha256')
    .update('flowdesk/1/' + secret)
    .digest('hex');
const privateIP = (ip) =>
  isIPv4(ip) &&
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|127\.|169\.254\.)/.test(
    ip,
  );
function address(value) {
  const u = new URL(value);
  if (
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.pathname !== '/' ||
    !(u.protocol === 'wss:' || (u.protocol === 'ws:' && privateIP(u.hostname) && u.port === '49371'))
  )
    throw Error('Неверный адрес сервера');
  return u.origin;
}
function parseInvite(value) {
  const match = /^FD1\|([^|\s]{6,260})\|([\w-]{43})$/.exec(value.trim());
  if (!match) throw Error('Вставь приглашение целиком, начиная с FD1');
  return { url: address(match[1]), secret: match[2] };
}
// Each endpoint contributes fresh entropy on every pairing, including after a reconnect.
function box(secret, role, hostNonce, viewNonce) {
  const salt = Buffer.from(hostNonce + viewNonce, 'hex');
  const key = (side) =>
    hkdfSync('sha256', Buffer.from(secret, 'base64url'), salt, 'FlowDesk/1/' + side, 32);
  const tx = key(role),
    rx = key(role === 'host' ? 'view' : 'host');
  let sent = 0,
    received = 0;
  const iv = (n) => {
    const b = Buffer.alloc(12);
    b.writeBigUInt64BE(BigInt(n), 4);
    return b;
  };
  return {
    seal(body) {
      const cipher = createCipheriv('aes-256-gcm', tx, iv(sent++));
      return Buffer.concat([
        cipher.update(JSON.stringify(body)),
        cipher.final(),
        cipher.getAuthTag(),
      ]).toString('base64url');
    },
    open(body) {
      const buf = Buffer.from(body, 'base64url');
      if (buf.length < 17) throw Error('Incomplete packet');
      const cipher = createDecipheriv('aes-256-gcm', rx, iv(received));
      cipher.setAuthTag(buf.subarray(-16));
      const data = Buffer.concat([cipher.update(buf.subarray(0, -16)), cipher.final()]);
      received++;
      return JSON.parse(data.toString());
    },
  };
}
function linkStatus(local, established, code, error) {
  if (code === 4009) return 'Место занято. Повторяю подключение…';
  if (code === 4004) return 'Жду второй ПК…';
  if (code === 1008) return 'Канал отклонил передачу. Подключаюсь заново…';
  if (!local)
    return established ? 'Восстанавливаю связь с сервером…' : 'Сервер WSS не отвечает. Повторяю…';
  if (error === 'ECONNREFUSED') return 'L01 · Подключение отклонено. Повторяю…';
  if (['ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL'].includes(error))
    return 'L03 · Нет маршрута до ПК. Повторяю…';
  if (error === 'ETIMEDOUT' || !established) return 'L02 · ПК не отвечает. Повторяю…';
  return 'L05 · Восстанавливаю локальную связь…';
}
class Link extends EventEmitter {
  constructor(options) {
    super();
    Object.assign(this, options);
    if (this.quick) this.identity = require('./quick.cjs').identity();
    this.tries = 0;
    this.local = this.url.startsWith('ws:');
  }
  connect() {
    if (this.closed) return;
    const WebSocket = require('./deps.cjs')('ws');
    const ws = (this.ws = new WebSocket(this.url, {
      ...(this.local ? { agent: false, family: 4 } : {}),
      handshakeTimeout: this.quick && !this.local ? 25000 : 6500,
      perMessageDeflate: false,
      maxPayload: 65536,
    }));
    let last = Date.now(),
      failure;
    const watch = setInterval(() => {
      if (Date.now() - last > 14000) ws.terminate();
    }, 2500);
    ws.on('ping', () => (last = Date.now()));
    ws.on('open', () =>
      ws.send(JSON.stringify({ role: this.role, id: roomId(this.secret), key: this.key })),
    );
    ws.on('error', (err) => {
      failure = err.code || (err.message.includes('timed out') ? 'ETIMEDOUT' : undefined);
      ws.terminate();
    });
    ws.on('close', (code) => {
      clearInterval(watch);
      this.channel = null;
      if (this.closed) return;
      if (this.quick && !this.established && (code === 4004 || code === 4009 || code === 4003)) {
        if ((code === 4004 || (code === 4009 && this.role === 'host')) && this.tries < 2) {
          this.emit(
            'state',
            code === 4009
              ? 'Освобождаю ID… Повторяю подключение…'
              : 'Ищу компьютер… Повторяю подключение…',
          );
          const delay = 1200 * (this.tries + 1);
          this.tries++;
          this.retry = setTimeout(() => this.connect(), delay);
          return;
        }
        return this.emit(
          'fatal',
          code === 4009
            ? 'Этот ID занят. Попроси владельца создать новый.'
            : 'ID не найден. Проверь цифры и срок действия.',
        );
      }
      if (code === 4003)
        return this.emit(
          'fatal',
          this.local
            ? 'L04 · Приглашение недействительно. Запроси новое.'
            : 'Неверный ключ сервера или приглашение',
        );
      this.emit('state', linkStatus(this.local, this.established, code, failure));
      if (this.closed) return;
      this.retry = setTimeout(
        () => this.connect(),
        Math.min(8000, 500 * 2 ** Math.min(4, this.tries++)) + Math.random() * 350,
      );
    });
    ws.on('message', (raw) => {
      if (this.closed) return;
      last = Date.now();
      try {
        const m = JSON.parse(raw);
        if (m.t === 'ready') {
          this.established = true;
          this.tries = 0;
          this.relay = m.relay === true;
          this.emit('ready', this.relay);
          return;
        }
        if (m.t === 'left') {
          this.channel = null;
          this.tag = null;
          this.emit('left');
          return;
        }
        if (m.t === 'pair' && /^[a-f0-9]{32}$/.test(m.tag)) {
          this.tag = m.tag;
          this.channel = null;
          this.ice = this.url.startsWith('wss:') && Array.isArray(m.ice) ? m.ice : [];
          this.nonce = randomBytes(32).toString('hex');
          this.raw(this.quick ? this.nonce + '.' + this.identity.key : this.nonce);
          return;
        }
        if (m.t !== 'packet' || !this.tag || m.tag !== this.tag) return;
        if (!this.channel) {
          const pieces = typeof m.body === 'string' ? m.body.split('.') : [];
          const [nonce, remote] = pieces;
          if (pieces.length !== (this.quick ? 2 : 1) || !/^[a-f0-9]{64}$/.test(nonce))
            throw Error('Invalid challenge');
          const nonces = this.role === 'host' ? [this.nonce, nonce] : [nonce, this.nonce];
          let secret = this.secret;
          if (this.quick) {
            if (this.pinned && this.pinned !== remote)
              return this.emit('fatal', 'Участник изменился. Создай новый ID и снова сверь номер.');
            const keys = this.identity.derive(remote, this.secret, ...nonces);
            this.remoteKey = remote;
            this.check = keys.check;
            secret = keys.secret;
            if (!this.local) {
              const hasTurn = this.ice.some((entry) =>
                [].concat(entry?.urls || []).some((u) => typeof u === 'string' && /^turns?:/i.test(u)),
              );
              if (!hasTurn) {
                const fallback = [
                  { urls: 'stun:stun.l.google.com:19302' },
                  { urls: 'stun:stun1.l.google.com:19302' },
                  { urls: 'stun:stun.cloudflare.com:3478' },
                  { urls: 'stun:stun.cloudflare.com:443' },
                ];
                this.ice = this.ice.length ? [...this.ice, ...fallback] : fallback;
              }
            }
          }
          this.channel = box(secret, this.role, ...nonces);
          this.send({ t: 'hello' });
          return;
        }
        const data = this.channel.open(m.body);
        if (data.t === 'hello') this.emit('pair', this.ice);
        else this.emit('data', data);
      } catch {
        ws.terminate();
      }
    });
  }
  raw(body) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ t: 'packet', tag: this.tag, body }));
  }
  send(data) {
    if (this.channel) this.raw(this.channel.seal(data));
  }
  close() {
    this.closed = true;
    clearTimeout(this.retry);
    this.ws?.close();
    this.channel = null;
  }
}
module.exports = { Link, box, privateIP, address, token, roomId, parseInvite };
