const fs = require('node:fs/promises');
const request = require('supertest');
const support = require('./support');

it('reports the current inode as oc:id across an atomic overwrite', async () => {
  const server = support.makeApp();
  const root = process.env.STORAGE_PATH;
  try {
    async function readId() {
      const res = await request(server).propfind('/dav/identity').set('Depth', '0')
        .type('application/xml').send('<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><oc:id/></d:prop></d:propfind>').expect(207);
      const prop = support.xmlResponse(res).descendantWithPath('d:response.d:propstat.d:prop');
      const id = prop.children.find(child => child.name?.endsWith(':id')).val;
      expect(id).toBe(String((await fs.stat(root + '/identity')).ino));
      return id;
    }
    await request(server).put('/dav/identity').type('text/plain').send('first').expect(201);
    const before = await readId();
    await request(server).put('/dav/identity').type('text/plain').send('second').expect(200);
    expect(await readId()).not.toBe(before);
  } finally {
    await support.closeServer(server);
    await fs.rm(root, { recursive: true });
  }
});
