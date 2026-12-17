#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import React from 'react';
import * as refreshIcon from '../../icons/refresh-icon.mjs';
import {
  formatHostActionError,
  translateHostErrorToUserMessage,
} from '../../../../host-service/user-error-translation.mjs';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';

const webRoot = process.env.P273_WEB_ROOT
  ? resolve(process.env.P273_WEB_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');

function compileModule(sourcePath, dependencies = {}) {
  const source = readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      esModuleInterop: true,
      jsx: ts.JsxEmit.React,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
    fileName: sourcePath,
  });
  const loaded = { exports: {} };
  vm.runInNewContext(compiled.outputText, {
    AbortController,
    console,
    document: globalThis.document,
    Error,
    exports: loaded.exports,
    module: loaded,
    navigator: globalThis.navigator,
    require: (id) => {
      if (id === 'react') return React;
      if (Object.prototype.hasOwnProperty.call(dependencies, id)) return dependencies[id];
      throw new Error(`Unexpected P273 component dependency: ${id}`);
    },
    URL,
    URLSearchParams,
    window: globalThis.window,
  });
  return loaded.exports;
}

class TimerScheduler {
  nextId = 1;

  timers = new Map();

  setTimeout = (callback) => {
    const id = this.nextId;
    this.nextId += 1;
    this.timers.set(id, callback);
    return id;
  };

  clearTimeout = (id) => {
    this.timers.delete(id);
  };

  async flush() {
    const callbacks = [...this.timers.values()];
    this.timers.clear();
    await act(async () => {
      callbacks.forEach((callback) => callback());
      await Promise.resolve();
      await Promise.resolve();
    });
  }
}

const timerScheduler = new TimerScheduler();
const documentListeners = new Map();
globalThis.window = {
  clearTimeout: timerScheduler.clearTimeout,
  innerHeight: 800,
  innerWidth: 1280,
  location: { origin: 'http://127.0.0.1:5274' },
  setTimeout: timerScheduler.setTimeout,
};
globalThis.document = {
  addEventListener: (name, callback) => documentListeners.set(name, callback),
  removeEventListener: (name, callback) => {
    if (documentListeners.get(name) === callback) documentListeners.delete(name);
  },
};
Object.defineProperty(globalThis.navigator, 'clipboard', {
  configurable: true,
  value: { writeText: async () => {} },
});

const explorerRoot = resolve(webRoot, 'src/oysterun/explorer');
const controls = compileModule(resolve(explorerRoot, '../OysterunControls.tsx'), {
  '../../../icons/refresh-icon.mjs': refreshIcon,
  './OysterunControls.css': {},
});
const modelModule = compileModule(resolve(explorerRoot, 'model.ts'), {
  '../oysterunUserError': { oysterunTranslateUserError: translateHostErrorToUserMessage },
});
const shellNotices = [];
const { ExplorerView } = compileModule(resolve(explorerRoot, 'ExplorerView.tsx'), {
  '../OysterunControls': controls,
  './model': modelModule,
  '../OysterunShellNotice': {
    showOysterunShellNotice(message, options) {
      shellNotices.push({ message, options });
    },
  },
});

function deferred() {
  let resolvePromise;
  let rejectPromise;
  const promise = new Promise((resolveValue, rejectValue) => {
    resolvePromise = resolveValue;
    rejectPromise = rejectValue;
  });
  return { promise, reject: rejectPromise, resolve: resolvePromise };
}

function page(
  path,
  names,
  { hasMore = false, nextOffset = undefined, query = '', parent = '/' } = {}
) {
  return {
    path,
    parent,
    entries: names.map((name) => ({
      kind: name.endsWith('/') ? 'directory' : 'file',
      name: name.replace(/\/$/, ''),
      path: `${path}/${name.replace(/\/$/, '')}`,
    })),
    has_more: hasMore,
    next_offset: nextOffset,
    limit: 100,
    offset: query ? 0 : 0,
  };
}

function createFixture() {
  const reads = [];
  const creates = [];
  const validations = [];
  const permissionOpens = [];
  const previews = [];
  const inserts = [];
  const navigations = [];
  const notifications = [];
  const adapter = {
    readFolder: (request) => {
      const pending = deferred();
      reads.push({ ...pending, request });
      return pending.promise;
    },
    createFolder: (input) => {
      const pending = deferred();
      creates.push({ ...pending, input });
      return pending.promise;
    },
    validateFolder: (path, signal) => {
      const pending = deferred();
      validations.push({ ...pending, path, signal });
      return pending.promise;
    },
    openPermissionsSettings: async () => permissionOpens.push(true),
    copyDemoAgent: async ({ parentPath }) => ({ path: `${parentPath}/demo` }),
    readFileText: async (path) => ({ text: `content:${path}` }),
  };
  const context = {
    sessionId: 'p273-session',
    roomId: '!p273:oysterun.local',
    origin: 'chat',
    returnPath: '/app/sessions/p273-session/chat',
    focusEventId: '$p273-focus',
  };
  const callbacks = {
    navigate: (intent) => navigations.push(intent),
    openFilePreview: (path, receivedContext, options) =>
      previews.push({ context: receivedContext, path, ...(options ? { options } : {}) }),
    insertPathToComposer: (path, receivedContext) =>
      inserts.push({ context: receivedContext, path }),
    copyText: async () => {},
    notify: (message, error) => notifications.push({ error, message }),
  };
  return {
    adapter,
    callbacks,
    context,
    creates,
    inserts,
    navigations,
    notifications,
    permissionOpens,
    previews,
    reads,
    validations,
  };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function renderFixture(fixture, overrides = {}) {
  const ref = React.createRef();
  const breadcrumbNode = { scrollLeft: 0, scrollWidth: 800 };
  const props = {
    adapter: fixture.adapter,
    callbacks: fixture.callbacks,
    context: fixture.context,
    initialPath: '/x',
    initialQuery: '',
    ref,
    ...overrides,
  };
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(ExplorerView, props), {
      createNodeMock: (element) => {
        if (element.props.id === 'browse-context-menu') {
          return { getBoundingClientRect: () => ({ height: 124.671875, width: 174 }) };
        }
        if (element.props.id === 'explorer-breadcrumbs') return breadcrumbNode;
        return {};
      },
    });
    await Promise.resolve();
  });
  return { breadcrumbNode, props, ref, renderer };
}

async function resolveRead(read, value) {
  await act(async () => {
    read.resolve(value);
    await read.promise;
    await Promise.resolve();
  });
}

async function rejectRead(read, error) {
  await act(async () => {
    read.reject(error);
    try {
      await read.promise;
    } catch {
      // The component owns the rejection.
    }
    await Promise.resolve();
  });
}

function visibleEntryPaths(renderer) {
  return renderer.root
    .findAll((node) => node.type === 'article')
    .map((node) => node.props['data-oysterun-browse-entry-path']);
}

function assertSettledWithoutError(renderer) {
  assert.equal(renderer.root.findByProps({ id: 'explorer-list' }).props['aria-busy'], false);
  assert.equal(renderer.root.findAllByProps({ id: 'explorer-error' }).length, 0);
  assert.equal(findButton(renderer, 'Loading...'), undefined);
}

function findButton(renderer, text) {
  return renderer.root.findAllByType('button').find((button) => {
    const children = Array.isArray(button.props.children)
      ? button.props.children.flat(Infinity).join('')
      : String(button.props.children ?? '');
    return children.includes(text);
  });
}

async function primePaginatedX(fixture, rendered) {
  await resolveRead(fixture.reads[0], page('/x', ['x-1.txt'], { hasMore: true }));
  const loadMore = findButton(rendered.renderer, 'Load next 100');
  assert(loadMore, 'load-more control must be visible');
  await act(async () => {
    loadMore.props.onClick();
    await Promise.resolve();
  });
  assert.equal(fixture.reads.length, 2, 'load-more request');
  return fixture.reads[1];
}

async function updateRoute(rendered, fixture, initialPath, initialQuery = '') {
  await act(async () => {
    rendered.renderer.update(
      React.createElement(ExplorerView, {
        ...rendered.props,
        adapter: fixture.adapter,
        callbacks: fixture.callbacks,
        context: fixture.context,
        initialPath,
        initialQuery,
        ref: rendered.ref,
      })
    );
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function testLatePageSuccessCannotReplaceNewRoute() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  const stalePage = await primePaginatedX(fixture, rendered);
  await updateRoute(rendered, fixture, '/y', 'fresh');
  const yRead = fixture.reads.at(-1);
  assert.equal(yRead.request.path, '/y');
  assert.equal(yRead.request.query, 'fresh');
  await resolveRead(yRead, page('/y', ['y.txt']));
  assert.equal(rendered.breadcrumbNode.scrollLeft, 800, 'current breadcrumb must remain visible');
  await resolveRead(stalePage, page('/x', ['x-2.txt']));
  assert.deepEqual(visibleEntryPaths(rendered.renderer), ['/y/y.txt']);
  assertSettledWithoutError(rendered.renderer);
  rendered.renderer.unmount();
}

async function testLatePageFailureCannotSetNewRouteError() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  const stalePage = await primePaginatedX(fixture, rendered);
  await updateRoute(rendered, fixture, '/y');
  const yRead = fixture.reads.at(-1);
  await resolveRead(yRead, page('/y', ['y.txt']));
  await rejectRead(stalePage, new Error('late X failure'));
  assert.deepEqual(visibleEntryPaths(rendered.renderer), ['/y/y.txt']);
  assertSettledWithoutError(rendered.renderer);
  rendered.renderer.unmount();
}

async function testUnmountAbortsPageRequest() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  const stalePage = await primePaginatedX(fixture, rendered);
  await act(async () => rendered.renderer.unmount());
  assert.equal(stalePage.request.signal?.aborted, true, 'unmount must abort page request');
  stalePage.resolve(page('/x', ['x-2.txt']));
  await flush();
}

async function testIdentityRerenderAndRapidPropNavigation() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  await resolveRead(fixture.reads[0], page('/x', ['x.txt']));
  const replacementPreviews = [];
  const replacementCallbacks = {
    ...fixture.callbacks,
    openFilePreview: (path, receivedContext) =>
      replacementPreviews.push({ context: receivedContext, path }),
  };
  const replacementContext = { ...fixture.context };
  await act(async () => {
    rendered.renderer.update(
      React.createElement(ExplorerView, {
        ...rendered.props,
        callbacks: replacementCallbacks,
        context: replacementContext,
        ref: rendered.ref,
      })
    );
    await Promise.resolve();
  });
  assert.equal(fixture.reads.length, 1, 'callback/context identity must not refetch');
  await act(async () =>
    rendered.renderer.root
      .findByProps({ 'data-testid': 'oysterun-browse-row-file-primary' })
      .props.onClick()
  );
  assert.deepEqual(replacementPreviews, [{ context: replacementContext, path: '/x/x.txt' }]);

  await updateRoute(rendered, fixture, '/back');
  const backRead = fixture.reads.at(-1);
  await updateRoute(rendered, fixture, '/forward');
  const forwardRead = fixture.reads.at(-1);
  await resolveRead(forwardRead, page('/forward', ['forward.txt']));
  backRead.resolve(page('/back', ['back.txt']));
  await flush();
  assert.deepEqual(visibleEntryPaths(rendered.renderer), ['/forward/forward.txt']);
  rendered.renderer.unmount();
}

async function testLocalNavigationPropEchoKeepsActiveRead() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  await resolveRead(fixture.reads[0], page('/x', ['empty/']));
  await act(async () =>
    rendered.renderer.root
      .findByProps({ 'data-testid': 'oysterun-browse-row-directory-primary' })
      .props.onClick()
  );
  const emptyRead = fixture.reads.at(-1);
  assert.equal(emptyRead.request.path, '/x/empty');
  await updateRoute(rendered, fixture, '/x/empty');
  assert.equal(
    fixture.reads.at(-1),
    emptyRead,
    'router prop echo must not replace the active read'
  );
  await resolveRead(emptyRead, page('/x/empty', []));
  assert.deepEqual(visibleEntryPaths(rendered.renderer), []);
  assertSettledWithoutError(rendered.renderer);
  rendered.renderer.unmount();
}

async function testFilterSettlingAndAppendPagination() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  await resolveRead(fixture.reads[0], page('/x', ['plain.txt', 'other.txt']));
  const input = rendered.renderer.root.findByProps({ id: 'explorer-search-input' });
  await act(async () => input.props.onChange({ target: { value: 'plain' } }));
  await timerScheduler.flush();
  const filterRead = fixture.reads.at(-1);
  assert.equal(filterRead.request.query, 'plain');
  assert.equal(fixture.navigations.at(-1).history, 'replace');
  await resolveRead(filterRead, page('/x', ['plain.txt'], { hasMore: true, query: 'plain' }));
  const loadMore = findButton(rendered.renderer, 'Load next 100');
  await act(async () => loadMore.props.onClick());
  const appendRead = fixture.reads.at(-1);
  assert.equal(appendRead.request.query, 'plain');
  assert.equal(appendRead.request.offset, 1);
  await resolveRead(appendRead, page('/x', ['second-plain.txt'], { query: 'plain' }));
  assert.deepEqual(visibleEntryPaths(rendered.renderer), ['/x/plain.txt', '/x/second-plain.txt']);
  rendered.renderer.unmount();
}

async function testCompositionDefersFilterUntilCompositionEnds() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  await resolveRead(fixture.reads[0], page('/x', ['plain.txt']));
  const input = rendered.renderer.root.findByProps({ id: 'explorer-search-input' });
  await act(async () => input.props.onCompositionStart());
  await act(async () => input.props.onChange({ target: { value: '日本' } }));
  await timerScheduler.flush();
  assert.equal(fixture.reads.length, 1, 'IME composition must not issue a filter request');
  assert.equal(fixture.navigations.length, 0, 'IME composition must not mutate history');
  await act(async () => input.props.onCompositionEnd({ currentTarget: { value: '日本' } }));
  await timerScheduler.flush();
  assert.equal(fixture.reads.length, 2, 'composition end schedules the settled filter');
  assert.equal(fixture.reads[1].request.query, '日本');
  rendered.renderer.unmount();
}

async function testPathValidationRejectsStaleResponseAndUsesValidatedPath() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  await resolveRead(fixture.reads[0], page('/x', ['plain.txt']));
  const input = rendered.renderer.root.findByProps({ id: 'explorer-search-input' });
  await act(async () => input.props.onChange({ target: { value: '/old' } }));
  await timerScheduler.flush();
  assert.equal(fixture.validations.length, 1);
  await act(async () => input.props.onChange({ target: { value: '/new' } }));
  await timerScheduler.flush();
  assert.equal(fixture.validations.length, 2);
  assert.equal(fixture.validations[0].signal.aborted, true, 'superseded validation aborts');
  await act(async () => {
    fixture.validations[0].resolve({ path: '/stale-resolved' });
    await fixture.validations[0].promise;
    await Promise.resolve();
  });
  assert.equal(fixture.navigations.length, 0, 'stale validation cannot navigate');
  await act(async () => {
    fixture.validations[1].resolve({ status: 'valid_directory', path: '/canonical-new' });
    await fixture.validations[1].promise;
    await Promise.resolve();
  });
  const suggestion = findButton(rendered.renderer, 'Go to');
  assert(suggestion, 'validated path exposes the Go to action');
  await act(async () => suggestion.props.onClick());
  assert.equal(fixture.validations.length, 2, 'validated path is not requested twice');
  assert.equal(fixture.navigations.at(-1).path, '/canonical-new');
  rendered.renderer.unmount();
}

async function testValidatedFileOpensPreviewFromCanonicalParent() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  await resolveRead(fixture.reads[0], page('/x', ['plain.txt']));
  const input = rendered.renderer.root.findByProps({ id: 'explorer-search-input' });
  assert.equal(input.props.placeholder, 'Search, or paste a folder or file path');
  await act(async () => input.props.onChange({ target: { value: '/alias/readme.md/' } }));
  await timerScheduler.flush();
  await act(async () => {
    fixture.validations[0].resolve({
      status: 'valid_file',
      path: '/canonical/docs/readme.md',
      parent_path: '/canonical/docs',
    });
    await fixture.validations[0].promise;
    await Promise.resolve();
  });
  const suggestion = findButton(rendered.renderer, 'Open file');
  assert(suggestion, 'validated file exposes the Open file action');
  assert.match(suggestion.findByType('code').props.children, /\/canonical\/docs\/readme\.md/);
  await act(async () => suggestion.props.onClick());
  assert.equal(fixture.previews.length, 1);
  assert.equal(fixture.previews[0].context, fixture.context);
  assert.equal(fixture.previews[0].path, '/canonical/docs/readme.md');
  assert.equal(fixture.previews[0].options.parentPath, '/canonical/docs');
  assert.equal(fixture.navigations.length, 0, 'surface owns parent history plus Preview');
  rendered.renderer.unmount();
}

async function testPathValidationShowsStableEnglishErrors() {
  const cases = [
    [
      'path_not_found',
      'Nothing exists at this path. Check the spelling, or paste the folder that should contain it.',
    ],
    [
      'path_access_denied',
      'Oysterun does not have permission to open this path on the Host computer.',
    ],
    ['path_type_unsupported', 'This path is not a file or folder that Explorer can open.'],
    ['path_validation_failed', 'Explorer could not open this path. Try again.'],
  ];
  for (const [code, expected] of cases) {
    const fixture = createFixture();
    const rendered = await renderFixture(fixture);
    await resolveRead(fixture.reads[0], page('/x', ['plain.txt']));
    const input = rendered.renderer.root.findByProps({ id: 'explorer-search-input' });
    await act(async () => input.props.onChange({ target: { value: `/case-${code}` } }));
    await timerScheduler.flush();
    const error = Object.assign(new Error('Host detail must not leak into the UI'), {
      data: { code },
    });
    await act(async () => {
      fixture.validations[0].reject(error);
      try {
        await fixture.validations[0].promise;
      } catch {
        // The component owns the rejection.
      }
      await Promise.resolve();
    });
    assert.equal(
      rendered.renderer.root.findByProps({ id: 'explorer-error' }).props.children,
      expected
    );
    rendered.renderer.unmount();
  }
}

async function testSubmittedInvalidPathClearsGoSuggestion() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  await resolveRead(fixture.reads[0], page('/x', ['plain.txt']));
  const input = rendered.renderer.root.findByProps({ id: 'explorer-search-input' });
  await act(async () => input.props.onChange({ target: { value: '/missing' } }));
  await timerScheduler.flush();
  assert.deepEqual(
    rendered.renderer.root.findByProps({ id: 'explorer-path-suggestion' }).props.children.props
      .children,
    ['Checking ', '/missing']
  );
  await act(async () => {
    input.props.onKeyDown({
      key: 'Enter',
      nativeEvent: { isComposing: false },
      preventDefault() {},
    });
    await Promise.resolve();
  });
  assert.equal(fixture.validations.length, 2, 'submit owns a fresh validation request');
  await act(async () => {
    fixture.validations[1].reject(
      Object.assign(new Error('Open Path does not exist: /missing'), {
        data: { code: 'path_not_found' },
      })
    );
    try {
      await fixture.validations[1].promise;
    } catch {
      // The component owns the rejection.
    }
    await Promise.resolve();
  });
  assert.equal(findButton(rendered.renderer, 'Go to'), undefined);
  assert.equal(rendered.renderer.root.findAllByProps({ id: 'explorer-path-suggestion' }).length, 0);
  assert.equal(
    rendered.renderer.root.findByProps({ id: 'explorer-error' }).props.children,
    'Nothing exists at this path. Check the spelling, or paste the folder that should contain it.'
  );
  assert.equal(fixture.navigations.length, 0);
  rendered.renderer.unmount();
}

async function testPaginationUsesHostNextOffset() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  await resolveRead(
    fixture.reads[0],
    page('/x', ['first.txt'], { hasMore: true, nextOffset: 17, query: 'needle' })
  );
  await act(async () => findButton(rendered.renderer, 'Load next 100').props.onClick());
  assert.equal(fixture.reads.at(-1).request.offset, 17, 'Host next_offset owns pagination');
  rendered.renderer.unmount();
}

async function testFolderAccessErrorPreservesGuidanceAndRetry() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  const error = Object.assign(new Error('permission denied'), {
    data: {
      code: 'folder_access_denied',
      path: '/protected',
      platform: 'darwin',
      reason: 'eperm',
    },
  });
  await rejectRead(fixture.reads[0], error);
  const card = rendered.renderer.root.findByProps({
    'data-testid': 'oysterun-folder-access-card',
  });
  assert(card, 'structured macOS denial renders the original guidance card');
  assert.equal(rendered.renderer.root.findAllByProps({ id: 'explorer-error' }).length, 0);
  await act(async () => findButton(rendered.renderer, 'Open System Settings').props.onClick());
  assert.equal(fixture.permissionOpens.length, 1);
  await act(async () => findButton(rendered.renderer, 'Retry').props.onClick());
  assert.equal(fixture.reads.length, 2, 'Retry repeats the current folder read');
  rendered.renderer.unmount();
}

async function testCreateGuardRejectsSameTurnDuplicate() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  await resolveRead(fixture.reads[0], page('/x', ['plain.txt']));
  await act(async () => rendered.ref.current.openCreateFolder());
  const input = rendered.renderer.root.findByProps({ id: 'browse-create-folder-input' });
  await act(async () => input.props.onChange({ target: { value: 'one-folder' } }));
  const create = findButton(rendered.renderer, 'Create Folder');
  await act(async () => {
    create.props.onClick();
    create.props.onClick();
    await Promise.resolve();
  });
  assert.equal(fixture.creates.length, 1, 'same-turn duplicate create is suppressed');
  rendered.renderer.unmount();
}

async function testConfigBadgeRequiresExplicitBooleanTrue() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  await resolveRead(fixture.reads[0], {
    ...page('/x', []),
    entries: [
      {
        kind: 'directory',
        name: 'true-config',
        path: '/x/true-config',
        has_oysterun_config: true,
      },
      {
        kind: 'directory',
        name: 'string-false',
        path: '/x/string-false',
        has_oysterun_config: 'false',
      },
      { kind: 'directory', name: 'missing', path: '/x/missing' },
    ],
  });
  const icons = rendered.renderer.root.findAll((node) =>
    Boolean(node.props['data-oysterun-browse-icon-kind'])
  );
  assert.deepEqual(
    icons.map((node) => node.props['data-oysterun-browse-icon-kind']),
    ['oysterun_config', 'folder', 'folder']
  );
  rendered.renderer.unmount();
}

// P786 (P449 C02): a failed Copy Demo Agent is only a page-top error notice; the dialog stays open with no
// in-dialog error box, and the in-dialog field check ("Folder name required", B10) stays.
async function testCopyDemoAgentFailureUsesTopNoticeOnly() {
  const fixture = createFixture();
  fixture.adapter.copyDemoAgent = async () => {
    throw new Error('Demo agent copy failed');
  };
  const rendered = await renderFixture(fixture);
  await resolveRead(fixture.reads[0], page('/x', ['plain.txt']));
  await act(async () => rendered.ref.current.openCreateFolder());
  const before = shellNotices.length;
  await act(async () => {
    findButton(rendered.renderer, 'Copy Demo Agent').props.onClick();
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.deepEqual(JSON.parse(JSON.stringify(shellNotices.slice(before))), [{ message: 'Demo agent copy failed', options: { error: true } }]);
  assert.deepEqual(fixture.notifications, [], 'no second publisher for the same error');
  assert.equal(rendered.renderer.root.findAllByProps({ id: 'browse-create-folder-input' }).length, 1, 'the dialog stays open');
  assert.equal(rendered.renderer.root.findAllByProps({ className: 'error-box' }).length, 0, 'no in-dialog error box');
  await act(async () => findButton(rendered.renderer, 'Create Folder').props.onClick());
  const fieldErrors = rendered.renderer.root.findAllByProps({ className: 'error-box' });
  assert.equal(fieldErrors.length, 1);
  assert.equal(fieldErrors[0].props.children, 'Folder name required');
  assert.equal(fixture.creates.length, 0);
  assert.equal(shellNotices.length, before + 1, 'the field check is not a page-top notice');
  rendered.renderer.unmount();
}

async function testFolderDialogErrorCancelAndCreate() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  await resolveRead(fixture.reads[0], page('/x', ['plain.txt']));
  await act(async () => rendered.ref.current.openCreateFolder());
  let input = rendered.renderer.root.findByProps({ id: 'browse-create-folder-input' });
  await act(async () => input.props.onChange({ target: { value: 'duplicate' } }));
  await act(async () => findButton(rendered.renderer, 'Create Folder').props.onClick());
  assert.equal(fixture.creates[0].input.parentPath, '/x');
  assert.equal(fixture.creates[0].input.folderName, 'duplicate');
  await act(async () => {
    fixture.creates[0].reject(new Error('Folder already exists'));
    try {
      await fixture.creates[0].promise;
    } catch {
      // The component renders the error.
    }
    await Promise.resolve();
  });
  assert.equal(findButton(rendered.renderer, 'Folder already exists'), undefined);
  assert.equal(
    shellNotices.some(({ message, options }) =>
      message === 'Folder already exists' && options?.error === true
    ),
    true
  );
  await act(async () =>
    rendered.renderer.root.findByProps({ id: 'browse-create-folder-close-btn' }).props.onClick()
  );
  assert.equal(
    rendered.renderer.root.findAllByProps({ id: 'browse-create-folder-input' }).length,
    0
  );

  await act(async () => rendered.ref.current.openCreateFolder());
  input = rendered.renderer.root.findByProps({ id: 'browse-create-folder-input' });
  await act(async () => input.props.onChange({ target: { value: 'created' } }));
  await act(async () => findButton(rendered.renderer, 'Create Folder').props.onClick());
  await act(async () => {
    fixture.creates[1].resolve({ path: '/x/created', folderName: 'created' });
    await fixture.creates[1].promise;
    await Promise.resolve();
  });
  assert.equal(
    rendered.renderer.root.findAllByProps({ id: 'browse-create-folder-input' }).length,
    0
  );
  assert.equal(
    fixture.reads.at(-1).request.path,
    '/x',
    'successful create refreshes current folder'
  );
  rendered.renderer.unmount();
}

async function testPreviewAndComposerReceiveExactContext() {
  const fixture = createFixture();
  const rendered = await renderFixture(fixture);
  await resolveRead(fixture.reads[0], page('/x', ['plain.txt']));
  const primary = rendered.renderer.root.findByProps({
    'data-testid': 'oysterun-browse-row-file-primary',
  });
  await act(async () => primary.props.onClick());
  assert.deepEqual(fixture.previews, [{ context: fixture.context, path: '/x/plain.txt' }]);

  const menu = rendered.renderer.root.findByProps({ 'data-testid': 'oysterun-browse-row-menu' });
  await act(async () => {
    menu.props.onClick({ clientX: 10, clientY: 20, preventDefault() {}, stopPropagation() {} });
    await Promise.resolve();
  });
  let menuStyle = rendered.renderer.root.findByProps({ id: 'browse-context-menu' }).props.style;
  assert.equal(menuStyle.left, 16);
  assert.equal(menuStyle.top, 26);
  assert.equal(menuStyle.visibility, 'visible');
  await act(async () => {
    menu.props.onClick({ clientX: 1270, clientY: 790, preventDefault() {}, stopPropagation() {} });
    await Promise.resolve();
  });
  menuStyle = rendered.renderer.root.findByProps({ id: 'browse-context-menu' }).props.style;
  assert.equal(menuStyle.left, 1094);
  assert.equal(menuStyle.top, 663.328125);
  assert.equal(menuStyle.visibility, 'visible');
  const insert = rendered.renderer.root.findByProps({
    'data-testid': 'oysterun-browse-context-insert-path',
  });
  await act(async () => insert.props.onClick());
  assert.deepEqual(fixture.inserts, [{ context: fixture.context, path: '/x/plain.txt' }]);
  rendered.renderer.unmount();
}

async function testSurfaceLoadsStableSessionRootBeforeDeepLinkAndNavigation() {
  const folderReads = [];
  const navigations = [];
  const remembered = [];
  let pathname = '/app/sessions/session-a/explorer';
  let routeSearch =
    'path=%2Froot-a%2Fdeep&q=needle&return_path=%2Fapp%2Fsessions%2Fsession-a%2Fchat&focus_event_id=%24focus-a';
  let explorerProps = null;

  const FakeExplorerView = React.forwardRef((props, ref) => {
    explorerProps = props;
    React.useImperativeHandle(ref, () => ({ openCreateFolder() {} }));
    return React.createElement('div', { 'data-testid': 'surface-explorer-view' });
  });
  const routeModule = {
    useLocation: () => ({ pathname, search: routeSearch ? `?${routeSearch}` : '' }),
    useNavigate: () => (target, options) => navigations.push({ options, target }),
    useSearchParams: () => [new URLSearchParams(routeSearch)],
  };
  const hostModule = {
    getOysterunCurrentSessionFolder: () => {
      const pending = deferred();
      folderReads.push(pending);
      return pending.promise;
    },
    getOysterunHostSessionChatPath: () => null,
    getOysterunHostSessionIdFromPathname: (value) =>
      value.match(/^\/app\/sessions\/([^/]+)\/explorer$/)?.[1] ?? null,
    getOysterunRouteCPathMemory: () => ({ explorerPath: '/remembered' }),
    rememberOysterunRouteCExplorerPath: (value) => remembered.push(value),
    requestOysterunSessionSurface: async () => ({}),
  };
  const { ExplorerSurface } = compileModule(
    resolve(webRoot, 'src/oysterun/surfaces/explorer/ExplorerSurface.tsx'),
    {
      '../../explorer': {
        ExplorerView: FakeExplorerView,
        buildFolderSessionsUrl: (folder, returnPath) =>
          `/app/folder-sessions?${new URLSearchParams({ folder, return_path: returnPath })}`,
      },
      '../../OysterunPageTitle': { OYSTERUN_CHAT_TITLE_STYLE: {} },
      '../../OysterunControls': controls,
      '../../OysterunHostClient': hostModule,
      '../../oysterunUserError': {
        oysterunHostActionErrorText: formatHostActionError,
        oysterunTranslateUserError: translateHostErrorToUserMessage,
      },
      '../../OysterunShellNotice': { showOysterunShellNotice() {} },
      '../SessionSurfaceStatus': {
        SessionSurfaceStatus: () =>
          React.createElement('div', {
            'data-testid': 'surface-status',
          }),
      },
      './ExplorerHostAdapter': { createExplorerHostAdapter: () => ({}) },
      './ExplorerSurface.css': {},
      'react-router-dom': routeModule,
    }
  );

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(ExplorerSurface));
    await Promise.resolve();
  });
  assert.equal(folderReads.length, 1, 'deep link must still read the stable Session folder');
  assert.equal(explorerProps, null, 'surface waits for stable Session-folder identity');
  const initialLoadingShell = renderer.root.findByProps({
    'data-oysterun-explorer-route-state': 'loading',
  });
  assert.equal(
    initialLoadingShell.props.className,
    'oysterun-session-surface oysterun-explorer-surface',
    'loading keeps the full Explorer route shell instead of an intrinsic-width error node'
  );
  const initialLoadingState = renderer.root.findByProps({
    className: 'oysterun-explorer-route-state',
  });
  assert.equal(initialLoadingState.props['data-error'], 'false');
  assert.equal(initialLoadingState.props.children, 'Loading Explorer...');
  assert.equal(
    renderer.root.findByProps({ 'data-testid': 'oysterun-explorer-add-folder' }).props.disabled,
    true,
    'create stays visibly present but disabled until the Session folder resolves'
  );

  pathname = '/app/sessions/session-b/explorer';
  routeSearch =
    'path=%2Froot-b%2Fdeep&q=needle-b&return_path=%2Fapp%2Fsessions%2Fsession-b%2Fchat&focus_event_id=%24focus-b';
  await act(async () => {
    renderer.update(React.createElement(ExplorerSurface));
    await Promise.resolve();
  });
  assert.equal(folderReads.length, 2, 'Session change starts its own root lookup');
  await act(async () => {
    folderReads[0].resolve('/root-a');
    await folderReads[0].promise;
    await Promise.resolve();
  });
  assert.equal(explorerProps, null, 'late prior-Session root cannot mount the new surface');
  await act(async () => {
    folderReads[1].resolve('/root-b');
    await folderReads[1].promise;
    await Promise.resolve();
  });
  assert.equal(explorerProps.initialPath, '/root-b/deep');
  assert.equal(explorerProps.initialQuery, 'needle-b');
  assert.equal(explorerProps.homePath, '/', 'baseline breadcrumb remains absolute from Home');
  assert.equal(explorerProps.context.sessionId, 'session-b');
  assert.equal(explorerProps.context.returnPath, '/app/sessions/session-b/chat');
  assert.equal(explorerProps.context.focusEventId, '$focus-b');

  explorerProps.callbacks.rememberPath('/root-b/next');
  explorerProps.callbacks.navigate({
    path: '/root-b/next',
    query: 'next-query',
    history: 'push',
  });
  assert.deepEqual(remembered, ['/root-b/next']);
  const target = new URL(navigations.at(-1).target, window.location.origin);
  assert.equal(target.pathname, '/app/sessions/session-b/explorer');
  assert.equal(target.searchParams.get('path'), '/root-b/next');
  assert.equal(target.searchParams.get('q'), 'next-query');
  assert.equal(target.searchParams.get('return_path'), '/app/sessions/session-b/chat');
  assert.equal(target.searchParams.get('focus_event_id'), '$focus-b');
  assert.equal(navigations.at(-1).options.replace, false);

  const sessionFileOpenStart = navigations.length;
  explorerProps.callbacks.openFilePreview('/root-b/docs/readme.md', explorerProps.context, {
    parentPath: '/root-b/docs',
  });
  assert.equal(navigations.length, sessionFileOpenStart + 2);
  const sessionParent = new URL(navigations.at(-2).target, window.location.origin);
  assert.equal(sessionParent.pathname, '/app/sessions/session-b/explorer');
  assert.equal(sessionParent.searchParams.get('path'), '/root-b/docs');
  assert.equal(sessionParent.searchParams.get('q'), null, 'parent Explorer clears the path field');
  assert.equal(sessionParent.searchParams.get('return_path'), '/app/sessions/session-b/chat');
  assert.equal(sessionParent.searchParams.get('focus_event_id'), '$focus-b');
  const sessionPreview = new URL(navigations.at(-1).target, window.location.origin);
  assert.equal(sessionPreview.pathname, '/app/sessions/session-b/file-preview');
  assert.equal(sessionPreview.searchParams.get('path'), '/root-b/docs/readme.md');
  assert.equal(
    sessionPreview.searchParams.get('return_path'),
    `${sessionParent.pathname}${sessionParent.search}`
  );
  assert.equal(
    navigations.at(-1).options.state.oysterunPreviewReturnViaHistory,
    true,
    'Preview Back returns through the immediately preceding parent history entry'
  );

  routeSearch = '';
  await act(async () => {
    renderer.update(React.createElement(ExplorerSurface));
    await Promise.resolve();
  });
  assert.equal(
    explorerProps.initialPath,
    '/root-b/deep',
    'a pathless Back entry keeps the path captured for this mounted session instead of a later remembered child path'
  );

  pathname = '/app/sessions/session-c/explorer';
  routeSearch = '';
  await act(async () => {
    renderer.update(React.createElement(ExplorerSurface));
    await Promise.resolve();
  });
  assert.equal(folderReads.length, 3);
  await act(async () => {
    folderReads[2].reject(new Error('Folder lookup failed'));
    try {
      await folderReads[2].promise;
    } catch {
      // The surface owns the rejection.
    }
    await Promise.resolve();
  });
  const errorShell = renderer.root.findByProps({
    'data-oysterun-explorer-route-state': 'error',
  });
  assert.equal(errorShell.props.className, 'oysterun-session-surface oysterun-explorer-surface');
  const errorState = renderer.root.findByProps({ className: 'oysterun-explorer-route-state' });
  assert.equal(errorState.props['data-error'], 'true');
  assert.equal(errorState.props.children, 'Folder lookup failed');
  assert.equal(
    renderer.root.findAllByProps({ className: 'oysterun-explorer-error' }).length,
    0,
    'route loading and folder failures never regress to the collapsed legacy node'
  );
  renderer.unmount();
}

async function testStandaloneExplorerAndFolderPickerExportedConsumers() {
  let pathname = '/app/explorer';
  let routeSearch =
    'path=%2Ffixture%2Fdeep&q=needle&return_path=%2Fapp%2Fsessions%3Ffrom%3Dexplorer';
  let explorerProps = null;
  const navigations = [];
  const assignments = [];
  const replacements = [];
  window.location.assign = (value) => assignments.push(value);
  window.location.replace = (value) => replacements.push(value);

  const FakeExplorerView = React.forwardRef((props, ref) => {
    explorerProps = props;
    React.useImperativeHandle(ref, () => ({ openCreateFolder() {} }));
    return React.createElement('div', { 'data-testid': 'standalone-explorer-view' });
  });
  const routeModule = {
    useLocation: () => ({ pathname, search: routeSearch ? `?${routeSearch}` : '' }),
    useNavigate: () => (target, options) => navigations.push({ target, options }),
    useSearchParams: () => [new URLSearchParams(routeSearch)],
  };
  const hostModule = {
    getOysterunRouteCPathMemory: () => ({ explorerPath: '/remembered' }),
    rememberOysterunRouteCExplorerPath: () => {},
    requestOysterunSessionSurface: async (path) =>
      path === '/agents/catalog'
        ? { roots: { default: '/fixture', home: '/Users/tester' } }
        : { resolved_default_browse_path: '/fixture', home_path: '/Users/tester' },
  };
  const surfaces = compileModule(
    resolve(webRoot, 'src/oysterun/surfaces/explorer/StandaloneBrowseSurfaces.tsx'),
    {
      '../../explorer': {
        ExplorerView: FakeExplorerView,
        buildFolderSessionsUrl: (folder, returnPath) =>
          `/app/folder-sessions?${new URLSearchParams({ folder, return_path: returnPath })}`,
      },
      '../../OysterunControls': controls,
      '../../OysterunHostClient': hostModule,
      '../../oysterunUserError': {
        oysterunHostActionErrorText: formatHostActionError,
        oysterunTranslateUserError: translateHostErrorToUserMessage,
      },
      '../../OysterunShellNotice': { showOysterunShellNotice() {} },
      '../SessionSurfaceStatus': { SessionSurfaceStatus: () => React.createElement('div') },
      // P421: Explorer starts with the shared sidebar toggle; no ☰ menu.
      '../../OysterunSessionSwitcher': {
        OysterunPageSidebarToggle: () =>
          React.createElement('button', { 'aria-label': 'Open sidebar' }),
      },
      './ExplorerHostAdapter': { createExplorerHostAdapter: () => ({}) },
      './FolderSessionsEntry': { folderHasRetainedHistory: async () => true },
      './ExplorerSurface.css': {},
      './StandaloneBrowseSurfaces.css': {},
      'react-router-dom': routeModule,
    }
  );
  assert.equal(surfaces.isStandaloneBrowseAppPath('/app/explorer'), true);
  assert.equal(surfaces.isStandaloneBrowseAppPath('/app/folder-picker/'), true);
  assert.equal(surfaces.isStandaloneBrowseAppPath('/app/explorer/extra'), false);

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(surfaces.StandaloneExplorerSurface));
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(explorerProps.initialPath, '/fixture/deep');
  assert.equal(explorerProps.initialQuery, 'needle');
  assert.equal(explorerProps.absoluteBreadcrumbs, true);
  assert.deepEqual(
    Array.from(
      modelModule.buildExplorerBreadcrumbs('/Users/demo/fixture', '/Users/demo', true),
      (c) => c.label
    ),
    ['Home', 'Users', 'demo', 'fixture']
  );
  assert.equal(
    explorerProps.context.sessionId,
    '',
    'standalone Explorer must not invent a Session'
  );
  assert.equal(explorerProps.context.origin, 'standalone');
  assert.equal(explorerProps.context.returnPath, '/app/sessions?from=explorer');
  explorerProps.callbacks.navigate({ path: '/fixture/next', query: 'two', history: 'push' });
  let target = new URL(navigations.at(-1).target, window.location.origin);
  assert.equal(target.pathname, '/app/explorer');
  assert.equal(target.searchParams.get('path'), '/fixture/next');
  assert.equal(target.searchParams.get('q'), 'two');
  assert.equal(target.searchParams.get('return_path'), '/app/sessions?from=explorer');
  explorerProps.callbacks.openSessionSetup('/fixture/agent');
  assert.equal(navigations.at(-1).target, '/app/session-setup?folder=%2Ffixture%2Fagent');
  assert.equal(assignments.length, 0, 'Session Setup stays in the current document');
  await explorerProps.callbacks.openFolderStart('/fixture/agent');
  target = new URL(navigations.at(-1).target, window.location.origin);
  assert.equal(target.pathname, '/app/folder-sessions');
  assert.equal(target.searchParams.get('folder'), '/fixture/agent');
  assert.equal(
    target.searchParams.get('return_path'),
    `${pathname}?${routeSearch}`,
    'Folder Sessions keeps the same Router return path'
  );
  explorerProps.callbacks.openFilePreview('/fixture/readme.md');
  assert.equal(assignments.length, 0, 'Preview must not add a document navigation');
  target = new URL(navigations.at(-1).target, window.location.origin);
  assert.equal(target.pathname, '/app/file-preview');
  assert.equal(target.searchParams.get('path'), '/fixture/readme.md');
  assert.equal(target.searchParams.get('return_path'), `${pathname}?${routeSearch}`);
  const standaloneFileOpenStart = navigations.length;
  explorerProps.callbacks.openFilePreview('/fixture/docs/readme.md', explorerProps.context, {
    parentPath: '/fixture/docs',
  });
  assert.equal(navigations.length, standaloneFileOpenStart + 2);
  const standaloneParent = new URL(navigations.at(-2).target, window.location.origin);
  assert.equal(standaloneParent.pathname, '/app/explorer');
  assert.equal(standaloneParent.searchParams.get('path'), '/fixture/docs');
  assert.equal(
    standaloneParent.searchParams.get('q'),
    null,
    'parent Explorer clears the path field'
  );
  assert.equal(standaloneParent.searchParams.get('return_path'), '/app/sessions?from=explorer');
  const standalonePreview = new URL(navigations.at(-1).target, window.location.origin);
  assert.equal(standalonePreview.pathname, '/app/file-preview');
  assert.equal(standalonePreview.searchParams.get('path'), '/fixture/docs/readme.md');
  assert.equal(
    standalonePreview.searchParams.get('return_path'),
    `${standaloneParent.pathname}${standaloneParent.search}`
  );
  assert.equal(navigations.at(-1).options.state.oysterunPreviewReturnViaHistory, true);
  renderer.unmount();

  pathname = '/app/folder-picker';
  routeSearch =
    'target=create-agent-folder&path=%2Ffixture&q=agent&return_path=%2Fapp%2Fsession-setup%3Fsource_session_id%3Dold%26resume%3D1';
  explorerProps = null;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(surfaces.FolderPickerSurface));
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(explorerProps.consumer, 'folder-picker');
  assert.equal(explorerProps.pickerTarget, 'create-agent-folder');
  assert.equal(explorerProps.initialPath, '/fixture');
  assert.equal(explorerProps.initialQuery, 'agent');
  explorerProps.onSelectFolder('/fixture/chosen');
  target = new URL(navigations.at(-1).target, window.location.origin);
  assert.equal(target.pathname, '/app/session-setup');
  assert.equal(
    target.searchParams.get('source_session_id'),
    null,
    'original selection starts clean Session Setup'
  );
  assert.equal(target.searchParams.get('resume'), null);
  assert.equal(target.searchParams.get('folder'), '/fixture/chosen');
  const pickerBack = renderer.root.findByProps({ 'aria-label': 'Return to previous page' });
  pickerBack.props.onClick();
  assert.equal(
    navigations.at(-1).target,
    '/app/session-setup?source_session_id=old&resume=1',
    'folder-picker cancel returns through React Router'
  );
  explorerProps.callbacks.navigate({ path: '/fixture/child', query: 'x', history: 'replace' });
  target = new URL(navigations.at(-1).target, window.location.origin);
  assert.equal(target.pathname, '/app/folder-picker');
  assert.equal(target.searchParams.get('target'), 'create-agent-folder');
  assert.equal(
    target.searchParams.get('return_path'),
    '/app/session-setup?source_session_id=old&resume=1'
  );
  assert.equal(navigations.at(-1).options.replace, true);
  renderer.unmount();

  routeSearch =
    'target=host-default-browse-path&path=%2Ffixture&return_path=https%3A%2F%2Fevil.example%2Fapp%2Fsettings';
  explorerProps = null;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(surfaces.FolderPickerSurface));
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(
    explorerProps.context.returnPath,
    null,
    'cross-origin global return must fail closed'
  );
  explorerProps.onSelectFolder('/fixture/default');
  target = new URL(navigations.at(-1).target, window.location.origin);
  assert.equal(target.pathname, '/app/settings');
  assert.equal(target.searchParams.get('folder_picker_path'), '/fixture/default');
  renderer.unmount();
  assert.deepEqual(assignments, [], 'all Explorer and picker transitions keep document identity');
  assert.deepEqual(replacements, []);
}

async function testBothPickerConsumersSelectionPagingAndFailure() {
  for (const pickerTarget of ['create-agent-folder', 'host-default-browse-path']) {
    const fixture = createFixture();
    const selections = [];
    const { renderer } = await renderFixture(fixture, {
      consumer: 'folder-picker',
      pickerTarget,
      context: { ...fixture.context, origin: 'standalone', sessionId: '' },
      onSelectFolder: (value) => selections.push(value),
      initialQuery: 'needle',
    });
    await resolveRead(
      fixture.reads[0],
      page('/x', ['needle-one/', 'needle.txt'], { hasMore: true, nextOffset: 125 })
    );
    await act(async () =>
      renderer.root
        .findByProps({ 'data-testid': 'oysterun-folder-picker-use-current-folder' })
        .props.onClick()
    );
    await act(async () =>
      renderer.root
        .findByProps({ 'data-testid': 'oysterun-folder-picker-row-use-this-folder' })
        .props.onClick()
    );
    assert.deepEqual(selections, ['/x', '/x/needle-one']);
    await act(async () => findButton(renderer, 'Load next 100').props.onClick());
    assert.equal(fixture.reads[1].request.offset, 125);
    assert.equal(fixture.reads[1].request.query, 'needle');
    await resolveRead(fixture.reads[1], page('/x', ['needle-two/', 'hidden.txt']));
    assert.deepEqual(visibleEntryPaths(renderer), ['/x/needle-one', '/x/needle-two']);
    await act(async () =>
      renderer.root
        .findAllByProps({ 'data-testid': 'oysterun-browse-row-directory-primary' })[0]
        .props.onClick()
    );
    assert.equal(fixture.reads.at(-1).request.path, '/x/needle-one');
    assert.equal(fixture.reads.at(-1).request.query, '');
    await rejectRead(fixture.reads.at(-1), new Error('Host directory read failed'));
    assert.equal(shellNotices.at(-1).message, 'Host directory read failed');
    assert.equal(shellNotices.at(-1).options.error, true);
    assert.equal(findButton(renderer, 'Open System Settings'), undefined);
    renderer.unmount();
  }
}

async function testStandaloneOriginalRootDefaultsAndUnavailableRoot() {
  let params = new URLSearchParams();
  let roots = { default: '/default', home: '/home' };
  let remembered = '';
  let explorerProps = null;
  const rootNotices = [];
  const surfaces = compileModule(
    resolve(webRoot, 'src/oysterun/surfaces/explorer/StandaloneBrowseSurfaces.tsx'),
    {
      'react-router-dom': {
        useLocation: () => ({ pathname: '/app/explorer', search: params.toString() }),
        useNavigate: () => () => {},
        useSearchParams: () => [params],
      },
      '../../explorer': {
        ExplorerView: React.forwardRef((props, _ref) => {
          explorerProps = props;
          return React.createElement('div');
        }),
      },
      '../../OysterunControls': controls,
      '../../OysterunHostClient': {
        getOysterunRouteCPathMemory: () => ({ explorerPath: remembered }),
        rememberOysterunRouteCExplorerPath() {},
        requestOysterunSessionSurface: async (path) => {
          if (path !== '/agents/catalog') return {};
          if (roots instanceof Error) throw roots;
          return { roots };
        },
        oysterunHostPageErrorText: (reason) => (reason instanceof Error ? reason.message : String(reason)),
      },
      '../../oysterunUserError': {
        oysterunHostActionErrorText: formatHostActionError,
        oysterunTranslateUserError: translateHostErrorToUserMessage,
      },
      '../../OysterunShellNotice': {
        showOysterunShellNotice(message, options) {
          rootNotices.push({ message, options });
        },
      },
      './FolderSessionsEntry': { folderHasRetainedHistory: async () => false },
      '../SessionSurfaceStatus': { SessionSurfaceStatus: () => null },
      // P421: Explorer starts with the shared sidebar toggle; no ☰ menu.
      '../../OysterunSessionSwitcher': {
        OysterunPageSidebarToggle: () =>
          React.createElement('button', { 'aria-label': 'Open sidebar' }),
      },
      './ExplorerHostAdapter': { createExplorerHostAdapter: () => ({}) },
      './ExplorerSurface.css': {},
      './StandaloneBrowseSurfaces.css': {},
    }
  );
  async function mount() {
    explorerProps = null;
    let renderer;
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(surfaces.StandaloneExplorerSurface));
      await Promise.resolve();
      await Promise.resolve();
    });
    return renderer;
  }
  let renderer = await mount();
  assert.equal(explorerProps.initialPath, '/default');
  renderer.unmount();
  roots = { home: '/home-only' };
  renderer = await mount();
  assert.equal(explorerProps.initialPath, '/home-only');
  renderer.unmount();
  roots = {};
  renderer = await mount();
  assert.equal(explorerProps, null, 'missing catalog roots must not invent a / browse root');
  // P786 (Owner 2026-12-08 "the msg box on the top"): no banner and no full-page error; one page-top error notice
  // and a blank content area.
  const assertTopNoticeOnly = (tree, message) => {
    assert.equal(tree.root.findAllByProps({ className: 'oysterun-explorer-route-state' }).length, 0, 'no full-page state');
    assert.equal(tree.root.findAllByProps({ className: 'oysterun-explorer-banner' }).length, 0, 'no banner');
    assert.equal(tree.root.findAll((node) => typeof node.children?.[0] === 'string' && node.children[0] === message).length, 0, 'the error text is not in the page');
    assert.deepEqual(JSON.parse(JSON.stringify(rootNotices.splice(0))), [{ message, options: { error: true } }]);
  };
  assertTopNoticeOnly(renderer, 'Default Browse Root is unavailable.');
  renderer.unmount();
  roots = new Error('Host catalog read failed');
  renderer = await mount();
  assertTopNoticeOnly(renderer, 'Host catalog read failed');
  renderer.unmount();
  params = new URLSearchParams('target=host-default-browse-path');
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(surfaces.FolderPickerSurface));
    await Promise.resolve();
    await Promise.resolve();
  });
  assertTopNoticeOnly(renderer, 'Host catalog read failed');
  renderer.unmount();
  params = new URLSearchParams();
  rootNotices.splice(0);
  // P581: the Host-wide Explorer ignores the Session's In-Chat Explorer memory
  // and reopens at its own last location.
  roots = { default: '/default', home: '/home' };
  remembered = '/remembered';
  renderer = await mount();
  assert.equal(explorerProps.initialPath, '/default');
  explorerProps.callbacks.rememberPath('/default/own');
  renderer.unmount();
  renderer = await mount();
  assert.equal(explorerProps.initialPath, '/default/own');
  renderer.unmount();
  params = new URLSearchParams('path=%2Fexplicit&q=needle');
  renderer = await mount();
  assert.equal(explorerProps.initialPath, '/explicit');
  assert.equal(explorerProps.initialQuery, 'needle');
  assert.equal(explorerProps.absoluteBreadcrumbs, true);
  assert.deepEqual(
    Array.from(
      modelModule.buildExplorerBreadcrumbs('/Users/demo/fixture', '/Users/demo', true),
      (c) => c.label
    ),
    ['Home', 'Users', 'demo', 'fixture']
  );
  renderer.unmount();
}

async function testSettingsPickerOriginalHeaderCreateAction() {
  for (const pickerTarget of ['create-agent-folder', 'host-default-browse-path']) {
    const fixture = createFixture();
    const { renderer } = await renderFixture(fixture, {
      consumer: 'folder-picker',
      pickerTarget,
      context: { ...fixture.context, origin: 'standalone', sessionId: '' },
      onSelectFolder() {},
    });
    await resolveRead(fixture.reads[0], page('/x', ['child/']));
    const controls = renderer.root.findAllByProps({
      'data-testid': 'oysterun-folder-picker-add-folder',
    });
    assert.equal(controls.length, pickerTarget === 'host-default-browse-path' ? 1 : 0);
    if (controls.length) {
      await act(async () => controls[0].props.onClick());
      assert.equal(renderer.root.findByProps({ id: 'browse-create-folder-input' }).props.value, '');
    }
    renderer.unmount();
  }
}

async function testPickerOriginalMenusAndPathLikeFilter() {
  for (const pickerTarget of ['create-agent-folder', 'host-default-browse-path']) {
    const fixture = createFixture();
    const { renderer } = await renderFixture(fixture, {
      consumer: 'folder-picker',
      pickerTarget,
      context: { ...fixture.context, origin: 'standalone', sessionId: '' },
      onSelectFolder() {},
    });
    await resolveRead(fixture.reads[0], page('/x', ['child/', 'file.txt']));
    assert.deepEqual(visibleEntryPaths(renderer), ['/x/child']);
    const menus = renderer.root.findAllByProps({ 'data-testid': 'oysterun-browse-row-menu' });
    assert.equal(
      menus.length,
      0,
      `${pickerTarget}: original picker row has no secondary menu callback`
    );
    await act(async () =>
      renderer.root
        .findByProps({ id: 'picker-search-input' })
        .props.onChange({ target: { value: '/needle' } })
    );
    await timerScheduler.flush();
    assert.equal(fixture.validations.length, 0, 'picker treats path-shaped input as name filter');
    assert.equal(fixture.reads.at(-1).request.query, '/needle');
    renderer.unmount();
  }
}

async function testFilesystemRootHomeRemainsActionableWithoutParent() {
  const fixture = createFixture();
  const mounted = await renderFixture(fixture, {
    initialPath: '/',
    homePath: '/home/task',
    absoluteBreadcrumbs: true,
  });
  await resolveRead(fixture.reads[0], page('/', [], { parent: null }));
  const parent = mounted.renderer.root.findByProps({ id: 'explorer-back-btn' });
  assert.equal(parent.props.disabled, true);
  await act(async () => parent.props.onClick());
  assert.equal(fixture.navigations.length, 0, 'absent parent cannot navigate');
  const breadcrumbs = mounted.renderer.root.findByProps({ id: 'explorer-breadcrumbs' });
  const home = breadcrumbs.findByProps({ className: 'crumb-btn' });
  assert.equal(home.type, 'button', 'original root keeps Home actionable');
  await act(async () => home.props.onClick());
  assert.equal(fixture.navigations.at(-1).path, '/home/task');
  assert.equal(fixture.navigations.at(-1).history, 'push');
  await act(async () => mounted.renderer.unmount());
}

const tests = [
  testFilesystemRootHomeRemainsActionableWithoutParent,
  testBothPickerConsumersSelectionPagingAndFailure,
  testStandaloneOriginalRootDefaultsAndUnavailableRoot,
  testSettingsPickerOriginalHeaderCreateAction,
  testPickerOriginalMenusAndPathLikeFilter,
  testLatePageSuccessCannotReplaceNewRoute,
  testLatePageFailureCannotSetNewRouteError,
  testUnmountAbortsPageRequest,
  testIdentityRerenderAndRapidPropNavigation,
  testLocalNavigationPropEchoKeepsActiveRead,
  testFilterSettlingAndAppendPagination,
  testCompositionDefersFilterUntilCompositionEnds,
  testPathValidationRejectsStaleResponseAndUsesValidatedPath,
  testValidatedFileOpensPreviewFromCanonicalParent,
  testPathValidationShowsStableEnglishErrors,
  testSubmittedInvalidPathClearsGoSuggestion,
  testPaginationUsesHostNextOffset,
  testFolderAccessErrorPreservesGuidanceAndRetry,
  testCreateGuardRejectsSameTurnDuplicate,
  testConfigBadgeRequiresExplicitBooleanTrue,
  testFolderDialogErrorCancelAndCreate,
  testCopyDemoAgentFailureUsesTopNoticeOnly,
  testPreviewAndComposerReceiveExactContext,
  testSurfaceLoadsStableSessionRootBeforeDeepLinkAndNavigation,
  testStandaloneExplorerAndFolderPickerExportedConsumers,
];

const testFilter = process.env.P273_TEST_FILTER;
const selectedTests = testFilter ? tests.filter((test) => test.name === testFilter) : tests;
assert.ok(selectedTests.length, `No P273 Explorer test matched ${testFilter}`);

for (const test of selectedTests) {
  await test();
  process.stdout.write(`PASS ${test.name}\n`);
}

process.stdout.write('PASS P273 Explorer component behavior and async generation suite\n');
