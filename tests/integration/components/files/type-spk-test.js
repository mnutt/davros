import { click, render, settled, waitFor } from '@ember/test-helpers';
import { precompileTemplate } from '@ember/template-compilation';
import { module, test } from 'qunit';
import { setupRenderingTest } from 'ember-qunit';
import File from 'davros/models/file';

const template = precompileTemplate('<Files::TypeSpk @model={{this.model}} />', {
  moduleName: 'tests/integration/components/files/type-spk-test.hbs',
});

module('Integration | Component | files/type-spk', function (hooks) {
  setupRenderingTest(hooks);
  let originalFetch;
  let calls;
  hooks.beforeEach(function () {
    calls = 0;
    originalFetch = window.fetch;
    window.fetch = async () => {
      calls++;
      return new Response(
        JSON.stringify({
          title: 'Example',
          version: '1.0',
          description: '<script>alert(1)</script>',
          screenshots: [],
          appId: 'test',
        }),
        { status: 200 },
      );
    };
  });
  hooks.afterEach(function () {
    window.fetch = originalFetch;
  });

  test('loads cached metadata automatically and checks the cache for changed files', async function (assert) {
    this.set('model', new File({ path: '/test.SPK', mtime: new Date(1) }));
    assert.strictEqual(this.model.type, 'spk');
    await render(template);
    await waitFor('h2');
    assert.strictEqual(calls, 1);
    assert.dom('h2').hasText('Example');
    assert.dom('article script').doesNotExist();
    assert.dom('article').includesText('<script>alert(1)</script>');
    this.model.mtime = new Date(2);
    await settled();
    assert.strictEqual(calls, 2);
    this.set('model', new File({ path: '/other.spk', mtime: new Date(1) }));
    await settled();
    assert.strictEqual(calls, 3, 'switching packages loads the new file automatically');
    assert.dom('article').exists();
    assert.dom('button').doesNotExist();
  });

  test('an uncached SPK waits for a click before inspecting', async function (assert) {
    this.set('model', new File({ path: '/test.spk', mtime: new Date(1) }));
    const successfulFetch = window.fetch;
    const requests = [];
    window.fetch = async (url, options) => {
      requests.push(url);
      return url.includes('&cached=1')
        ? new Response(null, { status: 204 })
        : successfulFetch(url, options);
    };
    await render(template);
    await waitFor('button');
    assert.dom('button').hasText('Preview App Manifest');
    assert.strictEqual(requests.length, 1);
    assert.true(requests[0].includes('&cached=1'), 'initial request only checks the cache');
    await click('button');
    await waitFor('h2');
    assert.strictEqual(requests.length, 2);
    assert.false(requests[1].includes('&cached=1'), 'click requests inspection');
    assert.dom('h2').hasText('Example');
  });

  test('failed automatic previews can be retried', async function (assert) {
    this.set('model', new File({ path: '/test.spk', mtime: new Date(1) }));
    const successfulFetch = window.fetch;
    window.fetch = async () => new Response('{"error":"Preview is busy"}', { status: 503 });
    await render(template);
    assert.dom('[role="alert"]').hasText('Preview is busy');
    assert.dom('button').hasText('Retry Preview');
    window.fetch = successfulFetch;
    await click('button');
    assert.dom('h2').hasText('Example');
    assert.dom('[role="alert"]').doesNotExist();
  });

  test('archive and SPK templates can coexist and archive names are escaped', async function (assert) {
    this.set('model', new File({ path: '/test.tar.gz', mtime: new Date(1) }));
    assert.strictEqual(this.model.type, 'archive');
    assert.strictEqual(new File({ path: '/test.tar' }).type, 'archive');
    assert.strictEqual(new File({ path: '/test.zip' }).type, 'archive');
    window.fetch = async () => {
      calls++;
      return new Response(
        JSON.stringify({
          kind: 'archive',
          entries: [{ name: '<script>.txt', size: 5, isDirectory: false }],
        }),
        { status: 200 },
      );
    };
    await render(
      precompileTemplate('<Files::TypeArchive @model={{this.model}} />', {
        moduleName: 'tests/integration/components/files/type-archive-test.hbs',
      }),
    );
    assert.strictEqual(calls, 1, 'archive loads automatically');
    assert.dom('h2').hasText('Archive contents');
    assert.dom('tbody script').doesNotExist();
    assert.dom('tbody').includesText('<script>.txt');
    this.set('model', new File({ path: '/other.zip', mtime: new Date(1) }));
    await settled();
    assert.strictEqual(calls, 2, 'switching archives loads the new file automatically');
  });
});
