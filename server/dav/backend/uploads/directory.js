const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { withDirectory } = require('./session');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const contained = require('jsDAV/lib/DAV/backends/fs/contained');
const Exc = require('jsDAV/lib/shared/exceptions');
const receiveChunk = require('../chunk-body');
const DavDirectory = require('../directory');

async function writeChunk(directory, name, handler, encoding) {
  if (!name || name.startsWith('.') || name !== path.basename(name)) throw new Exc.BadRequest('Invalid chunk name');
  const root = handler.server.tree.getRealPath('uploads');
  const body = path.join(directory, '.file');
  const marker = path.join(directory, name);
  await contained(root, marker, true);
  await contained(root, body, true);
  const stage = await fs.promises.mkdtemp(path.join(directory, '.jsdav-upload-'));
  try {
    const incoming = path.join(stage, 'incoming');
    await receiveChunk(handler, encoding, incoming);
    const size = (await fs.promises.stat(incoming)).size;
    const pending = path.join(directory, '.jsdav-upload-range-' + createHash('sha256').update(name).digest('hex'));
    let previous;
    let legacy = false;
    try {
      const text = await fs.promises.readFile(marker, 'utf8');
      if (text) previous = JSON.parse(text);
      else legacy = true;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (!previous) {
      try {
        previous = JSON.parse(await fs.promises.readFile(pending, 'utf8'));
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
    const assembled = path.join(stage, 'assembled');
    try {
      await fs.promises.copyFile(body, assembled, fs.constants.COPYFILE_FICLONE);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      await fs.promises.writeFile(assembled, '');
    }
    const header = handler.httpRequest.headers['oc-chunk-offset'];
    if (legacy && !previous && header === undefined) {
      throw new Exc.Conflict('Supply the chunk offset or restart this legacy upload');
    }
    const offset = header === undefined
      ? previous?.offset ?? (await fs.promises.stat(assembled)).size
      : Number(header);
    if ((header !== undefined && !/^\d+$/.test(header)) ||
        !Number.isSafeInteger(offset + size) || offset < 0 ||
        (previous && (previous.offset !== offset || previous.size !== size))) {
      throw new Exc.BadRequest('Invalid or conflicting chunk range');
    }
    await pipeline(fs.createReadStream(incoming), fs.createWriteStream(assembled, { flags: 'r+', start: offset }));
    const record = path.join(stage, 'marker');
    await fs.promises.writeFile(record, JSON.stringify({ offset, size }));
    // Keep the range for offsetless retries if either publication step fails.
    await fs.promises.rename(record, pending);
    await fs.promises.rename(assembled, body);
    await fs.promises.rename(pending, marker);
  } finally {
    await fs.promises.rm(stage, { recursive: true, force: true });
  }
}

module.exports = DavDirectory.extend({
  createFileStream(handler, name, encoding, callback) {
    withDirectory(this.path, () => writeChunk(this.path, name, handler, encoding)).then(() => callback(null), callback);
  },
});
