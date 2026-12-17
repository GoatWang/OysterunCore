// P594: Token Usage third tab "Tunnel Traffic" (FINAL design posts/tunnel-usage-tab-design-20261116; Host contract
// GET /usage/tunnel-traffic: ok / not_managed / daily_unsupported, 503 cloud_unreachable). The real Token Usage page
// and tab are bundled and mounted; only the Host request, router, shell notice and frame are faked.
import assert from 'node:assert/strict';
import path from 'node:path';
import test, { afterEach } from 'node:test';
import { createRequire } from 'node:module';
import { rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const webChat = path.resolve(import.meta.dirname, '..');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window ??= globalThis;
window.innerWidth = 1280;
window.addEventListener ??= () => undefined;
window.removeEventListener ??= () => undefined;

const host = { answer: null, requests: [] };
globalThis.__p594Host = host;
const stub = (contents) => ({ contents, loader: 'js', resolveDir: webChat });
const built = await esbuild.build({
  entryPoints: [path.join(webChat, 'src/oysterun/surfaces/usage/UsageSurface.tsx')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  external: ['react', 'react-dom', 'react-router-dom', 'react/jsx-runtime'],
  plugins: [
    {
      name: 'p594-stubs',
      setup(builder) {
        const stubbed = {
          '../../OysterunHostClient': `export const requestOysterunSessionSurface = async (path) => {
            const host = globalThis.__p594Host;
            host.requests.push(path);
            if (path === '/usage/tunnel-traffic') {
              const answer = host.answer;
              if (answer instanceof Error) throw answer;
              return JSON.parse(JSON.stringify(answer));
            }
            if (path === '/usage/plan-limits') return { providers: [] };
            if (path === '/providers?view=installation') return { providers: [] };
            if (path.startsWith('/usage/statistics')) return { providers: [], buckets: [], totals: {} };
            throw new Error('unexpected request ' + path);
          }; export const recordOysterunHostTelemetryFeature = () => {};`,
          '../../OysterunShellNotice': 'export const showOysterunShellNotice = () => undefined; export const resolveOysterunShellNotice = () => undefined;',
          '../shared/SharedHostFrame': `import React from 'react'; export const SharedHostFrame = (props) => React.createElement('div', null, props.children);`,
          './OysterunControls.css': '',
        };
        builder.onResolve({ filter: /.*/ }, (args) => (args.path in stubbed ? { path: args.path, namespace: 'p594' } : undefined));
        builder.onLoad({ filter: /.*/, namespace: 'p594' }, (args) => stub(stubbed[args.path]));
      },
    },
  ],
});
const bundleFile = path.join(webChat, `.p594-test-bundle-${process.pid}.mjs`);
writeFileSync(bundleFile, built.outputFiles[0].text);
let page;
try {
  page = await import(pathToFileURL(bundleFile).href);
} finally {
  rmSync(bundleFile, { force: true });
}
const React = (await import('react')).default;
const { default: TestRenderer, act } = await import('react-test-renderer');
const { MemoryRouter } = await import('react-router-dom');

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const LIMIT = 10 * GB;
// 30 UTC days ending 2026-11-16 (Oct 18 .. Nov 16).
function days({ reportedFrom = '2026-10-18', reportedThrough = '2026-11-16', scale = 1, zero = false } = {}) {
  const out = [];
  for (let i = 29; i >= 0; i -= 1) {
    const date = new Date(Date.UTC(2026, 10, 16) - i * 864e5).toISOString().slice(0, 10);
    const reported = date >= reportedFrom && date <= reportedThrough;
    const boot = zero ? 0 : Math.round((100 + (i % 5) * 40) * MB * scale);
    const turn = zero ? 0 : Math.round((10 + (i % 3) * 20) * MB * scale);
    out.push({
      date,
      in_current_month: date >= '2026-11-01',
      relay_reported: reported,
      bootstrap_bytes: reported ? boot : null,
      turn_bytes: reported ? turn : null,
      counted_bytes: reported ? boot + turn : null,
      // P746: a third of the web bytes is site traffic; the rest and TURN are Oysterun traffic.
      site_bytes: reported ? Math.round(boot / 3) : null,
      oysterun_bytes: reported ? boot - Math.round(boot / 3) + turn : null,
      direct_bytes: zero ? 0 : (200 + (i % 4) * 50) * MB,
    });
  }
  return out;
}
const bucket = (counted, state) => ({
  counted_bytes: Math.round(counted), limit_bytes: LIMIT, percent: Math.round((counted / LIMIT) * 1000) / 10, state,
});
function okAnswer({ state = 'normal', counted = 3.7 * GB, siteState = 'normal', siteCounted = 1.2 * GB, list = days(), reportedThrough = '2026-11-16T13:40:00Z', availableFrom = '2026-10-18' } = {}) {
  return {
    status: 'ok',
    generated_at: '2026-11-16T13:45:00Z',
    timezone: 'UTC',
    today: '2026-11-16',
    range: { from: '2026-10-18', to: '2026-11-16' },
    month: {
      period_start: '2026-11-01',
      counted_bytes: Math.round(counted),
      limit_bytes: LIMIT,
      percent: Math.round((counted / LIMIT) * 1000) / 10,
      state,
      resets_at: '2026-12-01T00:00:00Z',
      direct_bytes: Math.round(6.7 * GB),
      oysterun: bucket(counted, state),
      site: bucket(siteCounted, siteState),
    },
    reported_through: reportedThrough,
    daily_available_from: availableFrom,
    days: list,
  };
}

const mounted = new Set();
afterEach(() => {
  for (const tree of mounted) act(() => tree.unmount());
  mounted.clear();
  host.requests.length = 0;
});
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const text = (node) => (typeof node === 'string' ? node : (node.children || []).map(text).join(''));
async function openTab(answer, width = 1280) {
  host.answer = answer;
  window.innerWidth = width;
  let tree;
  await act(async () => {
    tree = TestRenderer.create(
      React.createElement(MemoryRouter, { initialEntries: ['/app/usage'] }, React.createElement(page.UsageSurface))
    );
  });
  mounted.add(tree);
  await settle();
  const tab = tree.root.findAll((node) => node.type === 'button' && node.props.role === 'tab' && text(node) === 'Tunnel Traffic')[0];
  assert.ok(tab, 'third tab "Tunnel Traffic"');
  await act(async () => tab.props.onClick());
  await settle();
  return tree;
}
const byAttr = (tree, name, value) =>
  tree.root.findAll((node) => typeof node.type === 'string' && node.props[name] !== undefined && (value === undefined || node.props[name] === value));
const bodyText = (tree) => text(tree.toJSON() ? { children: [].concat(tree.toJSON()) } : '');
const notices = (tree) => tree.root.findAll((node) => typeof node.props.className === 'string' && node.props.className.startsWith('tt-notice')).map((node) => `${node.props.className}: ${text(node)}`);

test('tabs: Plan limit, Token Usage Statistics, Tunnel Traffic; the tab reads /usage/tunnel-traffic once when opened', async () => {
  const tree = await openTab(okAnswer());
  const tabs = tree.root.findAll((node) => node.type === 'button' && node.props.role === 'tab').map(text);
  assert.deepEqual(tabs, ['Plan limit', 'Token Usage Statistics', 'Tunnel Traffic', 'Machine']);
  assert.equal(host.requests.filter((p) => p === '/usage/tunnel-traffic').length, 1);
  assert.equal(host.requests.some((p) => p.startsWith('/usage/statistics')), false);
});

test('normal (P746): two month cards, caption, legend with Direct, previous-month note, today selected, no notice', async () => {
  const tree = await openTab(okAnswer());
  const all = bodyText(tree);
  assert.match(all, /Days in UTC · Last reported by Oysterun Relay: Nov 16, 13:40 UTC/);
  const cards = byAttr(tree, 'data-oysterun-tunnel-month').map((node) => [node.props['data-oysterun-tunnel-month'], text(node)]);
  assert.deepEqual(cards.map(([key]) => key), ['site', 'oysterun']);
  const [site, oysterun] = cards.map(([, value]) => value);
  assert.match(site, /^Site traffic/);
  assert.match(site, /Nov 1 – today \(UTC\) · your sites/);
  assert.match(site, /1\.2 GB of 10 GB/);
  assert.match(site, /12% used/);
  assert.match(oysterun, /^Oysterun traffic/);
  assert.match(oysterun, /Dashboard, chat and Scheduler/);
  assert.match(oysterun, /3\.7 GB of 10 GB/);
  assert.match(oysterun, /37% used/);
  assert.match(oysterun, /Resets Dec 1 \(UTC\)/);
  assert.match(all, /Direct \(not counted\)6\.7 GB/);
  const panel = text(byAttr(tree, 'data-oysterun-tunnel-days')[0]);
  assert.match(panel, /Site traffic/);
  assert.match(panel, /Oysterun traffic/);
  assert.match(panel, /Direct – not counted/);
  assert.doesNotMatch(panel, /Not reported yet/);
  assert.match(panel, /Bars before Nov 1 belong to October and do not count toward this month's limits\./);
  assert.match(panel, /Nov 16 \(today, so far\)/, 'today is selected first');
  assert.deepEqual(notices(tree), []);
  // Direct is stacked on the counted bar of the same day.
  const today = byAttr(tree, 'data-tt-day', '2026-11-16')[0];
  const partsOf = (group) => Object.fromEntries(group.findAll((n) => n.props['data-tt-part']).map((n) => [n.props['data-tt-part'], n.props]));
  const p = partsOf(today);
  assert.ok(Math.abs(p.site.y - (p.oysterun.y - p.site.height)) < 0.01 && Math.abs(p.direct.y + p.direct.height - p.site.y) < 0.01, 'Oysterun, site, Direct stacked');
  assert.equal(p.oysterun.fill, '#b96335');
  assert.equal(p.site.fill, '#2f74c0');
  // Previous-month bars are faded.
  const oct = partsOf(byAttr(tree, 'data-tt-day', '2026-10-28')[0]);
  assert.equal(oct.oysterun.fill, '#e2bfa9');
  assert.equal(oct.direct.fill, 'url(#tt-direct-old)');
  // Month boundary label.
  assert.ok(byAttr(tree, 'data-tt-day', '2026-11-01')[0].findAll((n) => n.type === 'text' && text(n) === 'Nov').length === 1);
});

test('previous-month day: detail says it is not in this month\'s limits, site/Oysterun and Direct on two lines', async () => {
  const tree = await openTab(okAnswer());
  const hit = byAttr(tree, 'data-tt-hit', '2026-10-28')[0];
  await act(async () => hit.props.onClick());
  const detail = text(byAttr(tree, 'data-oysterun-tunnel-day-detail', '2026-10-28')[0]);
  assert.match(detail, /^Oct 28 · Oct, not in this month's limits/);
  assert.match(detail, /■ Site \d+\.\d MB · ■ Oysterun \d+\.\d MB/);
  assert.match(detail, /Direct \(not counted\): \d+\.\d MB/);
});

test('80% (P746): each limit has its own orange notice and meter', async () => {
  const tree = await openTab(okAnswer({ state: 'warning', counted: 8.6 * GB }));
  assert.deepEqual(notices(tree), [
    "tt-notice warn: 86% of this month's Oysterun traffic is usedAt 10 GB, the Dashboard, chat and Scheduler pause through the Relay until Dec 1 (UTC). Sites and direct connections keep working.",
  ]);
  const bars = tree.root.findAll((n) => n.props.role === 'progressbar').map((bar) => bar.findByType('i').props.style.background);
  assert.deepEqual(bars, ['#2f74c0', '#c27a1c'], 'site normal, Oysterun orange');
  const site = await openTab(okAnswer({ siteState: 'warning', siteCounted: 8.2 * GB }));
  assert.deepEqual(notices(site), [
    "tt-notice warn: 82% of this month's site traffic is usedAt 10 GB, sites on this Host stop opening through the Relay until Dec 1 (UTC). The Dashboard keeps working.",
  ]);
});

test('used up (P746): each limit says only its side is paused; 100% used', async () => {
  const tree = await openTab(okAnswer({ siteState: 'exhausted', siteCounted: 10.2 * GB }));
  assert.deepEqual(notices(tree), [
    "tt-notice over: This month's site traffic is used upSites on this Host are paused through the Relay. The Dashboard keeps working. Sites resume Dec 1 (UTC).",
  ]);
  assert.match(text(byAttr(tree, 'data-oysterun-tunnel-month', 'site')[0]), /100% used/);
  assert.equal(tree.root.findAll((n) => n.props.role === 'progressbar')[0].findByType('i').props.style.background, '#a13c31');
  const oysterun = await openTab(okAnswer({ state: 'exhausted', counted: 10.1 * GB }));
  assert.deepEqual(notices(oysterun), [
    "tt-notice over: This month's Oysterun traffic is used upThe Dashboard, chat and Scheduler are paused through the Relay. Sites and direct connections keep working. Relay access resumes Dec 1 (UTC).",
  ]);
});

test('both used up (P746 Verifier V1): neither banner says the other side keeps working', async () => {
  const tree = await openTab(okAnswer({ state: 'exhausted', counted: 10.1 * GB, siteState: 'exhausted', siteCounted: 10.2 * GB }));
  assert.deepEqual(notices(tree), [
    "tt-notice over: This month's site traffic is used upSites on this Host are paused through the Relay. Sites resume Dec 1 (UTC).",
    "tt-notice over: This month's Oysterun traffic is used upThe Dashboard, chat and Scheduler are paused through the Relay. Direct connections keep working. Relay access resumes Dec 1 (UTC).",
  ]);
});

test('a Cloud before P746 reports one limit: only the Oysterun card', async () => {
  const answer = okAnswer();
  answer.month.site = null;
  const tree = await openTab(answer);
  assert.deepEqual(byAttr(tree, 'data-oysterun-tunnel-month').map((node) => node.props['data-oysterun-tunnel-month']), ['oysterun']);
});

test('Relay behind: yellow notice; unreported days hatch the relay part, Direct still drawn and listed', async () => {
  const tree = await openTab(
    okAnswer({ list: days({ reportedThrough: '2026-11-04' }), reportedThrough: '2026-11-04T22:10:00Z' })
  );
  assert.deepEqual(notices(tree), [
    "tt-notice gap: Relayed traffic after Nov 4, 22:10 UTC has not been reported yetOn those days the relay part is missing (faint stripes), not zero. This month's totals will be higher once the report arrives. Direct traffic is reported by this Host and is still shown.",
  ]);
  const gapDay = byAttr(tree, 'data-tt-day', '2026-11-12')[0];
  const parts = gapDay.findAll((n) => n.props['data-tt-part']).map((n) => n.props['data-tt-part']);
  assert.deepEqual(parts, ['unreported', 'direct'], 'no site/Oysterun bars (not drawn as 0)');
  assert.match(text(byAttr(tree, 'data-oysterun-tunnel-days')[0]), /Not reported yet/);
  const hit = byAttr(tree, 'data-tt-hit', '2026-11-12')[0];
  await act(async () => hit.props.onClick());
  const detail = text(byAttr(tree, 'data-oysterun-tunnel-day-detail', '2026-11-12')[0]);
  assert.match(detail, /Relayed: not reported yet/);
  assert.match(detail, /Direct \(not counted\): \d+\.\d MB/);
  const toggle = tree.root.findAll((n) => n.type === 'button' && text(n) === 'Daily list')[0];
  await act(async () => toggle.props.onClick());
  const rows = byAttr(tree, 'data-oysterun-tunnel-daily-list')[0].findAll((n) => n.type === 'tr' && n.props.className === 'gap');
  assert.equal(rows.length, 12, 'Nov 5 .. Nov 16');
  assert.match(text(rows[0]), /^Nov 16Relay not reported yet\d+\.\d MB$/);
});

test('days before daily data exists are hatched "Not reported yet", never 0 (no gap notice for them)', async () => {
  const tree = await openTab(okAnswer({ list: days({ reportedFrom: '2026-11-10' }), availableFrom: '2026-11-10' }));
  assert.deepEqual(notices(tree), []);
  const early = byAttr(tree, 'data-tt-day', '2026-11-02')[0];
  assert.deepEqual(early.findAll((n) => n.props['data-tt-part']).map((n) => n.props['data-tt-part']), ['unreported', 'direct']);
  assert.match(text(byAttr(tree, 'data-oysterun-tunnel-days')[0]), /Not reported yet/);
});

test('daily list: newest first, grouped by month, site, Oysterun and Direct columns', async () => {
  const tree = await openTab(okAnswer());
  const toggle = tree.root.findAll((n) => n.type === 'button' && text(n) === 'Daily list')[0];
  await act(async () => toggle.props.onClick());
  const table = byAttr(tree, 'data-oysterun-tunnel-daily-list')[0];
  const head = table.findAll((n) => n.type === 'th').map(text);
  assert.deepEqual(head, ['Day (UTC)', 'Site', 'Oysterun', 'Direct']);
  const rows = table.findAll((n) => n.type === 'tr').map(text);
  assert.equal(rows[1], 'November · counts toward this month');
  assert.match(rows[2], /^Nov 16/);
  assert.ok(rows.includes('October · previous month'));
  assert.match(rows.at(-1), /^Oct 18/);
  assert.ok(tree.root.findAll((n) => n.type === 'button' && text(n) === 'Daily list' && n.props['aria-expanded'] === true).length === 1);
});

test('no traffic in 30 days: the empty text instead of the chart', async () => {
  const tree = await openTab(okAnswer({ counted: 0, siteCounted: 0, list: days({ zero: true }) }));
  const panel = text(byAttr(tree, 'data-oysterun-tunnel-days')[0]);
  assert.match(panel, /No tunnel traffic in the last 30 days/);
  assert.equal(byAttr(tree, 'data-oysterun-tunnel-chart').length, 0);
  assert.match(text(byAttr(tree, 'data-oysterun-tunnel-month', 'oysterun')[0]), /0 B of 10 GB/);
});

test('not_managed: the explanation only', async () => {
  const tree = await openTab({ status: 'not_managed' });
  const node = byAttr(tree, 'data-oysterun-tunnel-traffic', 'not_managed')[0];
  assert.equal(
    text(node),
    'This Host does not use Oysterun Managed ConnectivityTunnel traffic is only counted for Hosts reached through an Oysterun Managed address.'
  );
  assert.equal(byAttr(tree, 'data-oysterun-tunnel-month').length, 0);
});

test('daily_unsupported (Owner Q-B A): the tab stays, one plain line, no red error', async () => {
  const tree = await openTab({ status: 'daily_unsupported', month: okAnswer().month });
  const node = byAttr(tree, 'data-oysterun-tunnel-traffic', 'daily_unsupported')[0];
  assert.equal(text(node), 'Tunnel traffic is not available on this Oysterun service yet.');
  assert.deepEqual(notices(tree), []);
  assert.equal(byAttr(tree, 'data-oysterun-tunnel-month').length, 0);
});

test("cloud_unreachable (503): translated Cloud unreachable error", async () => {
  const tree = await openTab(Object.assign(new Error('cloud_unreachable'), { status: 503 }));
  assert.deepEqual(notices(tree), ["tt-notice over: Can't reach Oysterun Cloud right now. Try again in a moment."]);
});

test('phone width draws the narrow chart', async () => {
  const tree = await openTab(okAnswer(), 390);
  assert.equal(byAttr(tree, 'data-oysterun-tunnel-chart')[0].props.viewBox, '0 0 330 196');
});
