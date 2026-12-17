import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// P668 correction 1: on the first open of Usage -> Plan limit, a slow provider
// does not hold back the other cards. The cards are drawn once /providers
// answers; each fills when its own plan read arrives. The real UsageSurface is
// rendered with a delayed Codex read.

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost:9729/app/usage',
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
globals.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
(dom.window as unknown as { ResizeObserver: unknown }).ResizeObserver = globals.ResizeObserver;

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const available = (provider: string) => ({
  provider,
  status: 'available',
  windows: [{ label: '5 hours', used_percent: 12, resets_at: null }],
});
let releaseCodex: () => void = () => {};
const codexAnswered = new Promise<void>((resolve) => {
  releaseCodex = resolve;
});
const requests: string[] = [];
const stubFetch = async (input: unknown) => {
  const url = new URL(String(input instanceof Request ? input.url : input), dom.window.location.href);
  requests.push(`${url.pathname}${url.search}`);
  if (url.pathname === '/providers') {
    return json({
      providers: [
        { id: 'claude', installation: { state: 'installed' } },
        { id: 'codex', installation: { state: 'installed' } },
        { id: 'xai', installation: { state: 'installed' } },
      ],
    });
  }
  if (url.pathname === '/usage/plan-limits') {
    const provider = url.searchParams.get('provider') || '';
    if (provider === 'codex') await codexAnswered;
    return json({ providers: [available(provider)] });
  }
  return json({});
};
globals.fetch = stubFetch;
(dom.window as unknown as { fetch: unknown }).fetch = stubFetch;

const React = (await import('react')).default;
const { act } = await import('react-dom/test-utils');
const { createRoot } = await import('react-dom/client');
const { MemoryRouter } = await import('react-router-dom');
const { UsageSurface } = await import('../src/oysterun/surfaces/usage/UsageSurface');

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const card = (name: string) =>
  [...document.querySelectorAll('section.usage-panel')].find((section) => section.querySelector('h3')?.textContent?.includes(name));

const host = document.getElementById('root')!;
const root = createRoot(host);
await act(async () => {
  root.render(
    <MemoryRouter initialEntries={['/app/usage']}>
      <UsageSurface />
    </MemoryRouter>
  );
});
await act(async () => {
  await wait(300);
});
assert.deepEqual(
  requests.filter((r) => r.split('?')[0] === '/providers'),
  ['/providers?view=installation'],
  'first open reads the compact provider list once'
);
assert.ok(requests.some((r) => r.includes('provider=codex')), 'Codex was asked (and is still answering)');
assert.ok(card('Claude'), 'the Claude card is drawn before Codex answers');
assert.ok(card('Grok'), 'the Grok card is drawn before Codex answers');
assert.match(card('Claude')!.textContent || '', /12% used/, 'Claude shows its own answer at once');
assert.match(card('Grok')!.textContent || '', /12% used/);
assert.ok(card('Codex'), 'the Codex card is there too');
assert.match(card('Codex')!.textContent || '', /Loading/, 'Codex still loading');
console.log('ok - first open: Claude and Grok cards show their answers while Codex is still answering');

await act(async () => {
  releaseCodex();
  await wait(300);
});
assert.match(card('Codex')!.textContent || '', /12% used/);
console.log('ok - Codex fills its own card when its answer arrives');
await act(async () => root.unmount());
console.log('p668 first-open cards: 2 passed');
process.exit(0);
