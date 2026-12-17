import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/app/pages/client/ClientLayout.tsx', import.meta.url),
  'utf8'
);
const output = ts.transpileModule(source, {
  fileName: 'ClientLayout.tsx',
  compilerOptions: {
    esModuleInterop: true,
    jsx: ts.JsxEmit.React,
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
  },
}).outputText;

let binding = {
  contract: 'routec.host_room_entry.v1',
  matrix_room_ready: false,
  binding_source: 'missing_host_session_route',
};
const matrixClient = { getRoom: (roomId) => (roomId ? { roomId } : undefined) };
const module = { exports: {} };

vm.runInNewContext(output, {
  module,
  exports: module.exports,
  console,
  require(id) {
    if (id === 'react') return React;
    if (id === 'folds') {
      return {
        Box: ({ children, ...props }) => React.createElement('div', props, children),
      };
    }
    if (id === '../../hooks/useMatrixClient') return { useMatrixClient: () => matrixClient };
    if (id === '../../../oysterun/OysterunHostClient') {
      return { getOysterunRouteCRoomEntryBindingProof: () => binding };
    }
    if (id === './RouteCRoomEntry') return { isRouteCRoomEntryTimelineUsable: () => true };
    throw new Error(`Unexpected ClientLayout dependency: ${id}`);
  },
});

const { ClientLayout } = module.exports;
const nav = React.createElement('aside', { 'data-testid': 'cinny-navigation-rail' }, 'Cinny');
const chat = React.createElement('main', { 'data-testid': 'session-chat' }, 'Chat');
const layout = () => React.createElement(ClientLayout, { nav }, chat);
const byTestId = (tree, testId) =>
  tree.root.findAll((node) => node.props['data-testid'] === testId);

test('P289 in-app Session Setup to Chat transition removes the Cinny navigation rail', () => {
  let tree;
  act(() => {
    tree = TestRenderer.create(layout());
  });
  assert.equal(byTestId(tree, 'cinny-navigation-rail').length, 1);

  binding = {
    contract: 'routec.host_room_entry.v1',
    host_session_id: 'setup-started-session',
    matrix_room_id: '!setup-started-session:oysterun.local',
    matrix_room_ready: true,
    binding_source: 'host_scoped_bootstrap',
  };
  act(() => tree.update(layout()));

  assert.equal(byTestId(tree, 'cinny-navigation-rail').length, 0);
  assert.equal(byTestId(tree, 'session-chat').length, 1);
  assert.equal(
    tree.root.findByProps({ 'data-testid': 'oysterun-routec-app-root' }).props[
      'data-oysterun-routec-left-nav-hidden'
    ],
    'true'
  );
  act(() => tree.unmount());
});
