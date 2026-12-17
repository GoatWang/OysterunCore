// P550 (release HP B22): the Loop editor saved an end time before the start time, and an earlier error notice
// ("Command / prompt is required") stayed on screen after a later save succeeded. The real LoopSurface, loopModel
// and shell notice area (OysterunShellNotice, what the page shows) are bundled and mounted; only the Host requests,
// the Session status strip, the settings resync and the CSS are replaced (LoopSurface.test-support.tsx).
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test, { afterEach } from 'node:test';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://host.test/app/sessions/s1/loop' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document });
// P573: the Host's time zone, as the Host injects it into the page.
const hostZoneField = dom.window.document.createElement('script');
hostZoneField.id = 'host-system-timezone-json';
hostZoneField.textContent = JSON.stringify('Asia/Taipei');
dom.window.document.head.append(hostZoneField);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const src = new URL('../src/oysterun/', import.meta.url).pathname;
const support = `${src}surfaces/loop/LoopSurface.test-support.tsx`;
const built = await esbuild.build({
  stdin: {
    contents: `export { LoopSurface } from '${src}surfaces/loop/LoopSurface.tsx';
export { OysterunShellNoticeRegion } from '${src}OysterunShellNotice.tsx';`,
    resolveDir: new URL('..', import.meta.url).pathname,
    loader: 'js',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  jsx: 'automatic',
  write: false,
  packages: 'external',
  plugins: [
    {
      name: 'p550-boundary',
      setup(build) {
        build.onResolve({ filter: /(?:OysterunHostClient|SessionSurfaceStatus|useOysterunSettingsResync)$/ }, () => ({ path: support }));
        build.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'p550-empty' }));
        build.onLoad({ filter: /.*/, namespace: 'p550-empty' }, () => ({ contents: '', loader: 'js' }));
      },
    },
  ],
});
const bundlePath = new URL('./.p550-loop-validation.bundle.mjs', import.meta.url);
writeFileSync(bundlePath, built.outputFiles[0].text);
let page;
try {
  page = await import(bundlePath.href);
} finally {
  rmSync(bundlePath, { force: true });
}
const React = (await import('react')).default;
const TestRenderer = (await import('react-test-renderer')).default;
const { act } = await import('react-test-renderer');
const { MemoryRouter } = await import('react-router-dom');

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
let tree;
afterEach(async () => {
  if (tree) await act(async () => tree.unmount());
  tree = undefined;
});

async function mountLoopPage() {
  const created = [];
  globalThis.__p273LoopTestRuntime = {
    chatPath: '/app/sessions/s1/chat',
    list: async () => [],
    create: async (payload) => { created.push(payload); return {}; },
    update: async () => ({}),
    toggle: async () => ({}),
    delete: async () => undefined,
  };
  await act(async () => {
    tree = TestRenderer.create(
      React.createElement(MemoryRouter, null,
        React.createElement(page.OysterunShellNoticeRegion, { className: 'notice', errorClassName: 'notice-error' }),
        React.createElement(page.LoopSurface))
    );
  });
  await settle();
  await act(async () => tree.root.findByProps({ 'aria-label': 'New loop' }).props.onClick());
  const field = (name) => tree.root.find((node) => node.type !== 'label' && typeof node.props.id === 'string' && node.props.id.endsWith(`-${name}`) && node.props.onChange);
  return {
    created,
    // What the notice area shows: the error notices on screen.
    shownErrors: () =>
      tree.root
        .findAll((node) => typeof node.type !== 'string' && node.props['data-oysterun-shell-notice-dedupe-key'] !== undefined && node.props.error)
        .map((node) => String(node.props.message)),
    set: async (name, value) => act(async () => field(name).props.onChange({ target: { value } })),
    save: async () => {
      await act(async () => tree.root.findByProps({ 'data-oysterun-session-loop-editor': 'new' }).props.onSubmit({ preventDefault() {} }));
      await settle();
    },
  };
}

test('an end time before or equal to the start time is refused with the reason, and nothing is sent to the Host', async () => {
  const loop = await mountLoopPage();
  await loop.set('command', 'summarize');
  await loop.set('start', '2026-11-20T10:00');
  await loop.set('end', '2026-11-20T09:00');
  await loop.save();
  assert.deepEqual(loop.shownErrors(), ['End time must be after the start time']);
  await loop.set('end', '2026-11-20T10:00');
  await loop.save();
  assert.deepEqual(loop.shownErrors(), ['End time must be after the start time']);
  assert.equal(loop.created.length, 0, 'the Host received nothing');
});

test('a new error replaces the one on screen, and a save that succeeds clears it', async () => {
  const loop = await mountLoopPage();
  await loop.save();
  assert.deepEqual(loop.shownErrors(), ['Command / prompt is required']);
  await loop.set('command', 'summarize');
  await loop.set('start', '2026-11-20T10:00');
  await loop.set('end', '2026-11-20T09:00');
  await loop.save();
  assert.deepEqual(loop.shownErrors(), ['End time must be after the start time'], 'only the current reason is shown');
  await loop.set('end', '2026-11-20T11:00');
  await loop.save();
  assert.equal(loop.created.length, 1, 'saved');
  assert.deepEqual(loop.shownErrors(), [], 'no earlier error stays after the successful save');
});

test('the release-HP case: "Command / prompt is required", then a save that succeeds; the old error does not stay', async () => {
  const loop = await mountLoopPage();
  await loop.save();
  assert.deepEqual(loop.shownErrors(), ['Command / prompt is required']);
  await loop.set('command', 'summarize');
  await loop.save();
  assert.equal(loop.created.length, 1, 'saved');
  assert.deepEqual(loop.shownErrors(), []);
});
