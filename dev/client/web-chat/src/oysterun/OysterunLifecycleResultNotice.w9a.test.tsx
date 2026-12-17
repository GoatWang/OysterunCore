// W9A (ROUND_20261117 Owner walk case 9): the after-restart result notice stays until the person closes it. It is
// marked seen only on × or its button; until then a replaced notice area (the signed-in page is replaced while the
// Host connection is checked again on the App's return) and a fresh page show it again.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { OysterunShellNoticeRegion, showOysterunShellNotice } from './OysterunShellNotice';
import { showOysterunLifecycleResultNotice } from './OysterunLifecycleResultNotice';
import { shouldShowOysterunLifecycleResultNotice } from './OysterunLifecycleResult';

const store = new Map<string, string>();
const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
Object.assign(globalThis, { window: { setTimeout: () => 1, clearTimeout: () => undefined, localStorage: storage } });

const result = (operationId: string) => ({
  schema: 'oysterun.lifecycle_result.v1', operation_id: operationId, kind: 'restart', outcome: 'succeeded_with_problem',
  severity: 'error', headline: 'Host restarted, with a problem', summary: 'Oysterun 1.6.0-beta.41 is running.',
  details: ['1 Session is not running after the restart: Codex 6.'], failed_step: null, reason: null, problems: [],
  action: null, from_version: null, target_version: null, current_version: null, restart_attempted: true,
  belongs_to_current_host: true, notice_after_sign_in: true, completed_at: '2026-11-17T03:12:33Z',
}) as never;
const mountRegion = () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(<OysterunShellNoticeRegion className="n" errorClassName="e" />); });
  return tree;
};
// One notice by its dedupe key, on the DOM element only (the key is also a prop of the notice component). Notices kept
// from earlier tests stay on purpose (they were never closed), so every lookup is scoped to this test's notice.
const noticesWithKey = (tree: TestRenderer.ReactTestRenderer, key: string) =>
  tree.root.findAll((node) => typeof node.type === 'string' && node.props?.['data-oysterun-shell-notice-dedupe-key'] === key);
const lifecycleKey = (operationId: string) => `lifecycle-result:${operationId}:2026-11-17T03:12:33Z`;
const lifecycleNotices = (tree: TestRenderer.ReactTestRenderer, operationId: string) =>
  noticesWithKey(tree, lifecycleKey(operationId)).length;
const buttonIn = (tree: TestRenderer.ReactTestRenderer, key: string, label: string) => {
  const [notice] = noticesWithKey(tree, key);
  assert.ok(notice, `notice ${key}`);
  const button = notice.findAll((node) => node.type === 'button' &&
    (node.props['aria-label'] === label || node.children.join('') === label))[0];
  assert.ok(button, label);
  return button;
};

test('a shell notice calls onDismiss when the person closes it with ×', () => {
  const tree = mountRegion();
  let dismissed = 0;
  act(() => showOysterunShellNotice('Closable', { persistent: true, dedupeKey: 'w9a:closable', onDismiss: () => { dismissed += 1; } }));
  act(() => buttonIn(tree, 'w9a:closable', 'Dismiss notice').props.onClick());
  assert.equal(dismissed, 1);
  act(() => tree.unmount());
});

test('the restart result survives a replaced notice area (App return: the signed-in page is replaced)', () => {
  const r = result('op-w9a-remount');
  let tree = mountRegion();
  act(() => { assert.equal(showOysterunLifecycleResultNotice(r, () => undefined), true); });
  assert.equal(lifecycleNotices(tree, 'op-w9a-remount'), 1);
  act(() => tree.unmount());
  tree = mountRegion();
  assert.equal(lifecycleNotices(tree, 'op-w9a-remount'), 1, 'shown again by the new notice area');
  // The re-read after signing in again does not add a second copy.
  act(() => { showOysterunLifecycleResultNotice(r, () => undefined); });
  assert.equal(lifecycleNotices(tree, 'op-w9a-remount'), 1, 'one copy per page');
  act(() => tree.unmount());
});

test('the restart result is still due on a fresh page until it is closed', () => {
  const r = result('op-w9a-reload');
  const tree = mountRegion();
  act(() => { showOysterunLifecycleResultNotice(r, () => undefined); });
  assert.equal(shouldShowOysterunLifecycleResultNotice(r, storage), true, 'a reload (fresh page) shows it again');
  act(() => tree.unmount());
});

test('after × it is seen: not shown again by a new notice area, a re-read or a fresh page', () => {
  const r = result('op-w9a-closed');
  let tree = mountRegion();
  act(() => { showOysterunLifecycleResultNotice(r, () => undefined); });
  act(() => buttonIn(tree, lifecycleKey('op-w9a-closed'), 'Dismiss notice').props.onClick());
  assert.equal(lifecycleNotices(tree, 'op-w9a-closed'), 0);
  act(() => tree.unmount());
  tree = mountRegion();
  assert.equal(lifecycleNotices(tree, 'op-w9a-closed'), 0, 'a new notice area does not bring it back');
  act(() => { assert.equal(showOysterunLifecycleResultNotice(r, () => undefined), false); });
  assert.equal(shouldShowOysterunLifecycleResultNotice(r, storage), false, 'a fresh page does not show it');
  act(() => tree.unmount());
});

test('using the notice button also counts as seen', () => {
  // P785: a button exists only when the Host gives a notice_action (here: open the Update section).
  const r = { ...(result('op-w9a-action') as object), notice_action: { kind: 'open_update_section', label: 'Open Update in Host Preferences' } } as never;
  const tree = mountRegion();
  let opened = '';
  act(() => { showOysterunLifecycleResultNotice(r, (href) => { opened = href; }); });
  act(() => buttonIn(tree, lifecycleKey('op-w9a-action'), 'Open Update in Host Preferences').props.onClick());
  assert.equal(opened, '/app/settings?section=update');
  assert.equal(shouldShowOysterunLifecycleResultNotice(r, storage), false);
  act(() => tree.unmount());
});

test('other notices are unchanged: an ordinary notice is not kept across a replaced notice area', () => {
  let tree = mountRegion();
  act(() => showOysterunShellNotice('Ordinary', { persistent: true, dedupeKey: 'w9a:ordinary' }));
  assert.equal(noticesWithKey(tree, 'w9a:ordinary').length, 1);
  act(() => tree.unmount());
  tree = mountRegion();
  assert.equal(noticesWithKey(tree, 'w9a:ordinary').length, 0);
  act(() => tree.unmount());
});
