import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// P684 correction 1: a browser with only the 30-day sign-in cookie (no stored
// code: Safari drops script storage after 7 days) keeps its sign-in when the
// first /auth/status answer is a Relay 502 page, and enters once the Host
// answers; only the Host's own 401 refusal shows the login page. The real
// OysterunHostAuthBoundary is rendered.

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'https://r1129e2.tunnel.oysterun.com/app/sessions',
  pretendToBeVisual: true,
});
const globals = globalThis as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (!(key in globalThis)) globals[key] = (dom.window as unknown as Record<string, unknown>)[key];
}
globals.location = dom.window.location;
globals.IS_REACT_ACT_ENVIRONMENT = true;

let authAnswers: Array<() => Response> = [];
const authCalls: string[] = [];
const stubFetch = async (input: unknown) => {
  const path = new URL(String(input), dom.window.location.href).pathname;
  if (path === '/auth/status') {
    authCalls.push(path);
    const next = authAnswers.shift();
    assert.ok(next, 'unexpected extra /auth/status');
    return next();
  }
  return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
};
globals.fetch = stubFetch;
(dom.window as unknown as { fetch: unknown }).fetch = stubFetch;

const relay502 = () => new Response('<html><body>Bad Gateway</body></html>', { status: 502, headers: { 'Content-Type': 'text/html' } });
const ok = () => new Response(JSON.stringify({ authenticated: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
const refused = () => new Response(JSON.stringify({ error: 'Authentication required' }), { status: 401, headers: { 'Content-Type': 'application/json' } });

const React = (await import('react')).default;
const { act } = await import('react-dom/test-utils');
const { createRoot } = await import('react-dom/client');
const { OysterunHostAuthBoundary } = await import('../src/oysterun/OysterunHostAuthBoundary');

let passed = 0;
const check = async (name: string, fn: () => Promise<void>) => {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const loginShown = () => Boolean(document.getElementById('oysterun-host-login-password'));
const appShown = () => Boolean(document.getElementById('p684-app'));

async function mount() {
  dom.window.localStorage.removeItem('oysterun_token'); // cookie only
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <OysterunHostAuthBoundary>
        <div id="p684-app">app</div>
      </OysterunHostAuthBoundary>
    );
  });
  return { root, host };
}

await check('cookie only + Relay 502: no login page, reconnecting; then 200: signed in', async () => {
  authAnswers = [relay502, ok];
  const { root, host } = await mount();
  await act(async () => {
    await wait(300);
  });
  assert.equal(authCalls.length, 1);
  assert.equal(loginShown(), false, 'a Relay page is not a refusal');
  assert.equal(appShown(), false);
  assert.match(host.textContent || '', /Retrying stored session/);
  await act(async () => {
    await wait(4000); // OYSTERUN_DASHBOARD_CONNECTIVITY_RETRY_MS = 3500
  });
  assert.equal(authCalls.length, 2);
  assert.equal(loginShown(), false);
  assert.equal(appShown(), true, 'the cookie sign-in enters once the Host answers');
  await act(async () => root.unmount());
  host.remove();
});

await check('cookie only + the Host refuses (401 Authentication required): login page', async () => {
  authAnswers = [refused];
  authCalls.length = 0;
  const { root, host } = await mount();
  await act(async () => {
    await wait(300);
  });
  assert.equal(authCalls.length, 1);
  assert.equal(loginShown(), true);
  assert.equal(appShown(), false);
  await act(async () => root.unmount());
  host.remove();
});

await check('cookie only + a 503 JSON answer and a 404 Relay page also keep retrying', async () => {
  authAnswers = [
    () => new Response(JSON.stringify({ error: 'Service unavailable' }), { status: 503, headers: { 'Content-Type': 'application/json' } }),
    () => new Response('<html>Host unavailable</html>', { status: 404, headers: { 'Content-Type': 'text/html' } }),
    ok,
  ];
  authCalls.length = 0;
  const { root, host } = await mount();
  await act(async () => {
    await wait(300);
  });
  assert.equal(loginShown(), false);
  await act(async () => {
    await wait(7600);
  });
  assert.equal(authCalls.length, 3);
  assert.equal(appShown(), true);
  await act(async () => root.unmount());
  host.remove();
});

console.log(`p684 cookie-only retry: ${passed} passed`);
process.exit(0);
