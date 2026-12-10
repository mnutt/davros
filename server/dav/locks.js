const fs = require('node:fs');
const path = require('node:path');
const Backend = require('jsDAV/lib/DAV/plugins/locks/fs');

// Run before accepting requests. A completed migration is never imported again.
module.exports = function privateLocks(root, legacyDir, mount) {
  const dir = path.join(root + '.dav-locks', mount);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const backend = Backend.new(dir);
  const completed = path.join(dir, 'migrated');
  if (fs.existsSync(completed)) return backend;

  for (const entry of fs.readdirSync(legacyDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/^jsdav_[a-f0-9]{40}\.locks$/.test(entry.name)) continue;
    const source = path.join(legacyDir, entry.name);
    const dest = path.join(dir, entry.name);
    const bytes = fs.readFileSync(source);
    let records;
    try {
      records = JSON.parse(bytes);
    } catch {
      continue; // A user file can have the same naming pattern.
    }
    if (!Array.isArray(records) || !records.every(lock => lock && typeof lock.token === 'string' &&
      Number.isFinite(lock.created) && Number.isFinite(lock.timeout))) continue;
    // The old uploads backend used the system temp directory, potentially shared by other apps.
    if (mount === 'uploads' && !records.some(lock => typeof lock.uri === 'string' &&
      (lock.uri === 'uploads' || lock.uri.startsWith('uploads/')))) continue;

    if (fs.existsSync(dest)) {
      if (!bytes.equals(fs.readFileSync(dest))) throw new Error('Conflicting DAV lock migration: ' + entry.name);
    } else {
      const temp = dest + '.migrating';
      fs.writeFileSync(temp, bytes, { mode: 0o600 });
      fs.renameSync(temp, dest);
    }
    fs.unlinkSync(source);
  }
  fs.writeFileSync(completed, '');
  return backend;
};

// At the grain entry point the previous process is gone. Ordinary backend
// initialization can overlap live writers and must never clear their guard.
module.exports.clearAbandonedGuards = function(root) {
  for (const mount of ['files', 'uploads']) {
    const guard = path.join(root + '.dav-locks', mount, '.jsdav-lock-update');
    try {
      fs.rmdirSync(guard);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
};
