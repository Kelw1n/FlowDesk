// Railway Bun function. Ephemeral signaling plus optional TURN credentials (Cloudflare, API URL, or static).
type Role = 'host' | 'view';
type Client = import('bun').ServerWebSocket<{
  ip: string;
  role?: Role;
  id?: string;
  since: number;
  windowStart: number;
  count: number;
  budget: number;
  alive: boolean;
}>;
type Room = { host?: Client; view?: Client; tag?: string };
type IceServer = { urls: string[]; username: string; credential: string };
const relayFallback = process.env.RELAY_FALLBACK === '1';
const turnKeyId = process.env.TURN_KEY_ID || '';
const turnToken = process.env.TURN_KEY_API_TOKEN || '';
const turnApiUrl = process.env.TURN_API_URL || '';
const turnUrlsRaw = process.env.TURN_URLS || '';
const turnUsername = process.env.TURN_USERNAME || '';
const turnCredential = process.env.TURN_CREDENTIAL || '';
const turnTtl = Math.min(86400, Math.max(600, Number(process.env.TURN_TTL) || 14400));
const cfTurnEnabled = /^[a-zA-Z0-9_-]{1,128}$/.test(turnKeyId) && !!turnToken;
const apiTurnEnabled = turnApiUrl.startsWith('https://');
const staticTurnUrls = turnUrlsRaw
  .split(/[\s,]+/)
  .map((s) => s.trim())
  .filter((s) => /^turns?:[a-z0-9.-]+(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?$/i.test(s));
const staticTurnEnabled = staticTurnUrls.length > 0 && !!turnUsername && !!turnCredential;
const turnMode = cfTurnEnabled
  ? 'cloudflare'
  : apiTurnEnabled
    ? 'api'
    : staticTurnEnabled
      ? 'static'
      : '0';
const turnEnabled = turnMode !== '0';
function expandTurnUrls(urls: string[]): string[] {
  const out: string[] = [];
  for (const u of urls) {
    if (!out.includes(u)) out.push(u);
    if (/^turn:/i.test(u) && !/\?transport=/i.test(u)) {
      const tcp = u + '?transport=tcp';
      if (!out.includes(tcp)) out.push(tcp);
    }
  }
  return out;
}
async function issueTurnIce(): Promise<IceServer[]> {
  if (!turnEnabled) return [];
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
    const data = (await res.json()) as unknown;
    const rawList = Array.isArray(data)
      ? data
      : data && typeof data === 'object' && 'iceServers' in data
        ? (data as { iceServers?: unknown }).iceServers
        : [];
    const rawServers = Array.isArray(rawList) ? rawList : rawList ? [rawList] : [];
    if (!rawServers.length) return [];
    const list: IceServer[] = [];
    for (const entry of rawServers as Array<Record<string, unknown>>) {
      if (
        !entry ||
        typeof entry.username !== 'string' ||
        !entry.username ||
        typeof entry.credential !== 'string' ||
        !entry.credential
      )
        continue;
      const urls = ([] as unknown[])
        .concat(entry.urls)
        .filter((u): u is string => {
          if (typeof u !== 'string') return false;
          if (cfTurnEnabled)
            return /^turns?:turn\.cloudflare\.com:(3478|5349|443|80|53)\?transport=(tcp|udp)$/.test(
              u,
            );
          return /^turns?:[a-z0-9.-]+(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?$/i.test(u);
        });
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
    console.warn('TURN unavailable; using direct WebRTC:', err instanceof Error ? err.message : err);
    return [];
  }
}
const rooms = new Map<string, Room>();
const clients = new Set<Client>();
const attempts = new Map<string, number>();
const reject = (ws: Client, code = 1008) => ws.close(code);
const send = (ws: Client | undefined, m: object) => {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(m));
};
setInterval(() => attempts.clear(), 60000);
setInterval(() => {
  for (const ws of clients) {
    if (
      !ws.data.alive ||
      (!ws.data.role && Date.now() - ws.data.since > 7000) ||
      Date.now() - ws.data.since > 24 * 3600000
    ) {
      ws.terminate();
      continue;
    }
    ws.data.alive = false;
    ws.ping();
  }
}, 5000);
const server = Bun.serve<Client['data']>({
  port: Number(process.env.PORT || 3000),
  fetch(req, server) {
    const path = new URL(req.url).pathname;
    if (path === '/health')
      return new Response('ok', {
        headers: {
          'x-flowdesk-turn': turnMode,
          'x-flowdesk-relay': relayFallback ? '1' : '0',
        },
      });
    if (
      path !== '/' ||
      req.headers.has('origin') ||
      req.headers.get('upgrade')?.toLowerCase() !== 'websocket'
    )
      return new Response('', { status: 404 });
    const ip = (req.headers.get('x-real-ip') || server.requestIP(req)?.address || '-').slice(0, 64);
    const hits = attempts.get(ip) || 0;
    if (hits >= 45 || clients.size >= 200 || attempts.size >= 2000)
      return new Response('', { status: 429 });
    attempts.set(ip, hits + 1);
    if (
      !server.upgrade(req, {
        data: { ip, since: Date.now(), windowStart: 0, count: 0, budget: 512 * 1024, alive: true },
      })
    )
      return new Response('', { status: 400 });
  },
  websocket: {
    maxPayloadLength: 65536,
    backpressureLimit: 131072,
    closeOnBackpressureLimit: true,
    perMessageDeflate: false,
    open(ws) {
      clients.add(ws);
    },
    pong(ws) {
      ws.data.alive = true;
    },
    message(ws, raw) {
      const d = ws.data;
      if (typeof raw !== 'string') return reject(ws);
      if (relayFallback) {
        const now = Date.now();
        if (now - d.windowStart >= 1000) {
          d.windowStart = now;
          d.count = 0;
        }
        if (++d.count > 150) return reject(ws);
      } else if ((d.budget -= Buffer.byteLength(raw)) < 0 || ++d.count > 750) {
        return reject(ws);
      }
      let m;
      try {
        m = JSON.parse(raw);
      } catch {
        return reject(ws);
      }
      if (!m || typeof m !== 'object') return reject(ws);
      if (!d.role) {
        if (
          typeof m.id !== 'string' ||
          !/^[0-9a-f]{64}$/.test(m.id) ||
          !['host', 'view'].includes(m.role) ||
          m.key !== undefined
        )
          return reject(ws);
        const role: Role = m.role;
        const room: Room = rooms.get(m.id) || {};
        if (role === 'view' && !room.host) return reject(ws, 4004);
        if (room[role]) return reject(ws, 4009);
        d.role = role;
        d.id = m.id;
        room[role] = ws;
        rooms.set(m.id, room);
        send(ws, { t: 'ready', relay: relayFallback });
        if (room.host && room.view) {
          const tag = (room.tag = crypto.randomUUID().replaceAll('-', ''));
          const peers: [Client, Client] = [room.host, room.view];
          if (turnEnabled) {
            void Promise.all([issueTurnIce(), issueTurnIce()]).then((lists) => {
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
      const room = rooms.get(d.id!);
      if (!room || !room.tag || room.tag !== m.tag) return;
      if (m.t !== 'packet' || typeof m.body !== 'string' || m.body.length > 62000) return reject(ws);
      send(d.role === 'host' ? room.view : room.host, { t: 'packet', tag: room.tag, body: m.body });
    },
    close(ws) {
      clients.delete(ws);
      const { role, id } = ws.data;
      if (!role || !id) return;
      const room = rooms.get(id);
      if (!room || room[role] !== ws) return;
      delete room[role];
      delete room.tag;
      const remaining = room.host || room.view;
      if (remaining) {
        remaining.data.count = 0;
        remaining.data.budget = 512 * 1024;
        send(remaining, { t: 'left' });
      }
      if (!room.host && !room.view) rooms.delete(id);
    },
  },
});
