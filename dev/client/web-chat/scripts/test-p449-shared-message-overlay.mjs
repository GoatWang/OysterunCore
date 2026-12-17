import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import * as refreshIcon from '../../icons/refresh-icon.mjs';
// P781: the Relay traffic-limit helpers (oysterunTrafficLimit.ts); a refused request is not part of this test.
const P781_TRAFFIC_LIMIT_STUB = { OYSTERUN_TRAFFIC_LIMIT_EVENT: 'oysterun-traffic-limit-reached', OYSTERUN_TRAFFIC_LIMIT_MESSAGE: 'Oysterun traffic limit reached.', OYSTERUN_TRAFFIC_LIMIT_TITLE: 'Oysterun traffic limit reached', OYSTERUN_TRAFFIC_LIMIT_TEXT: '', isOysterunTrafficLimitError: () => false, throwIfOysterunTrafficLimit: () => undefined };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const timers = [];
const windowStub = {
  setTimeout(fn, ms) {
    timers.push({ fn, ms });
    return timers.length;
  },
  clearTimeout() {},
};
globalThis.window = windowStub;

function compile(relativePath, dependencies = {}) {
  const sourcePath = path.resolve(root, relativePath);
  const output = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(output, {
    module,
    exports: module.exports,
    window: windowStub,
    require(id) {
      if (id === 'react') return React;
      if (id === 'react-dom') return { createPortal: (node) => node };
      if (id.endsWith('.css')) return {};
      if (id in dependencies) return dependencies[id];
      if (id === './oysterunTrafficLimit' || id === '../../oysterunTrafficLimit') return P781_TRAFFIC_LIMIT_STUB;
      if (id === './TrafficLimitIncreaseLine' || id === '../../TrafficLimitIncreaseLine') return { TrafficLimitIncreaseLine: () => null };
      throw new Error(`Unexpected dependency ${id}`);
    },
  });
  return module.exports;
}

const notice = compile('src/oysterun/OysterunNotice.tsx', {
  '../../../icons/refresh-icon.mjs': refreshIcon,
});
const shell = compile('src/oysterun/OysterunShellNotice.tsx', {
  './OysterunNotice': notice,
});
const overlay = compile('src/oysterun/OysterunOverlay.tsx');

test('notice published before the shell mounts is delivered to the first region', () => {
  shell.showOysterunShellNotice('Update complete before shell mount', {
    persistent: true,
    dedupeKey: 'test:notice-before-shell-mount',
  });
  let tree;
  act(() => {
    tree = TestRenderer.create(
      React.createElement(shell.OysterunShellNoticeRegion, { className: '', errorClassName: '' })
    );
  });
  assert.equal(
    tree.root.findByProps({ className: 'oysterun-notice-message' }).children.join(''),
    'Update complete before shell mount'
  );
  act(() => tree.unmount());
});

test('success expires without clearing an error; ordinary actions repeat after dismissal', () => {
  let tree;
  act(() => {
    tree = TestRenderer.create(
      React.createElement(shell.OysterunShellNoticeRegion, {
        className: '',
        errorClassName: '',
      })
    );
  });
  act(() => shell.showOysterunShellNotice('poll failed', { error: true }));
  assert.equal(timers.length, 0);
  assert.equal(tree.root.findByProps({ role: 'alert' }).children.length, 2);
  act(() => shell.showOysterunShellNotice('poll failed', { error: true }));
  assert.equal(tree.root.findAllByProps({ role: 'alert' }).length, 1);
  act(() => shell.showOysterunShellNotice('Saved.'));
  assert.equal(timers.at(-1).ms, 4000);
  assert.equal(tree.root.findAllByProps({ role: 'alert' }).length, 1);
  assert.equal(tree.root.findAllByProps({ role: 'status' }).length, 1);
  act(() => timers.at(-1).fn());
  assert.equal(tree.root.findAllByProps({ role: 'alert' }).length, 1);
  assert.equal(tree.root.findAllByProps({ role: 'status' }).length, 0);
  act(() => tree.root.findByProps({ 'aria-label': 'Dismiss notice' }).props.onClick());
  act(() => shell.showOysterunShellNotice('poll failed', { error: true }));
  assert.equal(tree.root.findAllByProps({ role: 'alert' }).length, 1);
  act(() => shell.showOysterunShellNotice('legacy duration', { error: true, durationMs: 3200 }));
  assert.equal(timers.length, 1, 'legacy error duration no longer hides the error');
  act(() => tree.unmount());
});

test('explicit polling suppression lasts until resolve and requires a caller-owned key', () => {
  let tree;
  act(() => {
    tree = TestRenderer.create(
      React.createElement(shell.OysterunShellNoticeRegion, { className: '', errorClassName: '' })
    );
  });
  const publish = () =>
    shell.showOysterunShellNotice('Sessions polling failed', {
      error: true,
      dedupeKey: 'sessions:list-poll-failed',
      suppressAfterDismiss: true,
    });
  act(publish);
  act(() => tree.root.findByProps({ 'aria-label': 'Dismiss notice' }).props.onClick());
  act(publish);
  assert.equal(tree.root.findAllByProps({ role: 'alert' }).length, 0);
  act(() => shell.resolveOysterunShellNotice('sessions:list-poll-failed'));
  act(publish);
  assert.equal(tree.root.findAllByProps({ role: 'alert' }).length, 1);
  assert.throws(
    () => shell.showOysterunShellNotice('invalid suppression', { suppressAfterDismiss: true }),
    /explicit dedupeKey/
  );
  act(() => tree.unmount());
});

test('notice accepts links and an action, and the shared overlay accepts workflow replacement', () => {
  let action = '';
  let tree;
  act(() => {
    tree = TestRenderer.create(
      React.createElement(notice.OysterunNotice, {
        message: React.createElement('a', { href: '/swap' }, 'Add Linux swap'),
        onDismiss() {},
        action: { label: 'Go to Update', onClick: () => (action = 'update') },
      })
    );
  });
  assert.equal(tree.root.findByType('a').props.href, '/swap');
  act(() => tree.root.findByProps({ className: 'oysterun-notice-action' }).props.onClick());
  assert.equal(action, 'update');
  act(() =>
    tree.update(
      React.createElement(
        overlay.OysterunOverlay,
        {
          open: true,
          title: 'Restart Host?',
          actions: [{ label: 'Restart Host', kind: 'primary', onClick() {} }],
        },
        React.createElement('p', null, 'Step 1 of 3')
      )
    )
  );
  assert.equal(tree.root.findByProps({ role: 'dialog' }).props['aria-modal'], 'true');
  assert.equal(tree.root.findByType('p').children.join(''), 'Step 1 of 3');
  act(() => tree.unmount());
});
