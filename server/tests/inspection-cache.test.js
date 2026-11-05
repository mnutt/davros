const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const request = require('supertest');
const inspectionPreview = require('../inspection-preview');

describe('persistent inspection caching', () => {
  let directory, root, binary, counter, app, cacheDir;
  const makeApp = () => {
    const instance = express();
    instance.get('/preview', inspectionPreview(root, { kind: 'spk', binary, cacheDir }));
    return instance;
  };
  const preview = (instance = app) =>
    request(instance).get('/preview').query({ path: '/dav/test.spk' });
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'davros-cache-test-'));
    cacheDir = path.join(directory, 'cache');
    root = path.join(directory, 'data');
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, 'test.spk'), 'first');
    counter = path.join(directory, 'runs');
    binary = path.join(directory, 'inspect');
    await fs.writeFile(
      binary,
      `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(counter)}, 'run\\n');
console.log(JSON.stringify({kind:'app-package', title:fs.readFileSync(process.argv[2], 'utf8')}));
`,
      { mode: 0o755 },
    );
    app = makeApp();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.chmod(directory, 0o700);
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('probes without running, persists results and revalidates without inspecting again', async () => {
    await preview().query({ cached: '1' }).expect(204);
    await expect(fs.stat(counter)).rejects.toMatchObject({ code: 'ENOENT' });
    const first = await preview().expect(200);
    expect(first.body.title).toBe('first');
    const stat = await fs.stat(path.join(root, 'test.spk'), { bigint: true });
    const second = await preview(makeApp())
      .query({ cached: '1', revision: 'untrusted-client-value' })
      .expect(200);
    expect(second.headers.etag).toBe(first.headers.etag);
    await preview().set('If-None-Match', first.headers.etag).expect(304);
    expect(await fs.readFile(counter, 'utf8')).toBe('run\n');
    expect((await fs.stat(path.join(root, 'test.spk'), { bigint: true })).ctimeNs).toBe(
      stat.ctimeNs,
    );
  });

  it('returns 304 without reading the cached payload, but reads for a changed ETag', async () => {
    const first = await preview().expect(200);
    const open = fs.open.bind(fs);
    const reads = vi.fn();
    vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
      const handle = await open(...args);
      if (String(args[0]).endsWith('.json')) {
        const readFile = handle.readFile.bind(handle);
        handle.readFile = (...readArgs) => {
          reads();
          return readFile(...readArgs);
        };
      }
      return handle;
    });
    await preview().set('If-None-Match', `W/${first.headers.etag}`).expect(304);
    expect(reads).not.toHaveBeenCalled();
    await preview().set('If-None-Match', '"different"').expect(200);
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it.each(['EXDEV', 'EPERM', 'EROFS'])(
    'copies from the open source when linking fails with %s',
    async (code) => {
      vi.spyOn(fs, 'link').mockRejectedValue(Object.assign(new Error('no link'), { code }));
      const result = await preview().expect(200);
      expect(result.body.title).toBe('first');
      await preview().query({ cached: '1' }).expect(200);
      expect((await fs.readdir(cacheDir)).every((name) => name.endsWith('.json'))).toBe(true);
    },
  );

  it('uses TEMP_STORAGE_PATH with a non-writable storage parent', async () => {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'davros-configured-temp-'));
    try {
      vi.stubEnv('TEMP_STORAGE_PATH', temporary);
      await fs.chmod(directory, 0o500);
      // Keep the fake inspector's run counter on writable storage too.
      counter = path.join(root, 'runs');
      await fs.writeFile(
        binary,
        `#!${process.execPath}
const fs = require('node:fs');
console.log(JSON.stringify({kind:'app-package', title:fs.readFileSync(process.argv[2], 'utf8')}));
`,
      );
      const configured = express();
      configured.get('/preview', inspectionPreview(root, { kind: 'spk', binary }));
      const response = await preview(configured).expect(200);
      expect(response.body.title).toBe('first');
      expect(await fs.readdir(temporary)).toEqual(['davros-inspection-cache']);
      expect(
        (await fs.readdir(path.join(temporary, 'davros-inspection-cache'))).every((name) =>
          name.endsWith('.json'),
        ),
      ).toBe(true);
    } finally {
      await fs.chmod(directory, 0o700);
      await fs.rm(temporary, { recursive: true, force: true });
    }
  });

  it('removes abandoned inputs and partial output before inspecting', async () => {
    for (const dir of [
      path.join(cacheDir, '.inspect-abandoned'),
      path.join(directory, '.davros-inspect-old'),
    ]) {
      await fs.mkdir(dir, { recursive: true });
      await fs.link(path.join(root, 'test.spk'), path.join(dir, 'input.spk'));
    }
    await fs.writeFile(path.join(cacheDir, 'deadbeef.tmp'), 'partial');
    await preview().expect(200);
    expect((await fs.stat(path.join(root, 'test.spk'))).nlink).toBe(1);
    expect((await fs.readdir(cacheDir)).every((name) => name.endsWith('.json'))).toBe(true);
    await expect(fs.stat(path.join(directory, '.davros-inspect-old'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('shares initial cleanup without removing another handler’s active directory', async () => {
    await preview().query({ cached: '1' }).expect(204);
    const work = path.join(cacheDir, '.inspect-active');
    await fs.mkdir(work);
    await fs.writeFile(path.join(work, 'input.zip'), 'active');
    const other = express();
    other.get('/preview', inspectionPreview(root, { kind: 'archive', binary, cacheDir }));
    await fs.writeFile(path.join(root, 'test.zip'), 'zip');
    await request(other).get('/preview').query({ path: '/dav/test.zip', cached: '1' }).expect(204);
    expect(await fs.readFile(path.join(work, 'input.zip'), 'utf8')).toBe('active');
  });

  it('invalidates on file changes and binary updates, even with a reused client revision', async () => {
    const first = await preview().query({ revision: 'same' }).expect(200);
    const original = await fs.stat(path.join(root, 'test.spk'));
    await fs.writeFile(path.join(root, 'test.spk'), 'other');
    await fs.utimes(path.join(root, 'test.spk'), original.atime, original.mtime);
    await preview().query({ cached: '1', revision: 'same' }).expect(204);
    const second = await preview().query({ revision: 'same' }).expect(200);
    expect(second.body.title).toBe('other');
    expect(second.headers.etag).not.toBe(first.headers.etag);
    await fs.appendFile(binary, '\n// updated inspector\n');
    await preview().query({ cached: '1' }).expect(204);
    await preview().expect(200);
    expect(await fs.readFile(counter, 'utf8')).toBe('run\nrun\nrun\n');
  });

  it('does not cache failures or serve cached results for deleted inputs', async () => {
    await fs.writeFile(binary, `#!${process.execPath}\nprocess.exit(1);\n`);
    await preview().expect(422);
    await preview().query({ cached: '1' }).expect(204);
    await fs.rm(path.join(root, 'test.spk'));
    await preview().expect(404);
  });
});
