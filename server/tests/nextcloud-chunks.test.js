const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const request = require('supertest');
const support = require('./support');
const UploadDirectory = require('../dav/backend/uploads/directory');
const { promisify } = require('node:util');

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

it('retains acknowledged Nextcloud bytes across retries and writes at explicit offsets', async () => {
  const session = randomUUID();
  const url = '/uploads/' + session;
  try {
    await request(server).mkcol(url).expect(201);
    const put = (name, body, offset) => request(server).put(url + '/' + name)
      .set('oc-chunk-offset', String(offset)).type('application/octet-stream').send(Buffer.from(body));
    await put('02', 'cd', 2).expect(201);
    await put('01', 'ab', 0).expect(201);
    await put('01', 'ab', 0).expect(200);
    await put('01', 'bad', 0).expect(400);
    await request(server).move(url + '/.file').set('Destination', '/dav/final')
      .set('oc-checksum', checksum('abcd')).expect(201);
    expect(await fs.readFile(path.join(root, 'final'), 'utf8')).toBe('abcd');
  } finally {
    await fs.rm(path.join(os.tmpdir(), 'uploads', session), { recursive: true, force: true });
  }
});

it('discards an interrupted Nextcloud chunk without acknowledging it', async () => {
  const directory = UploadDirectory.new(root, root);
  const handler = {
    server: { tree: { getRealPath: () => root } },
    httpRequest: { headers: { 'oc-chunk-offset': '0' } },
    getRequestBody(enc, stream, force, cb) {
      stream.write('part', () => cb(new Error('interrupted')));
    },
  };
  await expect(promisify(directory.createFileStream).call(directory, handler, '01', 'binary'))
    .rejects.toThrow('interrupted');
  expect(await fs.readdir(root)).toEqual([]);
});

it('recovers an offsetless retry at both publication boundaries', async () => {
  const url = '/uploads/' + randomUUID();
  const dir = path.join(os.tmpdir(), url.slice(1));
  const realRename = fs.rename;
  try {
    await request(server).mkcol(url).expect(201);
    const put = (name, bytes) => request(server).put(url + '/' + name)
      .type('application/octet-stream').send(Buffer.from(bytes));
    await put('01', 'ab').expect(201);
    for (const dest of ['.file', '02']) {
      const stub = vi.spyOn(fs, 'rename').mockImplementation((from, to) => {
        if (to === path.join(dir, dest)) throw new Error('Interrupted publication');
        return realRename(from, to);
      });
      try {
        await put('02', 'cd').expect(500);
      } finally {
        stub.mockRestore();
      }
      await expect(fs.stat(path.join(dir, '02'))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    await put('02', 'cd').expect(201);
    expect(await fs.readFile(path.join(dir, '.file'), 'utf8')).toBe('abcd');

    await fs.writeFile(path.join(dir, '01'), ''); // marker from a pre-upgrade session
    await put('01', 'ab').expect(409);
    await put('01', 'ab').set('oc-chunk-offset', '0').expect(200);
    expect(await fs.readFile(path.join(dir, '.file'), 'utf8')).toBe('abcd');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it('holds the upload directory until a disconnected write completes', async () => {
  const url = '/uploads/' + randomUUID();
  const dir = path.join(os.tmpdir(), url.slice(1));
  await request(server).mkcol(url).expect(201);
  const http = require('node:http');
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const realCopy = fs.copyFile;
  const stub = vi.spyOn(fs, 'copyFile').mockImplementation(async (...args) => {
    entered.resolve();
    await resume.promise;
    return realCopy(...args);
  });
  try {
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port,
      path: url + '/01', method: 'PUT', headers: { 'content-type': 'application/octet-stream' } });
    req.on('error', () => {});
    req.end('ab');
    await entered.promise;
    req.destroy();
    await request(server).put(url + '/02').type('text/plain').send('cd').expect(409);
    resume.resolve();
    await vi.waitFor(async () => expect(await fs.readFile(path.join(dir, '01'), 'utf8')).toContain('offset'));
    await request(server).put(url + '/02').type('text/plain').send('cd').expect(201);
    expect(await fs.readFile(path.join(dir, '.file'), 'utf8')).toBe('abcd');
  } finally {
    resume.resolve();
    stub.mockRestore();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
