const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const Exc = require('jsDAV/lib/shared/exceptions');
const contained = require('jsDAV/lib/DAV/backends/fs/contained');
const { publish } = require('jsDAV/lib/DAV/backends/fs/write');
const receiveChunk = require('./chunk-body');

const sessionPrefix = 'davros-owncloud-';

// The launcher calls this once, before the grain starts accepting requests.
// Its tmp directory belongs to this grain, and session state lived in the old process.
exports.removeAbandonedSessions = function(privateTmpDir) {
  for (const entry of fs.readdirSync(privateTmpDir, { withFileTypes: true })) {
    if (entry.isDirectory() && /^davros-owncloud-[a-zA-Z0-9]{6}$/.test(entry.name)) {
      fs.rmSync(path.join(privateTmpDir, entry.name), { recursive: true });
    }
  }
};

const pattern = /^(.*)-chunking-(\d+)-(\d+)-(\d+)(?:-done)?$/;
exports.match = name => name.match(pattern);

exports.write = async function(directory, handler, encoding, filename) {
  const [, name, uid, countText, indexText] = filename.match(pattern);
  const headers = handler.httpRequest.headers;
  const count = Number(countText);
  const index = Number(indexText);
  const size = Number(headers['oc-chunk-size']);
  if (!name || name === '.' || name === '..' || name !== path.basename(name) ||
      !Number.isSafeInteger(count) || index >= count || !Number.isSafeInteger(index) ||
      !/^\d+$/.test(headers['oc-chunk-size']) || !Number.isSafeInteger(size)) {
    throw new Exc.BadRequest('Invalid chunk name, index or size');
  }
  const target = path.join(directory.path, name);
  await contained(directory.root || directory.path, target, true);
  const sessions = handler.server.ownCloudSessions ??= new Map();
  const key = JSON.stringify([target, uid]);
  let session = sessions.get(key);
  if (session && (session.busy || session.count !== count)) throw new Exc.Conflict('Conflicting upload');
  if (!session) {
    // A restart loses the mapping from chunk numbers to acknowledged data.
    if (index !== 0) throw new Exc.Conflict('Restart this upload from chunk zero');
    session = { count, completed: new Set() };
    sessions.set(key, session);
  }
  clearTimeout(session.timer);
  session.busy = true;
  async function discard() {
    sessions.delete(key);
    if (session.dir) await fs.promises.rm(session.dir, { recursive: true, force: true });
  }
  try {
    session.dir ??= await fs.promises.mkdtemp(path.join(handler.server.tmpDir || os.tmpdir(), sessionPrefix));
    const incoming = path.join(session.dir, 'incoming');
    try {
      await receiveChunk(handler, encoding, incoming);
      if ((await fs.promises.stat(incoming)).size !== size) throw new Exc.BadRequest('Incorrect chunk size');
      await fs.promises.rename(incoming, path.join(session.dir, String(index)));
    } finally {
      await fs.promises.rm(incoming, { force: true });
    }
    session.completed.add(index);
    if (index === count - 1) session.checksum = headers['oc-checksum'];
    if (session.completed.size !== count) {
      handler.chunkPending = true;
      return;
    }
    const hash = crypto.createHash('sha1');
    async function* chunks() {
      for (let i = 0; i < count; i++) {
        for await (const bytes of fs.createReadStream(path.join(session.dir, String(i)))) {
          hash.update(bytes);
          yield bytes;
        }
      }
    }
    // Assemble on the destination filesystem so publication is a single rename.
    const stage = await fs.promises.mkdtemp(path.join(directory.path, '.jsdav-upload-'));
    try {
      const assembled = path.join(stage, 'assembled');
      await pipeline(chunks(), fs.createWriteStream(assembled));
      if (session.checksum !== 'SHA1:' + hash.digest('hex')) throw new Exc.BadRequest('Invalid upload checksum');
      await publish(directory.root || directory.path, target, assembled);
    } finally {
      await fs.promises.rm(stage, { recursive: true, force: true });
    }
    await discard();
    return target;
  } finally {
    session.busy = false;
    if (sessions.has(key)) {
      session.timer = setTimeout(() => discard().catch(console.error), 600000);
      session.timer.unref();
    }
  }
};
