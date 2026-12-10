const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const request = require('supertest');
const support = require('./support');
const ownCloud = require('../dav/backend/owncloud-chunks');

let server, root;
beforeEach(() => {
  server = support.makeApp();
  root = process.env.STORAGE_PATH;
});
afterEach(async () => {
  await support.closeServer(server);
  await fs.rm(root, { recursive: true });
});
const checksum = body => 'SHA1:' + createHash('sha1').update(body).digest('hex');

it('counts distinct legacy chunks and retries size, checksum and publication failures', async () => {
  const chunk = (index, body, size, hash = checksum('abcd')) => request(server)
    .put('/dav/result-chunking-17-2-' + index).set('oc-chunk-size', String(size))
    .set('oc-checksum', hash).type('application/octet-stream').send(Buffer.from(body));
  await chunk(2, 'ab', 2).expect(400);
  await chunk(1, 'cd', 2).expect(409);
  await chunk(0, 'ab', 3).expect(400);
  await chunk(0, 'ab', 2).expect(201);
  await chunk(0, 'ab', 2).expect(201);
  await expect(fs.stat(path.join(root, 'result'))).rejects.toMatchObject({ code: 'ENOENT' });
  await chunk(1, 'cd', 2, 'SHA1:wrong').expect(400);
  await fs.mkdir(path.join(root, 'result'));
  await chunk(1, 'cd', 2).expect(403);
  await fs.rmdir(path.join(root, 'result'));
  await chunk(1, 'cd', 2).expect(201);
  expect(await fs.readFile(path.join(root, 'result'), 'utf8')).toBe('abcd');
  expect((await fs.readdir(root)).filter(n => n.startsWith('.jsdav-upload-'))).toEqual([]);
});

it('propagates interrupted bodies and expires only the private legacy session', async () => {
  const handler = {
    server: {},
    httpRequest: { headers: { 'oc-chunk-size': '4', 'oc-chunk-offset': '0' } },
    getRequestBody(enc, stream, force, cb) {
      stream.write('part', () => cb(new Error('interrupted')));
    },
  };
  const timer = vi.spyOn(globalThis, 'setTimeout');
  try {
    await expect(ownCloud.write({ path: root }, handler, 'binary', 'file-chunking-42-2-0'))
      .rejects.toThrow('interrupted');
    const expire = timer.mock.calls.find(([, ms]) => ms === 600000)[0];
    await fs.writeFile(path.join(root, '42'), 'unrelated');
    const [session] = handler.server.ownCloudSessions.values();
    expect(path.dirname(session.dir)).not.toBe(root);
    await expire();
    await expect(fs.stat(session.dir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readdir(root)).toEqual(['42']);
  } finally {
    timer.mockRestore();
  }
});

it('defers size-based upload ETags and notifications until publication', async () => {
  const notify = vi.spyOn(require('../api-ws'), 'notify');
  try {
    const put = data => request(server).put('/dav/size').set('x-file-size', '4')
      .type('application/octet-stream').send(Buffer.from(data));
    const first = await put('ab').expect(201);
    expect(first.headers.etag).toBeUndefined();
    expect(notify).not.toHaveBeenCalled();
    const last = await put('cd').expect(201);
    expect(last.headers.etag).toBeTruthy();
    expect(notify).toHaveBeenCalled();
    expect(await fs.readFile(path.join(root, 'size'), 'utf8')).toBe('abcd');
  } finally {
    notify.mockRestore();
  }
});

it('removes abandoned session directories only inside the private grain temp directory', async () => {
  const scratch = path.join(root, 'tmp');
  await fs.mkdir(scratch);
  const abandoned = await fs.mkdtemp(path.join(scratch, 'davros-owncloud-'));
  await fs.writeFile(path.join(abandoned, '0'), 'chunk');
  await fs.mkdir(path.join(scratch, 'uploads'));
  await fs.writeFile(path.join(scratch, 'davros-owncloud-123456'), 'file');
  await fs.symlink(root, path.join(scratch, 'davros-owncloud-abcdef'));
  ownCloud.removeAbandonedSessions(scratch);
  expect((await fs.readdir(scratch)).sort()).toEqual(['davros-owncloud-123456', 'davros-owncloud-abcdef', 'uploads']);
});
