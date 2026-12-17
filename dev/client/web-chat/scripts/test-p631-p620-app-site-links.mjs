// P631 + P620: in the iPhone and Android App, links in the website view go where the Owner decided (an Oysterun page
// opens in the App itself, an outside site in the phone's browser, other /sites pages stay in the frame), and the iOS
// App gives native features only to the main frame of the start screen and the connected Hosts, keeping outside sites
// out of the App's place. Real DOM clicks on the frame's document for the web part; source checks for the native part.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { JSDOM } from 'jsdom';

const root = new URL('..', import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), 'utf8');
const links = {};
vm.runInNewContext(
  ts.transpileModule(read('src/oysterun/surfaces/standalone/OysterunSiteFrameLinks.ts'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText,
  { exports: links, URL, URLSearchParams }
);
// P744: the site is on the Host's websites address, so the App page cannot watch its links; the Host's frame bridge
// (host-service/site-origin.mjs) hands the clicks over when the App page asks. The rules are unchanged.
const { buildSiteFrameBridgeScript, SITE_FRAME_BRIDGE_MESSAGE } = await import(
  new URL('../../../../host-service/site-origin.mjs', import.meta.url).href
);

const HOST = 'https://h-p631.tunnel.oysterun.com';
const SITES = 'https://h-p631--sites.tunnel.oysterun.com';

function site(html, url = `${SITES}/sites/demo/index.html`, { intercept = true } = {}) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { url, runScripts: 'outside-only' });
  const opened = { app: [], outside: [] };
  const parent = {
    postMessage(message, targetOrigin) {
      assert.equal(targetOrigin, HOST, 'posts only to the Oysterun page');
      if (message.kind === 'open-app') opened.app.push(message.path);
      if (message.kind === 'open-outside') opened.outside.push(message.href);
    },
  };
  Object.defineProperty(dom.window, 'parent', { value: parent, configurable: true });
  const script = buildSiteFrameBridgeScript(HOST).replace(/^<script>|<\/script>$/g, '');
  dom.window.eval(script);
  const fromParent = (data, origin = HOST, source = parent) => {
    const event = new dom.window.Event('message');
    Object.defineProperties(event, { data: { value: data }, origin: { value: origin }, source: { value: source } });
    dom.window.dispatchEvent(event);
  };
  if (intercept) fromParent({ type: SITE_FRAME_BRIDGE_MESSAGE, kind: 'links', intercept: true });
  const click = (selector, init = {}) => {
    const event = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
    dom.window.document.querySelector(selector).dispatchEvent(event);
    return event.defaultPrevented;
  };
  return { dom, opened, click, fromParent };
}

test('an Oysterun /app link (plain or _blank) opens in the App itself, with its query and hash', () => {
  const s = site(
    `<a id=a href="${HOST}/app/scheduler?x=1#h">S</a><a id=b href="${HOST}/app/mail" target="_blank">M</a><a id=c href="${HOST}/app">A</a>`
  );
  assert.equal(s.click('#a'), true);
  assert.equal(s.click('#b'), true);
  assert.equal(s.click('#c'), true);
  assert.deepEqual(s.opened.app, ['/app/scheduler?x=1#h', '/app/mail', '/app']);
  assert.deepEqual(s.opened.outside, []);
});

test('an outside link (plain, _blank, _top, http) opens in the phone browser and the frame stays', () => {
  const s = site(
    '<a id=a href="https://example.com/x">1</a><a id=b href="https://example.com/b" target="_blank">2</a>' +
      '<a id=c href="https://example.com/c" target="_top">3</a><a id=d href="http://192.168.1.5:8080/"><span id=inner>4</span></a>'
  );
  for (const id of ['#a', '#b', '#c', '#inner']) assert.equal(s.click(id), true, id);
  assert.deepEqual(s.opened.outside, [
    'https://example.com/x',
    'https://example.com/b',
    'https://example.com/c',
    'http://192.168.1.5:8080/',
  ]);
  assert.deepEqual(s.opened.app, []);
});

test('other pages of this Host, other schemes and non-links stay with the site', () => {
  const s = site(
    '<a id=a href="/sites/demo/page2.html">p</a><a id=b href="/sites/other/">o</a><a id=c href="mailto:a@b.c">m</a>' +
      `<a id=d href="#top">h</a><a id=e>no href</a><button id=f>b</button><a id=g href="${HOST}/applications">not app</a>` +
      `<a id=h href="${HOST}/sites/demo/">dashboard /sites</a>`
  );
  for (const id of ['#a', '#b', '#c', '#d', '#e', '#f', '#g', '#h']) assert.equal(s.click(id), false, id);
  assert.deepEqual(s.opened, { app: [], outside: [] });
});

test('modified clicks, other buttons and clicks the site already handled are left alone', () => {
  const s = site(`<a id=a href="https://example.com/">x</a><a id=b href="${HOST}/app/mail">m</a>`);
  for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
    assert.equal(s.click('#a', init), false, JSON.stringify(init));
    assert.equal(s.click('#b', init), false, JSON.stringify(init));
  }
  s.dom.window.document.querySelector('#a').addEventListener('click', (event) => event.preventDefault());
  s.click('#a');
  assert.deepEqual(s.opened, { app: [], outside: [] });
});

test('links are handed over only after the Oysterun page asks (the App), and only by that page', () => {
  const s = site('<a id=a href="https://example.com/">x</a>', undefined, { intercept: false });
  assert.equal(s.click('#a'), false, 'a desktop browser keeps the site\'s own link behavior');
  s.fromParent({ type: SITE_FRAME_BRIDGE_MESSAGE, kind: 'links', intercept: true }, 'https://evil.example');
  s.fromParent({ type: SITE_FRAME_BRIDGE_MESSAGE, kind: 'links', intercept: true }, HOST, {});
  assert.equal(s.click('#a'), false, 'another origin or window cannot turn it on');
  s.fromParent({ type: SITE_FRAME_BRIDGE_MESSAGE, kind: 'links', intercept: true });
  assert.equal(s.click('#a'), true);
  assert.deepEqual(s.opened.outside, ['https://example.com/']);
});

test('a frame that loaded an /app page by script is read as that App page; anything else is not', () => {
  const at = (url) => new JSDOM('', { url }).window;
  assert.equal(links.loadedOysterunSiteFrameAppPath(at(`${HOST}/app/scheduler?a=1#b`), HOST), '/app/scheduler?a=1#b');
  assert.equal(links.loadedOysterunSiteFrameAppPath(at(`${HOST}/sites/demo/`), HOST), '');
  assert.equal(links.loadedOysterunSiteFrameAppPath(at('https://example.com/app/x'), HOST), '');
  assert.equal(links.loadedOysterunSiteFrameAppPath(null, HOST), '');
  const crossOrigin = { get location() { throw new Error('SecurityError'); } };
  assert.equal(links.loadedOysterunSiteFrameAppPath(crossOrigin, HOST), '');
});

test('BrowserSurface applies the rules only in the App', () => {
  const surface = read('src/oysterun/surfaces/standalone/BrowserSurface.tsx');
  assert.match(surface, /const native = isOysterunNativeApp\(\);/);
  assert.match(surface, /const appPath = native \? loadedOysterunSiteFrameAppPath\(/);
  // P744: the App asks the bridge for link clicks and opens them; a desktop browser does neither.
  assert.match(surface, /if \(native\) requestOysterunSiteFrameLinks\(event\.source, siteOrigin\);/);
  assert.match(surface, /if \(!native\) return;\s*if \(message\.kind === 'open-app'\) openAppPageRef\.current\(message\.path\);\s*else window\.open\(message\.url, '_blank', 'noopener'\);/);
});

// ---------------------------------------------------------------- iOS native (P620, P631)

const swift = read('ios/App/App/MainViewController.swift');

test('iOS: Capacitor\'s bridge handler is replaced by the gate, and the App names its Hosts', () => {
  assert.match(swift, /controller\.removeScriptMessageHandler\(forName: "bridge"\)\s*controller\.add\(OysterunBridgeGate\(capacitor: capacitor\), name: "bridge"\)/);
  assert.match(swift, /bridge\?\.registerPluginInstance\(OysterunAppHostsPlugin\(\)\)\s*installBridgeGate\(\)/);
  assert.match(swift, /public let jsName = "OysterunAppHosts"/);
});

test('iOS gate: main frame only; start screen any call; a Host neither names Hosts nor touches another sign-in', () => {
  assert.match(
    swift,
    /guard message\.frameInfo\.isMainFrame, startScreen \|\| \(host && pluginId != "OysterunAppHosts" && !foreignSignIn\) else \{/
  );
  assert.match(swift, /let foreignSignIn = pluginId == "OysterunDashboardAuth" && optionOrigin != origin/);
  assert.match(swift, /if message\.frameInfo\.isMainFrame \{ refuse\(body, in: message\) \}/, 'a refused main-frame call is answered');
  assert.match(swift, /"success": false,/);
});

test('iOS navigation: outside sites never take the App\'s place; a Host page in a frame going outside opens Safari', () => {
  // P744: a frame on a connected Host's websites address is a site frame too.
  assert.match(swift, /let shown = OysterunAppOrigins\.origin\(of: frame\.request\.url\)/);
  assert.match(swift, /let leavesApp = frame\.isMainFrame\s*\? !origins\.isApp\(target\)\s*: \(origins\.isHost\(shown\) \|\| origins\.isSite\(shown\)\) && !origins\.isApp\(target\) && !origins\.isSite\(target\)/);
  assert.match(swift, /func isSite\(_ origin: String\) -> Bool \{/);
  assert.match(swift, /if fromApp, UIApplication\.shared\.applicationState == \.active \{ UIApplication\.shared\.open\(url\) \}\s*decisionHandler\(\.cancel\)/);
  // The start screen opens only from itself or a connected Host's main frame (D1).
  assert.match(swift, /\$0\.isMainFrame && OysterunAppOrigins\.shared\.isApp\(OysterunAppOrigins\.origin\(of: \$0\.securityOrigin\)\)/);
});
