import assert from 'node:assert/strict';

import {
  buildExplorerBreadcrumbs,
  buildExplorerNavigationIntent,
  buildFolderSessionsUrl,
  explorerHostErrorText,
  isExplorerPathLike,
  mergeExplorerPages,
  normalizeExplorerAbsolutePath,
  resolveExplorerPathCandidate,
} from './model';

assert.equal(
  explorerHostErrorText(
    Object.assign(new Error('Route C Host request failed 409: Folder unavailable'), {
      status: 409,
      data: { error: 'Folder unavailable' },
    })
  ),
  'Folder unavailable'
);

const context = {
  sessionId: 'p273-session',
  roomId: '!p273:oysterun.local',
  origin: 'chat' as const,
  returnPath: '/app/sessions/p273-session/chat',
  focusEventId: '$p273-source',
};

assert.equal(
  normalizeExplorerAbsolutePath('/Users/demo/../fixture/./nested'),
  '/Users/fixture/nested'
);
assert.equal(resolveExplorerPathCandidate('../plain', '/Users/demo/fixture'), '/Users/demo/plain');
assert.equal(
  resolveExplorerPathCandidate('nested/files', '/Users/demo/fixture'),
  '/Users/demo/fixture/nested/files'
);
assert.equal(isExplorerPathLike('plain'), false);
assert.equal(isExplorerPathLike('nested/plain'), true);

assert.deepEqual(buildExplorerBreadcrumbs('/Users/demo/fixture/nested', '/Users/demo'), [
  { label: 'Home', path: '/Users/demo', current: false },
  { label: 'fixture', path: '/Users/demo/fixture', current: false },
  { label: 'nested', path: '/Users/demo/fixture/nested', current: true },
]);

assert.deepEqual(
  buildExplorerNavigationIntent({
    path: '/Users/demo/fixture',
    query: 'plain',
    reason: 'query',
    context,
  }),
  {
    path: '/Users/demo/fixture',
    query: 'plain',
    history: 'replace',
    context,
  }
);
assert.equal(
  buildExplorerNavigationIntent({
    path: '/Users/demo/fixture/nested',
    reason: 'folder',
    context,
  }).history,
  'push'
);

const merged = mergeExplorerPages(
  {
    path: '/fixture',
    entries: [
      { name: '001.txt', path: '/fixture/001.txt', kind: 'file' },
      { name: '002.txt', path: '/fixture/002.txt', kind: 'file' },
    ],
    offset: 0,
    limit: 100,
    has_more: true,
  },
  {
    path: '/fixture',
    entries: [
      { name: '002.txt', path: '/fixture/002.txt', kind: 'file' },
      { name: '101.txt', path: '/fixture/101.txt', kind: 'file' },
    ],
    offset: 100,
    limit: 100,
    has_more: false,
  }
);
assert.deepEqual(
  merged.entries.map((entry) => entry.name),
  ['001.txt', '002.txt', '101.txt']
);
assert.equal(merged.offset, 0);
assert.equal(merged.has_more, false);

const resumeUrl = new URL(
  buildFolderSessionsUrl('/Users/demo/My Agent', '/app/explorer?path=%2FUsers%2Fdemo'),
  'https://synthetic.invalid'
);
assert.equal(resumeUrl.pathname, '/app/folder-sessions');
assert.equal(resumeUrl.searchParams.get('folder'), '/Users/demo/My Agent');
assert.equal(resumeUrl.searchParams.get('return_path'), '/app/explorer?path=%2FUsers%2Fdemo');
assert.equal(
  new URL(buildFolderSessionsUrl('/fixture', ''), 'https://synthetic.invalid').searchParams.has(
    'return_path'
  ),
  false
);

console.log('PASS P273 Explorer extraction model and seam contract');
