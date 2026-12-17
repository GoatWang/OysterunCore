import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

// The open context menu registers document listeners and reads the viewport.
const dom = new JSDOM('<!doctype html><html><body></body></html>');
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});

import { ExplorerView } from './ExplorerView';
import { subscribeOysterunShellNotice } from '../OysterunShellNotice';
import type {
  ExplorerCallbacks,
  ExplorerFolderPage,
  ExplorerHostAdapter,
  ExplorerRouteContext,
} from './types';

const page: ExplorerFolderPage = {
  path: '/fixture/root',
  parent: '/fixture',
  entries: [
    { name: 'agent-a', path: '/fixture/root/agent-a', kind: 'directory' },
    { name: 'notes.md', path: '/fixture/root/notes.md', kind: 'file' },
  ],
  offset: 0,
  limit: 100,
  has_more: false,
};

const adapter: ExplorerHostAdapter = {
  readFolder: async () => page,
  createFolder: async () => ({ path: '/fixture/root/new' }),
  copyDemoAgent: async () => ({ path: '/fixture/root/demo' }),
};

const context: ExplorerRouteContext = { sessionId: '', origin: 'standalone', returnPath: null };

const settle = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const render = async (
  callbacks: ExplorerCallbacks,
  consumer: 'explorer' | 'folder-picker' = 'explorer',
  hostAdapter: ExplorerHostAdapter = adapter
) => {
  let tree: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    tree = TestRenderer.create(
      <ExplorerView
        adapter={hostAdapter}
        callbacks={callbacks}
        context={context}
        initialPath="/fixture/root"
        initialQuery=""
        consumer={consumer}
        onSelectFolder={() => undefined}
      />
    );
  });
  await settle();
  if (!tree) throw new Error('ExplorerView did not render');
  return tree;
};

const findAll = (tree: TestRenderer.ReactTestRenderer, testId: string) =>
  tree.root.findAll((node) => node.type === 'button' && node.props['data-testid'] === testId);

const renderedText = (value: unknown): string => {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(renderedText).join('');
  if (value && typeof value === 'object' && 'children' in value) {
    return renderedText((value as { children?: unknown }).children);
  }
  return '';
};

const openRowMenu = async (tree: TestRenderer.ReactTestRenderer, path: string) => {
  const menuButton = tree.root.find(
    (node) =>
      node.type === 'button' &&
      node.props['data-testid'] === 'oysterun-browse-row-menu' &&
      node.props['data-oysterun-browse-entry-path'] === path
  );
  await act(async () => {
    menuButton.props.onClick({ preventDefault() {}, stopPropagation() {}, clientX: 10, clientY: 10 });
  });
  return tree.root
    .find((node) => node.props.id === 'browse-context-menu')
    .findAll((node) => node.type === 'button')
    .map((node) => node.props.children);
};

const calls: string[] = [];
const callbacks = (withFolderStart: boolean): ExplorerCallbacks => ({
  navigate: () => undefined,
  openFilePreview: () => undefined,
  copyText: () => undefined,
  openSessionSetup: (path) => {
    calls.push(`setup:${path}`);
  },
  ...(withFolderStart
    ? {
        openFolderStart: (path: string) => {
          calls.push(`folder-start:${path}`);
        },
      }
    : {}),
});

test('P295 folder-row ▶ uses openFolderStart when the surface supplies it; header ▶ stays Session Setup', async () => {
  calls.length = 0;
  const tree = await render(callbacks(true));
  await act(async () => {
    findAll(tree, 'oysterun-standalone-explorer-row-start-session-here')[0].props.onClick();
  });
  await act(async () => {
    findAll(tree, 'oysterun-standalone-explorer-start-session-here')[0].props.onClick();
  });
  assert.deepEqual(calls, ['folder-start:/fixture/root/agent-a', 'setup:/fixture/root']);
  tree.unmount();
});

test('P295 without openFolderStart the folder-row ▶ opens Session Setup as on Beta', async () => {
  calls.length = 0;
  const tree = await render(callbacks(false));
  await act(async () => {
    findAll(tree, 'oysterun-standalone-explorer-row-start-session-here')[0].props.onClick();
  });
  assert.deepEqual(calls, ['setup:/fixture/root/agent-a']);
  tree.unmount();
});

test('P295 the folder "…" menu is back to Beta: no Resume item', async () => {
  const tree = await render(callbacks(true));
  assert.deepEqual(await openRowMenu(tree, '/fixture/root/agent-a'), ['Copy path']);
  tree.unmount();
});

test('P295 folder picker has no row menu and no folder-row start', async () => {
  const tree = await render(callbacks(true), 'folder-picker');
  assert.equal(findAll(tree, 'oysterun-browse-row-menu').length, 0);
  assert.equal(findAll(tree, 'oysterun-standalone-explorer-row-start-session-here').length, 0);
  tree.unmount();
});

test('P543 Explorer shows the Host reason without the internal Route C request prefix', async () => {
  const failure = Object.assign(
    new Error('Route C Host request failed 409: This folder is outside the Default Browse Root.'),
    {
      status: 409,
      data: { error: 'This folder is outside the Default Browse Root.' },
    }
  );
  const failingAdapter: ExplorerHostAdapter = {
    ...adapter,
    readFolder: async () => {
      throw failure;
    },
  };
  const notices: string[] = [];
  const unsubscribe = subscribeOysterunShellNotice((notice) => {
    if (typeof notice.message === 'string') notices.push(notice.message);
  });
  const tree = await render(callbacks(true), 'explorer', failingAdapter);
  const message = notices.at(-1) || '';
  assert.equal(message, 'This folder is outside the Default Browse Root.');
  assert.doesNotMatch(message, /Route C Host request failed|\b409\b/);
  unsubscribe();
  tree.unmount();
});

test('P556 an ordinary folder timeout asks to retry without claiming a macOS permission problem', async () => {
  const failure = Object.assign(new Error('Folder read timed out. Try again.'), {
    status: 504,
    data: {
      code: 'folder_browse_timeout',
      error: 'Folder read timed out. Try again.',
      path: '/fixture/root',
      platform: 'darwin',
      reason: 'timeout',
    },
  });
  const notices: string[] = [];
  const unsubscribe = subscribeOysterunShellNotice((notice) => {
    if (typeof notice.message === 'string') notices.push(notice.message);
  });
  const tree = await render(callbacks(true), 'explorer', {
    ...adapter,
    readFolder: async () => { throw failure; },
  });
  const message = notices.at(-1) || '';
  assert.equal(tree.root.findAll((node) => node.props['data-testid'] === 'oysterun-folder-access-card').length, 0);
  assert.equal(message, 'Folder read timed out. Try again.');
  assert.doesNotMatch(message, /macOS may be waiting|Permission Required|Open System Settings/);
  unsubscribe();
  tree.unmount();
});

test('P556 an actual macOS folder permission denial keeps the permission recovery card', async () => {
  const failure = Object.assign(new Error('Folder access denied'), {
    status: 403,
    data: {
      code: 'folder_access_denied',
      error: 'Folder access denied',
      path: '/fixture/root',
      platform: 'darwin',
      reason: 'EACCES',
    },
  });
  const tree = await render(callbacks(true), 'explorer', {
    ...adapter,
    readFolder: async () => { throw failure; },
  });
  const text = renderedText(tree.toJSON());
  assert.match(text, /macOS Permission Required/);
  assert.match(text, /Open System Settings/);
  assert.equal(tree.root.findAll((node) => node.props['data-testid'] === 'oysterun-folder-access-card').length, 1);
  tree.unmount();
});
