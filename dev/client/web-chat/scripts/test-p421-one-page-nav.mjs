// P421 one-page navigation (proposal 20261027_3, design post
// p421-one-page-nav-design-20261111, Owner 2026-11-11): the sidebar OYSTERUN
// block, the shortcut reference table and ⌘/, the function-page command
// palette, the swipes, and the function pages without bottom tabs or ☰ menus.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import { phoneChatSwipeAction } from '../../connectivity/phone-chat-swipe.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../src');
const read = (relative) => fs.readFileSync(path.join(src, relative), 'utf8');
// Values built inside the vm context carry its own Array prototype.
const plain = (value) => JSON.parse(JSON.stringify(value));

function compile(relative, deps = {}, globals = {}) {
  const output = ts.transpileModule(read(relative), {
    fileName: relative,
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
    console,
    URLSearchParams,
    ...globals,
    require(id) {
      if (id === 'react') return React;
      if (id === 'classnames') return (...names) => names.filter(Boolean).join(' ');
      if (id.endsWith('.css')) return new Proxy({}, { get: (_, key) => String(key) });
      if (id in deps) return deps[id];
      if (id === './OysterunControls') return { OysterunChevron: () => null, OysterunRefreshIcon: () => null };
      throw new Error(`Unexpected dependency ${id} in ${relative}`);
    },
  });
  return module.exports;
}

const searchPaths = compile('oysterun/messageSearchPaths.ts');
const tiles = compile('oysterun/oysterunFunctionTiles.ts', { './messageSearchPaths': searchPaths });
const reference = compile('oysterun/shortcutReference.ts');
const palette = compile('oysterun/shortcutPalette.ts', {
  '../../../provider-avatars/provider-avatar.mjs': { getProviderAvatar: () => ({}) },
  '../../../session-data/session-tag-groups.mjs': { groupRunningSessionsByPrimaryTag: () => ({ untagged: [], groups: [] }) },
});

// P529 (Owner 2026-11-14): the first row is New Session | Explorer | Full Text Search.
test('block: nine tiles in the design order (D1, P529 first row), three per row', () => {
  assert.deepEqual(
    plain(tiles.OYSTERUN_FUNCTION_TILES.map((tile) => tile.label)),
    ['New Session', 'Explorer', 'Full Text Search', 'Scheduler', 'Mail', 'Web', 'Host Preferences', 'Terminal', 'Usage']
  );
  assert.equal(tiles.OYSTERUN_FUNCTION_BLOCK_COLUMNS, 3);
  assert.deepEqual(
    plain(tiles.OYSTERUN_FUNCTION_TILES.map((tile) => tile.path ?? 'search')),
    ['/app/session-setup', '/app/explorer', 'search', '/app/scheduler', '/app/mail', '/app/web', '/app/settings', '/app/terminal', '/app/usage']
  );
  assert.deepEqual(
    plain(tiles.OYSTERUN_FUNCTION_TILES.filter((tile) => tile.lines).map((tile) => [tile.id, ...tile.lines])),
    [['search', 'Full Text', 'Search']],
    'only Full Text Search is split, on two lines'
  );
});

test('block: the tile of the page in the main area is marked; its second-level pages count for it; Chat marks none', () => {
  const active = (pathname, search = '') => tiles.getOysterunActiveFunctionTile(pathname, search);
  assert.equal(active('/home/search/', '?scope=all&entry=all'), 'search');
  assert.equal(active('/home/search/', '?session_id=a&scope=session'), null);
  assert.equal(active('/app/session-setup'), 'new-session');
  assert.equal(
    active(
      '/app/folder-picker',
      '?target=create-agent-folder&path=%2Ffixture&return_path=%2Fapp%2Fsession-setup'
    ),
    'new-session'
  );
  assert.equal(
    active(
      '/app/folder-picker',
      '?target=host-default-browse-path&path=%2Ffixture&return_path=%2Fapp%2Fsettings'
    ),
    'preferences'
  );
  assert.equal(active('/app/folder-picker'), null);
  assert.equal(active('/app/explorer'), 'explorer');
  assert.equal(active('/app/folder-sessions'), 'explorer');
  assert.equal(active('/app/scheduler'), 'scheduler');
  assert.equal(active('/app/mail'), 'mail');
  assert.equal(active('/app/mail/m1'), 'mail');
  assert.equal(active('/app/web'), 'web');
  assert.equal(active('/app/browser'), 'web');
  assert.equal(active('/app/settings'), 'preferences');
  assert.equal(active('/app/host-preferences/voice-input-usage'), 'preferences');
  assert.equal(active('/app/terminal'), 'terminal');
  assert.equal(active('/app/usage'), 'usage');
  assert.equal(active('/app/tool-detail'), 'usage');
  for (const sessionPage of ['chat', 'explorer', 'profile', 'loop', 'file-preview']) {
    assert.equal(active(`/app/sessions/a/${sessionPage}`), null, sessionPage);
  }
  assert.equal(active('/app/sessions'), null);
});

test('shortcut table: four groups, every shortcut, Ctrl on Windows and Linux (design D3)', () => {
  const apple = reference.buildOysterunShortcutReference(true);
  assert.deepEqual(plain(apple.map((group) => group.title)), ['General', 'Chat', 'Session list', 'Command palette']);
  const keys = (groups) => groups.flatMap((group) => group.rows.flatMap((row) => row.keys));
  // W6D: ⌘← (back a page outside a text box) is listed on Apple platforms only.
  assert.deepEqual(plain(apple[0].rows.map((row) => row.keys.join(' '))), ['⌘P', '⌘⇧P', '⌘⇧F', '⌘B', '⌘/', '⌘←']);
  for (const key of ['⌘1', 'J', 'K', '⌃`', 'Enter', '⇧Enter', 'Esc', '⌘⇧E', '↑', '↓', '⌘↑', '⌘↓', '←', '→', '⇧F10', '>']) {
    assert.ok(keys(apple).includes(key), key);
  }
  // P529: ⌘⇧F opens the page of the Full Text Search tile and is listed by that name.
  assert.deepEqual(plain(apple[0].rows.map((row) => row.label)),
    ['Switch Session', 'Command palette', 'Full Text Search', 'Show or hide the Session list', 'Keyboard shortcuts',
      'Back to the previous page']);
  const other = reference.buildOysterunShortcutReference(false);
  assert.deepEqual(plain(other[0].rows.map((row) => row.keys.join(' '))), ['Ctrl+P', 'Ctrl+Shift+P', 'Ctrl+Shift+F', 'Ctrl+B', 'Ctrl+/']);
  assert.ok(!keys(other).some((key) => /[⌘⇧⌃]/.test(key)), 'no Apple glyph on Windows or Linux');
  // P604: ⌥↑/⌥↓ (Alt+↑/Alt+↓) jump between completed replies after ⌘1.
  const reply = (groups) => groups.find((group) => group.title === 'Chat').rows.find((row) => row.label === 'Previous or next completed reply');
  assert.deepEqual(plain(reply(apple).keys), ['⌥↑', '⌥↓']);
  assert.equal(reply(apple).detail, 'After ⌘1');
  assert.deepEqual(plain(reply(other).keys), ['Alt+↑', 'Alt+↓']);
  assert.equal(reply(other).detail, 'After Ctrl+1');
  assert.equal(apple.find((group) => group.title === 'Session list').rows.find((row) => row.label === 'Move').detail,
    'Also between the function tiles');
});

test('⌘/ (Windows and Linux Ctrl+/) opens the table (Owner Q4 "A")', () => {
  const event = (overrides) => ({ key: '/', code: 'Slash', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...overrides });
  assert.equal(reference.isOysterunShortcutReferenceKey(event({ metaKey: true }), true), true);
  assert.equal(reference.isOysterunShortcutReferenceKey(event({ ctrlKey: true }), true), false);
  assert.equal(reference.isOysterunShortcutReferenceKey(event({ ctrlKey: true }), false), true);
  assert.equal(reference.isOysterunShortcutReferenceKey(event({ metaKey: true }), false), false);
  assert.equal(reference.isOysterunShortcutReferenceKey(event({ metaKey: true, shiftKey: true }), true), false);
  assert.equal(reference.isOysterunShortcutReferenceKey(event({ metaKey: true, key: 'p', code: 'KeyP' }), true), false);
});

test('command palette on a function page leaves out what belongs to one Session (design §5)', () => {
  const functionIds = ['open-new-session', 'open-explorer', 'open-full-text-search', 'open-scheduler', 'open-mail',
    'open-web', 'open-host-preferences', 'open-terminal', 'open-token-usage'];
  const accountIds = ['change-password', 'logout'];
  const ids = [...functionIds, ...accountIds, 'in-chat-explorer', 'pinned', 'search', 'loop', 'profile', 'toggle-sidebar', 'focus-sidebar',
    'switch-session', 'focus-composer', 'jump-latest', 'focus-messages', 'website', 'restart-session', 'stop-session'];
  const commands = ids.map((id) => ({ id, label: id }));
  const kept = (hasSession) => plain(palette.filterShortcutCommandsForFunctionPage(commands, { hasSession }).map((c) => c.id));
  const expected = [...functionIds, ...accountIds, 'toggle-sidebar', 'focus-sidebar', 'switch-session', 'website'];
  assert.deepEqual(kept(true), expected);
  assert.deepEqual(kept(false), expected);
});

test('swipes (scope item 8): right opens a closed drawer; with the drawer open or at desktop width it does nothing', () => {
  const swipe = (deltaX, sidebarOpen, wide) => phoneChatSwipeAction({ deltaX, deltaY: 0, sidebarOpen, wide, back: false });
  assert.equal(swipe(120, false, false), 'open');
  assert.equal(swipe(120, true, false), 'none');
  assert.equal(swipe(120, false, true), 'none');
  assert.equal(swipe(-120, true, false), 'close');
  assert.equal(swipe(-120, false, false), 'none');
  // Cinny's own pages keep their back swipe.
  assert.equal(phoneChatSwipeAction({ deltaX: 120, deltaY: 0, sidebarOpen: true, wide: false }), 'back');
});

function mountBlock({ pathname = '/app/scheduler', keyboard = true, unread = 3, stored = new Map() } = {}) {
  const opened = [];
  const windowStub = {
    localStorage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
    matchMedia: () => ({ matches: keyboard, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (fn) => fn(),
    addEventListener() {},
    removeEventListener() {},
  };
  const block = compile(
    'oysterun/OysterunSidebarFunctionBlock.tsx',
    {
      './messageSearchPaths': searchPaths,
      './OysterunHostAuthBoundary': { logoutOysterunHost: async () => undefined },
      './surfaces/shared/sharedHostMenu': compile('oysterun/surfaces/shared/sharedHostMenu.ts'),
      './surfaces/mail/useMailUnreadCount': {
        useMailUnreadCount: () => unread,
        formatMailUnreadCount: (count) => (count > 0 ? String(count) : ''),
      },
      './surfaces/terminal/terminalKeyboardHandoff': { holdKeyboardForMenuPath: () => undefined },
      './oysterunFunctionTiles': tiles,
    },
    { window: windowStub, navigator: { platform: 'MacIntel' }, document: { addEventListener() {}, removeEventListener() {} } }
  );
  function Harness() {
    const [expanded, setExpanded] = block.useOysterunFunctionBlockExpanded();
    return React.createElement(block.OysterunSidebarFunctionBlock, {
      expanded,
      onToggle: () => setExpanded(!expanded),
      activeTile: tiles.getOysterunActiveFunctionTile(pathname, ''),
      currentSessionId: 's1',
      onOpen: (target) => opened.push(target),
      onOpenShortcuts: () => opened.push('shortcuts'),
    });
  }
  let renderer;
  act(() => {
    renderer = TestRenderer.create(React.createElement(Harness));
  });
  return { renderer, opened, stored, block };
}

const byProps = (renderer, props) =>
  renderer.root.findAll((node) => typeof node.type === 'string' && Object.entries(props).every(([k, v]) => node.props[k] === v));

test('mounted block: tiles open their page, the shown page is marked, Mail shows its unread count', () => {
  const { renderer, opened } = mountBlock();
  const tileButtons = renderer.root.findAll((node) => node.type === 'button' && node.props['data-oysterun-function-tile']);
  assert.equal(tileButtons.length, 9);
  assert.deepEqual(byProps(renderer, { 'aria-current': 'page' }).map((n) => n.props['data-oysterun-function-tile']), ['scheduler']);
  for (const button of tileButtons) act(() => button.props.onClick());
  assert.deepEqual(opened, [
    '/app/session-setup', '/app/explorer', '/home/search/?session_id=s1&scope=all&entry=all',
    '/app/scheduler', '/app/mail', '/app/web', '/app/settings', '/app/terminal', '/app/usage',
  ]);
  // P529: the Full Text Search tile reads as one name and shows two lines.
  const search = byProps(renderer, { 'data-oysterun-function-tile': 'search' })[0];
  assert.equal(search.props['aria-label'], 'Full Text Search');
  const searchJson = JSON.stringify(TestRenderer.create(search.props.children[1]).toJSON());
  assert.match(searchJson, /"Full Text",\{"type":"br","props":\{\},"children":null\},"Search"/);
  const mail = byProps(renderer, { 'data-oysterun-function-tile': 'mail' })[0];
  assert.equal(mail.props['aria-label'], 'Mail, 3 unread');
  assert.equal(byProps(renderer, { 'data-oysterun-mail-unread-badge': 'true' }).length, 1);
  // Every tile and the header take part in the sidebar keyboard order.
  assert.equal(renderer.root.findAll((n) => typeof n.props['data-oysterun-sidebar-item'] === 'string').length, 10);
});

test('mounted block: the fold is remembered; folded, only the header stays and the link goes with the tiles', () => {
  const { renderer, stored } = mountBlock();
  assert.equal(byProps(renderer, { 'data-testid': 'oysterun-sidebar-keyboard-shortcuts' }).length, 1);
  const header = byProps(renderer, { 'data-oysterun-sidebar-item': 'block:header' })[0];
  assert.equal(header.props['aria-expanded'], true);
  act(() => header.props.onClick());
  assert.equal(stored.get('oysterun.sidebar_function_block_expanded.v1'), 'false');
  assert.equal(renderer.root.findAll((node) => node.props['data-oysterun-function-tile']).length, 0);
  assert.equal(byProps(renderer, { 'data-testid': 'oysterun-sidebar-keyboard-shortcuts' }).length, 0);
  // Owner question (b) open: the unread count is not shown while folded (as the design mock).
  assert.equal(byProps(renderer, { 'data-oysterun-mail-unread-badge': 'true' }).length, 0);
  const remembered = mountBlock({ stored });
  assert.equal(byProps(remembered.renderer, { 'data-oysterun-sidebar-item': 'block:header' })[0].props['aria-expanded'], false);
});

test('mounted block: the ⌘/ mark shows only with a keyboard; the link opens the table', () => {
  const withKeyboard = mountBlock({ keyboard: true });
  const link = byProps(withKeyboard.renderer, { 'data-testid': 'oysterun-sidebar-keyboard-shortcuts' })[0];
  assert.ok(link.findAll((n) => n.type === 'kbd').length === 1);
  act(() => link.props.onClick());
  assert.deepEqual(withKeyboard.opened, ['shortcuts']);
  const touch = mountBlock({ keyboard: false });
  const touchLink = byProps(touch.renderer, { 'data-testid': 'oysterun-sidebar-keyboard-shortcuts' })[0];
  assert.equal(touchLink.findAll((n) => n.type === 'kbd').length, 0);
});

test('mounted header ☰ menu holds only Change Password and Logout (Owner Q1)', () => {
  const { renderer, block } = mountBlock();
  const opened = [];
  let menu;
  act(() => {
    menu = TestRenderer.create(React.createElement(block.OysterunSidebarAccountMenu, { onOpen: (p) => opened.push(p) }));
  });
  const button = byProps(menu, { 'aria-label': 'Open menu' })[0];
  act(() => button.props.onClick());
  const items = menu.root.findAll((n) => n.type === 'button' && n.props.role === 'menuitem');
  assert.deepEqual(items.map((n) => n.children.join('')), ['Change Password', 'Logout']);
  act(() => items[0].props.onClick());
  assert.deepEqual(opened, ['/app/change-password']);
  renderer.unmount();
});

test('mounted shortcut table: two columns, one on a phone with "For a connected keyboard"; Esc closes and focus returns', () => {
  const listeners = new Map();
  const previous = { focused: 0, isConnected: true, focus() { this.focused += 1; } };
  const doc = { activeElement: previous };
  // Esc is taken on the window, ahead of the drawer's own Esc on the document.
  const win = {
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
  };
  const overlay = compile(
    'oysterun/OysterunShortcutReference.tsx',
    { 'react-dom': { createPortal: (node) => node }, './shortcutReference': reference },
    { document: doc, window: win, navigator: { platform: 'MacIntel' }, HTMLElement: Object }
  );
  for (const phone of [false, true]) {
    let closed = 0;
    let renderer;
    act(() => {
      renderer = TestRenderer.create(
        React.createElement(overlay.OysterunShortcutReference, { phone, onClose: () => { closed += 1; } }),
        { createNodeMock: () => ({ focus() {} }) }
      );
    });
    const dialog = byProps(renderer, { 'data-testid': 'oysterun-shortcut-reference' })[0];
    assert.equal(dialog.props['data-oysterun-shortcut-reference-columns'], phone ? '1' : '2');
    assert.equal(JSON.stringify(renderer.toJSON()).includes('For a connected keyboard'), phone);
    const event = { key: 'Escape', preventDefault() {}, stopPropagation() {} };
    listeners.get('keydown')(event);
    assert.equal(closed, 1);
    act(() => renderer.unmount());
  }
  assert.equal(previous.focused, 2, 'focus returns to where it was');
});

test('function pages: no bottom tabs or ☰ menu; first-level pages start with the sidebar toggle, second-level keep ←', () => {
  const frame = read('oysterun/surfaces/shared/SharedHostFrame.tsx');
  assert.doesNotMatch(frame, /className="(?:bottom-nav|menu-drawer)|SHARED_HOST_MENU_ITEMS\.map/);
  assert.match(frame, /const firstLevel = root \|\| \(backPath === '\/app\/sessions' && !onBack\);/);
  assert.match(frame, /\{firstLevel \? \(\s*<OysterunPageSidebarToggle \/>/);
  for (const file of [
    'oysterun/surfaces/mail/MailSurface.tsx',
    'oysterun/surfaces/explorer/StandaloneBrowseSurfaces.tsx',
    'oysterun/surfaces/standalone/OriginalStandaloneChrome.tsx',
    'oysterun/surfaces/utilities/StandaloneUtilitySurfaces.tsx',
    'oysterun/surfaces/search/OysterunMessageSearchPage.tsx',
  ]) {
    const source = read(file);
    assert.match(source, /<OysterunPageSidebarToggle \/>/, file);
    assert.doesNotMatch(source, /className="(?:bottom-nav|menu-drawer)|SHARED_HOST_MENU_ITEMS|StandaloneBottomNav|ORIGINAL_MAIL_NAV/, file);
  }
  assert.match(read('oysterun/surfaces/terminal/TerminalSurface.tsx'), /<UtilityShell title="Terminal"[^>]*sidebarToggle>/);
  assert.doesNotMatch(read('oysterun/surfaces/settings/HostPreferencesSurface.tsx'), /onBack=\{\(\) => navigate\('\/app\/sessions'\)\}/);
  assert.equal(fs.existsSync(path.join(src, 'oysterun/surfaces/explorer/StandaloneBottomNav.tsx')), false);
  assert.equal(fs.existsSync(path.join(src, 'oysterun/surfaces/mail/OriginalMailChromeMarkup.ts')), false);
});

test('sidebar: on every page, |< / >| labels, header ☰ in place of "Switch Session", no All Sessions row', () => {
  const sidebar = read('oysterun/OysterunSessionSwitcher.tsx');
  assert.match(sidebar, /const open = openPreference;/);
  assert.match(sidebar, /const sidebarToggleLabel = \(open: boolean\) => \(open \? 'Collapse sidebar' : 'Open sidebar'\);/);
  assert.match(sidebar, /<OysterunSidebarAccountMenu onOpen=\{openFunctionPath\} \/>/);
  assert.doesNotMatch(sidebar, /Switch Session<|All Sessions|data-oysterun-search-all-sessions/);
  // A function page leaves the rows unhighlighted; Current stays on the last Chat.
  assert.match(sidebar, /highlighted=\{onSessionPage && row\.session_id === currentSessionId\}/);
  assert.match(sidebar, /current=\{row\.session_id === currentSessionId\}/);
  // The swipes and the drawer belong to the shell on every page.
  assert.match(sidebar, /useOysterunCapacitorSwipeBack\(\{[\s\S]*?back: false,\s*\}\);/);
  // P632 F1: a new Session Setup entry (query only) is a page change too.
  assert.match(sidebar, /if \(!desktop\) setOpen\(false\);\n\s+\}, \[desktop, location\.pathname, sessionSetupEntryKey\]\);/);
  const router = read('app/pages/Router.tsx');
  assert.match(router, /<OysterunColdSessionShell>\s*<Outlet \/>\s*<\/OysterunColdSessionShell>/);
});

test('shortcuts on every page; the Terminal screen keeps every key (Owner Q5 "A")', () => {
  const controller = read('oysterun/OysterunShortcutController.tsx');
  assert.doesNotMatch(controller, /onSidebarPage/);
  assert.match(controller, /target\.closest\('\.terminal-screen, \.xterm'\)/);
  assert.match(controller, /if \(isInsideTerminalScreen\(event\.target\)\) return;\n\s+if \(isOysterunShortcutReferenceKey\(event, isApplePlatform\(\)\)\)/);
  assert.match(controller, /filterShortcutCommandsForFunctionPage\(list, \{ hasSession: Boolean\(pageSessionId\) \}\)/);
});

test('Reference is disabled on a function page with the reason, as for the current Session (Owner Q-A "B")', () => {
  const sidebar = read('oysterun/OysterunSessionSwitcher.tsx');
  assert.match(sidebar, /rowActionMenu\.row\.session_id === currentSessionId\s*\?\s*'Current Session cannot reference itself'\s*:\s*onFunctionPage\s*\?\s*'Open a chat to reference'/);
  assert.match(sidebar, /title=\{referenceUnavailableReason \|\| 'Insert an @@ Session reference'\}/);
  assert.match(sidebar, /`Reference unavailable\. \$\{referenceUnavailableReason\}`/);
});

test('F1: the Mail tile follows a read, unread, archive or delete made on the Mail page, and leaving Mail reads it again', () => {
  const requests = [];
  const mail = compile(
    'oysterun/surfaces/mail/useMailUnreadCount.ts',
    {
      '../../OysterunHostClient': {
        requestOysterunSessionSurface: (path) => {
          requests.push(path);
          return Promise.resolve({ unread_count: 2 });
        },
      },
      './MailNotificationAdapter': { subscribeMailChanges: () => () => undefined },
    },
    { document: { querySelector: () => null, addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' } }
  );
  let shown;
  function Tile({ refreshKey }) {
    shown = mail.useMailUnreadCount(true, refreshKey);
    return null;
  }
  let renderer;
  act(() => {
    renderer = TestRenderer.create(React.createElement(Tile, { refreshKey: 'mail' }));
  });
  assert.equal(requests.length, 1);
  act(() => mail.publishMailUnreadCount(1));
  assert.equal(shown, 1, 'the count read after marking one Mail read reaches the tile at once');
  act(() => renderer.update(React.createElement(Tile, { refreshKey: 'other' })));
  assert.equal(requests.length, 2, 'leaving the Mail pages reads the count again');
  act(() => renderer.unmount());
  const consumer = read('oysterun/surfaces/mail/OriginalMailConsumer.ts');
  assert.match(consumer, /function refreshMailUnreadBadge\(\) \{\s*publishMailUnreadCount\(/);
  assert.match(read('oysterun/OysterunSidebarFunctionBlock.tsx'), /useMailUnreadCount\(true, activeTile === 'mail' \? 'mail' : 'other'\)/);
});

test('F2: a tap never rings the ☰, its menu, the shortcuts link or the table ✕; Tab, Esc and ⌘/ do', () => {
  const focusModule = compile('oysterun/OysterunSidebarKeyboardFocus.ts');
  const listeners = {};
  const marked = new Set();
  const element = (attrs) => ({
    hasAttribute: (name) => name in attrs,
    setAttribute: (name) => { if (name === focusModule.OYSTERUN_SIDEBAR_KEYBOARD_FOCUS_ATTRIBUTE) marked.add(element); },
    removeAttribute: () => marked.clear(),
    focus() {},
  });
  const doc = {
    activeElement: null,
    addEventListener: (type, fn) => { listeners[type] = fn; },
    removeEventListener() {},
    querySelectorAll: () => [],
  };
  const tracker = focusModule.createOysterunSidebarKeyboardFocus(doc);
  tracker.install();
  const menuButton = { ...element({ 'data-oysterun-keyboard-ring': '' }) };
  let ringed = false;
  menuButton.setAttribute = () => { ringed = true; };
  listeners.pointerdown({});
  listeners.focusin({ target: menuButton });
  assert.equal(ringed, false, 'tap then scripted focus: no ring');
  for (const key of [{ key: 'Tab' }, { key: 'Escape' }, { key: '/', metaKey: true }]) {
    ringed = false;
    listeners.pointerdown({});
    listeners.keydown(key);
    listeners.focusin({ target: menuButton });
    assert.equal(ringed, true, JSON.stringify(key));
  }
  for (const file of ['oysterun/OysterunSidebarFunctionBlock.css.ts', 'oysterun/OysterunShortcutReference.css.ts']) {
    assert.doesNotMatch(read(file), /focus-visible/, file);
  }
  assert.equal((read('oysterun/OysterunSidebarFunctionBlock.tsx').match(/data-oysterun-keyboard-ring="true"/g) || []).length, 3);
  assert.match(read('oysterun/OysterunShortcutReference.tsx'), /data-oysterun-keyboard-ring="true"/);
});

test('O2: a function page opened cold marks the remembered last Chat Current while it runs', () => {
  const router = read('app/pages/Router.tsx');
  assert.match(router, /const \[lastChat\] = useState\(readOysterunLastChat\);/);
  assert.match(router, /row\.kind === 'running' && row\.session_id === lastChat/);
  assert.match(router, /currentSessionId=\{currentSessionId\}\s*onSelectSession=\{openSessionChat\}/);
});

