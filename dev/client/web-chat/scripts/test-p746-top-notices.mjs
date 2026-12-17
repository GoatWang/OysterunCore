// Owner walk case 9 (ROUND_20261206, Owner decision A 2026-12-08): the two monthly 80% notices are top-of-screen
// notices like "Host restarted" (the shared shell notice area), not a centre dialog. Owner 2026-12-08: no "Got it";
// each closes with its ×. Oysterun first, then site; other entry prompts wait until both are closed. The real entry-notice component and the
// real shell notice area are bundled together; only the Host request is faked.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const webChat = path.resolve(import.meta.dirname, '..');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window ??= globalThis;
window.addEventListener ??= () => undefined;
window.removeEventListener ??= () => undefined;
globalThis.document ??= { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined };

const host = { claims: [] };
globalThis.__p746TopHost = host;
const built = await esbuild.build({
  stdin: {
    contents: `export * from './src/oysterun/OysterunEntryNotices.tsx';
      export { OysterunShellNoticeRegion, showOysterunShellNotice } from './src/oysterun/OysterunShellNotice.tsx';`,
    resolveDir: webChat,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  external: ['react', 'react-dom', 'react-router-dom', 'react/jsx-runtime'],
  plugins: [{
    name: 'p746-top-stubs',
    setup(builder) {
      builder.onResolve({ filter: /^\.\/OysterunHostClient$/ }, () => ({ path: 'host', namespace: 'p746top' }));
      builder.onResolve({ filter: /\.css$/ }, (args) => ({ path: args.path, namespace: 'p746css' }));
      builder.onLoad({ filter: /.*/, namespace: 'p746css' }, () => ({ contents: '', loader: 'js' }));
      builder.onLoad({ filter: /.*/, namespace: 'p746top' }, () => ({
        contents: `export const requestOysterunSessionSurface = async (path) => {
          if (path !== '/connectivity/relay-quota-notice/claim') throw new Error('unexpected ' + path);
          return { notices: globalThis.__p746TopHost.claims.shift() || [] };
        };`,
        loader: 'js',
      }));
    },
  }],
});
const file = path.join(webChat, `.p746-top-bundle-${process.pid}.mjs`);
writeFileSync(file, built.outputFiles[0].text);
let ui;
try {
  ui = await import(pathToFileURL(file).href);
} finally {
  rmSync(file, { force: true });
}
const React = (await import('react')).default;
const { default: TestRenderer, act } = await import('react-test-renderer');

const flush = async () => {
  for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const text = (node) => {
  const out = [];
  const walk = (value) => {
    if (value == null || typeof value === 'boolean') return;
    if (typeof value === 'string' || typeof value === 'number') { out.push(String(value)); return; }
    if (Array.isArray(value)) { value.forEach(walk); return; }
    walk(value.children);
  };
  walk(node);
  return out.join('');
};
const MB = 1024 ** 2;
const itext = (instance) => instance.children.map((child) => (typeof child === 'string' ? child : itext(child))).join('');

test('top notices after "Host restarted": Oysterun first, then site; each closes with ×, no Got it; prompts wait for both', async () => {
  // A "Host restarted" result notice is already on screen (shown the same way as showOysterunLifecycleResultNotice).
  ui.showOysterunShellNotice(React.createElement('span', null, React.createElement('strong', null, 'Host restarted')), {
    persistent: true, dedupeKey: 'lifecycle-result:test', suppressAfterDismiss: true, keepUntilDismissed: true,
  });
  // The Host lists site first; the page still shows Oysterun first.
  host.claims.push([
    { bucket: 'site', counted_bytes: 41 * MB, limit_bytes: 50 * MB, resets_at: '2027-01-01T00:00:00Z' },
    { bucket: 'oysterun', counted_bytes: 49 * MB, limit_bytes: 60 * MB, resets_at: '2027-01-01T00:00:00Z' },
  ]);
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement('main', null,
      React.createElement('div', { id: 'top' }, React.createElement(ui.OysterunShellNoticeRegion, { className: 'shell-notice', errorClassName: 'shell-error' })),
      React.createElement(ui.OysterunEntryNoticeProvider, null,
        React.createElement(ui.OysterunEntryNotices, null, React.createElement('p', { id: 'next-prompt' }, 'next prompt')))));
  });
  await flush();
  const notices = () => tree.root.findAll((node) => typeof node.props.className === 'string' && node.props.className.split(' ').includes('oysterun-notice'));
  const top = tree.root.find((node) => node.props.id === 'top');
  assert.deepEqual(notices().map((node) => itext(node).split(/(?<=%)|Host restarted/)[0] || 'Host restarted'),
    ['Host restarted', 'Oysterun traffic reached 80%', 'Site traffic reached 80%']);
  assert.ok(notices().every((node) => top.findAll((inner) => inner === node).length === 1), 'all three are in the top notice area');
  assert.equal(tree.root.findAll((node) => node.props.role === 'dialog').length, 0, 'no centre dialog');
  const oysterun = notices()[1];
  assert.match(itext(oysterun), /This Host has used 49\.0 MB of its 60\.0 MB monthly Oysterun traffic allowance\.Resets Jan 1 \(UTC\)\./);
  assert.match(itext(notices()[2]), /Sites on this Host have used 41\.0 MB of their 50\.0 MB monthly traffic allowance\.Resets Jan 1 \(UTC\)\./);
  const close = (node) => node.find((inner) => inner.type === 'button' && inner.props['aria-label'] && itext(inner) === '');
  assert.equal(notices().slice(1).flatMap((node) => node.findAll((inner) => inner.type === 'button' && itext(inner) === 'Got it')).length, 0, 'no Got it button');
  assert.equal(tree.root.findAll((node) => node.props.id === 'next-prompt').length, 0, 'other prompts wait');

  await act(async () => { close(oysterun).props.onClick(); });
  await flush();
  assert.deepEqual(notices().map((node) => /Site traffic/.test(itext(node)) ? 'site' : /Host restarted/.test(itext(node)) ? 'restart' : 'other'), ['restart', 'site']);
  assert.equal(tree.root.findAll((node) => node.props.id === 'next-prompt').length, 0, 'still waits for the site notice');

  // × closes the site notice the same way.
  const site = notices()[1];
  await act(async () => { close(site).props.onClick(); });
  await flush();
  assert.deepEqual(notices().map((node) => /Host restarted/.test(itext(node))), [true], '"Host restarted" stays until its own ×');
  assert.equal(tree.root.findAll((node) => node.props.id === 'next-prompt').length, 1, 'other prompts appear after both are closed');

  // Remounting the entry (another Chat) does not show the closed notices again (claim is once a month).
  tree.unmount();
  host.claims.push([]);
  await act(async () => {
    tree = TestRenderer.create(React.createElement(ui.OysterunShellNoticeRegion, { className: 'shell-notice', errorClassName: 'shell-error' }));
  });
  await flush();
  assert.equal(notices().filter((node) => /traffic reached 80%/.test(itext(node))).length, 0);
  tree.unmount();
});
