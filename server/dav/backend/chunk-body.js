const fs = require('node:fs');
const { finished } = require('node:stream/promises');

module.exports = async function receiveChunk(handler, encoding, path) {
  const stream = fs.createWriteStream(path, { flags: 'wx', mode: 0o600 });
  const done = finished(stream, { cleanup: true });
  try {
    await Promise.all([done, new Promise((resolve, reject) => {
      handler.getRequestBody(encoding, stream, false, err => err ? reject(err) : resolve());
    })]);
  } finally {
    stream.destroy();
    await done.catch(() => {});
  }
};
