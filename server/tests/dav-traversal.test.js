const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const request = require('supertest');
const support = require('./support');

it('filters private entries and preserves nested DAV nodes on both mounts', async () => {
  const server = support.makeApp();
  const root = process.env.STORAGE_PATH;
  const upload = await fs.mkdtemp(path.join(os.tmpdir(), 'uploads', 'tree-'));
  try {
    for (const [dir, url] of [[root, '/dav'], [upload, '/uploads/' + path.basename(upload)]]) {
      const nested = path.join(dir, 'nested');
      await fs.mkdir(nested);
      for (const name of ['visible', '.gitkeep', '.jsdav-upload-private']) {
        await fs.writeFile(path.join(nested, name), name);
      }
      await fs.symlink('visible', path.join(nested, 'alias'));
      const response = await request(server).propfind(url + '/nested').set('Depth', '1').expect(207);
      const names = support.directoryListing(response).map(entry => entry.href);
      expect(names.some(name => name.endsWith('/visible'))).toBe(true);
      expect(names.join(' ')).not.toMatch(/alias|gitkeep|jsdav-upload/);
      for (const name of ['alias', '.jsdav-upload-private']) {
        await request(server).get(url + '/nested/' + name).expect(403);
      }
    }
  } finally {
    await support.closeServer(server);
    await fs.rm(upload, { recursive: true });
    await fs.rm(root, { recursive: true });
  }
});
