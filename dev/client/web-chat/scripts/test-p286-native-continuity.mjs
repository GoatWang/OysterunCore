import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as hostOrigins from '../src/oysterun/OysterunHostOrigins.js';

const routerSource = readFileSync(
  new URL('../src/app/pages/Router.tsx', import.meta.url),
  'utf8'
);
assert.match(
  routerSource,
  /const \[retainedSession, setRetainedSession\] = useState\(currentSession\)/
);
assert.match(
  routerSource,
  /currentSession && currentSession !== retainedSession[^]*setRetainedSession\(currentSession\)/
);
assert.match(
  routerSource,
  /cleanWorkspace \|\| \(oysterunChatWorkspaceMounted && location\.pathname\.startsWith\('\/app\/'\)\)/
);
assert.match(routerSource, /data-oysterun-session-workspace-chat-mounted="true"/);
assert.match(routerSource, /data-oysterun-session-workspace-chat-visible=\{String\(chatVisible\)\}/);

const chat = '/app/sessions/a/chat';
const browser =
  '/app/browser?source=chat&session_id=a&return_path=%2Fapp%2Fsessions%2Fa%2Fchat&target=%2Fsites%2Fa%2F';
const inlineLinkSource = readFileSync(
  new URL('../src/oysterun/useOysterunInlineLinkHandlers.ts', import.meta.url),
  'utf8'
);
const inlineLinkModule = { exports: {} };
let native = true;
const routed = [];
const assigned = [];
const opened = [];
const linkWindow = {
  location: {
    origin: 'https://host.example',
    pathname: chat,
    assign: (path) => assigned.push(path),
  },
  open: (...args) => {
    opened.push(args);
    // window.open returns a window (P671 correction 1 clears its opener).
    return { opener: {}, location: { href: String(args[0] ?? '') }, close() {} };
  },
};
vm.runInNewContext(
  ts.transpileModule(inlineLinkSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText,
  {
    module: inlineLinkModule,
    exports: inlineLinkModule.exports,
    URL,
    window: linkWindow,
    console,
    require(id) {
      if (id === 'react') return {};
      if (id === 'react-router-dom') return {};
      if (id === './OysterunHostClient') {
        return { getOysterunHostSessionBrowserPathOrTargetFallback: (target) => target };
      }
      // P671: the Host address set, already answered by /health and holding only
      // the page origin (a click before it answers is test-p671-first-page-terminal-preview).
      if (id === './OysterunHostOrigins') return { ...hostOrigins, hasLoadedOysterunKnownHostOrigins: () => true };
      if (id === './OysterunInAppNavigation') return { openOysterunAppPath: (path) => routed.push(path) };
      if (id === './OysterunInternalAppRoute') {
        return { normalizeOysterunInternalAppRouteTarget: (target) => target };
      }
      if (id === './OysterunMessageLink') {
        return {
          activateOysterunSameHostMessageLink: () => false,
          getOysterunKnownHostOrigins: () => [],
          loadOysterunKnownHostOrigins: async () => {},
        };
      }
      if (id === './device/OysterunDevice') {
        return { isOysterunNativeApp: () => native };
      }
      throw new Error('Unexpected shared inline-link dependency: ' + id);
    },
  }
);
const { openOysterunRouteCInlineLinkTarget: openTarget } = inlineLinkModule.exports;
assert.equal(typeof openTarget, 'function');
for (const target of [
  '/app/sessions/a/file-preview?path=nav-fixture.md',
  '/app/sessions/a/explorer?path=docs',
  browser,
]) {
  openTarget(target, (path) => routed.push(path));
}
assert.equal(routed.length, 3);
assert.deepEqual(assigned, []);
openTarget('/app/sessions/b/chat', (path) => routed.push(path));
assert.equal(routed.at(-1), '/app/sessions/b/chat', 'ClientRoot blocker owns the cross-Session commit');
assert.deepEqual(assigned, []);
// P463: pages outside the Session also change inside the app.
openTarget('/app/terminal', (path) => routed.push(path));
assert.equal(routed.at(-1), '/app/terminal');
assert.deepEqual(assigned, []);
native = false;
// P687 (supersedes P613 Q1 A): on desktop a same-Host website opens in a new tab, with or without a
// new-tab intent (P457).
const routedBeforeSite = routed.length;
openTarget('/sites/a/', (path) => routed.push(path));
openTarget('/sites/a/', (path) => routed.push(path), true);
assert.equal(routed.length, routedBeforeSite);
assert.deepEqual(opened, [['https://host.example/sites/a/', '_blank', 'noopener,noreferrer'], ['https://host.example/sites/a/', '_blank', 'noopener,noreferrer']]);
opened.length = 0;
// P305 kept: desktop ordinary activation of the current Session's Explorer / rendered Preview stays in
// this document. P613: so does every other same-Host App page; only a new-tab intent opens a tab.
const routedBefore = routed.length;
openTarget('/app/sessions/a/explorer?path=docs', (path) => routed.push(path));
openTarget(
  '/app/sessions/a/file-preview?path=nav-fixture.md&mode=rendered',
  (path) => routed.push(path)
);
openTarget('/app/sessions/b/explorer?path=docs', (path) => routed.push(path));
openTarget('/app/sessions/a/explorer', (path) => routed.push(path));
assert.deepEqual(routed.slice(routedBefore), [
  '/app/sessions/a/explorer?path=docs',
  '/app/sessions/a/file-preview?path=nav-fixture.md&mode=rendered',
  '/app/sessions/b/explorer?path=docs',
  '/app/sessions/a/explorer',
]);
openTarget('/app/sessions/a/explorer?path=docs', (path) => routed.push(path), true);
openTarget('https://other.example/app/sessions/a/explorer', (path) => routed.push(path));
assert.equal(routed.length, routedBefore + 4, 'a new-tab intent or another Host does not route in place');
assert.deepEqual(opened.map((entry) => entry[0]), [
  'https://host.example/app/sessions/a/explorer?path=docs',
  'https://other.example/app/sessions/a/explorer',
]);
assert.deepEqual(assigned, []);
console.log(
  'PASS public shared owners: retained Chat workspace source contract, native same-document link ingress, cross-Session boundary, desktop P613 same-page links with new-tab intent and P305 same-document Explorer/Preview'
);
