import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';

import { ExplorerSurface } from './ExplorerSurface';
import { FolderPickerSurface, StandaloneExplorerSurface } from './StandaloneBrowseSurfaces';
import { hostFixture, shellNotices } from './ExplorerSurfaces.test-support';

// Each surface supplies its own Explorer callbacks. Only the standalone
// Explorer supplies openFolderStart for the folder-row ▶.
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://synthetic.invalid/app/explorer',
});
const assigned: string[] = [];
Object.assign(globalThis, {
  window: {
    innerWidth: 1440,
    innerHeight: 900,
    location: {
      origin: 'https://synthetic.invalid',
      href: 'https://synthetic.invalid/app/explorer',
      protocol: 'https:',
      host: 'synthetic.invalid',
      assign: (url: string) => assigned.push(url),
      replace: (url: string) => assigned.push(url),
    },
    fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    setTimeout,
    clearTimeout,
  },
  document: dom.window.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const settle = async () => {
  for (let index = 0; index < 4; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
};

const renderAt = async (entry: string) => {
  const router = createMemoryRouter(
    [
      { path: '/app/explorer', element: <StandaloneExplorerSurface /> },
      { path: '/app/folder-picker', element: <FolderPickerSurface /> },
      { path: '/app/sessions/:sessionId/explorer', element: <ExplorerSurface /> },
      { path: '/app/folder-sessions', element: <div data-testid="folder-sessions-target" /> },
      { path: '/app/session-setup', element: <div data-testid="session-setup-target" /> },
    ],
    { initialEntries: [entry] }
  );
  let tree: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    tree = TestRenderer.create(<RouterProvider router={router} />);
  });
  await settle();
  if (!tree) throw new Error('surface did not render');
  return { tree, router };
};

const buttons = (tree: TestRenderer.ReactTestRenderer, testId: string) =>
  tree.root.findAll((node) => node.type === 'button' && node.props['data-testid'] === testId);

const renderedText = (value: unknown): string => {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(renderedText).join('');
  if (value && typeof value === 'object' && 'children' in value) {
    return renderedText((value as { children?: unknown }).children);
  }
  return '';
};

const openFolderMenu = async (tree: TestRenderer.ReactTestRenderer) => {
  const [menuButton] = buttons(tree, 'oysterun-browse-row-menu').filter(
    (node) => node.props['data-oysterun-browse-entry-kind'] === 'directory'
  );
  assert(menuButton, 'folder row menu is available');
  await act(async () => {
    menuButton.props.onClick({ preventDefault() {}, stopPropagation() {}, clientX: 10, clientY: 10 });
  });
  return tree.root
    .find((node) => node.props.id === 'browse-context-menu')
    .findAll((node) => node.type === 'button')
    .map((node) => node.props.children);
};

const clickRowStart = async (tree: TestRenderer.ReactTestRenderer) => {
  await act(async () => {
    await buttons(tree, 'oysterun-standalone-explorer-row-start-session-here')[0].props.onClick();
  });
  await settle();
};

test('P295 standalone ▶ on a folder with retained History opens the folder Session page', async () => {
  assigned.length = 0;
  shellNotices.length = 0;
  hostFixture.fail = '';
  hostFixture.rows = [
    { kind: 'history', session_id: 'h1', agent_folder_real_path: '/real/root/agent-a' },
    { kind: 'history', session_id: 'h2', agent_folder_real_path: '/real/root/agent-a/child' },
  ];
  const { tree, router } = await renderAt('/app/explorer?path=%2Ffixture%2Froot');
  await clickRowStart(tree);
  assert.equal(router.state.location.pathname, '/app/folder-sessions');
  const target = new URL(`${router.state.location.pathname}${router.state.location.search}`, 'https://synthetic.invalid');
  assert.equal(target.searchParams.get('folder'), '/fixture/root/agent-a');
  // Same return_path as File Preview: the current Explorer location.
  assert.equal(target.searchParams.get('return_path'), '/app/explorer?path=%2Ffixture%2Froot');
  tree.unmount();
});

test('P295 standalone ▶ on a folder without History goes straight to Session Setup', async () => {
  assigned.length = 0;
  hostFixture.fail = '';
  // Only a subfolder Session and a running Session: neither counts.
  hostFixture.rows = [
    { kind: 'history', session_id: 'h2', agent_folder_real_path: '/real/root/agent-a/child' },
    { kind: 'running', session_id: 'r1', agent_folder_real_path: null },
  ];
  const { tree, router } = await renderAt('/app/explorer?path=%2Ffixture%2Froot');
  await clickRowStart(tree);
  assert.equal(`${router.state.location.pathname}${router.state.location.search}`, '/app/session-setup?folder=%2Ffixture%2Froot%2Fagent-a');
  tree.unmount();
});

test('P295 standalone ▶ reports a failed History check and does not navigate', async () => {
  assigned.length = 0;
  shellNotices.length = 0;
  hostFixture.fail = 'Host unavailable';
  const { tree } = await renderAt('/app/explorer?path=%2Ffixture%2Froot');
  await clickRowStart(tree);
  hostFixture.fail = '';
  assert.deepEqual(assigned, []);
  assert.deepEqual(shellNotices, ["Couldn't open this folder's Session. Host unavailable."]);
  tree.unmount();
});

test('P295 standalone header ▶ and the folder "…" menu stay as on Beta', async () => {
  assigned.length = 0;
  hostFixture.requests.length = 0;
  const { tree, router } = await renderAt('/app/explorer?path=%2Ffixture%2Froot');
  assert.deepEqual(await openFolderMenu(tree), ['Copy path']);
  await act(async () => {
    await buttons(tree, 'oysterun-standalone-explorer-start-session-here')[0].props.onClick();
  });
  assert.equal(`${router.state.location.pathname}${router.state.location.search}`, '/app/session-setup?folder=%2Ffixture%2Froot');
  assert.equal(hostFixture.requests.includes('/sessions/collection?view=all'), false);
  assert.equal(hostFixture.requests.some((request) => request.startsWith('/sessions/history?')), false);
  tree.unmount();
});

test('P295 chat-opened Explorer is unchanged: no folder-row ▶ and no Resume', async () => {
  const { tree } = await renderAt('/app/sessions/s1/explorer?path=%2Ffixture%2Froot');
  assert.deepEqual(await openFolderMenu(tree), ['Copy path', 'Insert path to prompt']);
  assert.equal(buttons(tree, 'oysterun-standalone-explorer-row-start-session-here').length, 0);
  tree.unmount();
});

test('P295 folder picker is unchanged: no row menu and no folder-row ▶', async () => {
  const { tree } = await renderAt('/app/folder-picker?target=create-agent-folder&path=%2Ffixture%2Froot');
  assert(buttons(tree, 'oysterun-folder-picker-row-use-this-folder').length > 0, 'picker rows rendered');
  assert.equal(buttons(tree, 'oysterun-browse-row-menu').length, 0);
  assert.equal(buttons(tree, 'oysterun-standalone-explorer-row-start-session-here').length, 0);
  tree.unmount();
});
