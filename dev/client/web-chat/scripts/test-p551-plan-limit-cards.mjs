// P551 (Release HP B23): Token Usage -> Plan limit sometimes had no Grok card for 25+ s. A provider whose
// installation check has not finished (the Host answers `detection_timed_out`; its command was found) was dropped
// like an uninstalled one until the next 60-second refresh; it now keeps its card. The real UsageSurface is transpiled and mounted; only
// the Host requests, router, shell notice and frame are faked.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { afterEach } from 'node:test';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const file = new URL('../src/oysterun/surfaces/usage/UsageSurface.tsx', import.meta.url);
const source = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file.pathname,
  compilerOptions: { esModuleInterop: true, jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

const installed = (id) => ({ id, installation: { state: 'installed', reason: null } });
const planRows = {
  providers: ['claude', 'codex', 'xai', 'agy', 'opencode'].map((provider) => ({ provider, status: 'no_data', reason: 'provider_query_failed' })),
};

// providerAnswers: the successive /providers answers for Grok (xai); the last one repeats.
function mount(providerAnswers) {
  const calls = { providers: 0 };
  const request = async (path) => {
    if (path === '/usage/plan-limits') return planRows;
    if (path === '/providers?view=installation') {
      const grok = providerAnswers[Math.min(calls.providers, providerAnswers.length - 1)];
      calls.providers += 1;
      return { providers: [installed('claude'), installed('codex'), { id: 'xai', installation: grok }] };
    }
    throw new Error(`unexpected request ${path}`);
  };
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module,
    exports: module.exports,
    console,
    Date,
    Math,
    window: { setInterval, clearInterval, addEventListener: () => undefined, removeEventListener: () => undefined },
    require(id) {
      if (id === 'react') return React;
      if (id === 'react-router-dom') return { useLocation: () => ({ pathname: '/app/usage', search: '', state: null }) };
      if (id === '../../OysterunHostClient') return { recordOysterunHostTelemetryFeature: () => {}, requestOysterunSessionSurface: (path) => request(path) };
      if (id === '../../OysterunShellNotice') return { showOysterunShellNotice: () => undefined, resolveOysterunShellNotice: () => undefined };
      if (id === '../shared/SharedHostFrame') return { SharedHostFrame: (props) => React.createElement('div', null, props.children) };
      // P594: the Tunnel Traffic tab has its own test (test-p594-tunnel-traffic-tab.mjs).
      if (id === './TunnelTraffic') return { TunnelTraffic: () => null };
      // P602: the Machine tab has its own test (MachineStats.component.test.tsx).
      if (id === './MachineStats') return { MachineStats: () => null };
      // P781: the traffic-limit helpers; a refused request is not part of this test.
      if (id === '../../oysterunTrafficLimit') return { isOysterunTrafficLimitError: () => false };
      if (id === './OysterunTrafficLimitCard') return { OysterunTrafficLimitCard: () => null };
      if (id === '../../OysterunControls') return { OysterunChevron: () => null, OysterunRefreshIcon: () => null };
      if (id === '../../oysterunUserError') return { oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')), oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}` };
      if (id.endsWith('.css')) return {};
      throw new Error(`Unexpected dependency ${id}`);
    },
  });
  let tree;
  return {
    calls,
    async render() {
      await act(async () => {
        tree = TestRenderer.create(React.createElement(module.exports.UsageSurface));
        await new Promise((resolve) => setImmediate(resolve));
      });
      mounted.add(tree);
      return tree;
    },
  };
}
const mounted = new Set();
afterEach(() => {
  for (const tree of mounted) act(() => tree.unmount());
  mounted.clear();
});
const cardNames = (tree) =>
  tree.root.findAll((node) => node.type === 'h3').map((node) => node.children.filter((c) => typeof c === 'string').join('').trim());
const waitMs = (ms) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

test('a provider still being checked (detection_timed_out) keeps its card; the next check is the normal refresh', async () => {
  const page = mount([
    { state: 'not_installed', reason: 'detection_timed_out' },
    { state: 'installed', reason: null },
  ]);
  const tree = await page.render();
  assert.deepEqual(cardNames(tree), ['Claude', 'Codex', 'Grok'], 'Grok card from the first load');
  await waitMs(7000);
  assert.equal(page.calls.providers, 1, 'no extra check before the 60-second refresh');
  assert.deepEqual(cardNames(tree), ['Claude', 'Codex', 'Grok'], 'the card stays');
});

test('a provider that is really not installed has no card and no quick recheck (unchanged, P425)', async () => {
  const page = mount([{ state: 'not_installed', reason: 'not_found' }]);
  const tree = await page.render();
  assert.deepEqual(cardNames(tree), ['Claude', 'Codex']);
  await waitMs(7000);
  assert.equal(page.calls.providers, 1, 'next check only at the 60-second refresh');
});
