'use strict';
const fs = require('node:fs');
const path = require('node:path');
async function pack(source, output) {
  const { createPackageWithOptions, listPackage } = await import('@electron/asar');
  for (const name of [
    'test',
    'docs',
    '.git',
    'package-lock.json',
    'node_modules/.bin',
    'node_modules/.package-lock.json',
  ]) {
    fs.rmSync(path.join(source, name), { recursive: true, force: true });
  }
  await createPackageWithOptions(source, output, {
    unpack: '*.node',
    unpackDir: path.join('node_modules', '@koromix'),
  });
  const list = listPackage(output).map((f) => f.replaceAll('\\', '/'));
  for (const file of [
    'boot.cjs',
    'assets/flowdesk.png',
    'main.cjs',
    'files.cjs',
    'input.cjs',
    'quick.cjs',
    'device.cjs',
    'deps.cjs',
    'transfer.js',
    'index.html',
    'server/broker.cjs',
    'node_modules/ws/index.js',
  ]) {
    if (!list.includes('/' + file)) throw Error('Missing component ' + file);
  }
  if (!list.some((f) => f.endsWith('/koffi.node') && fs.existsSync(output + '.unpacked' + f)))
    throw Error('Missing native input library');
  console.log('Checked app.asar and native library');
}
const [source, output] = process.argv.slice(2);
if (!source || path.basename(source) !== 'app' || !output?.endsWith('app.asar'))
  throw Error('Expected app and app.asar staging paths');
pack(path.resolve(source), path.resolve(output)).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
