const { AsyncLocalStorage } = require('node:async_hooks');
const { Conflict } = require('jsDAV/lib/shared/exceptions');

// jsDAV's tree.move callback has no request argument.
exports.moveRequest = new AsyncLocalStorage();

const active = new Set();
exports.withDirectory = async function(directory, operation) {
  if (active.has(directory)) throw new Conflict('Upload is busy');
  active.add(directory);
  try {
    return await operation();
  } finally {
    active.delete(directory);
  }
};
