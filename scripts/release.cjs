'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { validate, runtimeID, sha, verifyManifest } = require('../updates.cjs');
async function release() {
  process.chdir(path.join(__dirname, '..'));
  const { createPackage } = await import('@electron/asar');
  fs.mkdirSync('dist', { recursive: true });
  const tmp = fs.mkdtempSync('dist/code-');
  try {
    for (const f of [
      'main.cjs',
      'deps.cjs',
      'updates.cjs',
      'signal.cjs',
      'exchange.cjs',
      'input.cjs',
      'files.cjs',
      'transfer.js',
      'quick.cjs',
      'device.cjs',
      'index.html',
      'assets/flowdesk.png',
      'style.css',
      'preload.cjs',
      'app.js',
      'quality.js',
      'package.json',
      'server/broker.cjs',
    ]) {
      fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true });
      fs.copyFileSync(f, path.join(tmp, f));
    }
    await createPackage(tmp, 'dist/FlowDesk.asar');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const bytes = fs.readFileSync('dist/FlowDesk.asar');
  const m = {
    product: 'Kelw1n/FlowDesk',
    target: 'win32-x64',
    version: require('../package.json').version,
    runtime: runtimeID(),
    size: bytes.length,
    sha256: sha(bytes),
  };
  validate(m);
  const data = Buffer.from(JSON.stringify(m));
  fs.writeFileSync('dist/update.json', data);
  if (process.argv.includes('--sign')) {
    if (
      process.env.GITHUB_WORKFLOW_REF !==
      'Kelw1n/FlowDesk/.github/workflows/release.yml@refs/heads/main'
    )
      throw Error('Unexpected release identity');
    const bundle = await require('sigstore').sign(data, { timeout: 20000, retry: 2 });
    await verifyManifest(data, bundle);
    fs.writeFileSync('dist/update.sigstore.json', JSON.stringify(bundle));
  }
  console.log('Prepared FlowDesk', m.version, m.size, 'bytes');
}
release().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
