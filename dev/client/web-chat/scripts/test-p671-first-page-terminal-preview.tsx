import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// P671 correction 1: when Terminal or the standalone HTML file preview is the
// first page loaded on the custom name, an h- link is still this Host. The App
// loads the Host's addresses at start (matrix-entry), and a link clicked before
// /health answered is decided again once it does. Both screens open links
// through openOysterunSameHostLink.

const H = 'https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com';
const L = 'https://demo-host.tunnel.oysterun.com';
const OTHER = 'https://h-bbbbbbbbbbbbbbbb.tunnel.oysterun.com';
const site = '/sites/agents/page.html?v=1#sec2';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: `${L}/app/terminal` });
const globals = globalThis as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: dom.window.navigator.userAgent } });
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (!(key in globalThis)) globals[key] = (dom.window as unknown as Record<string, unknown>)[key];
}
globals.location = dom.window.location;

type Tab = { url: string; opener: unknown; closed: boolean; location: { href: string }; close(): void };
const tabs: Tab[] = [];
(dom.window as unknown as { open: unknown }).open = (url: string) => {
  const tab: Tab = {
    url: String(url),
    opener: dom.window,
    closed: false,
    location: { href: String(url) },
    close() {
      this.closed = true;
    },
  };
  tabs.push(tab);
  return tab;
};
let answerHealth: (() => void) | undefined;
const healthFetch = (path: string) => {
  assert.equal(path, '/health');
  return new Promise((resolve) => {
    answerHealth = () => resolve({ ok: true, json: async () => ({ host_address: L, host_origins: [L, H] }) });
  });
};

globals.fetch = healthFetch;
(dom.window as unknown as { fetch: unknown }).fetch = healthFetch;

const hostOrigins = await import('../src/oysterun/OysterunHostOrigins.js');
const links = await import('../src/oysterun/useOysterunInlineLinkHandlers');

let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

await check('the App loads the Host addresses at start, before any screen', () => {
  const entry = read('../src/matrix-entry.tsx');
  assert.match(entry, /\nvoid loadOysterunKnownHostOrigins\(\);/);
});

await check('Terminal and the HTML preview open links through the same decision', () => {
  assert.match(read('../src/oysterun/surfaces/terminal/TerminalSurface.tsx'), /openOysterunSameHostLink\(url,/);
  assert.match(read('../src/oysterun/surfaces/preview/PreviewSurfaceRoute.tsx'), /openOysterunSameHostLink\(link\.href,/);
});

await check('first page = Terminal, clicked before /health answers: decided again when it answers', async () => {
  const navigated: string[] = [];
  assert.equal(hostOrigins.hasLoadedOysterunKnownHostOrigins(), false);
  assert.equal(links.openOysterunSameHostLink(`${H}${site}`, false, (p) => navigated.push(p)), false);
  assert.equal(links.openOysterunSameHostLink(`${H}/app/scheduler`, false, (p) => navigated.push(p)), false);
  assert.equal(tabs.length, 2);
  assert.deepEqual(tabs.map((t) => t.opener), [null, null]);
  await settle(); // the /health request starts on the next tick
  assert.ok(answerHealth, 'the click started the /health request');
  answerHealth();
  await settle();
  await settle();
  assert.equal(hostOrigins.hasLoadedOysterunKnownHostOrigins(), true);
  // The website tab goes to the page's own address; the App page changes this page.
  assert.equal(tabs[0].location.href, `${L}${site}`);
  assert.equal(tabs[0].closed, false);
  assert.equal(tabs[1].closed, true);
  assert.deepEqual(navigated, ['/app/scheduler']);
});

await check('first page = Terminal, after /health: h- website opens in a new tab on the page address', () => {
  tabs.length = 0;
  assert.equal(links.openOysterunSameHostLink(`${H}${site}`, false, () => assert.fail('no in-page change')), false);
  assert.deepEqual(tabs.map((t) => t.url), [`${L}${site}`]);
});

await check('first page = Terminal: an h- App page changes this page, no new tab', () => {
  tabs.length = 0;
  const navigated: string[] = [];
  assert.equal(links.openOysterunSameHostLink(`${H}/app/scheduler`, false, (p) => navigated.push(p)), true);
  assert.deepEqual(navigated, ['/app/scheduler']);
  assert.equal(tabs.length, 0);
});

await check('first page = standalone HTML preview: h- App and website links follow the same rule', () => {
  dom.reconfigure({ url: `${L}/app/file-preview?path=%2Ftmp%2Flinks.html` });
  tabs.length = 0;
  const navigated: string[] = [];
  assert.equal(links.openOysterunSameHostLink(`${H}/app/scheduler`, false, (p) => navigated.push(p)), true);
  assert.equal(links.openOysterunSameHostLink(`${H}${site}`, false, (p) => navigated.push(p)), false);
  assert.deepEqual(navigated, ['/app/scheduler']);
  assert.deepEqual(tabs.map((t) => t.url), [`${L}${site}`]);
});

await check('another Host and external URLs still open on their own address', () => {
  tabs.length = 0;
  links.openOysterunSameHostLink(`${OTHER}${site}`, false, () => assert.fail('no in-page change'));
  links.openOysterunSameHostLink('https://example.com/x', false, () => assert.fail('no in-page change'));
  assert.deepEqual(tabs.map((t) => t.url), [`${OTHER}${site}`, 'https://example.com/x']);
});

console.log(`p671 first page Terminal / HTML preview: ${passed} passed`);
process.exit(0);
