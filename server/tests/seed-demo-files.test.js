const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const request = require('supertest');
const permissions = require('../sandstorm_permissions');
const seedDemoFiles = require('../api/seed-demo-files');
const apiWs = require('../api-ws');

describe('demo file seeding', () => {
  let directory, root, samples, app;
  const seed = (permission = 'edit') =>
    request(app).post('/api/seed-demo-files').set('x-sandstorm-permissions', permission);
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'davros-seed-test-'));
    root = path.join(directory, 'data');
    samples = path.join(directory, 'samples');
    await fs.mkdir(root);
    await fs.mkdir(samples);
    await fs.writeFile(path.join(samples, 'welcome.md'), 'Welcome');
    await fs.writeFile(path.join(samples, 'photo.jpg'), 'photo');
    vi.spyOn(apiWs, 'notify').mockImplementation(() => {});
    app = express();
    app.use(permissions);
    app.post('/api/seed-demo-files', seedDemoFiles(root, samples));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('starts empty and copies into the root only on request', async () => {
    expect(await fs.readdir(root)).toEqual([]);
    await seed().expect(204);
    expect((await fs.readdir(root)).sort()).toEqual(['photo.jpg', 'welcome.md']);
    expect(await fs.readFile(path.join(root, 'welcome.md'), 'utf8')).toBe('Welcome');
    expect(apiWs.notify).toHaveBeenCalledWith('/');
  });

  it.each(['view', 'sync', 'unknown'])('rejects %s permissions', async (permission) => {
    await seed(permission).expect(403);
    expect(await fs.readdir(root)).toEqual([]);
  });

  it('rejects nonempty roots without changing files or symlink targets', async () => {
    const outside = path.join(directory, 'outside');
    await fs.writeFile(outside, 'private');
    await fs.symlink(outside, path.join(root, 'photo.jpg'));
    await fs.writeFile(path.join(root, 'welcome.md'), 'My notes');
    await seed().expect(409);
    expect(await fs.readFile(outside, 'utf8')).toBe('private');
    expect(await fs.readFile(path.join(root, 'welcome.md'), 'utf8')).toBe('My notes');
    expect(apiWs.notify).not.toHaveBeenCalled();
  });

  it('rejects concurrent and repeated seeding', async () => {
    const responses = await Promise.all([seed(), seed()]);
    expect(responses.map((response) => response.status).sort()).toEqual([204, 409]);
    await seed().expect(409);
  });

  it('preserves a file uploaded after the empty-directory check', async () => {
    const copyFile = fs.copyFile.bind(fs);
    vi.spyOn(fs, 'copyFile').mockImplementationOnce(async (source, destination, flags) => {
      await fs.writeFile(destination, 'Uploaded concurrently');
      return copyFile(source, destination, flags);
    });
    await seed().expect(204);
    const contents = await Promise.all(
      (await fs.readdir(root)).map((name) => fs.readFile(path.join(root, name), 'utf8')),
    );
    expect(contents).toContain('Uploaded concurrently');
  });

  it('reports failures and allows retry', async () => {
    const copy = vi.spyOn(fs, 'copyFile').mockRejectedValueOnce(new Error('disk full'));
    await seed().expect(500);
    copy.mockRestore();
    await seed().expect(204);
    expect((await fs.readdir(root)).sort()).toEqual(['photo.jpg', 'welcome.md']);
  });
});
