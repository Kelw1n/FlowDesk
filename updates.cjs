'use strict';
const fs = process.versions.electron ? require('original-fs') : require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const repo = 'Kelw1n/FlowDesk';
const releasePage = 'https://github.com/' + repo + '/releases/latest';
const policy = {
  certificateIdentityURI:
    '^https://github\\.com/Kelw1n/FlowDesk/\\.github/workflows/release\\.yml@refs/heads/main$',
  certificateIssuer: 'https://token.actions.githubusercontent.com',
  tlogThreshold: 1,
  ctLogThreshold: 1,
  timeout: 8500,
  retry: 1,
};
const sha = (b) => createHash('sha256').update(b).digest('hex');
const versionOK = (v) =>
  typeof v === 'string' && /^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/.test(v);
function newer(a, b) {
  if (!versionOK(a) || !versionOK(b)) return false;
  const x = a.split('.').map(Number),
    y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
function runtimeID() {
  const p = require('./package.json');
  return sha(JSON.stringify([p.dependencies, p.flowdeskRuntime]));
}
function validate(m) {
  if (
    m?.product !== repo ||
    !versionOK(m.version) ||
    m.target !== 'win32-x64' ||
    !Number.isSafeInteger(m.size) ||
    m.size < 1 ||
    m.size > 12 * 1024 * 1024 ||
    typeof m.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(m.sha256) ||
    typeof m.runtime !== 'string' ||
    !/^[a-f0-9]{64}$/.test(m.runtime)
  )
    throw Error('Invalid update metadata');
}
function assertBytes(m, b) {
  validate(m);
  if (b.length !== m.size || sha(b) !== m.sha256) throw Error('Update payload mismatch');
}
async function verifyManifest(data, bundle) {
  const material = bundle?.verificationMaterial;
  const leaf = material?.certificate ?? material?.x509CertificateChain?.certificates?.[0];
  if (!bundle?.messageSignature || bundle.dsseEnvelope || !leaf?.rawBytes)
    throw Error('Expected Sigstore keyless message signature');
  await require('sigstore').verify(bundle, data, policy);
}
async function download(url, limit) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'FlowDesk-Desktop', 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok || !res.url.startsWith('https://') || !res.body) throw Error('HTTP ' + res.status);
  const bytes = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.length;
    if (total > limit) throw Error('Oversized update');
    bytes.push(chunk);
  }
  return Buffer.concat(bytes);
}
async function fetchRelease(current, read = download, verify = verifyManifest) {
  // A cached redirect for /latest can point to the previous tag after a release.
  const query = '?check=' + Date.now();
  let data, m;
  try {
    data = await read(releasePage + '/download/update.json' + query, 4096);
    m = JSON.parse(data);
    validate(m);
  } catch {
    m = null;
  }
  if (!m || !newer(m.version, current)) {
    const meta = JSON.parse(
      await read('https://api.github.com/repos/' + repo + '/releases/latest' + query, 131072),
    );
    const version = String(meta.tag_name || '').replace(/^v/, '');
    if (!versionOK(version) || meta.draft || meta.prerelease) throw Error('Invalid release tag');
    if (!newer(version, current)) {
      if (newer(current, version)) throw Error('Stale release metadata');
      return { state: 'current' };
    }
    data = await read(
      'https://github.com/' + repo + '/releases/download/v' + version + '/update.json',
      4096,
    );
    m = JSON.parse(data);
    validate(m);
    if (m.version !== version) throw Error('Unexpected release version');
  }
  const base = 'https://github.com/' + repo + '/releases/download/v' + m.version + '/';
  const signature = JSON.parse(await read(base + 'update.sigstore.json', 262144));
  try {
    await verify(data, signature);
  } catch (err) {
    err.updateStep = 'signature';
    throw err;
  }
  if (m.runtime !== runtimeID()) return { state: 'full', version: m.version };
  const payload = await read(base + 'FlowDesk.asar', m.size);
  try {
    assertBytes(m, payload);
  } catch (err) {
    err.updateStep = 'integrity';
    throw err;
  }
  return { state: 'ready', manifest: m, payload };
}
function write(file, data) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx', flush: true });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
function repository(root, base) {
  const dir = path.join(root, 'versions');
  const record = path.join(dir, 'state.json');
  const file = (m) => path.join(dir, m.version + '-' + m.sha256 + '.asar');
  const load = () => {
    try {
      return JSON.parse(fs.readFileSync(record, 'utf8')) || {};
    } catch {
      return {};
    }
  };
  const save = (r) => {
    fs.mkdirSync(dir, { recursive: true });
    write(record, JSON.stringify(r));
  };
  const usable = (m) => {
    try {
      validate(m);
      if (!newer(m.version, base) || m.runtime !== runtimeID()) return false;
      assertBytes(m, fs.readFileSync(file(m)));
      return true;
    } catch {
      return false;
    }
  };
  return {
    stage(m, bytes) {
      assertBytes(m, bytes);
      const state = load();
      if (
        m.runtime !== runtimeID() ||
        !newer(m.version, base) ||
        (usable(state.good) && !newer(m.version, state.good.version)) ||
        (usable(state.pending) && !newer(m.version, state.pending.version))
      )
        throw Error('Incompatible update');
      if (state.rejected === m.sha256) throw Error('Unhealthy update');
      fs.mkdirSync(dir, { recursive: true });
      write(file(m), bytes);
      save({ ...state, pending: m });
    },
    boot() {
      const state = load();
      if (state.trial) {
        state.rejected = state.trial.sha256;
        delete state.trial;
        save(state);
      }
      if (usable(state.pending)) {
        state.trial = state.pending;
        delete state.pending;
        save(state);
        return file(state.trial);
      }
      if (usable(state.good)) return file(state.good);
      return root;
    },
    healthy() {
      const state = load();
      if (state.trial) {
        state.good = state.trial;
        delete state.trial;
        save(state);
      }
    },
    get pending() {
      const m = load().pending;
      return usable(m) ? m.version : null;
    },
  };
}
module.exports = {
  sha,
  validate,
  newer,
  assertBytes,
  runtimeID,
  verifyManifest,
  policy,
  releasePage,
  repository,
  fetchRelease,
};
