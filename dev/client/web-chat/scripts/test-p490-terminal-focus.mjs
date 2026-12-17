// P490: opening Terminal puts the focus in the terminal on every device (Owner
// 2026-11-09): desktop as before; touch through the stand-in field of the menu
// tap; the iOS App after the native keyboard allowance. Runs the mounted
// TerminalSurface with the P460 fakes.
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const root = new URL('..', import.meta.url).pathname;
globalThis.__p490Device = { touch: false, iosApp: false, slowAllow: false, releaseAllow() {}, calls: [] };
const fixture = mkdtempSync(join(root, 'node_modules/.p490-mounted-'));
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://p490.test/app/terminal', pretendToBeVisual: true });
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
globalThis.__p548CreateNewStarts = 0;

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
  '@xterm/xterm': `export class Terminal { constructor(){ globalThis.__p460Terminal=this; this.cols=80; this.rows=24; this.modes={applicationCursorKeysMode:false}; this.buffer={active:{length:0,viewportY:0,cursorY:23,getLine(){return null}}}; this.parser={registerCsiHandler(){return {dispose(){}}}}; this.unicode={}; this._core={_oscLinkService:{getLinkData(){}},coreService:{onUserInput(fn){globalThis.__p460UserInput=fn;return {dispose(){}}}}}; } loadAddon(){} attachCustomKeyEventHandler(){} onResize(){return {dispose(){}}} onScroll(){return {dispose(){}}} scrollLines(){} clearSelection(){} options={}; open(el){this.element=document.createElement('div');this.element.className='xterm';this.textarea=document.createElement('textarea');this.element.append(this.textarea);el.append(this.element);} registerLinkProvider(){return {dispose(){}}} onData(fn){this.data=fn;return {dispose(){}}} onBinary(){return {dispose(){}}} onRender(){return {dispose(){}};} onSelectionChange(){return {dispose(){}};} hasSelection(){return false;} onWriteParsed(fn){this.writeParsed=fn;return {dispose(){}}} write(value){this.element.textContent += typeof value==='string'?value:new TextDecoder().decode(value);this.writeParsed?.()} reset(){this.element.textContent=''} resize(c,r){this.cols=c;this.rows=r} focus(){} paste(v){this.type(v)} type(v){globalThis.__p460UserInput?.();this.data(v)} dispose(){} }`,
  '@xterm/addon-fit': `export class FitAddon { fit(){} proposeDimensions(){return {cols:80,rows:24}} }`,
  '@xterm/addon-unicode11': `export class Unicode11Addon {}`,
  'host-client': `const terminal={terminal_id:'t1',state:'running',cwd:'/',exit_code:null,error:'',name:'Shell 1',started_at:'2026-01-01T00:00:00Z',last_activity_at:'2026-01-01T00:00:00Z',process_running:false,process_name:'',device_count:1,slot:1}; const created={...terminal,terminal_id:'t2',name:'Shell 2',started_at:'2026-01-01T00:00:01Z',slot:2}; let terminals=[terminal]; export async function requestOysterunSessionSurface(path,options={}){if(path==='/terminal/start'){if(JSON.parse(options.body||'{}').create_new){globalThis.__p548CreateNewStarts+=1;terminals=[terminal,created];return {terminal:created}}return {terminal}}if(path==='/terminal/list')return {terminals};return {}} export function getOysterunTerminalStreamProtocols(){return ['oysterun-terminal-v1','oysterun-dashboard-token.test-token']} export function subscribeOysterunSessionCollectionChange(callback){globalThis.__p460CollectionChange=callback;return ()=>{globalThis.__p460CollectionChange=undefined}} export function getOysterunHostSessionBrowserPathOrTargetFallback(target){return target}`,
  'runtime': `export function isOysterunCapacitorIOSRuntime(){return globalThis.__p490Device.iosApp}`,
  'device': `const d=globalThis.__p490Device; export function isOysterunNativeApp(){return Boolean(d.iosApp)} export function isOysterunAndroidApp(){return false} export function isOysterunAndroidBrowser(){return false} export function isOysterunTouchPlatform(){return d.touch} export function isOysterunIOSApp(){return Boolean(d.iosApp)} export function presentOysterunEditMenu(point){ d.calls.push('menu'); return Promise.resolve(); } export function dismissOysterunEditMenu(){ d.calls.push('dismiss'); return Promise.resolve(); } export function allowOysterunProgrammaticKeyboard(){ if(!d.iosApp) return Promise.resolve(); d.calls.push('allow'); if(!d.slowAllow) return Promise.resolve(); return new Promise((resolve)=>{d.releaseAllow=resolve}); }`,
  'notice': `export function showOysterunShellNotice(){} export function resolveOysterunShellNotice(){}`,
  'utility': `import React from 'react'; export function UtilityShell(p){return React.createElement('main',null,p.children)} export function utilityErrorMessage(e){return String(e?.message||e)}`,
};
const plugin = { name: 'p460-mocks', setup(b) {
  for (const [path, contents] of Object.entries(virtual)) b.onResolve({ filter: new RegExp('^'+path.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$') }, () => ({ path, namespace:'p460' })), b.onLoad({ filter: /.*/, namespace:'p460' }, (args) => ({ contents: virtual[args.path], loader:'js' }));
  b.onResolve({ filter: /device\/OysterunDevice$/ }, () => ({ path:'device',namespace:'p460' }));
  b.onResolve({ filter: /OysterunHostClient$/ }, () => ({ path:'host-client',namespace:'p460' }));
  b.onResolve({ filter: /OysterunNotificationRuntime$/ }, () => ({ path:'runtime',namespace:'p460' }));
  b.onResolve({ filter: /OysterunShellNotice$/ }, () => ({ path:'notice',namespace:'p460' }));
  b.onResolve({ filter: /StandaloneUtilitySurfaces$/ }, () => ({ path:'utility',namespace:'p460' }));
} };

try {
  const outfile = join(fixture, 'test.cjs');
  await build({ entryPoints:[join(root,'scripts/p490/mounted-terminal-focus.tsx')], outfile, bundle:true, platform:'node', format:'cjs', target:'node22', jsx:'automatic', external:['react','react-dom','react-dom/*'], loader:{'.css':'empty'}, plugins:[plugin] });
  await createRequire(import.meta.url)(outfile).run();
  console.log('PASS P490 Terminal opens with focus in the terminal on every device; the menu tap stand-in and the App allowance');
} finally { dom.window.close(); rmSync(fixture,{recursive:true,force:true}); }

