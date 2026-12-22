'use strict';
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { WebSocketServer, WebSocket } = require('../deps.cjs')('ws');

const TURN_URL_RE = /^turns?:[a-z0-9.-]+(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?$/i;
const CF_TURN_RE = /^turns?:turn\.cloudflare\.com:(3478|5349|443|80|53)\?transport=(tcp|udp)$/;
const ROOM_ID_RE = /^[0-9a-f]{64}$/;

function expandTurnUrls(urls) {
  const out = [];
  for (const u of urls) {
    if (!out.includes(u)) out.push(u);
    if (/^turn:/i.test(u) && !/\?transport=/i.test(u)) {
      const tcp = u + '?transport=tcp';
      if (!out.includes(tcp)) out.push(tcp);
    }
  }
  return out;
}

function parseTurnUrls(raw) {
  const tokens = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : [];
  return tokens
    .filter((item) => typeof item === 'string')
    .map((s) => s.trim())
    .filter((s) => TURN_URL_RE.test(s));
}

function createTurnIssuer(opts = {}) {
  const turnKeyId = opts.turnKeyId ?? (process.env.TURN_KEY_ID || '');
  const turnToken = opts.turnToken ?? (process.env.TURN_KEY_API_TOKEN || '');
  const turnApiUrl = opts.turnApiUrl ?? (process.env.TURN_API_URL || '');
  const staticInput = opts.staticTurn;
  const turnUrlsRaw = staticInput?.urls ?? opts.turnUrlsRaw ?? (process.env.TURN_URLS || '');
  const turnUsername = staticInput?.username ?? opts.turnUsername ?? (process.env.TURN_USERNAME || '');
  const turnCredential =
    staticInput?.credential ?? opts.turnCredential ?? (process.env.TURN_CREDENTIAL || '');
  const turnTtl = Math.min(86400, Math.max(600, Number(opts.turnTtl ?? process.env.TURN_TTL) || 14400));

  const cfTurnEnabled = /^[a-zA-Z0-9_-]{1,128}$/.test(turnKeyId) && !!turnToken;
  const apiTurnEnabled = typeof turnApiUrl === 'string' && turnApiUrl.startsWith('https://');
  const staticTurnUrls = parseTurnUrls(turnUrlsRaw);
  const staticTurnEnabled = staticTurnUrls.length > 0 && !!turnUsername && !!turnCredential;
  const mode = cfTurnEnabled
    ? 'cloudflare'
    : apiTurnEnabled
      ? 'api'
      : staticTurnEnabled
        ? 'static'
        : '0';
  const enabled = mode !== '0';

  async function issue() {
    if (!enabled) return [];
    if (staticTurnEnabled && !cfTurnEnabled && !apiTurnEnabled) {
      return [
        {
          urls: expandTurnUrls(staticTurnUrls),
          username: turnUsername,
          credential: turnCredential,
        },
      ];
    }
    try {
      const res = cfTurnEnabled
        ? await fetch(
            `https://rtc.live.cloudflare.com/v1/turn/keys/${turnKeyId}/credentials/generate-ice-servers`,
            {
              method: 'POST',
              redirect: 'error',
              signal: AbortSignal.timeout(4500),
              headers: { Authorization: `Bearer ${turnToken}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ ttl: turnTtl }),
            },
          )
        : await fetch(turnApiUrl, {
            redirect: 'error',
            signal: AbortSignal.timeout(4500),
          });
      if (!res.ok) throw Error('TURN HTTP ' + res.status);
      const data = await res.json();
      const rawList = Array.isArray(data)
        ? data
        : data && typeof data === 'object' && 'iceServers' in data
          ? data.iceServers
          : [];
      const rawServers = Array.isArray(rawList) ? rawList : rawList ? [rawList] : [];
      if (!rawServers.length) return [];
      const list = [];
      for (const entry of rawServers) {
        if (
          !entry ||
          typeof entry.username !== 'string' ||
          !entry.username ||
          typeof entry.credential !== 'string' ||
          !entry.credential
        )
          continue;
        const urls = []
          .concat(entry.urls)
          .filter(
            (u) => typeof u === 'string' && (cfTurnEnabled ? CF_TURN_RE.test(u) : TURN_URL_RE.test(u)),
          );
        if (urls.length) {
          list.push({
            urls: cfTurnEnabled ? urls : expandTurnUrls(urls),
            username: entry.username,
            credential: entry.credential,
          });
        }
      }
      return list;
    } catch (err) {
      console.warn('TURN unavailable; using direct/relay fallback:', err instanceof Error ? err.message : err);
      return [];
    }
  }

  return { mode, enabled, issue };
}

function startQuickServer(opts = {}) {
  const host = opts.host ?? (process.env.BIND || '0.0.0.0');
  const port = Number(opts.port ?? (process.env.PORT || 3000));
  const relayFallback =
    opts.relayFallback !== undefined ? !!opts.relayFallback : process.env.RELAY_FALLBACK !== '0';
  const turn = createTurnIssuer(opts);

  const rooms = new Map();
  const attempts = new Map();
  const send = (ws, msg) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };
  const reject = (ws, code = 1008) => ws.close(code);

  const server = http.createServer((req, res) => {
    const reqUrl = String(req.url || '');
    const pathname = reqUrl.split('?')[0];
    if (pathname === '/health') {
      res.writeHead(200, {
        'Content-Type': 'text/plain',
        'x-flowdesk-turn': turn.mode,
        'x-flowdesk-relay': relayFallback ? '1' : '0',
      });
      res.end('ok');
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('');
  });

  const wss = new WebSocketServer({
    server,
    maxPayload: 65536,
    perMessageDeflate: false,
    verifyClient: ({ req }, cb) => {
      if (req.url !== '/' || req.headers.origin) return cb(false, 404);
      const ip = String(req.headers['x-real-ip'] || req.socket?.remoteAddress || '-').slice(0, 64);
      const hits = attempts.get(ip) || 0;
      if (hits >= 45 || wss.clients.size >= 200 || attempts.size >= 2000) return cb(false, 429);
      attempts.set(ip, hits + 1);
      cb(true);
    },
  });

  const attemptTimer = setInterval(() => attempts.clear(), 60000);
  const pingTimer = setInterval(() => {
    const now = Date.now();
    for (const ws of wss.clients) {
      const d = ws.fdData;
      if (!d || !d.alive || (!d.role && now - d.since > 7000) || now - d.since > 24 * 3600000) {
        ws.terminate();
        continue;
      }
      d.alive = false;
      ws.ping();
    }
  }, 5000);

  wss.on('connection', (ws) => {
    const d = (ws.fdData = {
      since: Date.now(),
      role: undefined,
      id: undefined,
      alive: true,
      count: 0,
      budget: 512 * 1024,
      windowStart: 0,
    });

    ws.on('pong', () => {
      d.alive = true;
    });
    ws.on('error', () => ws.terminate());

    ws.on('message', (raw, isBinary) => {
      if (isBinary) return reject(ws);
      const text = typeof raw === 'string' ? raw : raw.toString('utf8');
      if (relayFallback) {
        const now = Date.now();
        if (now - d.windowStart >= 1000) {
          d.windowStart = now;
          d.count = 0;
        }
        if (++d.count > 150) return reject(ws);
      } else if ((d.budget -= Buffer.byteLength(text)) < 0 || ++d.count > 750) {
        return reject(ws);
      }

      let m;
      try {
        m = JSON.parse(text);
      } catch {
        return reject(ws);
      }
      if (!m || typeof m !== 'object') return reject(ws);

      if (!d.role) {
        if (
          typeof m.id !== 'string' ||
          !ROOM_ID_RE.test(m.id) ||
          !['host', 'view'].includes(m.role) ||
          m.key !== undefined
        )
          return reject(ws);
        const role = m.role;
        const room = rooms.get(m.id) || {};
        if (role === 'view' && !room.host) return reject(ws, 4004);
        if (room[role]) return reject(ws, 4009);
        d.role = role;
        d.id = m.id;
        room[role] = ws;
        rooms.set(m.id, room);
        send(ws, { t: 'ready', relay: relayFallback });
        if (room.host && room.view) {
          const tag = (room.tag = randomBytes(16).toString('hex'));
          const peers = [room.host, room.view];
          if (turn.enabled) {
            void Promise.all([turn.issue(), turn.issue()]).then((lists) => {
              if (room.tag !== tag || room.host !== peers[0] || room.view !== peers[1]) return;
              send(peers[0], { t: 'pair', tag, ice: lists[0] });
              send(peers[1], { t: 'pair', tag, ice: lists[1] });
            });
          } else {
            const pair = { t: 'pair', tag, ice: [] };
            send(peers[0], pair);
            send(peers[1], pair);
          }
        }
        return;
      }

      const room = rooms.get(d.id);
      if (!room || !room.tag || room.tag !== m.tag) return;
      if (m.t !== 'packet' || typeof m.body !== 'string' || m.body.length > 62000) return reject(ws);
      const peer = d.role === 'host' ? room.view : room.host;
      if (relayFallback && peer && peer.bufferedAmount > 262144) return reject(ws);
      send(peer, { t: 'packet', tag: room.tag, body: m.body });
    });

    ws.on('close', () => {
      if (!d.role || !d.id) return;
      const room = rooms.get(d.id);
      if (!room || room[d.role] !== ws) return;
      delete room[d.role];
      delete room.tag;
      const remaining = room.host || room.view;
      if (remaining?.fdData) {
        remaining.fdData.count = 0;
        remaining.fdData.budget = 512 * 1024;
        send(remaining, { t: 'left' });
      }
      if (!room.host && !room.view) rooms.delete(d.id);
    });
  });

  return new Promise((resolve, rejectStart) => {
    server.once('error', (err) => {
      clearInterval(attemptTimer);
      clearInterval(pingTimer);
      rejectStart(err);
    });
    server.listen(port, host, () =>
      resolve({
        port: server.address().port,
        close() {
          clearInterval(attemptTimer);
          clearInterval(pingTimer);
          server.close();
          wss.close();
          for (const ws of wss.clients) ws.terminate();
        },
      }),
    );
  });
}

if (require.main === module) {
  startQuickServer()
    .then(({ port }) => {
      console.log(`FlowDesk ID server listening on port ${port}`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = { startQuickServer, createTurnIssuer };
