import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// P671: links to any address of this Host (its h- Managed address, its custom
// name, its local port) count as this Host, wherever the page was opened; the
// link opens on the page's own address with path, search and #hash (P687 Q3 A).
// Another Host and external URLs stay external. The address set comes from the
// Host's /health host_origins.

const H = 'https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com';
const L = 'https://demo-host.tunnel.oysterun.com';
const OTHER = 'https://h-bbbbbbbbbbbbbbbb.tunnel.oysterun.com';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: `${L}/app/sessions/a/chat` });
const globals = globalThis as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: dom.window.navigator.userAgent } });
(dom.window as unknown as { fetch: unknown }).fetch = () => Promise.reject(new Error('no network in this test'));
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (!(key in globalThis)) globals[key] = (dom.window as unknown as Record<string, unknown>)[key];
}
globals.location = dom.window.location;
const opened: string[] = [];
(dom.window as unknown as { open: unknown }).open = (url: string) => {
  opened.push(String(url));
  return null;
};
const setPage = (url: string) => dom.reconfigure({ url });

const hostOriginsModule = await import('../src/oysterun/OysterunHostOrigins.js');
const { normalizeOysterunRouteCSiteBrowserTarget } = await import('../src/oysterun/OysterunSiteTarget');
const { normalizeOysterunInternalAppRouteTarget } = await import('../src/oysterun/OysterunInternalAppRoute.js');
const { parseOysterunSameHostMessageLink, getOysterunKnownHostOrigins } = await import('../src/oysterun/OysterunMessageLink.js');
const links = await import('../src/oysterun/useOysterunInlineLinkHandlers');
const React = (await import('react')).default;
const TestRenderer = (await import('react-test-renderer')).default;
const { RenderBody } = await import('../src/app/components/message/RenderBody');
const { getReactCustomHtmlParser } = await import('../src/app/plugins/react-custom-html-parser');

let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
};
const site = '/sites/attentionmanager/player-test/post/?v=1#sec2';
const anchor = (href: string, kind: string) => {
  const a = document.createElement('a');
  a.setAttribute('href', href);
  a.setAttribute('data-oysterun-inline-link-kind', kind);
  return a;
};

await check('before /health answers only the page origin counts', () => {
  assert.deepEqual(hostOriginsModule.getOysterunKnownHostOrigins(), []);
  assert.equal(normalizeOysterunRouteCSiteBrowserTarget(`${H}${site}`), undefined);
  assert.equal(normalizeOysterunRouteCSiteBrowserTarget(`${L}${site}`), site);
});

// A message drawn before /health answers (RenderBody starts the load itself).
const mx = { getRoom: () => undefined, getUserId: () => '@owner:p671.test' } as never;
const linkifyOpts = { ignoreTags: ['a'] };
const messageBody = `[h-site](${H}${site})`;
let tree: ReturnType<typeof TestRenderer.create>;
const siteAnchor = () => tree.root.findAll((n) => n.type === 'a')[0].props as Record<string, unknown>;
await check('a message drawn before /health answers shows the h- link as external', async () => {
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(
      <RenderBody body={messageBody} customBody={undefined} htmlReactParserOptions={getReactCustomHtmlParser(mx, '!r:p671.test', { linkifyOpts })} linkifyOpts={linkifyOpts} />
    );
  });
  assert.equal(siteAnchor()['data-oysterun-inline-link-kind'], undefined);
  assert.equal(siteAnchor().href, `${H}${site}`);
});

await check('the address set is read from /health host_origins', async () => {
  const origins = await hostOriginsModule.loadOysterunKnownHostOrigins(async (path: string) => {
    assert.equal(path, '/health');
    return { ok: true, json: async () => ({ host_address: L, host_origins: [L, H, 'http://localhost:9729'] }) };
  });
  assert.deepEqual(origins, [L, H, 'http://localhost:9729']);
  assert.deepEqual(getOysterunKnownHostOrigins(), [L, H, 'http://localhost:9729'], 'message links read the same set');
});

await check('the same message is drawn again as this Host\'s website link once /health answered', async () => {
  await TestRenderer.act(async () => {});
  assert.equal(siteAnchor()['data-oysterun-inline-link-kind'], 'browser_link');
  assert.equal(siteAnchor().href, site, 'the link points at the page address, so a middle click stays signed in');
  tree.unmount();
});

await check('custom-name page: an h- website link is this Host (path, search, hash kept)', () => {
  assert.equal(normalizeOysterunRouteCSiteBrowserTarget(`${H}${site}`), site);
  assert.equal(normalizeOysterunRouteCSiteBrowserTarget(`${OTHER}${site}`), undefined, 'another Host');
  assert.equal(normalizeOysterunRouteCSiteBrowserTarget(`https://example.com${site}`), undefined, 'external');
});

await check('custom-name page: an h- App page link changes in place; another Host does not', () => {
  const origins = getOysterunKnownHostOrigins();
  assert.equal(normalizeOysterunInternalAppRouteTarget(`${H}/app/sessions/s1/chat`, L, origins), '/app/sessions/s1/chat');
  assert.equal(normalizeOysterunInternalAppRouteTarget(`${OTHER}/app/sessions/s1/chat`, L, origins), undefined);
  assert.equal(links.readOysterunSameHostInPageTarget(`${H}/app/scheduler?x=1#y`), '/app/scheduler?x=1#y');
  assert.equal(links.readOysterunSameHostInPageTarget(`${OTHER}/app/scheduler`), undefined);
  assert.equal(links.readOysterunSameHostInPageTarget(`${H}${site}`), undefined, 'desktop website -> new tab (P687)');
});

await check('desktop: an h- website opens in a new tab on the page address (P687 Q3 A)', () => {
  opened.length = 0;
  assert.equal(links.openOysterunSameHostLink(`${H}${site}`, false), false);
  assert.deepEqual(opened, [`${L}${site}`]);
  opened.length = 0;
  links.openOysterunSameHostLink(`${H}/app/scheduler#top`, true);
  assert.deepEqual(opened, [`${L}/app/scheduler#top`], 'Cmd click on an h- App page');
  opened.length = 0;
  links.openOysterunSameHostLink(`${OTHER}${site}`, false);
  assert.deepEqual(opened, [`${OTHER}${site}`], 'another Host keeps its own address');
});

await check('typed URLs: another address of this Host opens on the page address', () => {
  assert.equal(links.readOysterunOtherAddressNewTabUrl(`${H}${site}`), `${L}${site}`);
  assert.equal(links.readOysterunOtherAddressNewTabUrl(`${H}/app/mail`), `${L}/app/mail`);
  assert.equal(links.readOysterunOtherAddressNewTabUrl(`${L}${site}`), undefined, 'already the page address');
  assert.equal(links.readOysterunOtherAddressNewTabUrl(`${OTHER}${site}`), undefined);
  assert.equal(links.readOysterunOtherAddressNewTabUrl(`${H}/health`), undefined, 'not an App page or website');
  assert.equal(
    links.readOysterunPlainSameHostLinkTarget(`${H}/app/sessions/b/chat`, { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }),
    '/app/sessions/b/chat'
  );
});

await check('a link drawn as external before /health answered is decided again on click', () => {
  assert.equal(links.readOysterunRouteCInlineLinkTarget(anchor(`${H}/app/sessions/s1/chat`, 'external_url'), 'external_url'), '/app/sessions/s1/chat');
  assert.equal(links.readOysterunRouteCInlineLinkTarget(anchor(`${H}${site}`, 'external_url'), 'external_url'), site);
  assert.equal(links.readOysterunRouteCInlineLinkTarget(anchor(`${OTHER}${site}`, 'external_url'), 'external_url'), undefined);
  assert.equal(links.readOysterunRouteCInlineLinkTarget(anchor('https://example.com/x', 'external_url'), 'external_url'), undefined);
  assert.equal(links.readOysterunRouteCInlineLinkTarget(anchor(`${H}${site}`, 'browser_link'), 'browser_link'), site);
});

await check('h- page: custom-name website and message links are this Host', () => {
  setPage(`${H}/app/sessions/a/chat`);
  assert.equal(normalizeOysterunRouteCSiteBrowserTarget(`${L}${site}`), site);
  const message = `${L}/app/sessions/s1/chat?focus_event_id=%24e`;
  assert.equal(
    parseOysterunSameHostMessageLink(message, { currentOrigin: H, hostOrigins: getOysterunKnownHostOrigins() })?.path,
    '/app/sessions/s1/chat?focus_event_id=%24e'
  );
  assert.equal(parseOysterunSameHostMessageLink(`${OTHER}/app/sessions/s1/chat?focus_event_id=%24e`, { currentOrigin: H, hostOrigins: getOysterunKnownHostOrigins() }), undefined);
  opened.length = 0;
  links.openOysterunSameHostLink(`${L}${site}`, false);
  assert.deepEqual(opened, [`${H}${site}`], 'opens on the h- page address');
});

await check('local page: a Managed-address link is this Host too', () => {
  setPage('http://localhost:9729/app/sessions/a/chat');
  assert.equal(normalizeOysterunRouteCSiteBrowserTarget(`${L}${site}`), site);
  assert.equal(normalizeOysterunRouteCSiteBrowserTarget(`${OTHER}${site}`), undefined);
});

console.log(`# pass ${passed}`);
// The Host client module keeps timers open; the checks are done.
process.exit(0);
