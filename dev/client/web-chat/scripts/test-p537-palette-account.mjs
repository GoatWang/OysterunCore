// P537: mount the real shortcut controller and exercise its command handler.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../src/oysterun');
const read = (relative) => fs.readFileSync(path.join(src, relative), 'utf8');

const compile = (relative, deps, globals = {}) => {
  const output = ts.transpileModule(read(relative), {
    fileName: relative,
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(output, {
    module, exports: module.exports, console, URL, URLSearchParams, Event, setTimeout, clearTimeout, ...globals,
    require(id) {
      if (id in deps) return deps[id];
      throw new Error(`unexpected dependency ${id}`);
    },
  });
  return module.exports;
};

const palette = compile('shortcutPalette.ts', {
  '../../../session-data/session-tag-groups.mjs': { groupRunningSessionsByPrimaryTag: () => ({ untagged: [], groups: [] }) },
});
const locations = {
  chat: { pathname: '/app/sessions/s1/chat', search: '' },
  function: { pathname: '/app/scheduler', search: '' },
};

const runContext = async (kind) => {
  const navigateCalls = [];
  const confirmationStates = [];
  let logoutCalls = 0;
  const keydown = new Set();
  const documentStub = {
    activeElement: null,
    body: {},
    addEventListener(type, handler) { if (type === 'keydown') keydown.add(handler); },
    removeEventListener(type, handler) { if (type === 'keydown') keydown.delete(handler); },
    querySelector: () => null,
  };
  const windowStub = {
    location: { origin: 'http://host.test' },
    setTimeout,
    requestAnimationFrame: (callback) => callback(),
    dispatchEvent() {},
    open() {},
  };
  class ElementStub {}
  class HTMLElementStub extends ElementStub {}
  const PaletteStub = (props) => {
    confirmationStates.push(props.confirmation);
    return React.createElement('div', { 'data-mode': props.mode }, props.commands.map((command) =>
      React.createElement('button', {
        key: command.id,
        id: `command-${command.id}`,
        onClick: () => props.onRunCommand(command),
      }, command.label)));
  };
  const Controller = compile('OysterunShortcutController.tsx', {
    react: React,
    'react-router-dom': {
      useLocation: () => locations[kind],
      useNavigate: () => (target) => navigateCalls.push(target),
    },
    './surfaces/standalone/openWebsiteBrowser': { openWebsiteBrowser() {} },
    './OysterunHostClient': {
      getOysterunCleanSessionSurfaceFromPathname: (pathname) => pathname.endsWith('/chat') ? 'chat' : undefined,
      getOysterunHostSessionBrowserPath: () => undefined,
      getOysterunHostSessionChatPathForSession: (id) => `/app/sessions/${id}/chat`,
      getOysterunHostSessionIdFromPathname: (pathname) => pathname.includes('/sessions/s1/') ? 's1' : '',
      getOysterunRouteCHostCurrentWebsiteTarget: async () => undefined,
      // P682: the shared per-Session Website target store.
      getKnownOysterunRouteCWebsiteTarget: () => ({ known: false }),
      refreshOysterunRouteCWebsiteTarget: async () => undefined,
      subscribeOysterunRouteCWebsiteTarget: () => () => {},
      isOysterunCurrentChatReadOnly: () => false,
      isOysterunCleanSessionAppPath: (pathname) => pathname.includes('/sessions/'),
      refreshOysterunSessionMetadata: async () => undefined,
    },
    './device/OysterunDevice': { isOysterunNativeApp: () => false },
    './OysterunHostAuthBoundary': { logoutOysterunHost: async () => { logoutCalls += 1; } },
    './OysterunShortcutPalette': { OysterunShortcutPalette: PaletteStub },
    './sessionRowActions': { runSessionLifecycleAction: async () => ({}) },
    './shortcutPalette': palette,
    './messageSearchPaths': { buildOysterunMessageSearchPath: () => '/app/search' },
    './shortcutReference': { isOysterunShortcutReferenceKey: () => false },
    './OysterunTimelineKeyboard': {
      OYSTERUN_FOCUS_MESSAGES_EVENT: 'focus-messages',
      OYSTERUN_JUMP_TO_LATEST_EVENT: 'jump-latest',
    },
    './OysterunShortcutKeyboard': {
      blurOysterunFocusedTextControlOnEscape: () => false,
      isOysterunInputMethodEscape: () => false,
      focusOysterunComposerElement: () => false,
      getOysterunShortcutKey: (event) => event.key.toLowerCase(),
      isOysterunComposerFocusShortcut: () => false,
      shouldIgnoreOysterunShortcutEvent: () => false,
    },
  }, {
    document: documentStub,
    window: windowStub,
    navigator: { platform: 'MacIntel' },
    Element: ElementStub,
    HTMLElement: HTMLElementStub,
  }).OysterunShortcutController;

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(Controller, {
      currentSessionId: kind === 'chat' ? 's1' : '',
      sidebarOpen: true,
      sessions: kind === 'chat' ? [{ session_id: 's1', session_name: 'One' }] : [],
      openSidebar() {}, focusSidebar() {}, closeSidebar() {}, selectSession() {},
      handleSessionStopped: async () => undefined,
      handleSessionRestarted() {}, reportLifecycleError() {},
      shortcutReferenceOpen: false, openShortcutReference() {},
    }));
  });
  const openPalette = async () => {
    assert.ok(keydown.size > 0);
    const event = {
      key: 'P', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true,
      target: null, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() {},
    };
    await act(async () => { for (const handler of [...keydown]) handler(event); });
  };
  const clickCommand = async (id) => {
    const button = renderer.root.findByProps({ id: `command-${id}` });
    await act(async () => button.props.onClick());
  };

  await openPalette();
  assert.equal(renderer.root.findByProps({ id: 'command-change-password' }).children.join(''), 'Change Password');
  assert.equal(renderer.root.findByProps({ id: 'command-logout' }).children.join(''), 'Logout');
  await clickCommand('change-password');
  assert.deepEqual(navigateCalls, ['/app/change-password']);
  await openPalette();
  await clickCommand('logout');
  assert.equal(logoutCalls, 1);
  await openPalette();
  await clickCommand('open-mail');
  assert.deepEqual(navigateCalls, ['/app/change-password', '/app/mail']);
  assert.equal(confirmationStates.every((state) => state === undefined), true);
  await act(async () => renderer.unmount());
};

test('real controller runs account and tile commands on Chat and function pages', async () => {
  await runContext('chat');
  await runContext('function');
});
