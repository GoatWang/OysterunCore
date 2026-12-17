import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, '../src/app/features/room/RouteCPathAutocomplete.tsx');
const compiled = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
  fileName: sourcePath,
  compilerOptions: {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.React,
    esModuleInterop: true,
  },
}).outputText;

const host = {
  browseCalls: [],
  browseMode: 'empty',
  memory: {
    previewPath: '',
    explorerPath: '',
    recentPaths: ['/workspace/old-recent-project'],
  },
};
const passthrough = ({ children, ...props }) => React.createElement('div', props, children);
const module = { exports: {} };
vm.runInNewContext(compiled, {
  module,
  exports: module.exports,
  require(id) {
    if (id === 'react') return React;
    if (id === 'slate') return { Editor: {}, Transforms: { select() {}, insertText() {} } };
    if (id === 'slate-react') return { ReactEditor: { focus() {} } };
    if (id === 'folds') {
      return {
        Box: passthrough,
        MenuItem: ({ children, ...props }) => React.createElement('button', props, children),
        Text: passthrough,
        Icon: passthrough,
        Icons: { Explore: 'directory', File: 'file', User: 'user' },
        color: { SurfaceVariant: { ContainerActive: '#eee' }, Primary: { Main: '#00f' } },
        config: { borderWidth: { B400: '1px' }, space: { S200: '4px' } },
      };
    }
    if (id === '../../components/editor') {
      return {
        AutocompleteMenu: passthrough,
        OYSTERUN_P185_STALE_AUTOCOMPLETE_RANGE_GUARD: 'enabled',
        isAutocompleteRangeCurrent: () => true,
      };
    }
    if (id === '../../hooks/useMatrixClient') {
      return { useMatrixClient: () => ({ getUserId: () => '@owner:test' }) };
    }
    if (id === '../../hooks/useRoomMembers') return { useRoomMembers: () => [] };
    if (id === '../../utils/keyboard') return { onTabPress() {} };
    if (id === '../../../types/matrix/room') {
      return { Membership: { Join: 'join', Invite: 'invite', Knock: 'knock' } };
    }
    if (id === '../../../oysterun/OysterunHostClient') {
      return {
        getOysterunRouteCMatrixActorRegistry: () => null,
        getOysterunRouteCPathMemory: () => host.memory,
        getOysterunRouteCHostPathRoots: async () => ({ home: '/Users/tester' }),
        getOysterunRouteCHostSessionStatus: async () => ({ cwd: '/workspace/current' }),
        listOysterunRouteCBrowseEntries: async (request) => {
          host.browseCalls.push(request);
          if (host.browseMode === 'error') throw new Error('P46 live browse unavailable');
          if (host.browseMode === 'results') {
            return {
              path: request.path,
              entries: [{
                name: 'live-file.txt',
                path: '/workspace/live-file.txt',
                kind: 'file',
              }],
            };
          }
          return { path: request.path, entries: [] };
        },
      };
    }
    if (id === '../../../oysterun/oysterunUserError') {
      return {
        oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')),
        oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}`,
      };
    }
    throw new Error(`Unexpected dependency ${id}`);
  },
  console,
  Promise,
  Set,
  window: {
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(callback) { callback(); },
  },
  document: { querySelector: () => null },
});

const { RouteCPathAutocomplete } = module.exports;

async function mount(browseMode) {
  host.browseCalls.length = 0;
  host.browseMode = browseMode;
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(RouteCPathAutocomplete, {
        room: { roomId: '!p46:test' },
        editor: {},
        query: { text: '/workspace/old-recent', range: {} },
        requestClose() {},
        requestMemberMode() {},
        requestRefresh() {},
      })
    );
  });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const options = renderer.root.findAll(
    (node) => node.props['data-testid'] === 'oysterun-routec-path-autocomplete-option'
  );
  const statuses = renderer.root.findAll(
    (node) => node.props['data-testid'] === 'oysterun-routec-path-autocomplete-status'
  );
  return {
    renderer,
    options,
    statuses,
    unmount: () => act(() => renderer.unmount()),
  };
}

function assertNoRecentPath(options, state) {
  assert.equal(
    options.some((option) =>
      option.props['data-oysterun-path-value'] === '/workspace/old-recent-project' ||
      option.props['data-oysterun-path-source'] === 'Recent Path'
    ),
    false,
    `stored recent paths stay outside autocomplete when live browse ${state}`
  );
}

test('P46 ignores recent paths when live browse succeeds with no results', async (t) => {
  const view = await mount('empty');
  t.after(view.unmount);
  assertNoRecentPath(view.options, 'is empty');
  assert.equal(view.options.length, 0);
  assert.equal(view.statuses[0]?.props['data-oysterun-path-status'], 'empty');
  assert.ok(host.browseCalls.length > 0, 'the result comes from live Host browsing');
});

test('P46 ignores recent paths when live browse returns options', async (t) => {
  const view = await mount('results');
  t.after(view.unmount);
  assertNoRecentPath(view.options, 'has results');
  assert.ok(view.options.length > 0, 'live browse results remain visible');
  assert.equal(
    view.options.every(
      (option) => option.props['data-oysterun-path-value'] === '/workspace/live-file.txt'
    ),
    true,
    'every rendered option comes from the live result'
  );
});

test('P46 ignores recent paths when live browse fails', async (t) => {
  const view = await mount('error');
  t.after(view.unmount);
  assertNoRecentPath(view.options, 'fails');
  assert.equal(view.options.length, 0);
  assert.equal(view.statuses[0]?.props['data-oysterun-path-status'], 'error');
});
