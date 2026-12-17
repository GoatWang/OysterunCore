import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import process from 'node:process';
import { build } from 'esbuild';

const webChat = path.resolve(import.meta.dirname, '..');
const read = (relative) => readFileSync(path.join(webChat, relative), 'utf8');
const compiled = path.join(process.env.TMPDIR || '/tmp', 'p399-shortcut-palette-test.mjs');
const keyboardCompiled = path.join(process.env.TMPDIR || '/tmp', 'p399-shortcut-keyboard-test.mjs');

await build({
  entryPoints: [path.join(webChat, 'src/oysterun/shortcutPalette.ts')],
  outfile: compiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});

await build({
  entryPoints: [path.join(webChat, 'src/oysterun/OysterunShortcutKeyboard.ts')],
  outfile: keyboardCompiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});

const {
  filterShortcutCommands,
  filterShortcutCommandsForReadOnlyChat,
  filterShortcutSessions,
  initialShortcutSessionIndex,
  moveShortcutSelection,
  OYSTERUN_ACCOUNT_PALETTE_COMMANDS,
  OYSTERUN_FUNCTION_PALETTE_COMMANDS,
} = await import(`${pathToFileURL(compiled).href}?p399=${Date.now()}`);
const {
  blurOysterunFocusedTextControlOnEscape,
  createOysterunPostCompositionEnterGuard,
  getOysterunShortcutKey,
  shouldIgnoreOysterunShortcutEvent,
} = await import(`${pathToFileURL(keyboardCompiled).href}?p399=${Date.now()}`);

let blurred = 0;
const searchOwnerDocument = { activeElement: null };
const searchInput = {
  blur: () => {
    blurred += 1;
  },
  matches: (selector) => selector.includes('input:not'),
  ownerDocument: searchOwnerDocument,
};
searchOwnerDocument.activeElement = searchInput;
assert.equal(
  blurOysterunFocusedTextControlOnEscape({
    altKey: false,
    ctrlKey: false,
    defaultPrevented: false,
    key: 'Escape',
    metaKey: false,
    shiftKey: false,
    target: searchInput,
  }),
  true
);
assert.equal(blurred, 1, 'Escape blurs the focused search input');
assert.equal(
  blurOysterunFocusedTextControlOnEscape({
    altKey: false,
    ctrlKey: false,
    defaultPrevented: true,
    key: 'Escape',
    metaKey: false,
    shiftKey: false,
    target: searchInput,
  }),
  false,
  'a component-handled Escape is left alone'
);
searchOwnerDocument.activeElement = null;
assert.equal(
  blurOysterunFocusedTextControlOnEscape({
    altKey: false,
    ctrlKey: false,
    defaultPrevented: false,
    key: 'Escape',
    metaKey: false,
    shiftKey: false,
    target: searchInput,
  }),
  false,
  'an input closed by its own Escape handler is not blurred afterward'
);
assert.equal(blurred, 1);

const safariMetaE = {
  code: 'KeyE',
  ctrlKey: false,
  isComposing: false,
  key: 'Process',
  keyCode: 229,
  metaKey: true,
  repeat: false,
};
assert.equal(shouldIgnoreOysterunShortcutEvent(safariMetaE), false);
assert.equal(getOysterunShortcutKey(safariMetaE), 'e');
assert.equal(
  getOysterunShortcutKey({ code: 'Backquote', key: 'Dead', keyCode: 192 }),
  '`',
  'Safari Ctrl+Backquote normalizes the Dead key'
);
assert.equal(
  shouldIgnoreOysterunShortcutEvent({ ...safariMetaE, isComposing: true }),
  true,
  'real composition still blocks shortcuts'
);

const postCompositionEnter = createOysterunPostCompositionEnterGuard();
postCompositionEnter.reset();
postCompositionEnter.record(1000);
assert.equal(postCompositionEnter.consume({ key: 'Enter', timeStamp: 1001 }), true);
assert.equal(
  postCompositionEnter.consume({ key: 'Enter', timeStamp: 1002 }),
  false,
  'the second Enter sends normally'
);
postCompositionEnter.reset();
postCompositionEnter.markComposingKeyDown({ key: 'Enter' });
postCompositionEnter.record(2000);
assert.equal(
  postCompositionEnter.consume({ key: 'Enter', timeStamp: 2001 }),
  true,
  'Safari still suppresses the post-composition keydown when the physical Enter was first reported as composing'
);
assert.equal(
  postCompositionEnter.consume({ key: 'Enter', timeStamp: 2002 }),
  false,
  'the following Enter sends normally'
);

const rows = [
  {
    session_id: 'current',
    session_name: 'Current Session',
    tags: ['web'],
    agent_folder: '/projects/site',
    runtime: 'codex',
    model: 'gpt-6',
  },
  {
    session_id: 'next',
    session_name: 'Billing API',
    tags: ['backend'],
    agent_folder: '/projects/payments',
    runtime: 'grok',
    model: 'grok-code-fast-1',
  },
  {
    session_id: 'third',
    session_name: 'Documentation',
    tags: ['docs'],
    agent_folder: '/projects/handbook',
    runtime: 'claude',
    model: 'sonnet',
  },
];

assert.deepEqual(
  filterShortcutSessions(rows, 'billing backend').map((row) => row.session_id),
  ['next']
);
assert.deepEqual(
  filterShortcutSessions(rows, 'payments grok').map((row) => row.session_id),
  ['next']
);
assert.deepEqual(
  filterShortcutSessions(rows, 'SONNET').map((row) => row.session_id),
  ['third']
);
assert.equal(
  initialShortcutSessionIndex(rows, 'current'),
  1,
  'Quick Open preselects the next Session'
);
assert.equal(initialShortcutSessionIndex(rows, 'third'), 0, 'the next Session wraps');
assert.equal(moveShortcutSelection(0, 3, -1), 2);
assert.equal(moveShortcutSelection(2, 3, 1), 0);

const commands = [
  ...OYSTERUN_FUNCTION_PALETTE_COMMANDS,
  ...OYSTERUN_ACCOUNT_PALETTE_COMMANDS,
  { id: 'search', label: 'Search Messages', detail: 'In this Session', glyph: '⌕' },
  { id: 'website', label: 'Open Website', glyph: '◎' },
  { id: 'toggle-sidebar', label: 'Toggle Session List', glyph: '◫' },
  { id: 'focus-sidebar', label: 'Focus Session List', glyph: '≡' },
  { id: 'switch-session', label: 'Switch Session…', glyph: '↔' },
  { id: 'focus-composer', label: 'Focus Composer', glyph: 'T' },
  { id: 'jump-latest', label: 'Jump to Latest', glyph: '↓' },
  { id: 'focus-messages', label: 'Focus Messages', glyph: '1' },
  { id: 'in-chat-explorer', label: 'Open In-Chat Explorer', glyph: '▣' },
  { id: 'pinned', label: 'Show Pinned Messages', glyph: '⚑' },
  { id: 'loop', label: 'Open Loop', glyph: '◴' },
  { id: 'profile', label: 'Open Session Profile', glyph: '♙' },
  { id: 'restart-session', label: 'Restart Session', detail: 'Asks to confirm', glyph: '↻' },
  { id: 'stop-session', label: 'Stop Session', detail: 'Asks to confirm', glyph: '⏻' },
];
assert.deepEqual(
  filterShortcutCommands(
    [
      { id: 'switch-model', label: 'Switch model…', detail: 'This Session, from its next turn' },
      { id: 'switch-session', label: 'Switch Session…' },
    ],
    'switch session'
  ).map((command) => command.id),
  ['switch-session', 'switch-model'],
  'P546 a command name match ranks above a detail-only match'
);
assert.deepEqual(
  filterShortcutCommands(commands, 'st').map((command) => command.id),
  [
    'stop-session',
    'open-host-preferences',
    'toggle-sidebar',
    'focus-sidebar',
    'jump-latest',
    'restart-session',
  ]
);
assert.deepEqual(
  filterShortcutCommandsForReadOnlyChat(commands).map((command) => command.id),
  [
    ...OYSTERUN_FUNCTION_PALETTE_COMMANDS.map((command) => command.id),
    ...OYSTERUN_ACCOUNT_PALETTE_COMMANDS.map((command) => command.id),
    'search',
    'website',
    'toggle-sidebar',
    'focus-sidebar',
    'switch-session',
    'jump-latest',
    'focus-messages',
  ],
  'read-only Chat keeps its menu commands and global commands only'
);
assert.deepEqual(
  filterShortcutCommands(commands, 'confirm').map((command) => command.id),
  ['restart-session', 'stop-session']
);

const switcher = read('src/oysterun/OysterunSessionSwitcher.tsx');
const controller = read('src/oysterun/OysterunShortcutController.tsx');
const shortcutPaletteSource = read('src/oysterun/shortcutPalette.ts');
const palette = read('src/oysterun/OysterunShortcutPalette.tsx');
const editor = read('src/app/components/editor/Editor.tsx');
const editorKeyboard = read('src/app/components/editor/keyboard.ts');
const cinnySearch = read('src/app/features/search/Search.tsx');
const roomHeader = read('src/app/features/room/RoomViewHeader.tsx');
const preview = read('src/oysterun/preview/PreviewSurface.tsx');

for (const id of [
  'in-chat-explorer',
  'open-new-session',
  'open-explorer',
  'open-full-text-search',
  'open-scheduler',
  'open-mail',
  'open-web',
  'open-host-preferences',
  'open-terminal',
  'open-token-usage',
  'change-password',
  'logout',
  'pinned',
  'search',
  'loop',
  'profile',
  'toggle-sidebar',
  'focus-sidebar',
  'switch-session',
  'focus-composer',
  'jump-latest',
  'focus-messages',
  'website',
  'restart-session',
  'stop-session',
]) {
  assert.match(
    `${controller}\n${shortcutPaletteSource}`,
    new RegExp(`id: '${id}'`),
    `${id} is in the accepted command list`
  );
}
assert.doesNotMatch(editor, /toggleKeyboardShortcut/, 'composer formatting shortcuts are detached');
assert.match(editor, /isFormattingKeyboardShortcut\(evt\)/);
assert.match(editor, /evt\.nativeEvent\.isComposing/);
assert.match(editorKeyboard, /const FORMATTING_HOTKEYS = \[/);
assert.match(editorKeyboard, /'mod\+e'/);
assert.doesNotMatch(cinnySearch, /mod\+k|Hotkey:/, 'Cinny Cmd+K is removed');
assert.match(controller, /shouldIgnoreOysterunShortcutEvent\(event\)/);
assert.match(controller, /getOysterunShortcutKey\(event\)/);
assert.match(controller, /blurOysterunFocusedTextControlOnEscape\(event\)/);
assert.doesNotMatch(
  controller,
  /key === 'f' && !event\.shiftKey/,
  'plain Cmd/Ctrl+F remains the browser find shortcut in Chat'
);
assert.match(controller, /key === 'f' && event\.shiftKey/);
assert.match(
  controller,
  /buildOysterunMessageSearchPath\(\{ scope: 'all', sessionId: pageSessionId \}\)/
);
assert.match(controller, /!onComposerPage \|\| readOnlyStoppedChat/);
// P587 rewrote the Preview keys into one handler for ⌘F (open the in-file find) and ⌘G / ⇧⌘G (next / previous match).
assert.match(
  preview,
  /const key = event\.key\.toLocaleLowerCase\(\);\s*if \(key !== 'f' && key !== 'g'\) return;/,
  'File Preview keeps in-file find'
);
assert.match(switcher, /data-oysterun-session-row-main="true"/);
assert.match(switcher, /sessionSidebarKeyDecision\(\{/, 'P459: the sidebar keys follow the visible list');
assert.match(controller, /focusSidebar/, 'Cmd+Shift+E enters through the sidebar list');
assert.match(controller, /runSessionLifecycleAction\(action, pageSession\)/);
assert.match(controller, /handleSessionStopped\(pageSession\.session_id\)/);
assert.match(controller, /handleSessionRestarted\(pageSession\.session_id, response\.session_id\)/);
assert.match(palette, /Nothing happens until you press/);
assert.match(palette, /if \(confirmation\) onCancelConfirmation\(\)/);
assert.match(roomHeader, /data-oysterun-shortcut-pinned-messages="true"/);

console.log('P399 shortcut controller and product contracts passed.');
