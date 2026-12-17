import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import {
  OysterunShellNoticeRegion,
  resolveOysterunShellNotice,
  showOysterunShellNotice,
} from './OysterunShellNotice';

test('notice published before the shell mounts is shown by the first region', () => {
  Object.assign(globalThis, {
    window: { setTimeout: () => 1, clearTimeout: () => undefined },
  });
  showOysterunShellNotice('Update complete before shell mount', {
    persistent: true,
    dedupeKey: 'test:notice-before-shell-mount',
  });
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <OysterunShellNoticeRegion className="notice" errorClassName="error" />
    );
  });
  assert.equal(
    tree.root.findByProps({ className: 'oysterun-notice-message' }).children.join(''),
    'Update complete before shell mount'
  );
  act(() => tree.unmount());
});

test('error notice is nonblocking, lasts 4200ms, and stale dismissal cannot clear a newer notice', () => {
  const timers: Array<() => void> = [];
  const delays: number[] = [];
  Object.assign(globalThis, {
    window: {
      setTimeout: (callback: () => void, delay: number) => {
        timers.push(callback);
        delays.push(delay);
        return timers.length;
      },
      clearTimeout: () => undefined,
    },
  });
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <OysterunShellNoticeRegion className="notice" errorClassName="error" />
    );
  });
  act(() => {
    showOysterunShellNotice('first failure', {
      error: true,
      persistent: false,
      durationMs: 4200,
    });
  });
  assert.equal(
    tree.root.findByProps({ className: 'oysterun-notice-message' }).children.join(''),
    'first failure'
  );
  assert.deepEqual(delays, [4200]);
  act(() => {
    showOysterunShellNotice('newer failure', {
      error: true,
      persistent: false,
      durationMs: 4200,
    });
  });
  act(() => timers[0]());
  assert.equal(
    tree.root.findByProps({ className: 'oysterun-notice-message' }).children.join(''),
    'newer failure'
  );
  act(() => timers[1]());
  assert.equal(tree.root.findAllByProps({ role: 'alert' }).length, 0);
  act(() => tree.unmount());
});

test('transient success never clears a persistent error; ordinary actions can repeat after dismissal', () => {
  const timers: Array<() => void> = [];
  const delays: number[] = [];
  Object.assign(globalThis, {
    window: {
      setTimeout: (callback: () => void, delay: number) => {
        timers.push(callback);
        delays.push(delay);
        return timers.length;
      },
      clearTimeout: () => undefined,
    },
  });
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <OysterunShellNoticeRegion className="notice" errorClassName="error" />
    );
  });
  act(() => showOysterunShellNotice('poll failed', { error: true }));
  assert.deepEqual(delays, []);
  assert.equal(
    tree.root.findByProps({ role: 'alert' }).props['data-oysterun-shell-notice-duration-ms'],
    'persistent'
  );
  act(() => showOysterunShellNotice('poll failed', { error: true }));
  assert.equal(tree.root.findAllByProps({ role: 'alert' }).length, 1);
  act(() => showOysterunShellNotice('Saved.'));
  assert.deepEqual(delays, [4000]);
  assert.equal(tree.root.findAllByProps({ role: 'alert' }).length, 1);
  assert.equal(tree.root.findAllByProps({ role: 'status' }).length, 1);
  act(() => timers[0]());
  assert.equal(tree.root.findAllByProps({ role: 'alert' }).length, 1);
  assert.equal(tree.root.findAllByProps({ role: 'status' }).length, 0);
  act(() => tree.root.findByProps({ 'aria-label': 'Dismiss notice' }).props.onClick());
  act(() => showOysterunShellNotice('poll failed', { error: true }));
  assert.equal(tree.root.findAllByProps({ role: 'alert' }).length, 1);
  act(() => tree.unmount());
});

test('repeated Website copy success keeps one visible message', () => {
  Object.assign(globalThis, {
    window: { setTimeout: () => 1, clearTimeout: () => undefined },
  });
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <OysterunShellNoticeRegion className="notice" errorClassName="error" />
    );
  });
  act(() => showOysterunShellNotice('Copied link for p449-owner-notices'));
  assert.equal(tree.root.findAllByProps({ role: 'status' }).length, 1);
  act(() => {
    showOysterunShellNotice('Copied link for p449-owner-notices');
    showOysterunShellNotice('Copied link for p449-owner-notices');
  });
  assert.equal(tree.root.findAllByProps({ role: 'status' }).length, 1);
  act(() => tree.unmount());
});

test('explicit polling suppression lasts after dismissal until the caller resolves it', () => {
  Object.assign(globalThis, {
    window: { setTimeout: () => 1, clearTimeout: () => undefined },
  });
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <OysterunShellNoticeRegion className="notice" errorClassName="error" />
    );
  });
  const publish = () =>
    showOysterunShellNotice('Sessions polling failed', {
      error: true,
      dedupeKey: 'sessions:list-poll-failed',
      suppressAfterDismiss: true,
    });
  act(publish);
  act(() => tree.root.findByProps({ 'aria-label': 'Dismiss notice' }).props.onClick());
  act(publish);
  assert.equal(tree.root.findAllByProps({ role: 'alert' }).length, 0);
  act(() => resolveOysterunShellNotice('sessions:list-poll-failed'));
  act(publish);
  assert.equal(tree.root.findAllByProps({ role: 'alert' }).length, 1);
  assert.throws(
    () => showOysterunShellNotice('invalid suppression', { suppressAfterDismiss: true }),
    /explicit dedupeKey/
  );
  act(() => tree.unmount());
});
