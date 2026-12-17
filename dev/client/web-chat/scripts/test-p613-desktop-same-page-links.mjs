// P613: on desktop a plain click on a same-Host App page or website stays in this
// page (websites in the App's website view); a modifier or middle click, another
// Host and an external URL keep the new tab. The iPhone App is unchanged.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as hostOrigins from '../src/oysterun/OysterunHostOrigins.js';

const source = readFileSync(
  new URL('../src/oysterun/useOysterunInlineLinkHandlers.ts', import.meta.url),
  'utf8'
);
const chat = '/app/sessions/a/chat';
let native = false;
const opened = [];
const appNavigated = [];
const mod = { exports: {} };
vm.runInNewContext(
  ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText,
  {
    module: mod,
    exports: mod.exports,
    URL,
    console,
    window: { location: { origin: 'https://host.example', pathname: chat }, open: (...args) => {
      opened.push(args);
      // window.open returns a window (P671 correction 1 clears its opener).
      return { opener: {}, location: { href: String(args[0] ?? '') }, close() {} };
    } },
    require(id) {
      if (id === 'react' || id === 'react-router-dom') return {};
      if (id === './OysterunHostClient') {
        return {
          getOysterunHostSessionBrowserPathOrTargetFallback: (target) =>
            `/app/browser?target=${encodeURIComponent(target)}&session_id=a&source=chat`,
        };
      }
      // P671: the Host address set, already answered by /health and holding only
      // the page origin (a click before it answers is test-p671-first-page-terminal-preview).
      if (id === './OysterunHostOrigins') return { ...hostOrigins, hasLoadedOysterunKnownHostOrigins: () => true };
      if (id === './OysterunInAppNavigation') return { openOysterunAppPath: (path) => appNavigated.push(path) };
      if (id === './OysterunInternalAppRoute') return { normalizeOysterunInternalAppRouteTarget: (t) => t };
      if (id === './OysterunMessageLink') {
        return {
          activateOysterunSameHostMessageLink: () => false,
          getOysterunKnownHostOrigins: () => [],
          loadOysterunKnownHostOrigins: async () => {},
        };
      }
      if (id === './device/OysterunDevice') return { isOysterunNativeApp: () => native };
      throw new Error('Unexpected dependency: ' + id);
    },
  }
);
const {
  openOysterunRouteCInlineLinkTarget: openTarget,
  openOysterunSameHostLink,
  readOysterunSameHostInPageTarget,
  hasOysterunNewTabIntent,
} = mod.exports;

const run = (target, newTab = false) => {
  const routed = [];
  opened.length = 0;
  const inPage = openTarget(target, (p) => routed.push(p), newTab);
  return { inPage, routed: [...routed], opened: opened.map((a) => a[0]) };
};

// Plain desktop click: App pages of this Host change in place.
for (const target of [
  '/app/sessions/b/chat',
  '/app/scheduler?schedule_id=s1&view=runs',
  '/app/mail',
  '/app/terminal',
  '/app/settings',
  '/app/sessions/b/explorer?path=docs',
  'https://host.example/app/scheduler',
]) {
  const r = run(target);
  assert.equal(r.inPage, true, target);
  assert.deepEqual(r.opened, [], target);
  assert.equal(r.routed.length, 1, target);
  assert.equal(new URL(r.routed[0], 'https://host.example').pathname, new URL(target, 'https://host.example').pathname);
}
// P687 (Owner 2026-11-27, supersedes P613 Q1 A): a plain desktop click on a website opens a new tab (P457).
assert.deepEqual(run('/sites/agents/'), { inPage: false, routed: [], opened: ['https://host.example/sites/agents/'] });
assert.equal(readOysterunSameHostInPageTarget('https://host.example/sites/agents/'), undefined);
// P687: the new tab keeps pathname, search and #fragment; a modifier click opens the same tab.
assert.deepEqual(run('/sites/agents/page.html?v=1#sec2').opened, ['https://host.example/sites/agents/page.html?v=1#sec2']);
assert.deepEqual(run('/sites/agents/', true), { inPage: false, routed: [], opened: ['https://host.example/sites/agents/'] });

// Cmd/Ctrl/Shift/Alt click: new tab with the original address.
assert.deepEqual(run('/app/scheduler', true), { inPage: false, routed: [], opened: ['https://host.example/app/scheduler'] });
assert.deepEqual(run('/sites/agents/', true), { inPage: false, routed: [], opened: ['https://host.example/sites/agents/'] });
for (const k of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey']) {
  assert.equal(hasOysterunNewTabIntent({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, [k]: true }), true, k);
}
assert.equal(hasOysterunNewTabIntent({ button: 1, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }), true);

// Another Host and external URLs: new tab.
assert.equal(readOysterunSameHostInPageTarget('https://other.example/app/scheduler'), undefined);
assert.equal(readOysterunSameHostInPageTarget('https://example.com/'), undefined);
assert.equal(readOysterunSameHostInPageTarget('https://host.example/api/health'), undefined);
assert.deepEqual(run('https://other.example/app/scheduler').opened, ['https://other.example/app/scheduler']);

// Mail and Terminal use the same helper through the App router.
opened.length = 0;
assert.equal(openOysterunSameHostLink('https://host.example/sites/agents/', false), false, 'P687: desktop Terminal website -> new tab');
assert.deepEqual(opened.map((a) => a[0]), ['https://host.example/sites/agents/']);
opened.length = 0;
assert.equal(openOysterunSameHostLink('https://host.example/app/scheduler', false), true);
assert.deepEqual(appNavigated, ['/app/scheduler']);
assert.equal(openOysterunSameHostLink('https://host.example/app/scheduler', true), false);
assert.equal(openOysterunSameHostLink('https://example.com/', false), false);
assert.deepEqual(opened.map((a) => a[0]), ['https://host.example/app/scheduler', 'https://example.com/']);

// iPhone and Android App unchanged: every shared-opener target navigates.
native = true;
assert.deepEqual(run('/app/browser?target=%2Fsites%2Fa%2F'), { inPage: true, routed: ['/app/browser?target=%2Fsites%2Fa%2F'], opened: [] });
assert.deepEqual(run('/app/scheduler', true), { inPage: true, routed: ['/app/scheduler'], opened: [] });
// The App's Terminal: a same-Host App page or website stays in the App, anything else leaves it.
appNavigated.length = 0;
opened.length = 0;
assert.equal(openOysterunSameHostLink('https://host.example/app/scheduler', false), true);
assert.equal(openOysterunSameHostLink('https://host.example/sites/agents/', false), true);
assert.equal(openOysterunSameHostLink('https://example.com/', false), false);
assert.deepEqual(appNavigated, ['/app/scheduler', '/app/browser?target=%2Fsites%2Fagents%2F&session_id=a&source=chat']);
assert.deepEqual(opened.map((a) => a[0]), ['https://example.com/']);
native = false;

// Wiring: the hook routes plain linkified same-Host URLs on desktop, search results mount it,
// Terminal and Mail pass the new-tab intent.
// F2 (Verifier, Android App): a typed same-Host URL (no link kind) opens in place in the App too, in Chat and in a
// search result (P614 step 5); a desktop new-tab intent, another Host and an external URL keep the anchor default.
{
  const { readOysterunPlainSameHostLinkTarget: plain } = mod.exports;
  const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  const cmd = { ...click, metaKey: true };
  const site = '/app/browser?target=%2Fsites%2Fagents%2F&session_id=a&source=chat';
  for (const isNative of [false, true]) {
    native = isNative;
    const label = isNative ? 'App' : 'desktop';
    assert.equal(plain('https://host.example/app/sessions/b/chat', click), '/app/sessions/b/chat', `${label}: typed Session URL`);
    assert.equal(plain('https://host.example/app/scheduler', click), '/app/scheduler', `${label}: typed App page`);
    assert.equal(plain('https://host.example/sites/agents/', click), isNative ? site : undefined, `${label}: typed website`);
    assert.equal(plain('https://example.com/x', click), undefined, `${label}: external URL keeps leaving`);
    assert.equal(plain('https://other.example/app/scheduler', click), undefined, `${label}: another Host keeps leaving`);
  }
  native = false;
  assert.equal(plain('https://host.example/app/sessions/b/chat', cmd), undefined, 'desktop Cmd click keeps the new tab');
  native = true;
  assert.equal(plain('https://host.example/app/sessions/b/chat', cmd), '/app/sessions/b/chat', 'the App has no new tab');
  native = false;
}
assert.match(source, /plainAnchor && evt\.currentTarget\.contains\(plainAnchor\)\s*\? readOysterunPlainSameHostLinkTarget\(plainAnchor\.getAttribute\('href'\) \|\| '', evt\)/);
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
assert.match(read('../src/oysterun/surfaces/search/OysterunMessageSearch.tsx'), /onClick=\{oysterunInlineLinkHandlers\.onClick\}/);
const terminal = read('../src/oysterun/surfaces/terminal/TerminalSurface.tsx');
// P613 (Owner Q3 B): in the App too, the Terminal opens same-Host URLs in the App; a modifier counts only on desktop.
assert.match(terminal, /openOysterunSameHostLink\(url, !isOysterunNativeApp\(\) && !!event && hasOysterunNewTabIntent\(event\)\)/);
assert.doesNotMatch(terminal, /isOpenableUrl\(url\)\) window\.open/);
const mail = read('../src/oysterun/surfaces/mail/MailSurface.tsx');
assert.match(mail, /internal: isOysterunNativeApp\(\),/);
assert.match(mail, /if \(isOysterunNativeApp\(\) \|\| !newTab\) navigate\(path\)/);
// Mail HTML frame (no scripts, so no modifier is visible): on desktop the link keeps its clean
// address, so Cmd or middle click opens it in a new tab without an internal hash; a plain click
// loads it in the frame and the parent opens the registered link in this page. The App keeps its
// one-time hash, which only it can follow.
const consumer = read('../src/oysterun/surfaces/mail/OriginalMailConsumer.ts');
const applyLink = consumer.slice(consumer.indexOf('function applyMailSiteLink(frame, anchor)'), consumer.indexOf('function readMailSiteFrameOpen('));
const [nativeBranch, desktopSiteBranch, desktopBranch] = applyLink.split('return;\n        }');
assert.match(desktopSiteBranch, /if \(!appPage\)[^]*runtime\.siteLink\(target, route\.mailId\)\.href[^]*"target", "_blank"/);
assert.match(nativeBranch, /if \(runtime\.internalBrowser\(\)\)[^]*MAIL_SITE_OPEN_HASH/);
assert.doesNotMatch(desktopBranch, /MAIL_SITE_OPEN_HASH|nonce/);
assert.match(desktopBranch, /anchor\.setAttribute\("href", href\);\s*anchor\.setAttribute\("target", "_self"\);/);
assert.match(desktopBranch, /mailSiteHrefs\.get\(frame\)\.set\(mailSiteHrefKey\(href\), target\)/);
const readOpen = consumer.slice(consumer.indexOf('function readMailSiteFrameOpen('), consumer.indexOf('function openMailSiteFromFrame('));
assert.match(readOpen, /location\.protocol === "about:"\) return undefined/);
assert.match(readOpen, /return mailSiteHrefs\.get\(frame\)\?\.get\(mailSiteHrefKey\(location\.href\)\)/);
// Scripts and forms stay off in the frame, which is what keeps a frame load tied to a click.
assert.match(consumer, /sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"/);
// F1 (Verifier 2026-11-22): the retained Chat must not take the address from the website view. The real rule,
// extracted from OysterunHostClient.ts.
{
  const hostSource = read('../src/oysterun/OysterunHostClient.ts');
  const hostAst = ts.createSourceFile('host.ts', hostSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const fn = (name) => hostAst.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === name).getText(hostAst);
  const ctx = { exports: {}, window: { location: { pathname: '/' } } };
  vm.runInNewContext(
    ts.transpileModule(
      ['getOysterunCleanSessionSurfaceFromPathname', 'readCleanSessionRouteFromPathname', 'isOysterunChatAddressOwnedByAnotherPage']
        .map(fn)
        .join('\n') + '\nglobalThis.owned = isOysterunChatAddressOwnedByAnotherPage;',
      { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }
    ).outputText,
    ctx
  );
  assert.equal(ctx.owned('/app/browser'), true, 'website view keeps its address');
  for (const page of ['explorer', 'profile', 'loop', 'file-preview']) assert.equal(ctx.owned(`/app/sessions/a/${page}`), true, page);
  assert.equal(ctx.owned('/app/sessions/a/chat'), false, 'the Chat itself');
  assert.equal(ctx.owned('/home/!room:oysterun.local'), false, 'internal Matrix URL is still repaired');
  const room = read('../src/app/features/room/Room.tsx');
  assert.match(room, /if \(isOysterunChatAddressOwnedByAnotherPage\(window\.location\.pathname\)\) return;/);
}
console.log('p613 desktop same-page links: ok');
