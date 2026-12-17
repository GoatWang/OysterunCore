import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const root = new URL('..', import.meta.url).pathname;
const surfaceSource = readFileSync(join(root, 'src/oysterun/surfaces/terminal/TerminalSurface.tsx'), 'utf8');
const surfaceCss = readFileSync(join(root, 'src/oysterun/surfaces/terminal/TerminalSurface.css'), 'utf8');
assert.match(surfaceSource, /onWriteParsed\(\(\) =>\s+window\.requestAnimationFrame\([\s\S]*?alignFollower\(\);/, 'follower alignment runs after output parsing');
assert.match(surfaceSource, /cursorBottom[\s\S]*box\.scrollTop = Math\.min\(overflow/, 'follower alignment keeps the cursor visible without trapping the top');
assert.doesNotMatch(surfaceSource, /className="terminal-bubble"/, 'touch terminal does not render a second Copy/Paste bubble');
assert.match(surfaceCss, /terminal-touch[\s\S]*-webkit-user-select: text[\s\S]*-webkit-touch-callout: default/, 'touch terminal leaves selection and callout to the native iOS menu');
assert.doesNotMatch(surfaceSource, /screenReaderMode/, 'xterm rows are the only text layer');
assert.match(surfaceCss, /xterm-helper-textarea:focus[\s\S]*color: transparent;[\s\S]*caret-color: rgba\(232, 160, 110, 0\.02\);/, 'colours and the block cursor stay xterm\'s');
assert.match(surfaceSource, /textarea\?\.addEventListener\('cut', onCopyRows\)/, 'Cut never edits the shell');
// P618 (Owner 2026-11-20): a still hold selects the word under the finger (keyboard up: in the field) and the iPhone App
// shows the edit menu above it; the field is no longer emptied for a Paste-only menu.
assert.doesNotMatch(surfaceSource, /holdFieldRef|HOLD_FIELD_MS|terminal-hold-/, 'no Paste-only hold');
assert.match(surfaceSource, /claimOysterunTouchGesture\(\);\s*menuAnchor = selectWordAt\(event\.x, event\.y\);/, 'long press claims the finger and selects the word');
assert.match(surfaceSource, /typingInput\(\)\?\.setSelectionRange\(anchor.start, anchor.end\);/, 'the word in the field is selected');
assert.match(surfaceSource, /if \(mode === 'long-press' && anchor && selected\) \{\s*window\.setTimeout\(\(\) => \{\s*if \(typingInput\(\) !== selected\) return;\s*selected\.setSelectionRange\(anchor\.start, anchor\.end\);\s*presentOysterunEditMenu\(\{ x: anchor\.x, y: anchor\.y, caret: anchor\.start === anchor\.end \}\)/, 'a still hold selects the word again after iOS moved the caret, then opens the edit menu');
assert.match(surfaceSource, /\/\/ P618: a long press that slides is the arrows \(P415\); the word it selected is let go\.\s*menuAnchor = null;/, 'sliding sends arrows and drops the selection');
assert.match(surfaceSource, /if \(mode === 'long-press'\) setArrowCue\(null\);/, 'the cue never fades under the finger while iOS opens its menu');
assert.doesNotMatch(surfaceCss, /--terminal-hold-/, 'no hold position for a Paste-only caret');
assert.match(surfaceSource, /addEventListener\('touchmove', onMove, \{ passive: false \}\);\n    return \(\) => \{\n      document/, 'a swipe outside the screen does not pan the page');
assert.match(surfaceSource, /gesture\.state === 'pending' && event\.cancelable\) event\.preventDefault\(\)/, 'the first move of a swipe is blocked');
assert.match(surfaceSource, /addEventListener\('paste', onPaste\)/, 'a native Paste does not stay in the input');
assert.match(surfaceSource, /setData\('text\/plain', link\.url\)/, 'the native Copy writes the exact URL');
assert.match(surfaceSource, /if \(!startedWithSelection && onSelectionHandle\(point\.clientX, point\.clientY\)\) \{[\s\S]*?return;/, 'handle drags stay with WebKit');
assert.match(surfaceSource, /box\.scrollTop < followerTopRef\.current - 1\) return;/, 'a follower reading back is not pulled down');
assert.match(surfaceSource, /failureVisible = error === TERMINAL_CONNECT_ERROR/, 'only a connection failure shows the panel');
assert.match(surfaceSource, /error && error !== TERMINAL_CONNECT_ERROR[\s\S]*showOysterunShellNotice\(error/, 'other errors stay shell notices');
assert.match(surfaceCss, /terminal-touch[\s\S]*xterm-rows[\s\S]*pointer-events:\s*auto/, 'native long press reaches the real rows');
assert.match(surfaceCss, /xterm-helper-textarea:focus[\s\S]*opacity:\s*1 !important/, 'iOS shows Paste on the focused input');
const fixture = mkdtempSync(join(root, 'node_modules/.p460-mounted-'));
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://p460.test/app/terminal', pretendToBeVisual: true });
for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle']) {
  Object.defineProperty(globalThis, name, { configurable: true, value: name === 'window' ? dom.window : dom.window[name] });
}
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
window.requestAnimationFrame = (fn) => { fn(0); return 1; };
globalThis.requestAnimationFrame = window.requestAnimationFrame;
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.__p460Sockets = [];
globalThis.__p460CollectionChange = undefined;

class FakeWebSocket {
  static OPEN = 1;
  readyState = 1;
  sent = [];
  constructor(url, protocols) { this.url = url; this.protocols = protocols; globalThis.__p460Sockets.push(this); }
  send(data) {
    this.sent.push(data);
    if (typeof data === 'string') return;
    const text = new TextDecoder().decode(data);
    this.onmessage?.({ data: new TextEncoder().encode(text).buffer });
  }
  close() {}
  drop(code = 1006) { this.readyState = 3; this.onclose?.({ code }); }
}
globalThis.WebSocket = FakeWebSocket;
window.WebSocket = FakeWebSocket;

const virtual = {
  '@xterm/xterm': `export class Terminal { constructor(){ globalThis.__p460Terminal=this; this.cols=80; this.rows=24; this.modes={applicationCursorKeysMode:false}; this.buffer={active:{length:0,viewportY:0,cursorY:23,getLine(){return null}}}; this.parser={registerCsiHandler(){return {dispose(){}}}}; this.unicode={}; this._core={_oscLinkService:{getLinkData(){}},coreService:{onUserInput(fn){globalThis.__p460UserInput=fn;return {dispose(){}}}}}; } loadAddon(){} open(el){this.element=document.createElement('div');this.element.className='xterm';this.textarea=document.createElement('textarea');this.element.append(this.textarea);el.append(this.element);} registerLinkProvider(){return {dispose(){}}} onData(fn){this.data=fn;return {dispose(){}}} onBinary(){return {dispose(){}}} onRender(){return {dispose(){}};} onSelectionChange(){return {dispose(){}};} hasSelection(){return false;} onWriteParsed(fn){this.writeParsed=fn;return {dispose(){}}} write(value){this.element.textContent += typeof value==='string'?value:new TextDecoder().decode(value);this.writeParsed?.()} reset(){this.element.textContent=''} resize(c,r){this.cols=c;this.rows=r} focus(){} paste(v){this.type(v)} type(v){globalThis.__p460UserInput?.();this.data(v)} dispose(){} }`,
  '@xterm/addon-fit': `export class FitAddon { fit(){} proposeDimensions(){return {cols:80,rows:24}} }`,
  '@xterm/addon-unicode11': `export class Unicode11Addon {}`,
  'host-client': `const terminal={terminal_id:'t1',state:'running',cwd:'/',exit_code:null,error:'',name:'Shell 1',started_at:'2026-01-01T00:00:00Z',last_activity_at:'2026-01-01T00:00:00Z',process_running:false,process_name:'',device_count:1,slot:1}; export async function requestOysterunSessionSurface(path){if(path==='/terminal/start')return {terminal};if(path==='/terminal/list')return {terminals:[terminal]};return {}} export function getOysterunTerminalStreamProtocols(){return ['oysterun-terminal-v1','oysterun-dashboard-token.test-token']} export function subscribeOysterunSessionCollectionChange(callback){globalThis.__p460CollectionChange=callback;return ()=>{globalThis.__p460CollectionChange=undefined}} export function getOysterunHostSessionBrowserPathOrTargetFallback(target){return target}`,
  'runtime': `export function isOysterunCapacitorIOSRuntime(){return false}`,
  'notice': `export function showOysterunShellNotice(){} export function resolveOysterunShellNotice(){}`,
  'utility': `import React from 'react'; export function UtilityShell(p){return React.createElement('main',null,p.children)} export function utilityErrorMessage(e){return String(e?.message||e)}`,
};
const plugin = { name: 'p460-mocks', setup(b) {
  for (const [path, contents] of Object.entries(virtual)) b.onResolve({ filter: new RegExp('^'+path.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$') }, () => ({ path, namespace:'p460' })), b.onLoad({ filter: /.*/, namespace:'p460' }, (args) => ({ contents: virtual[args.path], loader:'js' }));
  b.onResolve({ filter: /OysterunHostClient$/ }, () => ({ path:'host-client',namespace:'p460' }));
  b.onResolve({ filter: /OysterunNotificationRuntime$/ }, () => ({ path:'runtime',namespace:'p460' }));
  b.onResolve({ filter: /OysterunShellNotice$/ }, () => ({ path:'notice',namespace:'p460' }));
  b.onResolve({ filter: /StandaloneUtilitySurfaces$/ }, () => ({ path:'utility',namespace:'p460' }));
} };

try {
  const outfile = join(fixture, 'test.cjs');
  await build({ entryPoints:[join(root,'scripts/p460/mounted-terminal.tsx')], outfile, bundle:true, platform:'node', format:'cjs', target:'node22', jsx:'automatic', external:['react','react-dom','react-dom/*'], loader:{'.css':'empty'}, plugins:[plugin] });
  await createRequire(import.meta.url)(outfile).run();
  console.log('PASS P460 mount order creates xterm, opens a stream and echoes typed input');
} finally { dom.window.close(); rmSync(fixture,{recursive:true,force:true}); }

