#!/usr/bin/env node

// P581: the Host-wide Explorer and the In-Chat Explorer keep separate last
// locations. Opening the Host-wide Explorer from a Chat must not move the
// Session's In-Chat Explorer start (header folder button), and the reverse.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import { oysterunSharedModules } from './p732-shared-modules.mjs';
const P732 = oysterunSharedModules(React);

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BROWSE_ROOT = '/fixture/root';
const SESSION_FOLDER = '/fixture/root/agents/p581-project';

globalThis.window = { location: { origin: 'http://127.0.0.1:5274' } };

function compileModule(sourcePath, dependencies) {
  const compiled = ts.transpileModule(readFileSync(sourcePath, 'utf8'), {
    compilerOptions: {
      esModuleInterop: true,
      jsx: ts.JsxEmit.React,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
    fileName: sourcePath,
  });
  const loaded = { exports: {} };
  vm.runInNewContext(compiled.outputText, {
    console,
    Error,
    exports: loaded.exports,
    module: loaded,
    navigator: globalThis.navigator,
    require: (id) => {
      if (id === 'react') return React;
      if (Object.prototype.hasOwnProperty.call(dependencies, id)) return dependencies[id];
      if (id === '../../oysterunUserError') return { oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')), oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}` };
      if (/\/(OysterunControls|useOysterunConfirmation)$/.test(id)) return id.endsWith('/OysterunControls') ? P732.controls : P732.confirmation; // P732 shared modules
      throw new Error(`Unexpected P581 dependency: ${id}`);
    },
    URL,
    URLSearchParams,
    window: globalThis.window,
  });
  return loaded.exports;
}

// The Host client's path memory is keyed by the current Session; during an
// in-app navigation from a Chat, that Session stays current on /app/explorer.
function createHostModule(memory) {
  return {
    getOysterunRouteCPathMemory: () => ({ explorerPath: memory.explorer_paths.s1 ?? '' }),
    rememberOysterunRouteCExplorerPath(path) {
      memory.explorer_paths.s1 = path;
    },
    getOysterunCurrentSessionFolder: async () => SESSION_FOLDER,
    getOysterunHostSessionChatPath: () => '/app/sessions/s1/chat',
    getOysterunHostSessionIdFromPathname: (pathname) =>
      pathname.match(/^\/app\/sessions\/([^/]+)\//)?.[1] ?? null,
    oysterunHostPageErrorText: (error) => String(error),
    requestOysterunSessionSurface: async (path) => {
      if (path === '/agents/catalog') return { roots: { default: BROWSE_ROOT, home: '/' } };
      throw new Error(`unexpected Host read ${path}`);
    },
  };
}

function loadSurfaces(memory) {
  let explorerProps = null;
  const route = { pathname: '', search: '' };
  const ExplorerView = React.forwardRef((props, ref) => {
    explorerProps = props;
    React.useImperativeHandle(ref, () => ({ openCreateFolder() {} }));
    return React.createElement('div');
  });
  const shared = {
    'react-router-dom': {
      useLocation: () => route,
      useNavigate: () => () => {},
      useSearchParams: () => [new URLSearchParams(route.search)],
      useParams: () => ({ sessionId: 's1' }),
    },
    '../../explorer': { ExplorerView, buildFolderSessionsUrl: () => '/app/folder-sessions' },
    '../../OysterunHostClient': createHostModule(memory),
    '../../OysterunShellNotice': { showOysterunShellNotice() {} },
    '../SessionSurfaceStatus': { SessionSurfaceStatus: () => null },
    '../../OysterunSessionSwitcher': { OysterunPageSidebarToggle: () => null },
    '../../OysterunPageTitle': { OYSTERUN_CHAT_TITLE_STYLE: {} }, // P732 item 5: the page title style, as in the other harnesses
    './ExplorerHostAdapter': { createExplorerHostAdapter: () => ({}) },
    './FolderSessionsEntry': { folderHasRetainedHistory: async () => false },
    './ExplorerSurface.css': {},
    './StandaloneBrowseSurfaces.css': {},
  };
  const explorerDir = resolve(webRoot, 'src/oysterun/surfaces/explorer');
  const { StandaloneExplorerSurface } = compileModule(
    resolve(explorerDir, 'StandaloneBrowseSurfaces.tsx'),
    shared
  );
  const { ExplorerSurface } = compileModule(resolve(explorerDir, 'ExplorerSurface.tsx'), shared);
  async function open(Component, pathname) {
    route.pathname = pathname;
    route.search = '';
    explorerProps = null;
    let renderer;
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(Component));
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.ok(explorerProps, `${pathname} rendered its Explorer`);
    return { renderer, props: explorerProps };
  }
  return {
    openHostWide: () => open(StandaloneExplorerSurface, '/app/explorer'),
    openInChat: () => open(ExplorerSurface, '/app/sessions/s1/explorer'),
  };
}

async function testHostWideExplorerKeepsInChatStart() {
  const memory = { explorer_paths: {} };
  const surfaces = loadSurfaces(memory);

  const hostWide = await surfaces.openHostWide();
  assert.equal(hostWide.props.initialPath, BROWSE_ROOT, 'Host-wide Explorer starts at the Browse Root');
  hostWide.props.callbacks.rememberPath(BROWSE_ROOT);
  hostWide.props.callbacks.rememberPath(`${BROWSE_ROOT}/elsewhere`);
  hostWide.renderer.unmount();
  assert.deepEqual(memory.explorer_paths, {}, 'Host-wide Explorer leaves the Session memory alone');

  const inChat = await surfaces.openInChat();
  assert.equal(
    inChat.props.initialPath,
    SESSION_FOLDER,
    'header folder button still opens the Session folder after the Host-wide Explorer'
  );
  inChat.renderer.unmount();

  const again = await surfaces.openHostWide();
  assert.equal(
    again.props.initialPath,
    `${BROWSE_ROOT}/elsewhere`,
    'Host-wide Explorer reopens at its own last location'
  );
  again.renderer.unmount();
}

async function testInChatExplorerKeepsHostWideStart() {
  const memory = { explorer_paths: {} };
  const surfaces = loadSurfaces(memory);

  const inChat = await surfaces.openInChat();
  assert.equal(inChat.props.initialPath, SESSION_FOLDER);
  inChat.props.callbacks.rememberPath(`${SESSION_FOLDER}/src`);
  inChat.renderer.unmount();
  assert.equal(memory.explorer_paths.s1, `${SESSION_FOLDER}/src`, 'In-Chat Explorer keeps its memory');

  const hostWide = await surfaces.openHostWide();
  assert.equal(
    hostWide.props.initialPath,
    BROWSE_ROOT,
    'Host-wide Explorer does not open in the Session folder'
  );
  hostWide.renderer.unmount();

  const inChatAgain = await surfaces.openInChat();
  assert.equal(inChatAgain.props.initialPath, `${SESSION_FOLDER}/src`);
  inChatAgain.renderer.unmount();
}

function testHeaderFolderButtonName() {
  const source = readFileSync(
    resolve(webRoot, 'src/app/features/room/RoomViewHeader.tsx'),
    'utf8'
  );
  const start = source.indexOf('{routeCChatShell && oysterunExplorerPath && (');
  assert.ok(start >= 0, 'header folder button block exists');
  const block = source.slice(start, source.indexOf('data-testid="oysterun-routec-room-header-explorer"', start));
  assert.match(block, /<Text>In-Chat Explorer<\/Text>/);
  assert.match(block, /aria-label="Open In-Chat Explorer"/);
  assert.match(block, /title="Open In-Chat Explorer"/);
  assert.doesNotMatch(block, /"Open Explorer"|<Text>Explorer<\/Text>/);
}

test('Host-wide Explorer leaves the In-Chat Explorer start alone', testHostWideExplorerKeepsInChatStart);
test('In-Chat Explorer leaves the Host-wide Explorer start alone', testInChatExplorerKeepsHostWideStart);
test('header folder button is named In-Chat Explorer', testHeaderFolderButtonName);
