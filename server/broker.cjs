'use strict';
const { WebSocketServer, WebSocket } = require('../deps.cjs')('ws');
const http = require('node:http');
const { randomBytes, timingSafeEqual } = require('node:crypto');

function broker({ host = '127.0.0.1', port = 8787, admin, onlyRoom, ice = () => [] }) {
  const rooms = new Map();
  const server = http.createServer((req, res) => {
    res.writeHead(req.url === '/health' ? 200 : 404, { 'Content-Type': 'text/plain' });
    res.end(req.url === '/health' ? 'ok' : '');
  });
  const wss = new WebSocketServer({
    server,
    maxPayload: 65536,
    perMessageDeflate: false,
    verifyClient: ({ req }) => !req.headers.origin && req.url === '/',
  });
  const send = (ws, data) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
  };
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate();
      else {
        ws.alive = false;
        ws.ping();
      }
    }
  }, 5000);
  wss.on('connection', (ws) => {
    ws.alive = true;
    ws.on('pong', () => (ws.alive = true));
    ws.on('error', () => ws.terminate());
    const limit = setTimeout(() => ws.terminate(), 6000);
    let room,
      id,
      role,
      other,
      since = 0,
      count = 0;
    ws.on('close', () => {
      clearTimeout(limit);
      if (!room || room[role] !== ws) return;
      room[role] = null;
      send(room[other], { t: 'left' });
      if (!room.host && !room.view) rooms.delete(id);
    });
    ws.on('message', (raw) => {
      if (Date.now() - since >= 1000) {
        since = Date.now();
        count = 0;
      }
      if (++count > 150) return ws.close(1008);
      let m;
      try {
        m = JSON.parse(raw);
      } catch {
        return ws.close(1008);
      }
      if (!m || typeof m !== 'object') return ws.close(1008);
      if (!room) {
        if (
          !['host', 'view'].includes(m.role) ||
          typeof m.id !== 'string' ||
          !/^[a-f0-9]{64}$/.test(m.id) ||
          (onlyRoom && onlyRoom !== m.id)
        )
          return ws.close(4003);
        if (m.role === 'host') {
          const key = Buffer.from(typeof m.key === 'string' ? m.key : '');
          if (
            !admin ||
            key.length !== Buffer.byteLength(admin) ||
            !timingSafeEqual(key, Buffer.from(admin))
          )
            return ws.close(4003);
        } else if (!rooms.has(m.id)) return ws.close(4004);
        role = m.role;
        other = role === 'host' ? 'view' : 'host';
        id = m.id;
        const slot = rooms.get(id) || { host: null, view: null };
        if (slot[role]) return ws.close(4009);
        clearTimeout(limit);
        room = slot;
        rooms.set(id, room);
        room[role] = ws;
        send(ws, { t: 'ready' });
        if (room[other]) {
          room.tag = randomBytes(16).toString('hex');
          const tag = room.tag;
          const peers = [room.host, room.view];
          // A peer may leave or reconnect while the TURN service responds.
          Promise.all(
            peers.map(() =>
              Promise.resolve()
                .then(ice)
                .catch(() => []),
            ),
          ).then((lists) => {
            if (room.tag !== tag || room.host !== peers[0] || room.view !== peers[1]) return;
            peers.forEach((peer, i) => send(peer, { t: 'pair', tag, ice: lists[i] }));
          });
        }
      } else if (
        m.t === 'packet' &&
        m.tag === room.tag &&
        typeof m.body === 'string' &&
        m.body.length <= 62000
      ) {
        const peer = room[other];
        if (peer?.bufferedAmount > 262144) return ws.close(1008);
        send(peer, { t: 'packet', tag: room.tag, body: m.body });
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', (err) => {
      clearInterval(timer);
      reject(err);
    });
    server.listen(port, host, () =>
      resolve({
        port: server.address().port,
        close(graceMs = 0) {
          clearInterval(timer);
          server.close();
          wss.close();
          const finish = () => {
            for (const ws of wss.clients) ws.terminate();
          };
          if (graceMs) setTimeout(finish, graceMs);
          else finish();
        },
      }),
    );
  });
}
module.exports = { broker };
