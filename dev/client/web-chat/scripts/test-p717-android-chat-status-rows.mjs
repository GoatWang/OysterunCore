// P717: in the Android App's Chat the reconnecting banner and the debug
// connection row sit below the system status bar; iPhone and browsers keep
// their existing layout.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = relative => readFileSync(resolve(root, relative), 'utf8');
const source = read('src/oysterun/OysterunInternalConnectivityStatusBar.tsx');
const state = { android: false, debugEnabled: false };
const element = (type, props, ...children) => ({ type, props: { ...(props || {}), children } });
const module = { exports: {} };
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText, {
  module, exports: module.exports, console,
  require(id) {
    if (id === 'react') return { __esModule: true, default: { createElement: element }, createElement: element, useCallback: f => f, useEffect() {}, useState: v => [v, () => {}] };
    if (id === 'matrix-js-sdk') return { SyncState: {} };
    if (id === './device/OysterunDevice') return { isOysterunAndroidApp: () => state.android };
    if (id === './OysterunHostClient') return { isOysterunRouteCInternalConnectivityStatusBarEnabled: () => state.debugEnabled };
    if (id.endsWith('.css')) return {};
    return {};
  },
});
const { OysterunInternalConnectivityStatusBar: Bar } = module.exports;
const banner = { type: 'SyncStatus' };
const render = (chat) => Bar({ mx: {}, originalStatusBar: banner, debugStatusBarVisible: chat });
const wrapped = node => node?.type === 'div' && node.props.className === 'oysterun-android-chat-status-rows';

for (const debugEnabled of [false, true]) {
  state.debugEnabled = debugEnabled;
  // Android App Chat: rows wrapped (debug on or off).
  state.android = true;
  const chat = render(true);
  assert.ok(wrapped(chat), `Android Chat, debug ${debugEnabled}: rows are wrapped`);
  const inner = chat.props.children[0];
  if (debugEnabled) assert.notEqual(inner, banner, 'debug on: the stack (banner + debug row) is inside');
  else assert.equal(inner, banner, 'debug off: only the banner is inside');
  // Android App outside Chat: unchanged.
  assert.equal(render(false), banner);
  // iPhone App / browsers: unchanged.
  state.android = false;
  const other = render(true);
  assert.ok(!wrapped(other), `not Android, debug ${debugEnabled}: no wrapper`);
  if (!debugEnabled) assert.equal(other, banner);
}

const css = read('src/oysterun/OysterunAndroidChatStatusRows.css');
assert.match(source, /import '\.\/OysterunAndroidChatStatusRows\.css';/);
assert.match(css, /\.oysterun-android-chat-status-rows:empty \{\s*display: none;/);
assert.match(css, /\.oysterun-android-chat-status-rows:not\(:empty\) \{\s*margin-top: env\(safe-area-inset-top, 0px\);\s*padding-left: env\(safe-area-inset-left, 0px\);\s*padding-right: env\(safe-area-inset-right, 0px\);/);
assert.match(css, /html:has\(\.oysterun-android-chat-status-rows:not\(:empty\)\) header\[data-oysterun-routec-chat-shell="true"\] \{\s*min-height: 3\.375rem;\s*padding-top: 0;/);
assert.match(read('src/app/features/room/RoomViewHeader.tsx'), /data-oysterun-routec-chat-shell=\{String\(routeCChatShell\)\}/);
console.log('test-p717-android-chat-status-rows: pass');
