// P781 (Owner 2026-12-08 A): when this Host's monthly Oysterun traffic is used up, the Relay answers Dashboard data
// requests with 429, its HTML page and the marker header X-Oysterun-Relay-Limit: oysterun. The page recognises the
// marker before any JSON parse and shows the Relay page's explanation: once at shell level, on Usage -> Tunnel
// Traffic and on Host Preferences (never "Couldn't load" or "Disabled"). O1: the 80% notice names its reset day in
// UTC like the Usage cards. O2: the Web list shows websites as paused while site traffic is used up.
// The real modules are bundled; only the Host request, router, shell pieces and CSS are faked.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const webChat = path.resolve(import.meta.dirname, '..');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const events = new EventTarget();
globalThis.window ??= globalThis;
window.innerWidth = 1280;
window.addEventListener = events.addEventListener.bind(events);
window.removeEventListener = events.removeEventListener.bind(events);
window.dispatchEvent = events.dispatchEvent.bind(events);
globalThis.CustomEvent ??= class extends Event {
  constructor(type, init) { super(type); this.detail = init?.detail; }
};

const host = { answers: new Map(), requests: [] };
globalThis.__p781Host = host;
const requestStub = `export const requestOysterunSessionSurface = async (path) => {
  const host = globalThis.__p781Host;
  host.requests.push(path);
  const answer = host.answers.get(path);
  if (answer instanceof Error) throw answer;
  if (answer === undefined) throw new Error('unexpected request ' + path);
  return JSON.parse(JSON.stringify(answer));
};`;

async function bundle(entry, stubbed) {
  const built = await esbuild.build({
    entryPoints: [path.join(webChat, entry)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    external: ['react', 'react-dom', 'react-router-dom', 'react/jsx-runtime'],
    plugins: [{
      name: 'p781-stubs',
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, (args) => (args.path in stubbed ? { path: args.path, namespace: 'p781' } : undefined));
        builder.onResolve({ filter: /\.css(\.ts)?$/ }, (args) => (args.path in stubbed ? undefined : { path: args.path, namespace: 'p781css' }));
        builder.onLoad({ filter: /.*/, namespace: 'p781' }, (args) => ({ contents: stubbed[args.path], loader: 'js', resolveDir: webChat }));
        builder.onLoad({ filter: /.*/, namespace: 'p781css' }, () => ({ contents: 'export default new Proxy({}, { get: (_, k) => String(k) }); export const Root = "Root";', loader: 'js' }));
      },
    }],
  });
  const file = path.join(webChat, `.p781-test-bundle-${process.pid}-${path.basename(entry)}.mjs`);
  writeFileSync(file, built.outputFiles[0].text);
  try {
    return await import(pathToFileURL(file).href);
  } finally {
    rmSync(file, { force: true });
  }
}

const React = (await import('react')).default;
const { default: TestRenderer, act } = await import('react-test-renderer');
const { MemoryRouter } = await import('react-router-dom');
const limit = await bundle('src/oysterun/oysterunTrafficLimit.ts', {});
const notices = await bundle('src/oysterun/OysterunShellNotice.tsx', {
  './OysterunNotice': 'export const OysterunNotice = () => null;',
});

const headers = (entries) => new Headers(entries);
const textOf = (tree) => JSON.stringify(tree.toJSON());
function limitError(path = '/usage/tunnel-traffic') {
  try {
    limit.throwIfOysterunTrafficLimit({ status: 429, headers: headers({ 'X-Oysterun-Relay-Limit': 'oysterun' }) }, path);
  } catch (error) {
    return error;
  }
  throw new Error('no limit error');
}

test('only a 429 with the Relay marker is the Oysterun limit; it throws the Relay page explanation and tells the shell', () => {
  const marked = { status: 429, headers: headers({ 'X-Oysterun-Relay-Limit': 'oysterun', 'Content-Type': 'text/html' }) };
  assert.equal(limit.isOysterunTrafficLimitResponse(marked), true);
  assert.equal(limit.isOysterunTrafficLimitResponse({ status: 429, headers: headers({}) }), false, 'plain rate limit');
  assert.equal(limit.isOysterunTrafficLimitResponse({ status: 429, headers: headers({ 'X-Oysterun-Relay-Limit': 'site' }) }), false);
  assert.equal(limit.isOysterunTrafficLimitResponse({ status: 200, headers: headers({ 'X-Oysterun-Relay-Limit': 'oysterun' }) }), false);
  assert.doesNotThrow(() => limit.throwIfOysterunTrafficLimit({ status: 503, headers: headers({}) }, '/x'));
  const seen = [];
  const listener = (event) => seen.push(event.detail.path);
  window.addEventListener(limit.OYSTERUN_TRAFFIC_LIMIT_EVENT, listener);
  const error = limitError('/sessions/collection?view=running');
  window.removeEventListener(limit.OYSTERUN_TRAFFIC_LIMIT_EVENT, listener);
  assert.equal(limit.isOysterunTrafficLimitError(error), true);
  assert.equal(error.status, 429);
  assert.equal(error.message, limit.OYSTERUN_TRAFFIC_LIMIT_MESSAGE);
  assert.match(error.message, /^Oysterun traffic limit reached\. This Host has used its monthly Oysterun traffic allowance through the Relay\./);
  assert.doesNotMatch(error.message, /JSON|json/);
  assert.deepEqual(seen, ['/sessions/collection?view=running']);
  // The words are the Relay page's own (P746 relay-quota.html), verified when operation/ is co-located.
  const relayQuotaPath = path.join(webChat, '../../../operation/connectivity/static/relay-quota.html');
  if (existsSync(relayQuotaPath)) {
    const page = readFileSync(relayQuotaPath, 'utf8').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.ok(page.includes('This Host has used its monthly Oysterun traffic allowance through the Relay.'));
    assert.ok(page.includes('Sites on this Host have their own allowance and still open.'));
  }
});

test('every Host JSON read checks the marker before it parses the body (no JSON parse error)', () => {
  const source = readFileSync(path.join(webChat, 'src/oysterun/OysterunHostClient.ts'), 'utf8');
  for (const name of ['async function hostJson<T>(', 'export async function requestOysterunSessionSurfaceDownload(', 'async function hostMultipart<T>(']) {
    const start = source.indexOf(name);
    assert.ok(start >= 0, name);
    const body = source.slice(start, source.indexOf('\n}\n', start));
    const check = body.indexOf('throwIfOysterunTrafficLimit(response, path)');
    const parse = body.indexOf('response.json()');
    assert.ok(check > 0 && parse > 0 && check < parse, `${name} checks the marker first`);
  }
});

test('shell level: one explanation for many refused requests; a page notice with the same text joins it', () => {
  const shown = [];
  const unsubscribe = notices.subscribeOysterunShellNotice((notice) => shown.push(notice));
  shown.length = 0;
  limitError('/sessions/collection?view=running');
  limitError('/usage/tunnel-traffic');
  notices.showOysterunShellNotice(limitError().message, { error: true });
  // A page that names its own key (the Sessions screen uses sessions-entry:<text>) joins the same notice.
  notices.showOysterunShellNotice(limitError().message, { error: true, dedupeKey: `sessions-entry:${limitError().message}`, suppressAfterDismiss: true });
  unsubscribe();
  assert.ok(shown.length >= 1);
  assert.deepEqual([...new Set(shown.map((notice) => notice.dedupeKey))], [notices.OYSTERUN_TRAFFIC_LIMIT_NOTICE_KEY]);
  const rendered = TestRenderer.create(React.createElement('div', null, shown[0].message));
  const text = rendered.root.findAll((node) => typeof node.children?.[0] === 'string')
    .map((node) => node.children.filter((c) => typeof c === 'string').join(''))
    .join(' ');
  assert.ok(text.includes(limit.OYSTERUN_TRAFFIC_LIMIT_MESSAGE));
  assert.ok(text.includes('jeremy@oysterun.com'));
  assert.equal(shown[0].error, true);
  assert.equal(shown[0].durationMs, null, 'stays until closed');
});

const usage = await bundle('src/oysterun/surfaces/usage/TunnelTraffic.tsx', { '../../OysterunHostClient': requestStub });

test('Usage -> Tunnel Traffic shows the explanation, not "Couldn\'t load tunnel traffic"', async () => {
  host.answers.set('/usage/tunnel-traffic', limitError());
  let tree;
  await act(async () => { tree = TestRenderer.create(React.createElement(usage.TunnelTraffic)); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const alert = tree.root.find((node) => node.props['data-oysterun-tunnel-traffic'] === 'oysterun_traffic_limit');
  assert.equal(alert.props.role, 'alert');
  const text = textOf(tree);
  assert.match(text, /Oysterun traffic limit reached/);
  assert.match(text, /Relay access resumes at the start of the next UTC month/);
  assert.doesNotMatch(text, /Couldn't load|JSON/);
  tree.unmount();
  host.answers.set('/usage/tunnel-traffic', Object.assign(new Error('Route C Host request failed 503: cloud_unreachable'), { status: 503 }));
  await act(async () => { tree = TestRenderer.create(React.createElement(usage.TunnelTraffic)); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.match(
    textOf(tree),
    /Can't reach Oysterun Cloud right now\. Try again in a moment\./,
    'other failures translate cleanly via shared translator'
  );
  tree.unmount();
});

globalThis.__entryShown = [];
const entry = await bundle('src/oysterun/OysterunEntryNotices.tsx', {
  './OysterunHostClient': requestStub,
  // Owner walk case 9: the notices are top shell notices (test-p746-top-notices.mjs covers placement and order).
  './OysterunShellNotice': 'export const showOysterunShellNotice = (message, options) => globalThis.__entryShown.push({ message, options }); export const resolveOysterunShellNotice = () => undefined;',
});

test('O1: the 80% notice names the reset day in UTC like the Usage cards', async () => {
  globalThis.document ??= { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined, body: {} };
  globalThis.__entryShown.length = 0;
  host.answers.set('/connectivity/relay-quota-notice/claim', { notices: [
    { bucket: 'oysterun', counted_bytes: 44 * 1024 ** 2, limit_bytes: 54 * 1024 ** 2, resets_at: '2027-01-01T00:00:00Z' },
  ] });
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(entry.OysterunEntryNoticeProvider, null, React.createElement(entry.OysterunEntryNotices)));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.equal(globalThis.__entryShown.length, 1);
  const shown = TestRenderer.create(globalThis.__entryShown[0].message);
  const text = textOf(shown);
  assert.match(text, /Resets ","Jan 1"," \(UTC\)\./);
  assert.doesNotMatch(text, /AM|PM|2027/);
  shown.unmount();
  tree.unmount();
});

const web = await bundle('src/oysterun/surfaces/standalone/WebsiteSurface.tsx', {
  '../../OysterunControls': `import React from 'react'; export const OysterunEmptyState = (props) => React.createElement('div', null, props.title); export const OysterunChevron = () => null;`,
  '../../device/OysterunDevice': 'export const isOysterunDesktopBrowser = () => true; export const isOysterunNativeApp = () => false;',
  '../../OysterunShellNotice': 'export const showOysterunShellNotice = () => undefined; export const resolveOysterunShellNotice = () => undefined;',
  '../../OysterunHostClient': `${requestStub}\nexport const createOysterunHostBrowserHandoffLaunch = async () => ({ launchUrl: '' }); export const getOysterunHostBrowserPath = (p) => p; export const recordOysterunHostTelemetryFeature = async () => true;`,
  './OriginalStandaloneChrome': 'export const OriginalStandaloneChrome = () => null;',
  './openWebsiteBrowser': 'export const openWebsiteBrowser = () => undefined;',
});

const catalog = { websites: ['p744own', 'p744pub'].map((id) => ({
  agent_id: id, display_name: id, active: true,
  website: { available: true, canonical_entry_path: `/sites/${id}/`, root: `/browser/${id}/.oysterun/site`, access: 'public' },
})) };

async function mountWeb(paused) {
  let prefCalls = 0;
  const runtime = {
    requestCatalog: async () => JSON.parse(JSON.stringify(catalog)),
    copyText: async () => undefined,
    createHandoff: async () => ({ launchUrl: '' }),
    isInternalBrowser: () => false,
    openPopup: () => null,
    origin: () => 'https://p746walk.example',
    requestPreferences: async () => {
      prefCalls += 1;
      return {
        managed_tunnel_quota: { site: { state: paused ? 'site_suspended' : 'ok' } },
        account: { bound: true },
      };
    },
    recordWebFeature: async () => true,
  };
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(MemoryRouter, null, React.createElement(web.WebsiteSurface, { runtime })));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.equal(prefCalls, 1, 'WebsiteSurface must read /dev/preferences exactly once per mount');
  return tree;
}

test('O2: while site traffic is used up the Web list says Paused with the reason, otherwise clean healthy rows with AVAILABLE header', async () => {
  let tree = await mountWeb(true);
  let rows = tree.root.findAll((node) => node.props['data-oysterun-host-web-row'] === 'true');
  assert.equal(rows.length, 2);
  for (const row of rows) assert.equal(row.props['data-oysterun-host-web-row-site-traffic-paused'], 'true');
  let text = textOf(tree);
  assert.match(text, /PAUSED/);
  assert.match(text, /"Paused"/);
  assert.ok(text.includes(web.WEBSITE_SITE_TRAFFIC_PAUSED_TEXT));
  assert.doesNotMatch(text, /"Available"|"Ready"/);
  tree.unmount();
  tree = await mountWeb(false);
  text = textOf(tree);
  assert.match(text, /AVAILABLE/);
  // P802: healthy available rows omit redundant "Available" and "Ready" labels.
  assert.doesNotMatch(text, /"Available"|"Ready"|Paused/);
  tree.unmount();
});

// Verifier F1: under the Oysterun limit, Usage raised "Could not check Claude ... Reopen this page" for every provider
// and the Plan limit / Token Usage Statistics / Machine tabs had no explanation.
globalThis.__p781Notices = [];
const usagePage = await bundle('src/oysterun/surfaces/usage/UsageSurface.tsx', {
  '../../OysterunHostClient': `${requestStub}\nexport const recordOysterunHostTelemetryFeature = async () => true;`,
  '../../OysterunShellNotice': 'export const showOysterunShellNotice = (message, options) => globalThis.__p781Notices.push(String(message)); export const resolveOysterunShellNotice = () => undefined;',
  '../shared/SharedHostFrame': `import React from 'react'; export const SharedHostFrame = (props) => React.createElement('div', null, props.children);`,
});

async function mountUsage() {
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(MemoryRouter, { initialEntries: ['/app/usage'] }, React.createElement(usagePage.UsageSurface)));
  });
  for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return tree;
}

test('F1: under the Oysterun limit Usage shows the explanation on every tab and no provider-check failure', async () => {
  globalThis.__p781Notices.length = 0;
  host.answers.clear();
  for (const path of ['/providers?view=installation', '/usage/tunnel-traffic', '/usage/statistics?range=today&interval=hour&group=work']) {
    host.answers.set(path, limitError(path));
  }
  for (const provider of ['claude', 'codex', 'xai', 'agy', 'opencode']) {
    host.answers.set(`/usage/plan-limits?provider=${provider}`, limitError());
    host.answers.set(`/usage/plan-limits?provider=${provider}&wait=1`, limitError());
  }
  const tree = await mountUsage();
  const card = (tab) => tree.root.findAll((node) => node.props['data-oysterun-usage-traffic-limit'] === tab);
  assert.equal(card('limit').length, 1, 'Plan limit tab shows the explanation');
  const tabs = tree.root.findAll((node) => node.props.role === 'tab');
  const statsTab = tabs.find((node) => [].concat(node.props.children).join('').includes('Token Usage Statistics'));
  await act(async () => { statsTab.props.onClick(); });
  for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.equal(card('statistics').length, 1, 'Token Usage Statistics tab shows the explanation');
  const text = textOf(tree);
  assert.match(text, /Oysterun traffic limit reached/);
  assert.doesNotMatch(text, /Usage statistics are unavailable|could not be loaded/);
  assert.deepEqual(globalThis.__p781Notices.filter((message) => /Could not check|Reopen this page|could not be loaded/.test(message)), []);
  tree.unmount();

  // A real provider-check failure (not the limit) still says so.
  globalThis.__p781Notices.length = 0;
  host.answers.set('/providers?view=installation', Object.assign(new Error('Route C Host request failed 503: busy'), { status: 503 }));
  const again = await mountUsage();
  try {
    assert.ok(globalThis.__p781Notices.some((message) => /Could not check providers\. Reopen this page to check again\./.test(message)));
  } finally {
    again.unmount();
  }
});

const machine = await bundle('src/oysterun/surfaces/usage/MachineStats.tsx', { '../../OysterunHostClient': requestStub });

test('F1: the Machine tab shows the explanation, not "Machine status could not be read"', async () => {
  globalThis.document.visibilityState = 'visible';
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(machine.MachineStats, { request: async (path) => { throw limitError(path); } }));
  });
  for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.equal(tree.root.findAll((node) => node.props['data-oysterun-usage-traffic-limit'] === 'machine').length, 1);
  assert.doesNotMatch(textOf(tree), /Machine status could not be read/);
  tree.unmount();
});
