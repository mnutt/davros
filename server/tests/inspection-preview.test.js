const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const request = require('supertest');
const inspectionPreview = require('../inspection-preview');
describe('inspection previews', () => {
  let root;
  let directory;
  let app;
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'davros-spk-test-'));
    root = path.join(directory, 'data');
    await fs.mkdir(root);
    await fs.copyFile(path.join(__dirname, 'fixtures/preview.spk'), path.join(root, 'test.spk'));
    app = express();
    app.get(
      '/preview',
      inspectionPreview(root, {
        kind: 'spk',
        cacheDir: path.join(directory, 'cache'),
        binary: path.resolve(__dirname, '../../output/native-preview/davros-inspect-spk'),
      }),
    );
    app.get(
      '/archive',
      inspectionPreview(root, { kind: 'archive', cacheDir: path.join(directory, 'cache') }),
    );
  });
  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('extracts verified metadata through a temporary hard link', async () => {
    const response = await request(app)
      .get('/preview')
      .query({ path: '/dav/test.spk' })
      .expect(200);
    expect(response.body).toMatchObject({
      title: 'Test App',
      version: '1.2.3',
      versionNumber: 42,
      signatureVerified: true,
      website: null,
      codeUrl: 'https://example.com/source',
    });
    expect(response.body.icon).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(response.headers['cache-control']).toBe('private, no-cache');
    expect(await fs.readdir(root)).toEqual(['test.spk']);
  });

  it('rejects corrupt files and safely serializes errors', async () => {
    await fs.writeFile(path.join(root, 'bad.spk'), '<script>alert(1)</script>');
    const response = await request(app).get('/preview').query({ path: '/dav/bad.spk' }).expect(422);
    expect(response.body.error).toBe('Could not preview this SPK.');
    expect(response.text).not.toContain('<script>');
  });

  it('lists ZIP paths without extracting or interpreting names', async () => {
    await fs.copyFile(path.join(__dirname, 'fixtures/preview.zip'), path.join(root, 'test.zip'));
    const response = await request(app)
      .get('/archive')
      .query({ path: '/dav/test.zip' })
      .expect(200);
    expect(response.body.kind).toBe('archive');
    expect(response.body.entries).toEqual([
      expect.objectContaining({ name: 'folder/', isDirectory: true }),
      expect.objectContaining({ name: 'folder/note.txt', size: 5 }),
      expect.objectContaining({ name: '../<script>.txt' }),
    ]);
    expect((await fs.readdir(root)).sort()).toEqual(['test.spk', 'test.zip']);
  });

  it.each(['tar', 'tar.gz'])('lists %s archives using the archive inspector', async (extension) => {
    const name = `preview.${extension}`;
    await fs.copyFile(path.join(__dirname, 'fixtures', name), path.join(root, name));
    const response = await request(app)
      .get('/archive')
      .query({ path: `/dav/${name}` })
      .expect(200);
    expect(response.body).toMatchObject({ kind: 'archive', format: extension });
    expect(response.body.entries).toEqual([
      expect.objectContaining({ name: 'folder/note.txt', size: 5, isDirectory: false }),
    ]);
  });

  it('rejects traversal, malformed paths, directories, and escaping symlinks', async () => {
    for (const name of [
      '/dav/../test.spk',
      '/dav/%2e%2e/test.spk',
      '/dav/%zz',
      '/dav/a%00.spk',
      '/other/test.spk',
    ]) {
      await request(app).get('/preview').query({ path: name }).expect(400);
    }
    await fs.mkdir(path.join(root, 'directory.spk'));
    await request(app).get('/preview').query({ path: '/dav/directory.spk' }).expect(400);
    await fs.symlink('/etc/passwd', path.join(root, 'escape.spk'));
    await request(app).get('/preview').query({ path: '/dav/escape.spk' }).expect(403);
    await request(app).get('/preview').query({ path: '/dav/test.txt' }).expect(415);
  });
});
