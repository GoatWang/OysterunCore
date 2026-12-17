import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import {
  MARK_UNREAD_NOTICE_DURATION_MS,
  createNoticeLifetimeOwner,
} from '../../session-data/session-notice-lifetime.mjs';
import * as refreshIcon from '../../icons/refresh-icon.mjs';
// P781: the Relay traffic-limit helpers (oysterunTrafficLimit.ts); a refused request is not part of this test.
const P781_TRAFFIC_LIMIT_STUB = { OYSTERUN_TRAFFIC_LIMIT_EVENT: 'oysterun-traffic-limit-reached', OYSTERUN_TRAFFIC_LIMIT_MESSAGE: 'Oysterun traffic limit reached.', OYSTERUN_TRAFFIC_LIMIT_TITLE: 'Oysterun traffic limit reached', OYSTERUN_TRAFFIC_LIMIT_TEXT: '', isOysterunTrafficLimitError: () => false, throwIfOysterunTrafficLimit: () => undefined };
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const callbacks = [];
const delays = [];
const cleared = [];
const clock = {
  setTimeout(fn, ms) {
    callbacks.push(fn);
    delays.push(ms);
    return callbacks.length;
  },
  clearTimeout(id) {
    cleared.push(id);
  },
};
globalThis.window = clock;
function compile(name, deps = {}) {
  const path = resolve(root, 'src/oysterun', name);
  const output = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: {
      jsx: ts.JsxEmit.React,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(output, {
    module,
    exports: module.exports,
    window: clock,
    require(id) {
      if (id === 'react') return React;
      if (id.endsWith('.css')) return {};
      if (id in deps) return deps[id];
      if (id === './oysterunTrafficLimit' || id === '../../oysterunTrafficLimit') return P781_TRAFFIC_LIMIT_STUB;
      if (id === './TrafficLimitIncreaseLine' || id === '../../TrafficLimitIncreaseLine') return { TrafficLimitIncreaseLine: () => null };
      throw new Error(`Unexpected dependency ${id}`);
    },
  });
  return module.exports;
}
const notice = compile('OysterunNotice.tsx', { '../../../icons/refresh-icon.mjs': refreshIcon });
const { OysterunTransitionNotice } = compile('OysterunTransitionNotice.tsx', {
  './OysterunNotice': notice,
});
let retries = 0,
  tree;
const props = {
  operationId: 7,
  pending: true,
  error: null,
  onRetry: () => {
    retries++;
  },
};
act(() => {
  tree = TestRenderer.create(React.createElement(OysterunTransitionNotice, props));
});
act(() =>
  tree.root.findByProps({ 'aria-label': 'Dismiss Session transition notice' }).props.onClick()
);
assert.equal(tree.toJSON(), null);
assert.equal(retries, 0);
act(() =>
  tree.update(
    React.createElement(OysterunTransitionNotice, {
      ...props,
      pending: false,
      error: 'Failed to fetch',
    })
  )
);
assert.equal(
  tree.root.findByProps({ className: 'oysterun-notice-message' }).children.join(''),
  'Failed to fetch'
);
// Owner walk 2026-11-04: the failure message has no refresh icon; retry is
// tapping the Session again or the switcher's Retry opening Session.
assert.equal(tree.root.findAllByProps({ 'aria-label': 'Retry' }).length, 0);
assert.equal(retries, 0);
assert.equal(delays.length, 0, 'ongoing/error transition has no invented timer');
act(() =>
  tree.root.findByProps({ 'aria-label': 'Dismiss Session transition notice' }).props.onClick()
);
assert.equal(tree.toJSON(), null);
act(() => tree.update(React.createElement(OysterunTransitionNotice, { ...props, operationId: 8 })));
assert.ok(tree.toJSON(), 'next operation is not hidden by earlier dismissal');
act(() => tree.unmount());
const { useOysterunActionNotice } = compile('useOysterunActionNotice.ts', {
  '../../../session-data/session-notice-lifetime.mjs': {
    MARK_UNREAD_NOTICE_DURATION_MS,
    createNoticeLifetimeOwner,
  },
});
let owner;
function Harness() {
  owner = useOysterunActionNotice();
  return React.createElement('output', null, owner.actionNotice?.message ?? '');
}
act(() => {
  tree = TestRenderer.create(React.createElement(Harness));
});
act(() => owner.showActionNotice('Marked as unread.'));
assert.equal(delays.at(-1), 5000);
const first = callbacks.at(-1);
act(() => owner.showActionNotice('Session is already unread.'));
const second = callbacks.at(-1);
act(() => first());
assert.equal(tree.toJSON().children[0], 'Session is already unread.');
act(() => second());
assert.equal(tree.toJSON().children, null);
act(() => owner.showActionNotice('No completed reply is available to mark unread.'));
const info = callbacks.at(-1);
const dismissInfo = owner.dismissActionNotice;
act(() => owner.dismissActionNotice());
act(() => owner.showActionNotice('Could not mark Session as unread: actual cause', true));
act(() => dismissInfo());
assert.equal(tree.toJSON().children?.[0], 'Could not mark Session as unread: actual cause',
  'a queued old-instance dismiss cannot hide the replacement notice');
act(() => info());
assert.equal(tree.toJSON().children[0], 'Could not mark Session as unread: actual cause');
assert.equal(owner.actionNotice.durationMs, null);
act(() => owner.showActionNotice('Marked as unread.'));
const final = callbacks.at(-1);
act(() => tree.unmount());
act(() => final());
assert.ok(cleared.length > 0);
const { OysterunShellNoticeRegion, showOysterunShellNotice } = compile('OysterunShellNotice.tsx', {
  './OysterunNotice': notice,
});
act(() => {
  tree = TestRenderer.create(
    React.createElement(OysterunShellNoticeRegion, { className: '', errorClassName: '' })
  );
});
const timersBeforeError = callbacks.length;
act(() => showOysterunShellNotice('First error', { error: true, durationMs: 4200 }));
assert.equal(tree.root.findByProps({ className: 'oysterun-notice-message' }).children.join(''), 'First error');
assert.equal(callbacks.length, timersBeforeError, 'errors remain persistent unless persistent:false is explicit');
const timersBeforeSuccess = callbacks.length;
act(() => showOysterunShellNotice('New success'));
assert.equal(delays.at(-1), 4000);
assert.equal(callbacks.length, timersBeforeSuccess + 1);
assert.equal(
  tree.root.findAllByProps({ className: 'oysterun-notice-message' }).at(-1).children.join(''),
  'New success'
);
act(() => tree.root.findAllByProps({ 'aria-label': 'Dismiss notice' }).at(-1).props.onClick());
assert.equal(tree.root.findByProps({ className: 'oysterun-notice-message' }).children.join(''), 'First error');
act(() => tree.root.findByProps({ 'aria-label': 'Dismiss notice' }).props.onClick());
assert.equal(tree.toJSON(), null);
act(() => tree.unmount());
console.log(
  'P274 component PASS: transition ownership,5s action notices,error auto-dismiss regression and shared4000 success deadline'
);
