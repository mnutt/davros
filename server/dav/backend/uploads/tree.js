'use strict';

const Fs = require('fs');
const { moveRequest } = require('./session');
const Path = require('path');
const { promisify } = require('util');
const Tree = require('../tree');
const Collection = require('jsDAV/lib/DAV/interfaces/iCollection');
const contained = require('jsDAV/lib/DAV/backends/fs/contained');
const Exc = require('jsDAV/lib/shared/exceptions');
const apiWs = require('../../../api-ws');

module.exports = Tree.extend({
  directoryType: require('./directory'),
  fileType: Tree.fileType.extend({
    putStream(handler, encoding, callback) {
      const parent = this.tree.createNode(Path.dirname(this.path), true);
      parent.createFileStream(handler, Path.basename(this.path), encoding, callback);
    },
  }),

  getNodeForPath(path, callback) {
    if (path === 'dav' || path.startsWith('dav/')) {
      return this.fileTree.getNodeForPath(path.slice(4), callback);
    }
    return Tree.getNodeForPath.call(this, path, callback);
  },

  move(source, destination, callback) {
    if (!source.startsWith('uploads/') || !destination.startsWith('dav/')) {
      return callback(new Exc.Forbidden('Invalid upload move'));
    }
    const from = this.getRealPath(source);
    const to = this.fileTree.getRealPath(destination.slice(4));
    const uploadRoot = this.getRealPath('uploads');
    const publish = async () => {
      await contained(uploadRoot, from);
      await contained(this.fileTree.basePath, to, true);
      const node = await promisify(this.lookupFilesystemNode).call(this, from);
      const data = await promisify(node.getResourceData).call(node);
      await promisify(Fs.rename)(from, to);
      const target = this.fileTree.createNode(to, node.hasFeature(Collection));
      await promisify(target.putResourceData).call(target, data);
      apiWs.notify(Path.posix.dirname('/' + destination.slice(4)));
    };
    const state = moveRequest.getStore();
    if (!state || state.response.destroyed) return callback(new Exc.Conflict('Upload MOVE interrupted'));
    state.publication = publish();
    state.publication.then(() => callback(null, from, to), callback);
  },
});
