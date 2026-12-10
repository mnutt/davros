var Fs = require('fs');
var Path = require('path');
const ownCloud = require('./owncloud-chunks');

var jsDAV_FSExt_Directory = require('jsDAV/lib/DAV/backends/fsext/directory');
var jsDAV_iFile = require('jsDAV/lib/DAV/interfaces/iFile');
var File = require('./file');
var Etag = require('./etag');
var ChildProcess = require('child_process');
var PropHandlers = require('./prop-handlers');
var apiWs = require('../../api-ws');

function notifyDirectoryFromRequestUrl(url) {
  if (!url || typeof url !== 'string') {
    return;
  }

  var decodedUrl = decodeURIComponent(url);
  var pathWithoutDav = decodedUrl.replace(/^\/dav/, '');
  var directory = Path.dirname(pathWithoutDav);

  if (directory === '.') {
    directory = '/';
  }

  apiWs.notify(directory);
}

module.exports = jsDAV_FSExt_Directory.extend(jsDAV_iFile, Etag, PropHandlers, {
  propHandlers: {
    '{http://owncloud.org/ns}id': function (prop, next) {
      return Fs.stat(this.path, function (err, stat) {
        if (err || !stat) {
          next();
        } else {
          next(null, '' + stat.ino);
        }
      });
    },

    // https://github.com/owncloud/client/blob/970331c531490f7aadbd262c87b09363a3d5cf2a/docs/modules/ROOT/pages/architecture.adoc
    '{http://owncloud.org/ns}permissions': function (prop, next) {
      next(null, 'CKDNV');
    },
  },
  getProperties: function (requestedProperties, cbgetprops) {
    var self = this;
    this.getHandlerProperties(requestedProperties, function (err, values) {
      if (err) {
        cbgetprops(err);
      } else {
        jsDAV_FSExt_Directory.getProperties.call(
          self,
          requestedProperties,
          function (err, properties) {
            cbgetprops(err, Object.assign({}, values, properties));
          }
        );
      }
    });
  },

  isChunked: ownCloud.match,

  /**
   * Creates a new file in the directory
   *
   * data is a Buffer resource
   *
   * @param {String} name Name of the file
   * @param {Buffer} data Initial payload
   * @param {String} [enc]
   * @param {Function} cbfscreatefile
   * @return void
   */
  createFile: function (name, data, enc, cbfscreatefile) {
    var self = this;
    jsDAV_FSExt_Directory.createFile.call(this, name, data, enc, function (err) {
      if (err) return cbfscreatefile(err);

      var file = File.new([self.path, name].join('/'));
      file.getETag(function (etagErr, etag) {
        if (!etagErr) {
          var requestUrl = self.handler && self.handler.httpRequest && self.handler.httpRequest.url;
          if (requestUrl) {
            notifyDirectoryFromRequestUrl(requestUrl);
          }
        }

        cbfscreatefile(etagErr, etag);
      });
    });
  },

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
    var self = this;
    if (this.isChunked(name)) {
      handler.httpRequest.headers['oc-file-name'] = name;
      this.writeFileChunk(handler, enc, cbfscreatefile);
    } else {
      jsDAV_FSExt_Directory.createFileStream.call(this, handler, name, enc, function (err) {
        if (err || handler.chunkPending) {
          return cbfscreatefile(err);
        }

        var file = File.new([self.path, name].join('/'));
        file.getETag(function (etagErr, etag) {
          if (!etagErr) {
            notifyDirectoryFromRequestUrl(handler.httpRequest.url);
          }

          cbfscreatefile(etagErr, etag);
        });
      });
    }
  },

  writeFileChunk(handler, encoding, callback) {
    const filename = handler.httpRequest.headers['oc-file-name'];
    ownCloud.write(this, handler, encoding, filename).then(target => {
      if (!target) return callback(null);
      this.tree.createNode(target, false).getETag(callback);
    }, callback);
  },

  // We redefine fsext's `delete` because it uses asyncjs rmtree, which causes
  // stack overflows on very large directories.
  delete: function (cbfsdel) {
    ChildProcess.spawn('rm', ['-rf', this.path])
      .on('error', function (err) {
        // e.g. `rm` could not be spawned at all
        cbfsdel(err);
      })
      .on('exit', function (code) {
        if (code === 0) {
          cbfsdel(null);
        } else {
          cbfsdel(new Error('rm exited with code ' + code));
        }
      });
  },
});
