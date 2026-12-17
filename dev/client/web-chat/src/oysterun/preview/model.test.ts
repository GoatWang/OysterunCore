import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPreviewFile,
  countPreviewMatches,
  formatPreviewBytes,
  getPreviewDownloadBlock,
  getPreviewKindLabel,
  normalizePreviewMode,
  normalizePreviewRouteMode,
  OYSTERUN_PREVIEW_DOWNLOAD_MAX_BYTES,
} from './model';

test('normalizes rendered modes without inventing a rendered plain-text tab', () => {
  assert.equal(
    normalizePreviewMode('rendered', { previewKind: 'markdown', textAvailable: true }),
    'rendered'
  );
  assert.equal(
    normalizePreviewMode('rendered', { previewKind: 'text', textAvailable: true }),
    'raw'
  );
  assert.equal(
    normalizePreviewMode('edit', { previewKind: 'unsupported', textAvailable: false }),
    'rendered'
  );
});

test('keeps Edit as an in-surface action and retains the legacy Binary label', () => {
  assert.equal(normalizePreviewRouteMode('raw'), 'raw');
  assert.equal(normalizePreviewRouteMode('edit'), 'rendered');
  assert.equal(normalizePreviewRouteMode('unexpected'), 'rendered');
  assert.equal(normalizePreviewRouteMode(null), 'rendered');
  assert.equal(getPreviewKindLabel('unsupported'), 'Binary');
});

test('maps the legacy Host response and resolves qualified asset routes', () => {
  const file = buildPreviewFile(
    '/fixture/notes.md',
    {
      preview_kind: 'markdown',
      content: '# Notes',
      size_bytes: 7,
      asset_root_path: '/fixture',
      asset_relative_path: 'notes.md',
      link_annotations: [{ kind: 'directory', target: '/fixture/nested' }],
    },
    { resolveAssetUrl: (root, relative) => `/asset?root=${root}&relative=${relative}` }
  );
  assert.equal(file.name, 'notes.md');
  assert.equal(file.assetUrl, '/asset?root=/fixture&relative=notes.md');
  assert.equal(file.linkAnnotations.length, 1);
});

test('retains search wrapping inputs and no-match result semantics', () => {
  assert.equal(countPreviewMatches('Alpha alpha', 'alpha', false), 2);
  assert.equal(countPreviewMatches('Alpha alpha', 'Alpha', true), 1);
  assert.equal(countPreviewMatches('Alpha alpha', 'missing', false), 0);
  assert.equal(countPreviewMatches('aaaa', 'aa', false), 2);
});

test('retains byte labels and the 50 MiB download boundary', () => {
  assert.equal(formatPreviewBytes(0), '0 B');
  assert.equal(formatPreviewBytes(105), '105 B');
  assert.equal(formatPreviewBytes(1024), '1.0 KB');
  assert.equal(
    getPreviewDownloadBlock({
      loading: false,
      path: '/fixture/large.bin',
      sizeBytes: OYSTERUN_PREVIEW_DOWNLOAD_MAX_BYTES + 1,
    }),
    'file_download_size_limit'
  );
  assert.equal(
    getPreviewDownloadBlock({
      loading: false,
      path: '/fixture/exact.bin',
      sizeBytes: OYSTERUN_PREVIEW_DOWNLOAD_MAX_BYTES,
    }),
    undefined
  );
});
