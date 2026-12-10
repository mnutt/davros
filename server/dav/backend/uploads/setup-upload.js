var Fs = require('fs');
var Fsp = Fs.promises;
const path = require('node:path');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const { BadRequest } = require('jsDAV/lib/shared/exceptions');
const { moveRequest, withDirectory } = require('./session');

var jsDAV_ServerPlugin = require('jsDAV/lib/DAV/plugin');

module.exports = jsDAV_ServerPlugin.extend({
  name: 'setup-upload',

  initialize: function (handler) {
    this.handler = handler;

    handler.addEventListener('beforeMethod', this.beforeMethodHandler.bind(this));
    handler.addEventListener('afterBind', this.afterBindHandler.bind(this));
  },

  beforeMethodHandler(e, method, uri) {
    if (method !== 'MOVE') return e.next();
    const handler = this.handler;
    const directory = path.dirname(handler.server.tree.getRealPath(uri));
    const response = handler.httpResponse;
    withDirectory(directory, async () => {
      if (uri.endsWith('/.file')) {
        const checksum = handler.httpRequest.headers['oc-checksum'];
        if (!checksum || !checksum.startsWith('SHA1:')) throw new BadRequest('Expected a SHA1 upload checksum');
        const node = await promisify(handler.getNodeForPath).call(handler, uri);
        const hash = createHash('sha1');
        for await (const bytes of Fs.createReadStream(node.path)) hash.update(bytes);
        if (checksum !== 'SHA1:' + hash.digest('hex')) throw new BadRequest('Upload checksum mismatch');
      }
      if (response.destroyed) return;
      const state = { response, publication: null };
      const closed = Promise.withResolvers();
      response.once('close', closed.resolve);
      response.once('finish', closed.resolve);
      try {
        moveRequest.run(state, () => e.next());
        await closed.promise;
        // A disconnect can precede the rename or metadata write finishing.
        await state.publication;
      } finally {
        response.removeListener('close', closed.resolve);
        response.removeListener('finish', closed.resolve);
      }
    }).catch(err => {
      if (!response.destroyed && !response.writableEnded) e.error(err);
    });
  },

  afterBindHandler: async function (e, destination) {
    if (!destination.startsWith('dav')) {
      e.next();
      return;
    }

    this.handler.server.tree.getNodeForPath(destination, async (err, node) => {
      if (err) {
        e.error(err);
        return;
      }
      const { headers } = this.handler.httpRequest;
      const mtime = parseInt(headers['x-oc-mtime']);

      if (mtime) {
        await Fsp.utimes(node.path, mtime, mtime);
        this.handler.httpResponse.setHeader('x-oc-mtime', 'accepted');
      }

      node.getETag((err, etag) => {
        if (err) {
          e.error(err);
        } else {
          this.handler.httpResponse.setHeader('etag', etag);
          e.next();
        }
      });
    });
  },
});
