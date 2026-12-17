// P587 (Verifier 2 blocker): a Mail sent by a Session keeps that Session's provider logo after the Session stops, as
// the Chat sidebar's Stopped group shows it; the Oysterun icon stays only for mail with no Session or Scheduler, or
// whose Session no longer exists. The real Mail page is mounted without a stand-in runtime, so its own provider
// sources run; only the Host client, the stopped-Session read and app-shell pieces are faked.
import './component-test-env.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const webChat = path.resolve(import.meta.dirname, '..');

// Host state the fakes read: running Session rows, stopped Session rows (/sessions/history) and the Mail list.
const host = {
  running: [],
  stopped: [],
  mail: [],
  listeners: new Set(),
  stoppedReads: 0,
};
globalThis.__p587Host = host;
const view = () => ({ core_status: 'ready', session_rows: host.running.map((row) => ({ kind: 'running', ...row })) });
host.publish = () => host.listeners.forEach((listener) => listener(view()));

const stubs = {
  OysterunHostClient: `
    const host = globalThis.__p587Host;
    export const getOysterunSessionDataSnapshot = () => ({ core_status: 'ready', session_rows: host.running.map((row) => ({ kind: 'running', ...row })) });
    export const subscribeOysterunSessionData = (listener) => { host.listeners.add(listener); return () => host.listeners.delete(listener); };
    export const refreshOysterunSessionMetadata = async () => getOysterunSessionDataSnapshot();
    export const getOysterunHostBrowserPath = () => '';
    // P793: Mail drops errors while signed out; this page stays signed in.
    export const isOysterunHostSignedOut = () => false;
    export const getOysterunHostSessionBrowserPathOrTargetFallback = (target) => target;
    export const requestOysterunSessionSurface = async (path) => {
      if (path === '/mail/unread-count') return { unread_count: 0 };
      if (path.startsWith('/mail/items?')) return { items: host.mail.map((row) => ({ ...row })) };
      if (path === '/scheduler/schedules') return { schedules: [] };
      if (path === '/agents/catalog') return { agents: [], websites: [] };
      throw new Error('unexpected Host request ' + path);
    };`,
  OysterunStoppedSessions: `
    const host = globalThis.__p587Host;
    export const cachedOysterunStoppedSessions = () => [];
    export const readOysterunStoppedSessions = async () => { host.stoppedReads += 1; return host.stopped.map((row) => ({ kind: 'history', running: false, ...row })); };`,
  OysterunSessionSwitcher: 'export const OysterunPageSidebarToggle = () => null;',
  OysterunNotificationRuntime: 'export const isOysterunCapacitorIOSRuntime = () => false;',
  OysterunShellNotice: 'export const showOysterunShellNotice = () => undefined;',
  MailNotificationAdapter: 'export const subscribeMailChanges = () => () => undefined;',
  'managed-host-browser.mjs': 'export const subscribeManagedHostConnectionStatus = () => () => undefined;',
  // P793: Mail asks the sign-in boundary how to treat a refused request; no request is refused here.
  OysterunHostAuthBoundary: "export const classifyOysterunHostRequestAuthRejection = async () => 'other';",
};
const built = await esbuild.build({
  stdin: {
    contents: `export { MailSurface } from '${path.join(webChat, 'src/oysterun/surfaces/mail/MailSurface.tsx')}';`,
    resolveDir: webChat,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  external: ['react', 'react-dom', 'react-router-dom', 'react/jsx-runtime', '@vanilla-extract/*', 'jsdom'],
  plugins: [
    {
      name: 'p587-stubs',
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, (args) => {
          const name = Object.keys(stubs).find((key) => args.path.endsWith(`/${key}`) || args.path === `./${key}`);
          return name ? { path: name, namespace: 'p587' } : undefined;
        });
        builder.onLoad({ filter: /.*/, namespace: 'p587' }, (args) => ({ contents: stubs[args.path], loader: 'js' }));
        builder.onResolve({ filter: /\.(png|svg)$/ }, (args) => ({ path: path.basename(args.path), namespace: 'p587asset' }));
        builder.onLoad({ filter: /.*/, namespace: 'p587asset' }, (args) => ({
          contents: `export default ${JSON.stringify(`/assets/${args.path}`)};`,
          loader: 'js',
        }));
        builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'p587css' }));
        builder.onLoad({ filter: /.*/, namespace: 'p587css' }, () => ({ contents: '', loader: 'js' }));
      },
    },
  ],
});
const bundleFile = path.join(webChat, `.p587-test-bundle-${process.pid}.mjs`);
writeFileSync(bundleFile, built.outputFiles[0].text);
let page;
try {
  page = await import(pathToFileURL(bundleFile).href);
} finally {
  rmSync(bundleFile, { force: true });
}
const React = (await import('react')).default;
const { createRoot } = await import('react-dom/client');
const { act } = await import('react-dom/test-utils');
const { createMemoryRouter, RouterProvider } = await import('react-router-dom');

const mail = (id, sessionId) => ({
  id, title: `Mail ${id}`, summary: 'Summary', body_format: 'markdown', body_markdown: 'Body', source_name: 'P587',
  severity: 'info', created_at: '2026-11-17T01:00:00Z', read_at: '', archived_at: '', tags: [], links: [],
  session_id: sessionId,
});
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
async function mount() {
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  const router = createMemoryRouter([{ path: '/app/mail/:mailId?', element: React.createElement(page.MailSurface) }], {
    initialEntries: ['/app/mail'],
  });
  await act(async () => root.render(React.createElement(RouterProvider, { router })));
  await settle();
  await settle();
  return {
    avatars: () =>
      Object.fromEntries(
        [...element.querySelectorAll('.mail-row')].map((row) => {
          const avatar = row.querySelector('.mail-row-avatar');
          return [row.getAttribute('data-mail-id'), `${avatar.getAttribute('data-oysterun-mail-avatar')}:${avatar.getAttribute('title')}`];
        })
      ),
    close: async () => {
      await act(async () => root.unmount());
      element.remove();
    },
  };
}

test('a Session that stops while Mail is open: its mail keeps the provider logo', async () => {
  host.running = [{ session_id: 's-codex', runtime: 'codex' }, { session_id: 's-grok', runtime: 'xai' }];
  host.stopped = [];
  host.mail = [mail('m1', 's-codex'), mail('m2', 's-grok'), mail('m3', 's-gone'), mail('m4', '')];
  const page = await mount();
  assert.deepEqual(page.avatars(), {
    m1: 'provider:Codex', m2: 'provider:Grok', m3: 'oysterun:Oysterun', m4: 'oysterun:Oysterun',
  });
  // Codex stops: it leaves the running rows and joins the stopped Sessions (the sidebar's Stopped group).
  host.running = [{ session_id: 's-grok', runtime: 'xai' }];
  host.stopped = [{ session_id: 's-codex', runtime: 'codex' }];
  await act(async () => host.publish());
  await settle();
  assert.deepEqual(page.avatars(), {
    m1: 'provider:Codex', m2: 'provider:Grok', m3: 'oysterun:Oysterun', m4: 'oysterun:Oysterun',
  });
  await page.close();
});

test('opening Mail when the sending Session is already stopped shows its provider logo', async () => {
  host.running = [];
  host.stopped = [{ session_id: 's-codex', runtime: 'codex' }];
  host.mail = [mail('m1', 's-codex'), mail('m3', 's-gone')];
  const page = await mount();
  assert.deepEqual(page.avatars(), { m1: 'provider:Codex', m3: 'oysterun:Oysterun' });
  await page.close();
});
