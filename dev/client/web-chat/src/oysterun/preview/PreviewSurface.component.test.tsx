import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { OysterunPreviewSurface } from './PreviewSurface';
import { subscribeOysterunShellNotice } from '../OysterunShellNotice';
import { standalonePreviewPresentation } from '../surfaces/preview/standalonePreviewPresentation';
import type {
  OysterunPreviewFileResponse,
  OysterunPreviewNotice,
  OysterunPreviewRequestAdapter,
  OysterunPreviewRoute,
  OysterunPreviewSurfaceProps,
} from './types';

type Deferred<T> = {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: Error): void;
};

const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
};

const response = (
  path: string,
  content: string,
  options: Partial<OysterunPreviewFileResponse> = {}
): OysterunPreviewFileResponse => ({
  path,
  name: path.split('/').pop(),
  content,
  size_bytes: content.length,
  preview_kind: 'code',
  content_type: 'text/plain; charset=utf-8',
  text_available: true,
  truncated: false,
  ...options,
});

const immediateRequest = (
  files: Record<string, OysterunPreviewFileResponse>,
  overrides: Partial<OysterunPreviewRequestAdapter> = {}
): OysterunPreviewRequestAdapter => ({
  read: async (path) => files[path],
  readFullText: async (path) => files[path]?.content || '',
  save: async () => undefined,
  download: async () => ({ blob: new Blob(), contentType: 'application/octet-stream' }),
  resolveAssetUrl: (root, relative) => `${root}/${relative}`,
  ...overrides,
});

const navigationCalls: Array<{ kind: string; path: string; route: OysterunPreviewRoute }> = [];
const navigation = {
  replaceMode: (route: OysterunPreviewRoute) => {
    navigationCalls.push({ kind: 'replace', path: route.path, route });
  },
  returnToSource: (route: OysterunPreviewRoute) => {
    navigationCalls.push({ kind: 'return', path: route.path, route });
  },
  insertPath: (path: string, route: OysterunPreviewRoute) => {
    navigationCalls.push({ kind: 'insert', path, route });
  },
};

const clipboard = { writeText: async () => undefined };
const renderer = {
  renderMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
};

const props = (
  route: OysterunPreviewRoute,
  request: OysterunPreviewRequestAdapter,
  onNotice?: (notice: OysterunPreviewNotice) => void
): OysterunPreviewSurfaceProps => ({ route, request, navigation, clipboard, renderer, onNotice });

const nodeText = (value: unknown): string => {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(nodeText).join('');
  if (value && typeof value === 'object' && 'children' in value) {
    return nodeText((value as { children: unknown }).children);
  }
  return '';
};

const findButton = (tree: TestRenderer.ReactTestRenderer, label: string) =>
  tree.root
    .findAllByType('button')
    .find(
      (candidate) =>
        nodeText(candidate.props.children) === label || candidate.props['aria-label'] === label
    );

// P587: Copy Content, Download, Copy Path and Insert path sit in the ⋯ menu; open it when a label is not on the
// toolbar.
const button = (tree: TestRenderer.ReactTestRenderer, label: string) => {
  const direct = findButton(tree, label);
  if (direct) return direct;
  const more = findButton(tree, 'More actions');
  if (!more || more.props['aria-expanded']) return undefined;
  act(() => {
    more.props.onClick();
  });
  return findButton(tree, label);
};

const click = (tree: TestRenderer.ReactTestRenderer, label: string) => {
  const target = button(tree, label);
  assert.ok(target, `button ${label} exists`);
  act(() => {
    target.props.onClick();
  });
};

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

const mount = async (
  route: OysterunPreviewRoute,
  request: OysterunPreviewRequestAdapter,
  onNotice?: (notice: OysterunPreviewNotice) => void
) => {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<OysterunPreviewSurface {...props(route, request, onNotice)} />);
    await settle();
  });
  return tree;
};

const unmount = (tree: TestRenderer.ReactTestRenderer) => {
  act(() => {
    tree.unmount();
  });
};

// Window listeners are recorded so the P587 keyboard tests can dispatch ⌘G / ⇧⌘G.
const windowListeners = new Map<string, Set<(event: unknown) => void>>();
const dispatchWindow = (type: string, event: Record<string, unknown>) => {
  for (const listener of [...(windowListeners.get(type) ?? [])]) listener(event);
};
Object.assign(globalThis, {
  window: {
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type)!.add(listener);
    },
    removeEventListener: (type: string, listener: (event: unknown) => void) => {
      windowListeners.get(type)?.delete(listener);
    },
    setTimeout: () => 1,
    clearTimeout: () => undefined,
  },
});

test('normalizes plain text to Raw Text in the mounted surface', async () => {
  const route = { path: '/plain.txt', mode: 'rendered' as const };
  const request = immediateRequest({
    '/plain.txt': response('/plain.txt', 'plain', { preview_kind: 'text' }),
  });
  const tree = await mount(route, request);
  assert.equal(button(tree, 'Rendered'), undefined);
  assert.equal(button(tree, 'Raw')?.props['aria-pressed'], true);
  unmount(tree);
});

test('Escape closes File Preview search', async () => {
  const route = { path: '/notes.md', mode: 'rendered' as const };
  const request = immediateRequest({ '/notes.md': response('/notes.md', 'search target') });
  const tree = await mount(route, request);
  click(tree, 'Find');
  const input = tree.root.findByProps({ 'aria-label': 'Find in preview' });
  let prevented = false;
  act(() => {
    input.props.onKeyDown({ key: 'Escape', preventDefault() { prevented = true; } });
  });
  assert.equal(tree.root.findAllByProps({ 'aria-label': 'Find in preview' }).length, 0);
  assert.equal(prevented, true, 'W6A: Esc does no default editing');
  unmount(tree);
});

test('keeps the latest route editor when a truncated Edit read resolves late', async () => {
  const fullX = deferred<string>();
  const request = immediateRequest(
    {
      '/x.ts': response('/x.ts', 'X preview', { truncated: true }),
      '/y.ts': response('/y.ts', 'Y current'),
    },
    { readFullText: () => fullX.promise }
  );
  const tree = await mount({ path: '/x.ts', mode: 'rendered' }, request);
  click(tree, 'Edit');
  await act(async () => {
    tree.update(<OysterunPreviewSurface {...props({ path: '/y.ts', mode: 'edit' }, request)} />);
    await settle();
  });
  assert.equal(tree.root.findByType('textarea').props.value, 'Y current');
  await act(async () => {
    fullX.resolve('X stale full text');
    await settle();
  });
  assert.equal(tree.root.findByType('textarea').props.value, 'Y current');
  unmount(tree);
});

test('does not enter truncated Edit until the full text read succeeds', async () => {
  const fullText = deferred<string>();
  const request = immediateRequest(
    { '/x.ts': response('/x.ts', 'X preview', { truncated: true }) },
    { readFullText: () => fullText.promise }
  );
  const tree = await mount({ path: '/x.ts', mode: 'rendered' }, request);
  click(tree, 'Edit');
  assert.equal(tree.root.findAllByType('textarea').length, 0);
  assert.equal(button(tree, 'Save'), undefined);
  assert.equal(button(tree, 'Download'), undefined);
  assert.equal(nodeText(tree.toJSON()).includes('Loading preview…'), true);
  await act(async () => {
    fullText.resolve('X complete full text');
    await settle();
  });
  assert.equal(tree.root.findByType('textarea').props.value, 'X complete full text');
  unmount(tree);
});

test('keeps truncated Edit failures out of the editor and hides actions', async () => {
  const fullText = deferred<string>();
  const request = immediateRequest(
    { '/x.ts': response('/x.ts', 'X preview', { truncated: true }) },
    { readFullText: () => fullText.promise }
  );
  const shellErrors: string[] = [];
  const unsubscribe = subscribeOysterunShellNotice((notice) => {
    if (notice.error) shellErrors.push(String(notice.message));
  });
  const tree = await mount({ path: '/x.ts', mode: 'rendered' }, request);
  click(tree, 'Edit');
  await act(async () => {
    fullText.reject(new Error('full text denied'));
    await settle();
  });
  assert.equal(tree.root.findAllByType('textarea').length, 0);
  assert.equal(button(tree, 'Download'), undefined);
  // P786: the failure is shown only as the page-top error notice, not in the page.
  assert.equal(nodeText(tree.toJSON()).includes('full text denied'), false);
  assert.equal(shellErrors.some((message) => message.includes('full text denied')), true);
  unsubscribe();
  unmount(tree);
});

test('hides preview actions during initial loading and load failure', async () => {
  const initial = deferred<OysterunPreviewFileResponse>();
  const request = immediateRequest({}, { read: () => initial.promise });
  const shellErrors: string[] = [];
  const unsubscribe = subscribeOysterunShellNotice((notice) => {
    if (notice.error) shellErrors.push(String(notice.message));
  });
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <OysterunPreviewSurface {...props({ path: '/missing.ts', mode: 'rendered' }, request)} />
    );
    await settle();
  });
  assert.equal(button(tree, 'Download'), undefined);
  await act(async () => {
    initial.reject(new Error('preview denied'));
    await settle();
  });
  assert.equal(button(tree, 'Download'), undefined);
  // P786: the load failure is shown only as the page-top error notice, not in the page.
  assert.equal(nodeText(tree.toJSON()).includes('preview denied'), false);
  assert.equal(shellErrors.some((message) => message.includes('preview denied')), true);
  unsubscribe();
  unmount(tree);
});

test('unmount invalidates resolved and rejected truncated Edit reads', async () => {
  const resolvedFull = deferred<string>();
  const rejectedFull = deferred<string>();
  const notices: OysterunPreviewNotice[] = [];
  const resolvedRequest = immediateRequest(
    { '/x.ts': response('/x.ts', 'X preview', { truncated: true }) },
    { readFullText: () => resolvedFull.promise }
  );
  const resolvedTree = await mount({ path: '/x.ts', mode: 'rendered' }, resolvedRequest, (notice) =>
    notices.push(notice)
  );
  click(resolvedTree, 'Edit');
  unmount(resolvedTree);
  await act(async () => {
    resolvedFull.resolve('completed after unmount');
    await settle();
  });

  const rejectedRequest = immediateRequest(
    { '/x.ts': response('/x.ts', 'X preview', { truncated: true }) },
    { readFullText: () => rejectedFull.promise }
  );
  const rejectedTree = await mount({ path: '/x.ts', mode: 'rendered' }, rejectedRequest, (notice) =>
    notices.push(notice)
  );
  click(rejectedTree, 'Edit');
  unmount(rejectedTree);
  await act(async () => {
    rejectedFull.reject(new Error('stale editor failure'));
    await settle();
  });
  assert.deepEqual(notices, []);
});

test('fences successful Save readback after navigation while preserving backend save', async () => {
  const saveX = deferred<void>();
  const readbackX = deferred<OysterunPreviewFileResponse>();
  let xReads = 0;
  const saved: Array<[string, string]> = [];
  const request = immediateRequest(
    {
      '/x.ts': response('/x.ts', 'X original'),
      '/y.ts': response('/y.ts', 'Y current'),
    },
    {
      read: (path) => {
        if (path === '/x.ts') {
          xReads += 1;
          if (xReads > 1) return readbackX.promise;
        }
        return Promise.resolve(
          path === '/x.ts' ? response('/x.ts', 'X original') : response('/y.ts', 'Y current')
        );
      },
      save: async (path, content) => {
        saved.push([path, content]);
        await saveX.promise;
      },
    }
  );
  const notices: OysterunPreviewNotice[] = [];
  const tree = await mount({ path: '/x.ts', mode: 'edit' }, request, (notice) =>
    notices.push(notice)
  );
  act(() =>
    tree.root.findByType('textarea').props.onChange({ currentTarget: { value: 'X edit' } })
  );
  click(tree, 'Save');
  await act(async () => {
    tree.update(
      <OysterunPreviewSurface
        {...props({ path: '/y.ts', mode: 'edit' }, request, (notice) => notices.push(notice))}
      />
    );
    await settle();
  });
  await act(async () => {
    saveX.resolve();
    await settle();
  });
  readbackX.resolve(response('/x.ts', 'X saved'));
  await act(settle);
  assert.deepEqual(saved, [['/x.ts', 'X edit']]);
  assert.equal(tree.root.findByType('textarea').props.value, 'Y current');
  assert.deepEqual(notices, []);
  unmount(tree);
});

test('fences stale Save failure and finally from a newer route save', async () => {
  const saveX = deferred<void>();
  const saveY = deferred<void>();
  const notices: OysterunPreviewNotice[] = [];
  const request = immediateRequest(
    {
      '/x.ts': response('/x.ts', 'X original'),
      '/y.ts': response('/y.ts', 'Y original'),
    },
    {
      save: async (path) => {
        await (path === '/x.ts' ? saveX.promise : saveY.promise);
      },
    }
  );
  const tree = await mount({ path: '/x.ts', mode: 'edit' }, request, (notice) =>
    notices.push(notice)
  );
  act(() =>
    tree.root.findByType('textarea').props.onChange({ currentTarget: { value: 'X edit' } })
  );
  click(tree, 'Save');
  await act(async () => {
    tree.update(
      <OysterunPreviewSurface
        {...props({ path: '/y.ts', mode: 'edit' }, request, (notice) => notices.push(notice))}
      />
    );
    await settle();
  });
  act(() =>
    tree.root.findByType('textarea').props.onChange({ currentTarget: { value: 'Y edit' } })
  );
  assert.equal(button(tree, 'Save')?.props.disabled, false);
  click(tree, 'Save');
  assert.ok(button(tree, 'Saving...'));
  await act(async () => {
    saveX.reject(new Error('stale X failure'));
    await settle();
  });
  assert.ok(button(tree, 'Saving...'), 'stale finally must not clear the Y saving state');
  assert.deepEqual(notices, []);
  await act(async () => {
    saveY.reject(new Error('current Y failure'));
    await settle();
  });
  assert.equal(button(tree, 'Save')?.props.disabled, false);
  assert.deepEqual(notices, [{ message: 'current Y failure', error: true }]);
  unmount(tree);
});

test('retains edit, cancel, and current-route save failure behavior', async () => {
  const notices: OysterunPreviewNotice[] = [];
  const request = immediateRequest(
    { '/x.ts': response('/x.ts', 'original') },
    { save: async () => Promise.reject(new Error('write denied')) }
  );
  const tree = await mount({ path: '/x.ts', mode: 'rendered' }, request, (notice) =>
    notices.push(notice)
  );
  click(tree, 'Edit');
  act(() => tree.root.findByType('textarea').props.onChange({ currentTarget: { value: 'draft' } }));
  click(tree, 'Cancel');
  click(tree, 'Edit');
  assert.equal(tree.root.findByType('textarea').props.value, 'original');
  act(() => tree.root.findByType('textarea').props.onChange({ currentTarget: { value: 'draft' } }));
  click(tree, 'Save');
  await act(settle);
  assert.equal(tree.root.findByType('textarea').props.value, 'draft');
  assert.deepEqual(notices, [{ message: 'write denied', error: true }]);
  unmount(tree);
});

test('shows a persistent preview error when saved content cannot be read back', async () => {
  let reads = 0;
  const notices: OysterunPreviewNotice[] = [];
  const request = immediateRequest(
    { '/x.ts': response('/x.ts', 'original') },
    {
      read: async () => {
        reads += 1;
        if (reads === 1) return response('/x.ts', 'original');
        throw new Error('readback denied');
      },
    }
  );
  const shellErrors: string[] = [];
  const unsubscribe = subscribeOysterunShellNotice((notice) => {
    if (notice.error) shellErrors.push(String(notice.message));
  });
  const tree = await mount({ path: '/x.ts', mode: 'edit' }, request, (notice) =>
    notices.push(notice)
  );
  act(() => tree.root.findByType('textarea').props.onChange({ currentTarget: { value: 'saved' } }));
  click(tree, 'Save');
  await act(settle);
  assert.equal(tree.root.findAllByType('textarea').length, 0);
  assert.equal(button(tree, 'Download'), undefined);
  // P786: the error stays as the persistent page-top error notice, not in the page.
  assert.equal(nodeText(tree.toJSON()).includes('readback denied'), false);
  assert.equal(shellErrors.some((message) => message.includes('readback denied')), true);
  assert.deepEqual(notices, []);
  unsubscribe();
  unmount(tree);
});

test('search wraps, applies case sensitivity, and reports no match', async () => {
  const request = immediateRequest({ '/x.ts': response('/x.ts', 'Alpha alpha') });
  const tree = await mount({ path: '/x.ts', mode: 'rendered' }, request);
  click(tree, 'Find');
  const input = tree.root.findByProps({ 'aria-label': 'Find in preview' });
  act(() => input.props.onChange({ currentTarget: { value: 'alpha' } }));
  assert.equal(
    nodeText(tree.root.findByProps({ 'data-oysterun-preview-search-count': 'true' }).props.children),
    '1 of 2'
  );
  act(() => tree.root.findByProps({ 'aria-label': 'Next match' }).props.onClick());
  assert.equal(
    nodeText(tree.root.findByProps({ 'data-oysterun-preview-search-count': 'true' }).props.children),
    '2 of 2'
  );
  act(() => tree.root.findByProps({ 'aria-label': 'Next match' }).props.onClick());
  assert.equal(
    nodeText(tree.root.findByProps({ 'data-oysterun-preview-search-count': 'true' }).props.children),
    '1 of 2'
  );
  click(tree, 'Aa');
  assert.equal(
    nodeText(tree.root.findByProps({ 'data-oysterun-preview-search-count': 'true' }).props.children),
    '1 of 1'
  );
  act(() => input.props.onChange({ currentTarget: { value: 'missing' } }));
  assert.equal(
    nodeText(tree.root.findByProps({ 'data-oysterun-preview-search-count': 'true' }).props.children),
    '0 of 0'
  );
  unmount(tree);
});

test('uses the latest route and file for mode navigation and insert context', async () => {
  navigationCalls.length = 0;
  const request = immediateRequest({
    '/x.ts': response('/x.ts', 'X'),
    '/y.ts': response('/y.ts', 'Y'),
  });
  const tree = await mount({ path: '/x.ts', mode: 'rendered', sessionId: 'session-x' }, request);
  await act(async () => {
    tree.update(
      <OysterunPreviewSurface
        {...props({ path: '/y.ts', mode: 'rendered', sessionId: 'session-y' }, request)}
      />
    );
    await settle();
  });
  click(tree, 'Raw');
  click(tree, 'Insert path to prompt');
  assert.deepEqual(
    navigationCalls.map(({ kind, path, route }) => [kind, path, route.sessionId]),
    [
      ['replace', '/y.ts', 'session-y'],
      ['insert', '/y.ts', 'session-y'],
    ]
  );
  unmount(tree);
});

test('request adapter identity rerender ignores the earlier initial read', async () => {
  const oldRead = deferred<OysterunPreviewFileResponse>();
  const oldRequest = immediateRequest({}, { read: () => oldRead.promise });
  const newRequest = immediateRequest({ '/x.ts': response('/x.ts', 'new adapter') });
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <OysterunPreviewSurface {...props({ path: '/x.ts', mode: 'edit' }, oldRequest)} />
    );
  });
  await act(async () => {
    tree.update(<OysterunPreviewSurface {...props({ path: '/x.ts', mode: 'edit' }, newRequest)} />);
    await settle();
  });
  oldRead.resolve(response('/x.ts', 'old adapter'));
  await act(settle);
  assert.equal(tree.root.findByType('textarea').props.value, 'new adapter');
  unmount(tree);
});

test('standalone presentation uses the same edit/search lifecycle without Session-only insertion', async () => {
  const request = immediateRequest({ '/owned.md': response('/owned.md', 'alpha original', { preview_kind: 'markdown' }) });
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<OysterunPreviewSurface {...props({ path: '/owned.md', mode: 'rendered', returnPath: '/app/explorer' }, request)} presentation={standalonePreviewPresentation} />);
    await settle();
  });
  // P587: both entry points show the same toolbar header.
  assert.equal(tree.root.findAllByType('header').length, 1);
  assert.match(tree.root.findByProps({ 'data-oysterun-preview-surface': 'standalone' }).props.className, /(^| )standalone-preview-consumer$/);
  assert.equal(button(tree, 'Insert path to prompt'), undefined);
  assert.ok(button(tree, 'Copy Content'));
  click(tree, 'Find');
  const input = tree.root.findByProps({ placeholder: 'Find in preview' });
  act(() => input.props.onChange({ currentTarget: { value: 'alpha' } }));
  assert.equal(input.props.value, 'alpha'); // DOM count is qualified by search-dom tests.
  act(() => tree.root.findByProps({ 'aria-label': 'Close search' }).props.onClick());
  click(tree, 'Find');
  // P587 follow-up (Owner walk 2026-11-17): the keyword stays for the next open on both Preview routes.
  assert.equal(tree.root.findByProps({ placeholder: 'Find in preview' }).props.value, 'alpha');
  await act(async () => { button(tree, 'Edit')!.props.onClick(); await settle(); });
  assert.match(tree.root.findByType('textarea').props.className, /(^| )file-preview-edit-textarea$/);
  act(() => tree.root.findByType('textarea').props.onChange({ currentTarget: { value: 'changed draft' } }));
  click(tree, 'Cancel');
  assert.equal(tree.root.findAllByType('textarea').length, 0);
  assert.ok(nodeText(tree.toJSON()).includes('alpha original'));
  unmount(tree);
});

test('standalone pending uses original basename and rejection retains clipboard-only Copy Path', async () => {
  const pending = deferred<OysterunPreviewFileResponse>();
  const request = immediateRequest({}, { read: () => pending.promise });
  const shellErrors: string[] = [];
  const unsubscribe = subscribeOysterunShellNotice((notice) => {
    if (notice.error) shellErrors.push(String(notice.message));
  });
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<OysterunPreviewSurface {...props({ path: '/owned.md', mode: 'rendered' }, request)} presentation={standalonePreviewPresentation} />);
  });
  assert.ok(nodeText(tree.toJSON()).includes('owned.md'));
  assert.ok(nodeText(tree.toJSON()).includes('Loading preview…'));
  assert.equal(button(tree, 'Copy Path'), undefined);
  pending.reject(Object.assign(new Error('Route C Host request failed 500: forced preview load rejection'), { status: 500, data: { error: 'forced preview load rejection' } }));
  await act(settle);
  // P786: the load failure is shown only as the page-top error notice (Host wording only), not in the page.
  assert.equal(nodeText(tree.toJSON()).includes('forced preview load rejection'), false);
  assert.ok(shellErrors.some((message) => message.includes('forced preview load rejection')));
  assert.equal(shellErrors.some((message) => message.includes('Route C Host request failed')), false);
  assert.ok(button(tree, 'Copy Path'));
  assert.equal(button(tree, 'Download'), undefined);
  assert.equal(button(tree, 'Insert path to prompt'), undefined);
  unsubscribe();
  unmount(tree);
});

test('standalone search preserves original Alt+C and case-button input focus', async () => {
  let focusCalls = 0;
  const request = immediateRequest({ '/owned.md': response('/owned.md', 'Alpha alpha', { preview_kind: 'markdown' }) });
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<OysterunPreviewSurface {...props({ path: '/owned.md', mode: 'rendered' }, request)} presentation={standalonePreviewPresentation} />, { createNodeMock: node => node.type === 'input' ? { focus() { focusCalls += 1; } } : null });
    await settle();
  });
  click(tree, 'Find');
  const input = tree.root.findByProps({ placeholder: 'Find in preview' });
  act(() => input.props.onChange({ currentTarget: { value: 'alpha' } }));
  assert.equal(tree.root.findByProps({ 'aria-label': 'Toggle case sensitive' }).props['aria-pressed'], false);
  let prevented = false;
  act(() => input.props.onKeyDown({ altKey: true, key: 'c', preventDefault() { prevented = true; } }));
  assert.ok(prevented);
  assert.equal(tree.root.findByProps({ 'aria-label': 'Toggle case sensitive' }).props['aria-pressed'], true);
  const before = focusCalls;
  act(() => tree.root.findByProps({ 'aria-label': 'Toggle case sensitive' }).props.onClick());
  assert.ok(focusCalls > before);
  assert.equal(tree.root.findByProps({ 'aria-label': 'Toggle case sensitive' }).props['aria-pressed'], false);
  unmount(tree);
  // Session in Raw Text: its count is the file text (ROUND_20261028 design 2: Rendered counts the
  // highlights on screen, which this test's plain renderer does not draw).
  await act(async () => {
    tree = TestRenderer.create(<OysterunPreviewSurface {...props({ path: '/owned.md', mode: 'raw' }, request)} />);
    await settle();
  });
  click(tree, 'Find');
  const sessionInput = tree.root.findByProps({ placeholder: 'Find in preview' });
  act(() => sessionInput.props.onChange({ currentTarget: { value: 'alpha' } }));
  assert.ok(nodeText(tree.toJSON()).includes('1 of 2'));
  // P587: ⌥C toggles Match case in the Session's Preview too (the shared search design).
  prevented = false;
  act(() => sessionInput.props.onKeyDown({ altKey: true, key: 'c', preventDefault() { prevented = true; } }));
  assert.equal(prevented, true);
  assert.ok(nodeText(tree.toJSON()).includes('1 of 1'));
  unmount(tree);
});

test('standalone empty text and code retain original muted message while Session defaults stay unchanged', async () => {
  for (const kind of ['text', 'code'] as const) {
    for (const standalone of [true, false]) {
      const request = immediateRequest({ '/empty.txt': response('/empty.txt', '', { preview_kind: kind }) });
      let tree!: TestRenderer.ReactTestRenderer;
      await act(async () => {
        tree = TestRenderer.create(<OysterunPreviewSurface {...props({ path: '/empty.txt', mode: 'rendered' }, request)} presentation={standalone ? standalonePreviewPresentation : undefined} />);
        await settle();
      });
      const message = tree.root.findAllByType('div').find(node => node.children.length === 1 && node.children[0] === 'This file is empty.');
      assert.ok(message);
      assert.equal(message.props.className, standalone ? 'meta-text' : undefined);
      unmount(tree);
    }
  }
});

// P587 (Owner-approved final design, posts/preview-mail-final-ui-20261116).
const allButtonLabels = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root
    .findAllByType('button')
    .map((candidate) => candidate.props['aria-label'] || nodeText(candidate.props.children));

test('P587 one toolbar: Rendered|Raw, Edit, search and ⋯, with no zoom buttons or percentage', async () => {
  const request = immediateRequest({
    '/notes.md': response('/notes.md', '# Notes\n\nalpha', { preview_kind: 'markdown', size_bytes: 15_360 }),
  });
  const tree = await mount({ path: '/notes.md', mode: 'rendered', sessionId: 'session-x' }, request);
  assert.deepEqual(allButtonLabels(tree), ['Go back', 'Rendered', 'Raw', 'Edit', 'Find', 'More actions']);
  const text = nodeText(tree.toJSON());
  assert.equal(/\d+\s*%/.test(text), false, 'no zoom percentage');
  for (const label of ['+', '−', '-', 'Zoom in', 'Zoom out']) assert.equal(findButton(tree, label), undefined);
  // The old page heading, metadata pills and action row are gone; the file name is the toolbar title.
  assert.equal(text.includes('File Preview'), false);
  assert.equal(tree.root.findAllByProps({ 'data-oysterun-preview-metadata': 'true' }).length, 0);
  assert.equal(nodeText(tree.root.findByType('h1').props.children), 'notes.md');
  unmount(tree);
});

test('P587 ⋯ menu holds Copy Content, Download, Copy Path, Insert path and the file details', async () => {
  navigationCalls.length = 0;
  const copied: string[] = [];
  const request = immediateRequest({
    '/notes.md': response('/notes.md', 'alpha', { preview_kind: 'markdown', size_bytes: 15_360 }),
  });
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <OysterunPreviewSurface
        {...props({ path: '/notes.md', mode: 'rendered', sessionId: 'session-x' }, request)}
        clipboard={{ writeText: async (value) => { copied.push(value); } }}
      />
    );
    await settle();
  });
  assert.equal(findButton(tree, 'Download'), undefined, 'menu items are not on the toolbar');
  act(() => findButton(tree, 'More actions')!.props.onClick());
  assert.deepEqual(
    tree.root.findAllByProps({ role: 'menuitem' }).map((item) => nodeText(item.props.children)),
    ['Copy Content', 'Download', 'Copy Path', 'Insert path to prompt']
  );
  const info = tree.root.findByProps({ 'data-oysterun-preview-metadata': 'true' }).children;
  assert.deepEqual(info.map(nodeText), ['/notes.md', 'Markdown · 15 KB']);
  await act(async () => {
    findButton(tree, 'Copy Path')!.props.onClick();
    await settle();
  });
  assert.deepEqual(copied, ['/notes.md']);
  assert.equal(tree.root.findAllByProps({ role: 'menu' }).length, 0, 'choosing an item closes the menu');
  act(() => findButton(tree, 'More actions')!.props.onClick());
  act(() => dispatchWindow('keydown', { key: 'Escape' }));
  assert.equal(tree.root.findAllByProps({ role: 'menu' }).length, 0, 'Escape closes the menu');
  act(() => findButton(tree, 'More actions')!.props.onClick());
  act(() => findButton(tree, 'Insert path to prompt')!.props.onClick());
  assert.deepEqual(navigationCalls.map(({ kind, path }) => [kind, path]), [['insert', '/notes.md']]);
  unmount(tree);
});

test('P587 ⌘F opens search; ⌘G and ⇧⌘G move to the next and previous match', async () => {
  const request = immediateRequest({ '/x.ts': response('/x.ts', 'alpha alpha alpha') });
  const tree = await mount({ path: '/x.ts', mode: 'raw' }, request);
  const count = () =>
    nodeText(tree.root.findByProps({ 'data-oysterun-preview-search-count': 'true' }).props.children);
  const key = (event: Record<string, unknown>) => {
    let prevented = false;
    act(() => dispatchWindow('keydown', { ...event, preventDefault() { prevented = true; } }));
    return prevented;
  };
  assert.equal(key({ key: 'f', metaKey: true }), true);
  act(() => tree.root.findByProps({ 'aria-label': 'Find in preview' }).props.onChange({ currentTarget: { value: 'alpha' } }));
  assert.equal(count(), '1 of 3');
  assert.equal(key({ key: 'g', metaKey: true }), true);
  assert.equal(count(), '2 of 3');
  assert.equal(key({ key: 'g', metaKey: true }), true);
  assert.equal(count(), '3 of 3');
  assert.equal(key({ key: 'g', metaKey: true }), true);
  assert.equal(count(), '1 of 3', 'wraps forward');
  assert.equal(key({ key: 'G', metaKey: true, shiftKey: true }), true);
  assert.equal(count(), '3 of 3', '⇧⌘G wraps back');
  // Browser zoom keys stay with the browser.
  for (const zoomKey of ['=', '-', '0']) assert.equal(key({ key: zoomKey, metaKey: true }), false);
  unmount(tree);
});

test('P587 Edit shows Save and Cancel in the edit bar, marking unsaved changes only when edited', async () => {
  const request = immediateRequest({ '/x.ts': response('/x.ts', 'original') });
  const tree = await mount({ path: '/x.ts', mode: 'rendered' }, request);
  click(tree, 'Edit');
  assert.ok(nodeText(tree.toJSON()).includes('Editing'));
  assert.equal(nodeText(tree.toJSON()).includes('unsaved changes'), false);
  assert.equal(findButton(tree, 'Save')!.props.disabled, true);
  assert.equal(findButton(tree, 'Find')!.props.disabled, true, 'search is off while editing');
  act(() => tree.root.findByType('textarea').props.onChange({ currentTarget: { value: 'changed' } }));
  assert.ok(nodeText(tree.toJSON()).includes('· unsaved changes'));
  assert.equal(findButton(tree, 'Save')!.props.disabled, false);
  click(tree, 'Cancel');
  assert.equal(nodeText(tree.toJSON()).includes('Editing'), false);
  unmount(tree);
});

test('P587 Raw shows line numbers in their own column; search sees only the file text', async () => {
  const request = immediateRequest({ '/x.md': response('/x.md', 'one\ntwo 2\nthree', { preview_kind: 'markdown' }) });
  const tree = await mount({ path: '/x.md', mode: 'raw' }, request);
  const gutter = tree.root.findAllByType('pre').find((node) => node.props['aria-hidden'] === 'true');
  assert.ok(gutter);
  assert.equal(nodeText(gutter.props.children), '1\n2\n3');
  click(tree, 'Find');
  act(() => tree.root.findByProps({ 'aria-label': 'Find in preview' }).props.onChange({ currentTarget: { value: '2' } }));
  assert.equal(
    nodeText(tree.root.findByProps({ 'data-oysterun-preview-search-count': 'true' }).props.children),
    '1 of 1'
  );
  unmount(tree);
});
