'use strict';
// A single user-selected file per session. No IPC accepts a path from the renderer.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const MAX = 4 * 1024 ** 3;
const CHUNK = 16384;
function fileName(value) {
  if (
    typeof value !== 'string' ||
    value.length > 200 ||
    /[<>:"/\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value) ||
    /[. ]$/.test(value) ||
    /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(value) ||
    !value.trim()
  )
    throw Error('name');
  return value;
}
function validate(info) {
  if (!info || !Number.isSafeInteger(info.size) || info.size < 0 || info.size > MAX)
    throw Error('size');
  return { name: fileName(info.name), size: info.size };
}
async function openSource(file) {
  const fd = await fs.open(file, 'r');
  try {
    const stat = await fd.stat();
    if (!stat.isFile()) throw Error('type');
    const info = validate({ name: path.basename(file), size: stat.size });
    let offset = 0;
    const hash = createHash('sha256');
    return {
      info,
      close: () => fd.close(),
      async read() {
        if (offset === info.size) return { digest: hash.digest('hex') };
        const data = Buffer.alloc(Math.min(CHUNK, info.size - offset));
        const { bytesRead } = await fd.read(data, 0, data.length, offset);
        if (bytesRead !== data.length) throw Error('short read');
        offset += bytesRead;
        hash.update(data);
        return { data };
      },
    };
  } catch (e) {
    await fd.close();
    throw e;
  }
}
async function openTarget(file, meta) {
  const info = validate(meta);
  fileName(path.basename(file));
  try {
    await fs.lstat(file);
    throw Error('exists');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const tmp = path.join(path.dirname(file), '.flowdesk-' + randomUUID() + '.part');
  const fd = await fs.open(tmp, 'wx', 0o600);
  let offset = 0,
    cancelled = false;
  const hash = createHash('sha256');
  async function close() {
    cancelled = true;
    await fd.close().catch(() => {});
    await fs.rm(tmp, { force: true });
  }
  return {
    info,
    close,
    async write(data) {
      if (
        cancelled ||
        !(data instanceof Uint8Array) ||
        !data.length ||
        data.length > CHUNK ||
        offset + data.length > info.size
      )
        throw Error('range');
      const { bytesWritten } = await fd.write(data, 0, data.length, offset);
      if (bytesWritten !== data.length) throw Error('short write');
      hash.update(data);
      offset += bytesWritten;
    },
    async finish(digest) {
      if (cancelled || offset !== info.size || hash.digest('hex') !== digest) throw Error('incomplete');
      await fd.sync();
      await fd.close();
      if (cancelled) throw Error('cancelled');
      // Atomic, never replace an existing file, even if it appeared during transfer.
      try {
        await fs.link(tmp, file);
      } catch (e) {
        // Removable media and some network shares do not support hard links.
        if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EXDEV'].includes(e.code) || cancelled)
          throw e;
        await fs.copyFile(tmp, file, fs.constants.COPYFILE_EXCL);
      }
      await close();
    },
  };
}
module.exports = { openSource, openTarget, validate };
