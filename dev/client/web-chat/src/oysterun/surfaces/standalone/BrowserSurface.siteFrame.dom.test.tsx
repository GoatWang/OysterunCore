// P744: the App's website view shows the website on the Host's websites address (another origin). It cannot read the
// frame, so it follows the Host bridge's reports, accepts only navigation messages from that frame on that address,
// and copies the websites address.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { JSDOM } from 'jsdom';

const dom = new JSDOM(
  '<head><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, viewport-fit=cover"></head><div id="mount"></div>', { url: 'https://host.example/app/browser', runScripts: 'outside-only' });
// Modules read window.fetch at import; the test never sends a request.
Object.assign(dom.window, { fetch: globalThis.fetch });
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  location: dom.window.location,
  IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
const { default: TestRenderer, act } = await import('react-test-renderer');
const { createMemoryRouter, RouterProvider } = await import('react-router-dom');
const { BrowserSurface } = await import('./BrowserSurface');
const { OYSTERUN_SITE_FRAME_BRIDGE_MESSAGE, oysterunSiteFramePath, readOysterunSiteFrameBridgeMessage } = await import(
  './OysterunSiteFrameLinks'
);

const SITE_ORIGIN = 'https://host--sites.example';
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
const text = (value: unknown): string => {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(text).join('');
  if (value && typeof value === 'object' && 'children' in value) return text((value as { children: unknown }).children);
  return '';
};
const postFromFrame = (source: unknown, data: unknown, origin = SITE_ORIGIN) => {
  const event = new dom.window.Event('message');
  Object.defineProperties(event, { data: { value: data }, origin: { value: origin }, source: { value: source } });
  dom.window.dispatchEvent(event);
};
const report = (href: string, extra: Record<string, unknown> = {}) => ({
  type: OYSTERUN_SITE_FRAME_BRIDGE_MESSAGE,
  kind: 'location',
  reason: 'load',
  href,
  websiteError: false,
  ...extra,
});

test('P744 website view follows the bridge reports of the websites frame and copies the websites address', async () => {
  const validates: string[] = [];
  const copied: string[] = [];
  const crossOriginWindow = {
    get location(): Location {
      throw new Error('Blocked a frame with origin');
    },
  };
  const router = createMemoryRouter(
    [
      {
        path: '/app/browser',
        element: (
          <BrowserSurface
            runtime={{
              createHandoff: async (target) => ({
                launchUrl: `${SITE_ORIGIN}/browser-handoff/x`,
                siteOrigin: SITE_ORIGIN,
                targetPath: target,
              }),
              validateTarget: async (target) => {
                validates.push(target);
                return { available: true };
              },
              copyText: async (value) => {
                copied.push(value);
              },
              origin: () => 'https://host.example',
            }}
          />
        ),
      },
    ],
    { initialEntries: ['/app/browser?target=%2Fsites%2Fa%2F'] }
  );
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<RouterProvider router={router} />, {
      createNodeMock: (element) => (element.type === 'iframe' ? { contentWindow: crossOriginWindow } : null),
    });
    await settle();
  });
  const frame = () => tree.root.findByType('iframe');
  const state = () => tree.root.findByType('main').props['data-oysterun-browser-state'];
  const button = (label: string) =>
    tree.root.find((node) => node.type === 'button' && node.props['aria-label'] === label);
  assert.equal(frame().props.src, `${SITE_ORIGIN}/browser-handoff/x`);

  // The report comes before the frame's load event; the load event does not check again.
  await act(async () => {
    postFromFrame(crossOriginWindow, report(`${SITE_ORIGIN}/sites/a/`));
    await settle();
    await frame().props.onLoad();
    await settle();
  });
  assert.equal(state(), 'ready');
  assert.deepEqual(validates, ['/sites/a/']);

  // A page the site moves to, reported after its load event: one more history entry.
  await act(async () => {
    await frame().props.onLoad();
    postFromFrame(crossOriginWindow, report(`${SITE_ORIGIN}/sites/b/?v=1#k`));
    await settle();
  });
  assert.deepEqual(validates, ['/sites/a/', '/sites/b/?v=1#k']);
  assert.equal(button('Previous browser page').props.disabled, false);

  // Forged reports: another origin, another window, another message type, an address off the websites origin.
  await act(async () => {
    postFromFrame(crossOriginWindow, report('https://evil.example/sites/z/'), 'https://evil.example');
    postFromFrame({}, report(`${SITE_ORIGIN}/sites/z/`));
    postFromFrame(crossOriginWindow, { ...report(`${SITE_ORIGIN}/sites/z/`), type: 'other' });
    postFromFrame(crossOriginWindow, report('https://evil.example/sites/z/'));
    await settle();
  });
  assert.deepEqual(validates, ['/sites/a/', '/sites/b/?v=1#k']);

  await act(async () => {
    await button('Copy browser link').props.onClick();
    await settle();
  });
  assert.deepEqual(copied, [`${SITE_ORIGIN}/sites/b/?v=1#k`]);

  // The Host's "cannot be opened" page on the websites address is shown as it is.
  await act(async () => {
    postFromFrame(crossOriginWindow, report(`${SITE_ORIGIN}/sites/b/missing`, { websiteError: true }));
    await settle();
    await frame().props.onLoad();
    await settle();
  });
  assert.equal(state(), 'ready');
  assert.equal(text(tree.toJSON()).includes('Website cannot be opened.'), true);

  // No report (an image opened directly): the Host checks the current page after a short wait.
  await act(async () => {
    await frame().props.onLoad();
    await new Promise((done) => setTimeout(done, 1_700));
    await settle();
  });
  assert.equal(validates.length, 3);
  await act(async () => tree.unmount());
});

test('P744 bridge messages accepted by the website view: navigation only, only from the frame on its address', () => {
  const frameWindow = {} as Window;
  const read = (data: unknown, origin = SITE_ORIGIN, source: unknown = frameWindow) =>
    readOysterunSiteFrameBridgeMessage({ data, origin, source: source as MessageEventSource }, frameWindow, SITE_ORIGIN);
  const type = OYSTERUN_SITE_FRAME_BRIDGE_MESSAGE;
  assert.deepEqual(read({ type, kind: 'open-app', path: '/app/sessions/s1/chat?x=1' }), {
    kind: 'open-app',
    path: '/app/sessions/s1/chat?x=1',
  });
  assert.equal(read({ type, kind: 'open-app', path: '//evil.example/app/' }), undefined);
  assert.equal(read({ type, kind: 'open-app', path: '/auth/logout' }), undefined);
  assert.deepEqual(read({ type, kind: 'open-outside', href: 'https://example.com/a' }), {
    kind: 'open-outside',
    url: 'https://example.com/a',
  });
  assert.equal(read({ type, kind: 'open-outside', href: 'javascript:alert(1)' }), undefined);
  assert.equal(read({ type, kind: 'open-outside', href: 'https://example.com/a' }, 'https://evil.example'), undefined);
  assert.equal(read({ type, kind: 'open-outside', href: 'https://example.com/a' }, SITE_ORIGIN, {}), undefined);
  assert.equal(read({ type, kind: 'fetch', href: '/api' }), undefined);
  assert.equal(read({ type, kind: 'location', href: `${SITE_ORIGIN}/sites/a/`, reason: 'history' })?.kind, 'location');
  assert.equal(oysterunSiteFramePath(`${SITE_ORIGIN}/sites/a/?q#h`, SITE_ORIGIN), '/sites/a/?q#h');
  assert.equal(oysterunSiteFramePath('https://host.example/sites/a/', SITE_ORIGIN), '');
});
