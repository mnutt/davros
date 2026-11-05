import { click, fillIn, render, waitFor } from '@ember/test-helpers';
import { precompileTemplate } from '@ember/template-compilation';
import { module, test } from 'qunit';
import { setupRenderingTest } from 'ember-qunit';
import File from 'davros/models/file';

const template = precompileTemplate(
  '<Directory @model={{this.model}} @newDirectory={{this.createDirectory}} />',
  {
    moduleName: 'tests/integration/components/directory-test.hbs',
  },
);

module('Integration | Component | directory demo files', function (hooks) {
  setupRenderingTest(hooks);
  let originalFetch;
  hooks.beforeEach(function () {
    originalFetch = window.fetch;
    this.owner.lookup('service:permissions').list = ['edit'];
    this.set('model', new File({ path: '', isDirectory: true }));
  });
  hooks.afterEach(function () {
    window.fetch = originalFetch;
  });

  test('seeds only after a click and reloads the root', async function (assert) {
    let calls = 0;
    let reloads = 0;
    window.fetch = async (url, options) => {
      assert.strictEqual(url, '/api/seed-demo-files');
      assert.strictEqual(options.method, 'POST');
      calls++;
      return new Response(null, { status: 204 });
    };
    this.model.reload = async () => {
      reloads++;
    };
    await render(template);
    assert
      .dom('.empty-notice')
      .includesText('Begin by dropping some files here or seed some demo files');
    assert.strictEqual(calls, 0);
    await click('.empty-notice a');
    await waitFor('.empty-notice a');
    assert.strictEqual(calls, 1);
    assert.strictEqual(reloads, 1);
  });

  test('does not offer seeding in subdirectories or to viewers', async function (assert) {
    this.model.path = 'folder';
    await render(template);
    assert.dom('.empty-notice').doesNotIncludeText('seed some demo files');
    this.model.path = '';
    this.owner.lookup('service:permissions').list = ['view'];
    await render(template);
    assert.dom('.empty-notice a').doesNotExist();
  });

  test('shows a failed request and lets the user retry', async function (assert) {
    window.fetch = async () => new Response(null, { status: 500 });
    await render(template);
    await click('.empty-notice a');
    await waitFor('[role="alert"]');
    assert.dom('[role="alert"]').includesText('Could not seed demo files');
    assert.dom('.empty-notice a').hasText('seed some demo files');
  });

  test('a root change notification replaces the cold start prompt with files', async function (assert) {
    const route = this.owner.lookup('route:files');
    route.currentModel = this.model;
    this.model.reload = async () => {
      this.model.files = [new File({ path: 'uploaded.txt', size: 12, mtime: new Date() })];
    };
    await render(template);
    assert.dom('.empty-notice').includesText('seed some demo files');
    await route.messageHandler({ data: JSON.stringify({ file: '' }) });
    await waitFor('.file-list .filename');
    assert.dom('.empty-notice').doesNotExist();
    assert.dom('.file-list').includesText('uploaded.txt');
  });

  test('creating a directory dismisses the cold state without a WebSocket notification', async function (assert) {
    const controller = this.owner.lookup('controller:files');
    controller.model = this.model;
    this.set('createDirectory', controller.newDirectory);
    window.fetch = async (url, options) => {
      assert.strictEqual(url, '/dav/New%20folder');
      assert.strictEqual(options.method, 'MKCOL');
      return new Response(null, { status: 201 });
    };
    this.model.reload = async () => {
      this.model.files = [new File({ path: 'New folder', isDirectory: true, mtime: new Date() })];
    };
    await render(template);
    await click('[aria-label="New directory"]');
    await fillIn('input[name="directory-name"]', 'New folder');
    await click('.form-actions button[type="submit"]');
    await waitFor('.file-list .filename');
    assert.dom('.empty-notice').doesNotExist();
    assert.dom('.file-list').includesText('New folder');
    assert.dom('input[name="directory-name"]').doesNotExist();
  });

  test('a failed directory creation keeps the dialog open and can be retried', async function (assert) {
    const controller = this.owner.lookup('controller:files');
    controller.model = this.model;
    this.set('createDirectory', controller.newDirectory);
    let requests = 0;
    window.fetch = async () => new Response(null, { status: ++requests === 1 ? 403 : 201 });
    this.model.reload = async () => {};
    await render(template);
    await click('[aria-label="New directory"]');
    await fillIn('input[name="directory-name"]', 'folder');
    await click('.form-actions button[type="submit"]');
    assert.dom('[role="alert"]').includesText('Could not create directory (403)');
    assert.dom('input[name="directory-name"]').hasValue('folder');
    await click('.form-actions button[type="submit"]');
    assert.dom('input[name="directory-name"]').doesNotExist();
    assert.strictEqual(requests, 2);
  });
});
