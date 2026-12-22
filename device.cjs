'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {
  randomInt,
  generateKeyPairSync,
  createPublicKey,
  createPrivateKey,
  sign,
  verify,
} = require('node:crypto');

const KEY_RE = /^[A-Za-z0-9_-]{43}$/;
const SIG_RE = /^[A-Za-z0-9_-]{80,100}$/;
const TURN_URL_RE = /^turns?:[a-z0-9.-]+(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?$/i;
const ID_SERVER_RE = /^wss:\/\/[a-z0-9.-]+(?::\d{1,5})?\/?$/i;

function sanitizeIdServer(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 200 || !ID_SERVER_RE.test(trimmed)) return '';
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'wss:' || u.username || u.password || u.search || u.hash || u.pathname !== '/')
      return '';
    return u.origin;
  } catch {
    return '';
  }
}

function sanitizeTurn(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const tokens = Array.isArray(raw.urls)
    ? raw.urls
    : typeof raw.urls === 'string'
      ? raw.urls.split(/[\s,]+/)
      : [];
  const urls = [];
  for (const item of tokens) {
    if (typeof item !== 'string') continue;
    let url = item.trim();
    if (!url) continue;
    if (/^[a-z0-9.-]+:\d{1,5}$/i.test(url)) url = 'turn:' + url;
    if (!TURN_URL_RE.test(url) || urls.includes(url)) continue;
    urls.push(url);
    if (urls.length >= 6) break;
  }
  const cleanField = (val) =>
    typeof val === 'string'
      ? val
          .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
          .trim()
          .slice(0, 256)
      : '';
  const username = cleanField(raw.username);
  const credential = cleanField(raw.credential);
  if (!urls.length || !username || !credential) return null;
  return { urls, username, credential };
}

function cleanName(value, fallback = 'Компьютер') {
  if (typeof value !== 'string') return fallback;
  const stripped = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
    .slice(0, 48);
  return stripped || fallback;
}

function normalizeId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const code = String(value).replace(/[ -]/g, '');
  return /^\d{9}$/.test(code) ? code : '';
}

function newDeviceId() {
  return String(randomInt(100000000, 1000000000));
}

function newIdentityKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'jwk' });
  const priv = privateKey.export({ format: 'jwk' });
  return {
    signPublicKey: pub.x,
    signPrivateKey: { kty: 'OKP', crv: 'Ed25519', x: priv.x, d: priv.d },
  };
}

function sortContacts(list) {
  return [...list]
    .sort((a, b) => Number(!!b.favorite) - Number(!!a.favorite) || (b.lastUsed || 0) - (a.lastUsed || 0))
    .slice(0, 30);
}

function isAutoName(name, id) {
  if (!name) return true;
  const grouped = id.replace(/(\d{3})(?=\d)/g, '$1 ');
  return name === 'Компьютер ' + id || name === 'Компьютер ' + grouped || name === 'Устройство';
}

function proofMessage(code, check) {
  return Buffer.from('FlowDesk-Trust/1|' + code + '|' + check, 'utf8');
}

function sanitizeState(raw) {
  const fallbackName = cleanName(os.hostname(), 'Мой ПК');
  const src = raw && typeof raw === 'object' ? raw : {};
  const deviceId = normalizeId(src.deviceId) || newDeviceId();
  const deviceName = cleanName(src.deviceName, fallbackName);
  let signPublicKey = src.signPublicKey;
  let signPrivateKey = src.signPrivateKey;
  let validKeys = false;
  if (
    typeof signPublicKey === 'string' &&
    KEY_RE.test(signPublicKey) &&
    signPrivateKey &&
    typeof signPrivateKey === 'object' &&
    signPrivateKey.kty === 'OKP' &&
    signPrivateKey.crv === 'Ed25519' &&
    signPrivateKey.x === signPublicKey &&
    typeof signPrivateKey.d === 'string' &&
    KEY_RE.test(signPrivateKey.d)
  ) {
    try {
      createPrivateKey({ key: signPrivateKey, format: 'jwk' });
      validKeys = true;
    } catch {
      validKeys = false;
    }
  }
  if (!validKeys) {
    const fresh = newIdentityKeys();
    signPublicKey = fresh.signPublicKey;
    signPrivateKey = fresh.signPrivateKey;
  }
  const trustedSeen = new Set();
  const trusted = [];
  if (Array.isArray(src.trusted)) {
    for (const item of src.trusted) {
      if (!item || typeof item.key !== 'string' || !KEY_RE.test(item.key) || trustedSeen.has(item.key))
        continue;
      trustedSeen.add(item.key);
      trusted.push({
        key: item.key,
        name: cleanName(item.name, 'Устройство'),
        addedAt: Number.isFinite(item.addedAt) ? item.addedAt : Date.now(),
      });
      if (trusted.length >= 50) break;
    }
  }
  const contactMap = new Map();
  if (Array.isArray(src.contacts)) {
    for (const item of src.contacts) {
      const id = normalizeId(item?.id);
      if (!id || contactMap.has(id)) continue;
      contactMap.set(id, {
        id,
        name: cleanName(item.name, 'Компьютер ' + id.replace(/(\d{3})(?=\d)/g, '$1 ')),
        favorite: item.favorite === true,
        lastUsed: Number.isFinite(item.lastUsed) ? item.lastUsed : 0,
      });
    }
  }
  return {
    version: 1,
    deviceId,
    deviceName,
    signPublicKey,
    signPrivateKey,
    trusted,
    contacts: sortContacts([...contactMap.values()]),
    turn: sanitizeTurn(src.turn),
    idServer: sanitizeIdServer(src.idServer),
  };
}

function open(storageDir) {
  const filePath = path.join(storageDir, 'device.json');
  let raw = null;
  let existed = false;
  try {
    if (fs.existsSync(filePath)) {
      raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      existed = true;
    }
  } catch {
    raw = null;
  }
  const state = sanitizeState(raw);
  const privateKeyObj = createPrivateKey({ key: state.signPrivateKey, format: 'jwk' });

  function save() {
    const tmp = filePath + '.tmp';
    try {
      fs.mkdirSync(storageDir, { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, filePath);
    } catch {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // Best-effort cleanup if filesystem is read-only.
      }
    }
  }

  if (!existed) save();

  function info() {
    return {
      id: state.deviceId,
      name: state.deviceName,
      publicKey: state.signPublicKey,
      trusted: state.trusted.map((t) => ({ key: t.key, name: t.name, addedAt: t.addedAt })),
      contacts: state.contacts.map((c) => ({
        id: c.id,
        name: c.name,
        favorite: c.favorite,
        lastUsed: c.lastUsed,
      })),
      turn: state.turn
        ? { urls: [...state.turn.urls], username: state.turn.username, configured: true }
        : null,
      idServer: state.idServer || '',
    };
  }

  function regenerateId() {
    state.deviceId = newDeviceId();
    save();
    return info();
  }

  function setName(name) {
    state.deviceName = cleanName(name, 'Мой ПК');
    save();
    return info();
  }

  function signProof(code, check) {
    const normalized = normalizeId(code);
    if (!normalized || typeof check !== 'string' || !check) return null;
    try {
      const signature = sign(null, proofMessage(normalized, check), privateKeyObj);
      return {
        peerKey: state.signPublicKey,
        peerSig: signature.toString('base64url'),
        peerName: state.deviceName,
      };
    } catch {
      return null;
    }
  }

  function verifyProof(msg, code, check) {
    const normalized = normalizeId(code);
    if (
      !normalized ||
      typeof check !== 'string' ||
      !check ||
      !msg ||
      typeof msg.peerKey !== 'string' ||
      !KEY_RE.test(msg.peerKey) ||
      typeof msg.peerSig !== 'string' ||
      !SIG_RE.test(msg.peerSig)
    )
      return { valid: false };
    try {
      const pub = createPublicKey({
        key: { kty: 'OKP', crv: 'Ed25519', x: msg.peerKey },
        format: 'jwk',
      });
      if (pub.export({ format: 'jwk' }).x !== msg.peerKey) return { valid: false };
      const ok = verify(
        null,
        proofMessage(normalized, check),
        pub,
        Buffer.from(msg.peerSig, 'base64url'),
      );
      if (!ok) return { valid: false };
      return {
        valid: true,
        key: msg.peerKey,
        name: cleanName(msg.peerName, 'Устройство'),
      };
    } catch {
      return { valid: false };
    }
  }

  function isTrusted(key) {
    if (typeof key !== 'string' || !KEY_RE.test(key)) return null;
    return state.trusted.find((t) => t.key === key) || null;
  }

  function trustPeer(key, name) {
    if (typeof key !== 'string' || !KEY_RE.test(key)) return info();
    const existing = state.trusted.find((t) => t.key === key);
    if (existing) {
      existing.name = cleanName(name, existing.name);
      existing.addedAt = Date.now();
    } else {
      state.trusted.unshift({
        key,
        name: cleanName(name, 'Устройство'),
        addedAt: Date.now(),
      });
      if (state.trusted.length > 50) state.trusted.length = 50;
    }
    save();
    return info();
  }

  function untrustPeer(key) {
    if (typeof key !== 'string') return info();
    state.trusted = state.trusted.filter((t) => t.key !== key);
    save();
    return info();
  }

  function saveContact(entry = {}) {
    const id = normalizeId(entry.id);
    if (!id) return info();
    const grouped = id.replace(/(\d{3})(?=\d)/g, '$1 ');
    const touchOnly = entry.touchOnly === true;
    const providedName = typeof entry.name === 'string' && entry.name.trim() ? cleanName(entry.name) : '';
    const existing = state.contacts.find((c) => c.id === id);
    if (existing) {
      if (touchOnly) {
        if (providedName && isAutoName(existing.name, id)) existing.name = providedName;
      } else {
        if (providedName) existing.name = providedName;
        if (typeof entry.favorite === 'boolean') existing.favorite = entry.favorite;
      }
      existing.lastUsed = entry.keepOrder ? existing.lastUsed : Date.now();
    } else {
      state.contacts.unshift({
        id,
        name: providedName || 'Компьютер ' + grouped,
        favorite: entry.favorite === true,
        lastUsed: Date.now(),
      });
    }
    state.contacts = sortContacts(state.contacts);
    save();
    return info();
  }

  function removeContact(id) {
    const normalized = normalizeId(id);
    if (!normalized) return info();
    state.contacts = state.contacts.filter((c) => c.id !== normalized);
    save();
    return info();
  }

  function setTurn(input) {
    if (!input || input.clear === true) {
      state.turn = null;
      save();
      return { device: info() };
    }
    const credential =
      typeof input.credential === 'string' && input.credential.trim()
        ? input.credential
        : state.turn?.credential || '';
    const clean = sanitizeTurn({
      urls: input.urls,
      username: input.username,
      credential,
    });
    if (!clean) {
      return { error: 'Укажи адрес turn:/turns:, логин и пароль.', device: info() };
    }
    state.turn = clean;
    save();
    return { device: info() };
  }

  function turnIce() {
    if (!state.turn) return [];
    const expanded = [];
    for (const u of state.turn.urls) {
      if (!expanded.includes(u)) expanded.push(u);
      if (/^turn:/i.test(u) && !/\?transport=/i.test(u)) {
        const tcp = u + '?transport=tcp';
        if (!expanded.includes(tcp)) expanded.push(tcp);
      }
    }
    return [
      {
        urls: expanded,
        username: state.turn.username,
        credential: state.turn.credential,
      },
    ];
  }

  function setIdServer(url) {
    const raw = typeof url === 'string' ? url.trim() : '';
    if (!raw) {
      state.idServer = '';
      save();
      return { device: info() };
    }
    const clean = sanitizeIdServer(raw);
    if (!clean) {
      return { error: 'Нужен адрес вида wss://example.onrender.com', device: info() };
    }
    state.idServer = clean;
    save();
    return { device: info() };
  }

  return {
    info,
    regenerateId,
    setName,
    signProof,
    verifyProof,
    isTrusted,
    trustPeer,
    untrustPeer,
    saveContact,
    removeContact,
    setTurn,
    turnIce,
    setIdServer,
  };
}

module.exports = { open, normalizeId, cleanName };
