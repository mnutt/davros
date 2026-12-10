var Fs = require('fs');
var Fse = require('fs-extra');
var Path = require('path');

var DavDirectory = require('../directory');

module.exports = DavDirectory.extend({
  /**
   * Creates a new file in the directory whilst writing to a stream instead of
   * from Buffer objects that reside in memory.
   *
   * @param {jsDAV_Handler} handler
   * @param {String} name Name of the file
   * @param {String} [enc]
   * @param {Function} cbfscreatefile
   * @return void
   */
  createFileStream: function (handler, name, enc, cbfscreatefile) {
    var chunkPath = Path.join(this.path, name);
    var filePath = Path.join(this.path, '.file');

    const headers = handler.httpRequest.headers;
    const offset = parseInt(headers['oc-chunk-offset']);

    const stream = Fs.createWriteStream(filePath, {
      encoding: enc,
      flags: 'a+',
      start: offset,
    });

    stream.on('close', () => {
      // touch the chunk path so that the client knows it exists
      Fse.ensureFile(chunkPath)
        .then(() => cbfscreatefile(null, null))
        .catch((err) => cbfscreatefile(err));
    });

    handler.getRequestBody(enc, stream, false, () => {});
  },
});
