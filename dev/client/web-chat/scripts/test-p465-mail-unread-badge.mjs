import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');

function compile(path, dependencies) {
  const filename = resolve(root, 'src', path);
  const output = ts.transpileModule(readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: {
      jsx: ts.JsxEmit.React,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  let visibilityChange;
  vm.runInNewContext(output, {
    module,
    exports: module.exports,
    document: {
      visibilityState: 'visible',
      querySelector() {},
      addEventListener(type, listener) {
        if (type === 'visibilitychange') visibilityChange = listener;
      },
      removeEventListener(type) {
        if (type === 'visibilitychange') visibilityChange = undefined;
      },
    },
    window: {},
    queueMicrotask,
    require(id) {
      if (id === 'react') return React;
      if (id in dependencies) return dependencies[id];
      throw Error(`Unexpected dependency ${id}`);
    },
  });
  return { ...module.exports, takeVisibilityChange: () => visibilityChange };
}

let unreadCount = 0;
let mailChange;
const hook = compile('oysterun/surfaces/mail/useMailUnreadCount.ts', {
  '../../OysterunHostClient': {
    requestOysterunSessionSurface: async (path) => {
      assert.equal(path, '/mail/unread-count');
      return { unread_count: unreadCount };
    },
  },
  './MailNotificationAdapter': {
    subscribeMailChanges: (listener) => {
      mailChange = listener;
      return () => {
        mailChange = undefined;
      };
    },
  },
});

let observed;
function Probe() {
  observed = hook.useMailUnreadCount();
  return null;
}
let tree;
await act(async () => {
  tree = TestRenderer.create(React.createElement(Probe));
});
assert.equal(observed, 0, 'zero unread mail remains hidden');

unreadCount = 7;
await act(async () => mailChange());
assert.equal(observed, 7, 'a mail change refreshes the count without navigation');

unreadCount = 101;
await act(async () => hook.takeVisibilityChange()());
assert.equal(observed, 101, 'the hook retains the real count above 99');
assert.equal(hook.formatMailUnreadCount(observed), '99+');
assert.equal(hook.formatMailUnreadCount(0), '');
assert.equal(hook.formatMailUnreadCount(9), '9');
await act(async () => tree.unmount());
assert.equal(mailChange, undefined, 'the shared subscription is released on unmount');
assert.equal(hook.takeVisibilityChange(), undefined, 'the foreground refresh is released on unmount');

const pendingReads = [];
const sequencedHook = compile('oysterun/surfaces/mail/useMailUnreadCount.ts', {
  '../../OysterunHostClient': {
    requestOysterunSessionSurface: () =>
      new Promise((resolveRead) => pendingReads.push(resolveRead)),
  },
  './MailNotificationAdapter': {
    subscribeMailChanges: (listener) => {
      mailChange = listener;
      return () => {};
    },
  },
});
function SequencedProbe() {
  observed = sequencedHook.useMailUnreadCount();
  return null;
}
await act(async () => {
  tree = TestRenderer.create(React.createElement(SequencedProbe));
});
assert.equal(pendingReads.length, 1, 'page entry reads the unread count');
await act(async () => mailChange());
assert.equal(pendingReads.length, 2, 'the mail feed starts a newer read');
await act(async () => pendingReads[1]({ unread_count: 2 }));
await act(async () => pendingReads[0]({ unread_count: 1 }));
assert.equal(observed, 2, 'an older reply cannot replace the newer unread count');
await act(async () => tree.unmount());

let feedSubscriptions = 0;
let feedStops = 0;
let feedListener;
const adapter = compile('oysterun/surfaces/mail/MailNotificationAdapter.ts', {
  '../../OysterunWebNotifications': {
    subscribeOysterunHostNotificationFeeds: (listener) => {
      feedSubscriptions += 1;
      feedListener = listener;
      return () => {
        feedStops += 1;
      };
    },
  },
});
let committed = 0;
const stopFirst = adapter.subscribeMailChanges(() => {
  committed += 1;
});
stopFirst();
const stopSecond = adapter.subscribeMailChanges(() => {
  committed += 1;
});
await Promise.resolve();
assert.equal(feedSubscriptions, 1, 'a route remount keeps the App feed connection');
feedListener({ kind: 'mail' });
assert.equal(committed, 1);
stopSecond();
await Promise.resolve();
assert.equal(feedStops, 1, 'the shared feed closes after its final listener leaves');

// P421: the unread count moved from the bottom tabs to the sidebar block's
// Mail tile, the one shared owner of the badge.
const block = read('src/oysterun/OysterunSidebarFunctionBlock.tsx');
assert.match(block, /const mailUnread = useMailUnreadCount\(true, activeTile === .mail. \? .mail. : .other.\);/);
assert.match(block, /tile\.id === 'mail' \? formatMailUnreadCount\(mailUnread\)/);
assert.match(block, /data-oysterun-mail-unread-badge="true"/);
for (const file of [
  'src/oysterun/surfaces/shared/SharedHostFrame.tsx',
  'src/oysterun/surfaces/standalone/OriginalStandaloneChrome.tsx',
  'src/oysterun/surfaces/mail/MailSurface.tsx',
]) {
  assert.doesNotMatch(read(file), /useMailUnreadCount|bottom-nav-mail-badge/, file);
}

console.log('P465 shared Mail unread badge checks passed.');
