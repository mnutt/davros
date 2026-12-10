'use strict';

const Tree = require('jsDAV/lib/DAV/backends/fsext/tree');

module.exports = Tree.extend({
  fileType: require('./file'),
  directoryType: require('./directory'),

  listEntry(name) {
    return name !== '.gitkeep' && Tree.listEntry(name);
  },
});
