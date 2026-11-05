import Controller from '@ember/controller';
import { service } from '@ember/service';
import { task } from 'ember-concurrency';
import { action } from '@ember/object';
import File from '../models/file';
import { encodePath } from '../lib/path-encoding';

export default class FileController extends Controller {
  @service router;

  uploadFile = task({ maxConcurrency: 5, enqueue: true }, async (file) => {
    if (!file.name && file.size === 0) {
      return;
    } // directory placeholder from drag/drop

    let location = document.location.pathname;
    const nativeFile = file.file || {};
    let path = nativeFile.webkitRelativePath || file.fullPath || file.name;
    path = encodePath(path);

    if (location.indexOf('/files') === 0) {
      // if user is in a directory, upload the files there
      location = location.replace(/^\/files\//, '');
      // dirname of current path, so if path is /foo/README, use /foo/
      location = location.replace(/\/[^/]*$/, '');
      location = encodePath(location);
    } else {
      // otherwise, upload files in the root directory
      // (this shouldn't happen anymore)
      location = '';
    }

    if (path[0] !== '/') {
      path = '/' + path;
    }

    var fullPath = [location, path].join('');

    await File.ensureCollectionExists(fullPath);
    await file.upload('/api/upload', {
      data: {
        destination: fullPath,
      },
    });
    await this.model.reload();
  });

  @action
  async newDirectory(dirname) {
    const { model } = this;

    const fullPath = [model.rawPath.replace(/\/$/, ''), encodeURIComponent(dirname)].join('/');

    const response = await fetch(fullPath, { method: 'MKCOL' });
    if (!response.ok) throw new Error(`Could not create directory (${response.status}).`);
    await model.reload();
  }

  @action
  upload(file) {
    this.uploadFile.perform(file);
  }
}
