const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const express = require('express');
const request = require('supertest');
const Backend = require('jsDAV/lib/DAV/plugins/locks/fs');
const dav = require('../dav');

it('migrates an active legacy lock before serving the mount', async () => {
  const grain = fs.mkdtempSync(path.join(os.tmpdir(), 'davros-locks-'));
  const root = path.join(grain, 'data');
  fs.mkdirSync(root);
  const legacy = Backend.new(root).getFilenameForUri('file.txt');
  const record = { uri: 'file.txt', token: 'existing-token', owner: 'client', scope: 2,
    depth: 0, timeout: 1800, created: Date.now() };
  fs.writeFileSync(legacy, JSON.stringify([record]));
  fs.writeFileSync(path.join(root, 'file.txt'), 'original');
  try {
    const app = express().use(dav.server(root));
    const dir = path.join(root + '.dav-locks', 'files');
    await request(app).put('/dav/file.txt').type('text/plain').send('replacement').expect(423);
    expect(fs.existsSync(legacy)).toBe(false);
    // A guard exists only during a backend transaction; leave one present during the visibility check.
    fs.mkdirSync(path.join(dir, '.jsdav-lock-update'));
    for (const name of [path.basename(legacy), '.jsdav-lock-update']) {
      await request(app).get('/dav/' + name).expect(404);
    }
    const listing = await request(app).propfind('/dav/').expect(207);
    expect(listing.text).not.toMatch(/\.locks|jsdav-lock-update/);
    const uploadGuard = path.join(root + '.dav-locks', 'uploads', '.jsdav-lock-update');
    fs.mkdirSync(uploadGuard);
    // Initializing another backend cannot tell whether a guard is abandoned.
    dav.server(root);
    expect(fs.existsSync(path.join(dir, '.jsdav-lock-update'))).toBe(true);
    require('../dav/locks').clearAbandonedGuards(root);
    expect(fs.existsSync(uploadGuard)).toBe(false);
    await request(app).put('/dav/file.txt').set('If', '(<opaquelocktoken:existing-token>)')
      .type('text/plain').send('replacement').expect(200);
    await request(app).unlock('/dav/file.txt').set('Lock-Token', '<opaquelocktoken:existing-token>').expect(204);
  } finally {
    fs.rmSync(grain, { recursive: true });
  }
});
