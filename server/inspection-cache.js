const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

// One cleanup per directory per process, shared by both inspection handlers.
const initializations = new Map();
function initializeDirectory(directory, pattern, create = false) {
  directory = path.resolve(directory);
  if (!initializations.has(directory)) {
    const ready = (async () => {
      if (create) await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      let names;
      try {
        names = await fs.readdir(directory);
      } catch (error) {
        if (!create && ['ENOENT', 'EACCES'].includes(error.code)) return;
        throw error;
      }
      for (const name of names) {
        if (pattern.test(name)) {
          try {
            await fs.rm(path.join(directory, name), { recursive: true, force: true });
          } catch (error) {
            // Legacy storage parents may now be read-only.
            if (create || !['EACCES', 'EPERM', 'EROFS'].includes(error.code)) throw error;
          }
        }
      }
    })();
    initializations.set(directory, ready);
    ready.catch(() => initializations.delete(directory));
  }
  return initializations.get(directory);
}

const MAX_CACHE_BYTES = 64 * 1024 * 1024;

function fingerprint(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String);
}

function cacheKey(file, kind, stat, binary, binaryStat) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'inspection-v1',
        file,
        kind,
        fingerprint(stat),
        binary,
        fingerprint(binaryStat),
      ]),
    )
    .digest('hex');
}

function inspectionCache(directory) {
  return {
    async open(key) {
      try {
        const handle = await fs.open(path.join(directory, `${key}.json`), 'r');
        // Touch metadata without reading JSON, including for conditional requests.
        const now = new Date();
        await handle.utimes(now, now).catch(() => {});
        return handle;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return null;
      }
    },
    async put(key, output) {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const partial = path.join(directory, `${randomUUID()}.tmp`);
      try {
        await fs.writeFile(partial, output, { flag: 'wx', mode: 0o600 });
        await fs.rename(partial, path.join(directory, `${key}.json`));
      } finally {
        await fs.rm(partial, { force: true });
      }
      const files = [];
      for (const name of await fs.readdir(directory)) {
        if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
        const file = path.join(directory, name);
        const stat = await fs.stat(file).catch(() => null);
        if (stat?.isFile()) files.push({ file, stat });
      }
      files.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
      let size = 0;
      for (const [index, { file, stat }] of files.entries()) {
        size += stat.size;
        if (size > MAX_CACHE_BYTES || index >= 256) await fs.rm(file, { force: true });
      }
    },
  };
}

module.exports = { inspectionCache, cacheKey, fingerprint, initializeDirectory };
