import Component from '@glimmer/component';
import { action } from '@ember/object';
import { registerDestructor } from '@ember/destroyable';
import { tracked } from '@glimmer/tracking';

export default class InspectionPreviewComponent extends Component {
  @tracked previewRequested = false;
  @tracked previewLoading = false;
  @tracked previewData = null;
  @tracked errorMessage = null;
  @tracked cacheMiss = false;
  previewAbort = null;
  previewModel = null;
  previewRevision = null;
  revisionUpdateId = 0;

  constructor() {
    super(...arguments);
    registerDestructor(this, () => {
      this.revisionUpdateId += 1;
      this.previewAbort?.abort();
    });
  }

  get canInspectType() {
    return ['spk', 'archive'].includes(this.args.model.type);
  }

  get canInspect() {
    return Boolean(this.canInspectType) && !this.previewLoading;
  }

  resetPreviewRequest() {
    this.previewAbort?.abort();
    this.previewAbort = null;
    this.previewData = null;
    this.errorMessage = null;
    this.cacheMiss = false;
    this.previewLoading = false;
    this.previewRequested = false;
  }

  revisionFor(model, path, mtime) {
    const timestamp = typeof mtime?.getTime === 'function' ? mtime.getTime() : String(mtime || '');
    return `${path || model?.path || ''}:${timestamp}`;
  }

  async startPreview(model, { cachedOnly = false } = {}) {
    if (!['spk', 'archive'].includes(model.type)) return;
    this.resetPreviewRequest();
    this.previewModel = model;
    this.previewRequested = true;
    this.previewLoading = true;
    const controller = new AbortController();
    this.previewAbort = controller;
    const url = `/api/preview-${model.type}?path=${encodeURIComponent(model.rawPath)}&revision=${encodeURIComponent(this.revisionFor(model, model.path, model.mtime))}${cachedOnly ? '&cached=1' : ''}`;
    try {
      const response = await fetch(url, {
        credentials: 'same-origin',
        cache: 'no-cache',
        signal: controller.signal,
      });
      if (cachedOnly && response.status === 204) {
        if (!controller.signal.aborted) this.cacheMiss = true;
        return;
      }
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || `Could not load preview (${response.status})`);
      }
      const data = await response.json();
      if (!controller.signal.aborted) this.previewData = data;
    } catch (error) {
      if (!controller.signal.aborted)
        this.errorMessage = error.message || 'Could not load package preview.';
    } finally {
      if (!controller.signal.aborted) this.previewLoading = false;
    }
  }

  @action
  inspectFile() {
    if (this.canInspect) return this.startPreview(this.args.model);
  }

  @action
  synchronizeModelRevision(_element, model, path, mtime) {
    const updateId = ++this.revisionUpdateId;
    queueMicrotask(() => {
      if (updateId === this.revisionUpdateId) {
        this.applyModelRevision(model, path, mtime);
      }
    });
  }

  applyModelRevision(model, path, mtime) {
    const revision = this.revisionFor(model, path, mtime);

    if (this.previewRevision === null) {
      this.previewModel = model;
      this.previewRevision = revision;
      this.startPreview(model, { cachedOnly: model.type === 'spk' });
      return;
    }

    if (this.previewModel === model && this.previewRevision === revision) {
      return;
    }

    this.resetPreviewRequest();
    this.previewModel = model;
    this.previewRevision = revision;

    this.startPreview(model, { cachedOnly: model.type === 'spk' });
  }
}
