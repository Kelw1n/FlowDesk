// Railway Bun function. Ephemeral signaling only, no TURN, no files, no storage.
type Role = 'host' | 'view';
type Client = import('bun').ServerWebSocket<{
  ip: string;
  role?: Role;
  id?: string;
  since: number;
  count: number;
  budget: number;
  alive: boolean;
}>;
type Room = { host?: Client; view?: Client; tag?: string };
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
      Date.now() - ws.data.since > 4 * 3600000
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
    if (path === '/health') return new Response('ok');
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
        data: { ip, since: Date.now(), count: 0, budget: 512 * 1024, alive: true },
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
      if (typeof raw !== 'string' || (d.budget -= Buffer.byteLength(raw)) < 0 || ++d.count > 750)
        return reject(ws);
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
        send(ws, { t: 'ready' });
        if (room.host && room.view) {
          room.tag = crypto.randomUUID().replaceAll('-', '');
          const pair = { t: 'pair', tag: room.tag, ice: [] };
          send(room.host, pair);
          send(room.view, pair);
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
      send(room.host || room.view, { t: 'left' });
      if (!room.host && !room.view) rooms.delete(id);
    },
  },
});
