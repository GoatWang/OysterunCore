import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

const webChat = path.resolve(import.meta.dirname, '..');
const workDir = mkdtempSync(path.join(tmpdir(), 'oysterun-p816-ui-'));
symlinkSync(path.join(webChat, 'node_modules'), path.join(workDir, 'node_modules'), 'dir');

const supportPath = path.join(workDir, 'p816-host-support.ts');
writeFileSync(
  supportPath,
  `
export const hostFixture: {
  online: boolean;
  items: any[];
  requests: Array<{ path: string; method: string; body?: any }>;
} = {
  online: true,
  items: [],
  requests: [],
};

export const oysterunSessionDataScope = () => 'https://synthetic.invalid';

export const requestOysterunSessionSurface = async (urlPath: string, init: { method?: string; body?: string } = {}) => {
  const method = init.method || 'GET';
  const body = init.body ? JSON.parse(init.body) : undefined;
  hostFixture.requests.push({ path: urlPath, method, body });
  if (!hostFixture.online) throw new Error('Host offline');
  if (urlPath === '/notifications/history' && method === 'GET') {
    return { status: 'notification_history', limit: 20, items: hostFixture.items };
  }
  if (urlPath === '/notifications/history' && method === 'POST') {
    const next = {
      id: body.id || 'srv-' + (hostFixture.items.length + 1),
      tone: body.error ? 'error' : 'notice',
      title: body.title ?? null,
      message: body.message,
      dedupe_key: body.dedupe_key ?? null,
      action_label: body.action_label ?? null,
      action_href: body.action_href ?? null,
      created_at: body.created_at || new Date().toISOString(),
    };
    hostFixture.items = [
      next,
      ...hostFixture.items.filter((item) => !next.dedupe_key || item.dedupe_key !== next.dedupe_key),
    ].slice(0, 20);
    return { status: 'notification_recorded', limit: 20, item: next, items: hostFixture.items };
  }
  throw new Error('Unexpected request: ' + method + ' ' + urlPath);
};
`
);

const entryPath = path.join(workDir, 'p816-ui-entry.tsx');
writeFileSync(
  entryPath,
  `
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import {
  extractNotificationHistoryText,
  formatNotificationHistoryTime,
  mergeNotificationHistoryItems,
  readOysterunNotificationHistory,
} from '${path.join(webChat, 'src/oysterun/OysterunNotificationHistory.ts')}';
import { OysterunNotificationHistoryModal } from '${path.join(
    webChat,
    'src/oysterun/OysterunNotificationHistoryModal.tsx'
  )}';
import { showOysterunShellNotice } from '${path.join(
    webChat,
    'src/oysterun/OysterunShellNotice.tsx'
  )}';
import { hostFixture } from '${supportPath}';

const storage = new Map<string, string>();
const listeners = new Map<string, Set<(e: any) => void>>();
Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  window: {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
    },
    addEventListener: (type: string, fn: (e: any) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (e: any) => void) => {
      listeners.get(type)?.delete(fn);
    },
    setTimeout,
    clearTimeout,
  },
  document: undefined,
});

const settle = async () => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

test('P816 timestamp formatting formats same-day as HH:MM AM/PM and cross-day as Mon D, HH:MM AM/PM', () => {
  const now = new Date(2026, 11, 15, 14, 0, 0);
  const sameDay = new Date(2026, 11, 15, 7, 34, 0).toISOString();
  const prevDay = new Date(2026, 11, 14, 22, 2, 0).toISOString();
  assert.equal(formatNotificationHistoryTime(sameDay, now), '07:34 AM');
  assert.equal(formatNotificationHistoryTime(prevDay, now), 'Dec 14, 10:02 PM');
});

test('P816 extractNotificationHistoryText extracts title + body from ReactNode', () => {
  const extracted = extractNotificationHistoryText(
    <span>
      <strong>Updates available</strong>
      <span>Newer versions are available for Codex.</span>
    </span>
  );
  assert.deepEqual(extracted, {
    title: 'Updates available',
    message: 'Newer versions are available for Codex.',
  });
});

test('P816 mergeNotificationHistoryItems merges offline local_only errors with Host items and caps at 20', () => {
  const host = Array.from({ length: 19 }, (_, idx) => ({
    id: 'host-' + idx,
    tone: 'notice' as const,
    message: 'Host ' + idx,
    created_at: new Date(Date.UTC(2026, 11, 14, 10, 0, idx)).toISOString(),
  }));
  const local = [
    {
      id: 'offline-err',
      tone: 'error' as const,
      message: 'Offline connection error',
      created_at: new Date(Date.UTC(2026, 11, 15, 12, 0, 0)).toISOString(),
      local_only: true,
    },
  ];
  const merged = mergeNotificationHistoryItems(host, local);
  assert.equal(merged.length, 20);
  assert.equal(merged[0].id, 'offline-err');
  assert.equal(merged[0].tone, 'error');
});

test('P816 showOysterunShellNotice syncs notices to Host and preserves offline errors locally', async () => {
  storage.clear();
  hostFixture.items = [];
  hostFixture.requests = [];
  hostFixture.online = true;

  showOysterunShellNotice('Saved Website settings.', { dedupeKey: 'notice:save-web' });
  await settle();
  assert.equal(hostFixture.items.length, 1);
  assert.equal(hostFixture.items[0].message, 'Saved Website settings.');
  assert.equal(hostFixture.items[0].tone, 'notice');

  // Offline error is retained locally and merged when Host comes back.
  hostFixture.online = false;
  showOysterunShellNotice('Host unreachable while offline.', { error: true, dedupeKey: 'err:offline' });
  await settle();
  const offlineList = await readOysterunNotificationHistory();
  assert(offlineList.some((item) => item.message === 'Host unreachable while offline.' && item.tone === 'error'));

  hostFixture.online = true;
  const mergedList = await readOysterunNotificationHistory();
  assert.equal(mergedList.length, 2);
  assert.equal(mergedList[0].message, 'Host unreachable while offline.');
  assert.equal(mergedList[1].message, 'Saved Website settings.');
});

test('P816 OysterunNotificationHistoryModal renders empty state, pink/beige P449 cards, and closes cleanly', async () => {
  storage.clear();
  hostFixture.online = true;
  hostFixture.items = [];

  let closed = 0;
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <OysterunNotificationHistoryModal open onClose={() => { closed += 1; }} />
    );
  });
  await settle();

  const emptyNode = tree.root.findByProps({ 'data-testid': 'oysterun-notification-history-empty' });
  assert.equal(emptyNode.props.children, 'No recent notifications.');
  tree.unmount();

  hostFixture.items = [
    {
      id: 'n1',
      tone: 'error',
      message: 'Telegram bot conflict.',
      created_at: new Date().toISOString(),
    },
    {
      id: 'n2',
      tone: 'notice',
      title: 'Updates available',
      message: 'Newer versions available.',
      action_label: 'Open Host Preferences',
      action_href: 'https://synthetic.invalid/app/host-preferences',
      created_at: new Date(Date.now() - 86_400_000).toISOString(),
    },
  ];

  await act(async () => {
    tree = TestRenderer.create(
      <OysterunNotificationHistoryModal open onClose={() => { closed += 1; }} />
    );
  });
  await settle();

  const dialog = tree.root.findByProps({ role: 'dialog' });
  assert.equal(dialog.props['aria-modal'], 'true');
  const cards = tree.root.findAll((node) => node.type === 'article' && node.props['data-notification-id']);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].props['data-notification-tone'], 'error');
  assert(cards[0].props.className.includes('is-error'), 'error card uses P449 pink error class');
  assert.equal(cards[1].props['data-notification-tone'], 'notice');
  assert(!cards[1].props.className.includes('is-error'), 'notice card uses P449 beige class');

  const closeBtn = tree.root.findByProps({ 'aria-label': 'Close notifications' });
  act(() => closeBtn.props.onClick());
  assert.equal(closed, 1);
  tree.unmount();
});
`
);

// Structural check: bell button is placed immediately to the left of Refresh Sessions list with no unread red dot.
const switcherSource = readFileSync(
  path.join(webChat, 'src/oysterun/OysterunSessionSwitcher.tsx'),
  'utf8'
);
const bellIndex = switcherSource.indexOf('data-testid="oysterun-sidebar-notification-bell"');
const refreshIndex = switcherSource.indexOf('aria-label="Refresh Sessions list"');
assert(bellIndex > 0 && refreshIndex > bellIndex, 'Bell button appears immediately left of Refresh Sessions list');
const between = switcherSource.slice(bellIndex, refreshIndex);
assert(!/badge|unread|red-dot/i.test(between), 'Bell button has no unread red dot (Q2=A)');

const outfile = path.join(workDir, 'p816-ui.mjs');
try {
  await build({
    entryPoints: [entryPath],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    plugins: [
      {
        name: 'p816-ui-test-boundary',
        setup(builder) {
          builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'empty-css', namespace: 'empty-css' }));
          builder.onLoad({ filter: /.*/, namespace: 'empty-css' }, () => ({ contents: '', loader: 'js' }));
          builder.onResolve({ filter: /OysterunHostClient$/ }, () => ({ path: supportPath }));
        },
      },
    ],
  });
  execFileSync(process.execPath, ['--test', outfile], { stdio: 'inherit' });
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
