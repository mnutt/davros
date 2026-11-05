const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pipeline } = require('node:stream/promises');
const { spawn } = require('node:child_process');
const {
  inspectionCache,
  cacheKey,
  fingerprint,
  initializeDirectory,
} = require('./inspection-cache');

// Inspectors close inherited descriptors. A private, inode-checked hard link
// supplies a stable pathname without duplicating package contents when possible.
module.exports = function inspectionPreview(
  root,
  {
    kind,
    cacheDir = path.join(process.env.TEMP_STORAGE_PATH || os.tmpdir(), 'davros-inspection-cache'),
    binary = process.env[
      kind === 'spk' ? 'DAVROS_SPK_PREVIEW_BINARY' : 'DAVROS_ZIP_PREVIEW_BINARY'
    ] ||
      path.join(
        process.env.DAVROS_PREVIEW_NATIVE_DIR ||
          path.resolve(__dirname, '../output/native-preview'),
        `davros-inspect-${kind === 'spk' ? 'spk' : 'zip'}`,
      ),
  } = {},
) {
  if (!['spk', 'archive'].includes(kind)) throw new Error('Unsupported inspection kind.');
  const cache = inspectionCache(cacheDir);
  let active = false;
  return async (req, res) => {
    res.set('Cache-Control', 'no-store, no-transform');
    let source;
    let child;
    let workDir;
    let ownsSlot = false;
    const controller = new AbortController();
    const abort = () => {
      controller.abort();
      child?.kill('SIGKILL');
    };
    res.once('close', abort);
    try {
      await initializeDirectory(cacheDir, /^(?:\.inspect-|[a-f0-9-]+\.tmp$)/, true);
      // Remove work left by the previous storage-adjacent implementation.
      await initializeDirectory(path.dirname(path.resolve(root)), /^\.davros-inspect-/);
      if (typeof req.query.path !== 'string' || !req.query.path.startsWith('/dav/'))
        throw Object.assign(new Error('Invalid package path.'), { status: 400 });
      let relative;
      try {
        relative = decodeURIComponent(req.query.path.slice(5));
      } catch {
        throw Object.assign(new Error('Invalid package path.'), { status: 400 });
      }
      if (relative.includes('\0') || relative.split('/').includes('..'))
        throw Object.assign(new Error('Invalid package path.'), { status: 400 });
      const suffix =
        kind === 'spk'
          ? relative.match(/\.spk$/i)?.[0]
          : relative.match(/\.(zip|tar|tar\.gz)$/i)?.[0];
      if (!suffix) throw Object.assign(new Error('Unsupported package type.'), { status: 415 });
      const resolvedRoot = await fs.promises.realpath(root);
      const file = await fs.promises.realpath(path.join(resolvedRoot, relative));
      if (!file.startsWith(resolvedRoot + path.sep))
        throw Object.assign(new Error('Access denied.'), { status: 403 });
      source = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const original = await source.stat({ bigint: true });
      if (!original.isFile())
        throw Object.assign(new Error('Not a package file.'), { status: 400 });
      if (res.destroyed) return;
      const binaryStat = await fs.promises.stat(binary, { bigint: true }).catch(() => {
        throw Object.assign(new Error('Preview inspector is unavailable.'), { status: 503 });
      });
      const send = (output, key) => {
        if (!res.destroyed) {
          res.set({ 'Cache-Control': 'private, no-cache', ETag: `"${key}"` });
          res.type('application/json').send(output);
        }
      };
      const key = cacheKey(file, kind, original, binary, binaryStat);
      const cached = await cache.open(key);
      if (cached !== null) {
        try {
          res.set({ 'Cache-Control': 'private, no-cache', ETag: `"${key}"` });
          if (req.fresh) res.status(304).end();
          else send(await cached.readFile('utf8'), key);
        } finally {
          await cached.close();
        }
        return;
      }
      if (req.query.cached === '1') {
        res.status(204).end();
        return;
      }
      if (active)
        throw Object.assign(new Error('Package preview is busy. Please try again.'), {
          status: 503,
        });
      active = ownsSlot = true;
      workDir = await fs.promises.mkdtemp(path.join(cacheDir, '.inspect-'));
      const input = path.join(workDir, `input${suffix.toLowerCase()}`);
      let linked;
      try {
        await fs.promises.link(file, input);
        linked = await fs.promises.lstat(input, { bigint: true });
        if (!linked.isFile() || linked.dev !== original.dev || linked.ino !== original.ino)
          throw Object.assign(new Error('File changed while preparing preview.'), { status: 409 });
      } catch (error) {
        if (!['EXDEV', 'EPERM', 'EACCES', 'EROFS', 'EMLINK'].includes(error.code)) throw error;
        // Cross-mount and read-only storage: copy from the validated descriptor.
        await pipeline(
          source.createReadStream({ autoClose: false, start: 0 }),
          fs.createWriteStream(input, { flags: 'wx', mode: 0o600 }),
          { signal: controller.signal },
        );
        linked = original;
      }
      if (res.destroyed) return;
      const output = await new Promise((resolve, reject) => {
        child = spawn(binary, [input], {
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 120000,
          killSignal: 'SIGKILL',
        });
        const chunks = [];
        let size = 0;
        let failure;
        child.stdout.on('data', (chunk) => {
          size += chunk.length;
          if (size > 24 * 1024 * 1024) {
            failure = new Error('Package preview output is too large.');
            child.kill('SIGKILL');
          } else chunks.push(chunk);
        });
        child.stderr.resume();
        child.on('error', (error) => {
          failure = error;
        });
        child.on('close', (code) => {
          if (failure || code !== 0)
            reject(
              Object.assign(new Error(`Could not preview this ${kind.toUpperCase()}.`), {
                status: failure?.code === 'ENOENT' ? 503 : 422,
              }),
            );
          else resolve(Buffer.concat(chunks).toString('utf8'));
        });
      });
      const result = JSON.parse(output);
      if (result.kind !== (kind === 'spk' ? 'app-package' : 'archive'))
        throw new Error('Unexpected inspector output.');
      const inspected = await source.stat({ bigint: true });
      if (JSON.stringify(fingerprint(inspected)) !== JSON.stringify(fingerprint(linked)))
        throw Object.assign(new Error('File changed during preview.'), { status: 409 });
      // Creating/removing our hard link changes ctime. Cache against the final
      // inode state, otherwise our own cleanup would invalidate every result.
      await fs.promises.rm(workDir, { recursive: true, force: true });
      workDir = null;
      const finalStat = await source.stat({ bigint: true });
      if (finalStat.size !== inspected.size || finalStat.mtimeNs !== inspected.mtimeNs)
        throw Object.assign(new Error('File changed during preview.'), { status: 409 });
      const finalKey = cacheKey(file, kind, finalStat, binary, binaryStat);
      await cache.put(finalKey, output);
      send(output, finalKey);
    } catch (error) {
      if (!res.destroyed && !res.headersSent) {
        const status = error.status || (error.code === 'ENOENT' ? 404 : 500);
        res
          .status(status)
          .type('application/json')
          .send(
            JSON.stringify({
              error: status === 500 ? 'Could not inspect this file.' : error.message,
            }).replace(/</g, '\\u003c'),
          );
      }
    } finally {
      if (ownsSlot) active = false;
      await source?.close();
      if (workDir) await fs.promises.rm(workDir, { recursive: true, force: true });
      res.removeListener('close', abort);
    }
  };
};
