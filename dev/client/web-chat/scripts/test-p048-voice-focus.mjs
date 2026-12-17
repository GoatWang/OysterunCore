#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hookPath = resolve(webRoot, 'src/oysterun/useOysterunVoiceInputCommittedFocus.ts');
const hookSource = readFileSync(hookPath, 'utf8');
const compiledHook = ts.transpileModule(hookSource, {
  compilerOptions: {
    esModuleInterop: true,
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
  },
  fileName: hookPath,
});
const hookModule = { exports: {} };
vm.runInNewContext(compiledHook.outputText, {
  exports: hookModule.exports,
  module: hookModule,
  require: (id) => {
    if (id === 'react') return React;
    throw new Error(`Unexpected P048 hook dependency: ${id}`);
  },
});

const { useOysterunVoiceInputCommittedFocus } = hookModule.exports;
assert.equal(typeof useOysterunVoiceInputCommittedFocus, 'function');

let controls;
let renderer;
const focusCalls = [];

function Harness({ phase, transaction }) {
  controls = useOysterunVoiceInputCommittedFocus({
    phase,
    transaction,
    commitFocus: (selection) => {
      focusCalls.push({
        readOnly: renderer.root.findByType('editor').props.readOnly,
        selection,
      });
    },
  });
  return React.createElement('editor', { readOnly: phase !== 'idle' });
}

act(() => {
  renderer = TestRenderer.create(
    React.createElement(Harness, { phase: 'transcribing', transaction: 1 })
  );
});
act(() => controls.requestFocus(1, 'selection-after-append'));
assert.equal(focusCalls.length, 0, 'focus must not run while the editor is read-only');

act(() => {
  renderer.update(React.createElement(Harness, { phase: 'idle', transaction: 1 }));
});
assert.deepEqual(focusCalls, [
  {
    readOnly: false,
    selection: 'selection-after-append',
  },
]);

act(() => {
  renderer.update(React.createElement(Harness, { phase: 'idle', transaction: 1 }));
});
assert.equal(focusCalls.length, 1, 'an idle rerender must not repeat focus');

act(() => {
  renderer.update(React.createElement(Harness, { phase: 'transcribing', transaction: 2 }));
});
act(() => controls.requestFocus(1, 'stale-selection'));
act(() => {
  renderer.update(React.createElement(Harness, { phase: 'idle', transaction: 2 }));
});
assert.equal(focusCalls.length, 1, 'a stale transaction must not focus');

act(() => {
  renderer.update(React.createElement(Harness, { phase: 'transcribing', transaction: 3 }));
});
act(() => controls.requestFocus(3, 'cancelled-selection'));
act(() => controls.clearFocusRequest());
act(() => {
  renderer.update(React.createElement(Harness, { phase: 'idle', transaction: 3 }));
});
assert.equal(focusCalls.length, 1, 'a cancelled or failed request must not focus');

act(() => {
  renderer.update(React.createElement(Harness, { phase: 'transcribing', transaction: 4 }));
});
act(() => {
  renderer.update(React.createElement(Harness, { phase: 'idle', transaction: 4 }));
});
assert.equal(
  focusCalls.length,
  1,
  'Send success and failures must not focus when no append-focus request exists'
);

act(() => {
  renderer.update(React.createElement(Harness, { phase: 'transcribing', transaction: 5 }));
});
act(() => controls.requestFocus(5, 'unmounted-selection'));
act(() => renderer.unmount());
assert.equal(focusCalls.length, 1, 'an unmounted editor must not focus');

process.stdout.write('P048 committed Voice Input focus lifecycle tests passed\n');
