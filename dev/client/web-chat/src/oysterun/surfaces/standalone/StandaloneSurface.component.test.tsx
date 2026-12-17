import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router-dom';

import type { OysterunAgentCatalogResponse } from '../../OysterunHostClient';
import { OysterunShellNoticeRegion } from '../../OysterunShellNotice';
import { BrowserSurface, type BrowserSurfaceRuntime } from './BrowserSurface';
import { WebsiteSurface, type WebsiteSurfaceRuntime } from './WebsiteSurface';

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

const text = (value: unknown): string => {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(text).join('');
  if (value && typeof value === 'object' && 'children' in value) {
    return text((value as { children: unknown }).children);
  }
  return '';
};

const button = (tree: TestRenderer.ReactTestRenderer, label: string) =>
  tree.root.find((node) => node.type === 'button' && node.props['aria-label'] === label);

const catalog = (): OysterunAgentCatalogResponse => ({
  roots: { home: '/home', default: '/root' },
  websites: [
    {
      agent_id: 'ready',
      display_name: 'Ready Website',
      active: true,
      website: {
        enabled: true,
        configured: true,
        available: true,
        availability: 'available',
        reason: null,
        reason_message: null,
        entry_path: '/sites/ready/',
        canonical_entry_path: '/sites/ready/',
        route_prefix: '/sites/',
        root: '/root/ready',
        access: 'owner_only',
        password_configured: false,
      },
    },
    {
      agent_id: 'down',
      display_name: 'Unavailable Website',
      website: {
        enabled: true,
        configured: true,
        available: false,
        availability: 'unavailable',
        reason: 'missing_root',
        reason_message: 'Website root is missing.',
        entry_path: '/sites/down/',
        canonical_entry_path: '/sites/down/',
        route_prefix: '/sites/',
        root: '/root/down',
        access: 'public',
        password_configured: false,
      },
    },
    {
      agent_id: 'invalid',
      display_name: 'Filtered Website',
      website: {
        enabled: false,
        configured: false,
        available: false,
        availability: 'unconfigured',
        reason: 'unconfigured',
        reason_message: null,
        entry_path: '',
        canonical_entry_path: '',
        route_prefix: '/sites/',
        root: null,
        access: null,
        password_configured: false,
      },
    },
  ],
  project_registration_issues: [
    { code: 'project_id_collision', project_id: 'same', folders: ['/one', '/two'] },
  ],
});

const mountWebsite = async (runtime: WebsiteSurfaceRuntime) => {
  const router = createMemoryRouter(
    [
      {
        path: '/app/web',
        element: (
          <>
            <WebsiteSurface runtime={runtime} />
            <OysterunShellNoticeRegion className="notice" errorClassName="error" />
          </>
        ),
      },
      { path: '/app/browser', element: <div data-testid="browser" /> },
      { path: '/app/settings', element: <div data-testid="settings" /> },
    ],
    { initialEntries: ['/app/web'] }
  );
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<RouterProvider router={router} />);
    await settle();
  });
  return { tree, router };
};

test('mounted Website preserves original filtering, row states, issues, actions and feedback', async () => {
  const copied: string[] = [];
  const opened: Array<[string, string, string | undefined]> = [];
  const handoffs: string[] = [];
  const runtime: WebsiteSurfaceRuntime = {
    requestCatalog: async () => catalog(),
    copyText: async (value) => {
      copied.push(value);
    },
    createHandoff: async (target) => {
      handoffs.push(target);
      return { launchUrl: `/browser-handoff/${target.split('/')[2]}` };
    },
    isInternalBrowser: () => false,
    openPopup: (url, target, features) => {
      opened.push([url, target, features]);
      return {
        opener: {},
        close: () => undefined,
        location: { replace: () => undefined },
      } as unknown as Window;
    },
    origin: () => 'https://host.example',
  };
  const { tree } = await mountWebsite(runtime);
  assert.equal(tree.root.findAllByProps({ 'data-oysterun-host-web-row': 'true' }).length, 2);
  assert.equal(text(tree.toJSON()).includes('Filtered Website'), false);
  assert.equal(text(tree.toJSON()).includes('1 AVAILABLE · 2 TOTAL'), true);
  assert.equal(text(tree.toJSON()).includes('Project registration conflict'), true);
  assert.equal(button(tree, 'Open Unavailable Website').props.disabled, true);

  await act(async () => {
    await button(tree, 'Open Ready Website').props.onClick({ preventDefault: () => undefined });
    await settle();
  });
  assert.deepEqual(opened, [
    [
      'https://host.example/sites/ready/',
      '_blank',
      'noopener,noreferrer',
    ],
  ]);
  assert.equal(opened.some(([url]) => url === 'about:blank'), false);
  assert.deepEqual(handoffs, [], 'the new Browser page remains the only handoff owner');

  await act(async () => {
    await button(tree, 'Copy link for Ready Website').props.onClick();
    await settle();
  });
  assert.deepEqual(copied, ['https://host.example/sites/ready/']);
  assert.equal(text(tree.toJSON()).includes('Copied link for Ready Website'), true);
  assert.equal(
    tree.root.findAllByProps({
      'data-oysterun-shell-notice-dedupe-key': 'notice:Copied link for Ready Website',
    }).length,
    2
  );

  await act(async () => {
    await Promise.all([
      button(tree, 'Copy link for Ready Website').props.onClick(),
      button(tree, 'Copy link for Ready Website').props.onClick(),
    ]);
    await settle();
  });
  assert.equal(
    tree.root.findAllByProps({
      'data-oysterun-shell-notice-dedupe-key': 'notice:Copied link for Ready Website',
    }).length,
    2
  );
  tree.unmount();
});

test('mounted Website renders exact settled empty/error and copy failure branches', async () => {
  const emptyRuntime: WebsiteSurfaceRuntime = {
    requestCatalog: async () => ({ roots: { home: '/home', default: '/root' }, websites: [] }),
    copyText: async () => undefined,
    createHandoff: async () => ({ launchUrl: '/browser-handoff/x' }),
    isInternalBrowser: () => false,
    openPopup: () => null,
    origin: () => 'https://host.example',
  };
  const empty = await mountWebsite(emptyRuntime);
  assert.equal(text(empty.tree.toJSON()).includes('No configured websites'), true);
  assert.equal(text(empty.tree.toJSON()).includes('No /sites entries are available.'), true);
  empty.tree.unmount();

  const failed = await mountWebsite({
    ...emptyRuntime,
    requestCatalog: async () => {
      throw new Error('catalog denied');
    },
  });
  assert.equal(text(failed.tree.toJSON()).includes('catalog denied'), true);
  failed.tree.unmount();

  const copyFailed = await mountWebsite({
    ...emptyRuntime,
    requestCatalog: async () => catalog(),
    copyText: async () => {
      throw new Error('clipboard denied');
    },
  });
  await act(async () => {
    await button(copyFailed.tree, 'Copy link for Ready Website').props.onClick();
    await settle();
  });
  assert.equal(text(copyFailed.tree.toJSON()).includes('clipboard denied'), true);
  copyFailed.tree.unmount();
});

test('mounted Website internal Open retains source and return route inputs', async () => {
  const runtime: WebsiteSurfaceRuntime = {
    requestCatalog: async () => catalog(),
    copyText: async () => undefined,
    createHandoff: async () => ({ launchUrl: '/browser-handoff/x' }),
    isInternalBrowser: () => true,
    openPopup: () => null,
    origin: () => 'https://host.example',
  };
  const mounted = await mountWebsite(runtime);
  await act(async () => {
    await button(mounted.tree, 'Open Ready Website').props.onClick({
      preventDefault: () => undefined,
    });
    await settle();
  });
  assert.equal(mounted.router.state.location.pathname, '/app/browser');
  assert.equal(
    mounted.router.state.location.search,
    '?target=%2Fsites%2Fready%2F&source=web&return_path=%2Fapp%2Fweb'
  );
  mounted.tree.unmount();
});

test('P802: status pills (yellow Limited/Paused, pink Unavailable/Unconfigured), healthy row has no pill, and Bind to share sits between title and meta row', async () => {
  const runtime: WebsiteSurfaceRuntime = {
    requestCatalog: async () => ({
      roots: { home: '/home', default: '/root' },
      websites: [
        {
          agent_id: 'owner-site',
          display_name: 'Owner Site',
          active: true,
          website: {
            available: true,
            availability: 'available',
            entry_path: '/sites/owner-site/',
            canonical_entry_path: '/sites/owner-site/',
            route_prefix: '/sites/',
            root: '.oysterun/site',
            access: 'owner_only',
            password_configured: false,
          },
        },
        {
          agent_id: 'public-site',
          display_name: 'Public Site',
          active: true,
          website: {
            available: true,
            availability: 'available',
            entry_path: '/sites/public-site/',
            canonical_entry_path: '/sites/public-site/',
            route_prefix: '/sites/',
            root: '.oysterun/site',
            access: 'public',
            password_configured: false,
          },
        },
        {
          agent_id: 'unavailable-site',
          display_name: 'Unavailable Site',
          active: false,
          website: {
            available: false,
            availability: 'unavailable',
            entry_path: '/sites/unavailable-site/',
            canonical_entry_path: '/sites/unavailable-site/',
            route_prefix: '/sites/',
            root: '.oysterun/site',
            access: 'owner_only',
            password_configured: false,
            reason: 'Configured website root does not exist.',
          },
        },
        {
          agent_id: 'broken-site',
          display_name: 'Broken Site',
          active: false,
          website: {
            available: false,
            availability: 'unconfigured',
            entry_path: '/sites/broken-site/',
            canonical_entry_path: '/sites/broken-site/',
            route_prefix: '/sites/',
            root: '.oysterun/site',
            access: 'password',
            password_configured: false,
            reason: 'Missing index.html',
          },
        },
      ],
    }),
    copyText: async () => undefined,
    createHandoff: async () => ({ launchUrl: '/browser-handoff/x' }),
    isInternalBrowser: () => false,
    openPopup: () => null,
    origin: () => 'https://host.example',
    requestPreferences: async () => ({ account: { bound: false } }),
  };

  const mounted = await mountWebsite(runtime);
  const fullText = text(mounted.tree.toJSON());

  // 1. Standard external-link SVG geometry on Open button
  const openBtn = button(mounted.tree, 'Open Owner Site');
  const openPaths = openBtn.findAllByType('path').map((node) => node.props.d);
  assert.deepEqual(openPaths, [
    'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',
    'M15 3h6v6',
    'M10 14L21 3',
  ]);

  // 2. Redundant .oysterun/site chip and healthy Ready/Available labels removed
  assert.equal(fullText.includes('.oysterun/site'), false, 'no row renders .oysterun/site chip');
  assert.equal(fullText.includes('Available'), false, 'healthy row omits Available');
  assert.equal(fullText.includes('Ready'), false, 'healthy row omits Ready');
  assert.equal(fullText.includes('Bind Required'), false, 'old Bind Required label removed');
  assert.equal(fullText.includes('Bind Account'), false, 'old large Bind Account button removed');
  assert.equal(fullText.includes('is paused until this Host is bound'), false, 'old paused sentence removed');

  // 3. Healthy owner_only row has NO status pill and NO Bind to share row
  const ownerRow = mounted.tree.root.findByProps({ 'data-agent-id': 'owner-site' });
  assert.equal(ownerRow.findAll((node) => 'data-oysterun-web-status-pill' in node.props).length, 0);
  assert.equal(ownerRow.findAllByProps({ 'data-oysterun-web-bind-row': 'true' }).length, 0);

  // 4. Unbound public row has yellow warning pill "Limited" on title row + "Bind to share" strictly between title and meta row
  const publicRow = mounted.tree.root.findByProps({ 'data-agent-id': 'public-site' });
  const publicPill = publicRow.findByProps({ 'data-oysterun-web-status-pill': 'warning' });
  assert.equal(text(publicPill.children as unknown), 'Limited');
  const publicCopy = publicRow.find((node) => node.type === 'span' && node.children.length === 3 && node.findAllByProps({ 'data-oysterun-web-bind-row': 'true' }).length === 1);
  const copyChildren = publicCopy.children as TestRenderer.ReactTestInstance[];
  assert.equal(text(copyChildren[0].children as unknown), 'Public SiteLimited');
  assert.equal(copyChildren[1].props['data-oysterun-web-bind-row'], 'true');
  assert.equal(text(copyChildren[1].children as unknown), 'Bind to share');
  assert.equal(text(copyChildren[2].children as unknown), 'public/sites/public-site/');

  // 5. Unbound public/password rows show clickable "Bind to share" link with preserved attributes
  const bindButtons = mounted.tree.root.findAllByProps({
    'data-web-action': 'bind-account',
    'data-oysterun-website-account-gate': 'website-surface',
  });
  assert.equal(bindButtons.length, 2, 'public and password rows show Bind to share; owner_only does not');
  assert.equal(text(bindButtons[0].children as unknown), 'Bind to share');
  assert.equal(bindButtons[0].findAllByType('svg').length, 1, 'Bind to share includes small external-link icon');

  // 6. Abnormal/Error rows show pink error pill ("Unavailable" / "Unconfigured") + reason text
  const unavailableRow = mounted.tree.root.findByProps({ 'data-agent-id': 'unavailable-site' });
  const unavailablePill = unavailableRow.findByProps({ 'data-oysterun-web-status-pill': 'error' });
  assert.equal(text(unavailablePill.children as unknown), 'Unavailable');
  assert.equal(text(unavailableRow.children as unknown).includes('Configured website root does not exist.'), true);

  const brokenRow = mounted.tree.root.findByProps({ 'data-agent-id': 'broken-site' });
  const brokenPill = brokenRow.findByProps({ 'data-oysterun-web-status-pill': 'error' });
  assert.equal(text(brokenPill.children as unknown), 'Unconfigured');
  assert.equal(fullText.includes('Missing index.html'), true);

  // 7. Clicking Bind to share navigates to Host Preferences Account section
  await act(async () => {
    bindButtons[0].props.onClick();
    await settle();
  });
  assert.equal(mounted.router.state.location.pathname, '/app/settings');
  assert.equal(mounted.router.state.location.hash, '#host-preferences-account-section');
  mounted.tree.unmount();

  // 8. Paused site row shows yellow warning pill "Paused"
  const pausedMounted = await mountWebsite({
    ...runtime,
    requestPreferences: async () => ({
      managed_tunnel_quota: { site: { state: 'site_suspended' } },
      account: { bound: false },
    }),
  });
  const pausedRow = pausedMounted.tree.root.findByProps({ 'data-agent-id': 'owner-site' });
  const pausedPill = pausedRow.findByProps({ 'data-oysterun-web-status-pill': 'warning' });
  assert.equal(text(pausedPill.children as unknown), 'Paused');
  pausedMounted.tree.unmount();
});

test('P832 M6 WebsiteSurface merges /dev/preferences to one call per mount, isolates failure, drops stale responses, and counts web on open handoff only', async () => {
  const sampleCatalog = {
    websites: [
      {
        agent_id: 'alpha',
        display_name: 'Alpha Site',
        active: true,
        website: {
          available: true,
          canonical_entry_path: '/sites/alpha/',
          root: '.oysterun/site',
          access: 'public',
        },
      },
    ],
  };

  // 1. Single preferences read per mount, missing fields default safely (not paused, bound=true),
  //    open records web feature once, copyLink does NOT record web feature.
  let prefCalls = 0;
  let webFeatureCalls = 0;
  const baseRuntime: WebsiteSurfaceRuntime = {
    requestCatalog: async () => sampleCatalog,
    copyText: async () => undefined,
    createHandoff: async () => ({ launchUrl: '/browser-handoff/alpha' }),
    isInternalBrowser: () => false,
    openPopup: () => null,
    origin: () => 'https://host.example',
    requestPreferences: async () => {
      prefCalls += 1;
      return {};
    },
    recordWebFeature: async () => {
      webFeatureCalls += 1;
    },
  };
  const mounted = await mountWebsite(baseRuntime);
  assert.equal(prefCalls, 1, 'exactly one /dev/preferences call per mount');
  assert.equal(webFeatureCalls, 0, 'pure mount must not record web feature');
  assert.equal(mounted.tree.root.findAllByProps({ 'data-oysterun-web-bind-row': 'true' }).length, 0);

  await act(async () => {
    button(mounted.tree, 'Copy link for Alpha Site').props.onClick();
    await settle();
  });
  assert.equal(webFeatureCalls, 0, 'copying link must not record web feature');

  await act(async () => {
    button(mounted.tree, 'Open Alpha Site').props.onClick({ preventDefault() {} });
    await settle();
  });
  assert.equal(webFeatureCalls, 1, 'valid open-site handoff records web feature once');

  // 2. Preferences rejection leaves catalog intact with safe defaults.
  let failedPrefCalls = 0;
  const rejectedMounted = await mountWebsite({
    ...baseRuntime,
    requestPreferences: async () => {
      failedPrefCalls += 1;
      throw new Error('preferences unavailable');
    },
  });
  assert.equal(failedPrefCalls, 1);
  assert.equal(rejectedMounted.tree.root.findAllByProps({ 'data-agent-id': 'alpha' }).length, 1);
  rejectedMounted.tree.unmount();

  // 3. Out-of-order response from an earlier runtime is ignored after switching runtime/Host,
  //    and state resets cleanly instead of keeping a global cache.
  let resolveSlow!: (value: { managed_tunnel_quota?: { site?: { state?: string } }; account?: { bound?: boolean } }) => void;
  const slowRuntime: WebsiteSurfaceRuntime = {
    ...baseRuntime,
    requestPreferences: () =>
      new Promise((resolve) => {
        resolveSlow = resolve;
      }),
  };
  const fastRuntime: WebsiteSurfaceRuntime = {
    ...baseRuntime,
    requestPreferences: async () => ({
      managed_tunnel_quota: { site: { state: 'ok' } },
      account: { bound: true },
    }),
  };
  let switchTree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    switchTree = TestRenderer.create(
      <MemoryRouter initialEntries={['/app/web']}>
        <WebsiteSurface runtime={slowRuntime} />
      </MemoryRouter>
    );
    await settle();
  });
  await act(async () => {
    switchTree.update(
      <MemoryRouter initialEntries={['/app/web']}>
        <WebsiteSurface runtime={fastRuntime} />
      </MemoryRouter>
    );
    await settle();
  });
  // Late slow response arrives with site_suspended & unbound, MUST be ignored!
  await act(async () => {
    resolveSlow({
      managed_tunnel_quota: { site: { state: 'site_suspended' } },
      account: { bound: false },
    });
    await settle();
  });
  assert.equal(
    switchTree.root.findAllByProps({ 'data-oysterun-web-status-pill': 'warning' }).length,
    0,
    'stale preferences response must not overwrite active runtime state'
  );
  switchTree.unmount();
  mounted.tree.unmount();
});

const mountBrowser = async (runtime: BrowserSurfaceRuntime, initial: string) => {
  const frame = { contentWindow: { location: { href: 'https://host.example/sites/a/' } } };
  const router = createMemoryRouter(
    [
      { path: '/app/browser', element: <BrowserSurface runtime={runtime} /> },
      { path: '/app/web', element: <div data-testid="web">Websites</div> },
      { path: '/app/sessions/:sessionId/chat', element: <div data-testid="chat">Chat</div> },
    ],
    { initialEntries: [initial] }
  );
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<RouterProvider router={router} />, {
      createNodeMock: (element) => (element.type === 'iframe' ? frame : null),
    });
    await settle();
  });
  return { tree, router, frame };
};

test('mounted Browser validates load before ready and preserves history forward, share and exit', async () => {
  const validates: string[] = [];
  const handoffs: string[] = [];
  const copied: string[] = [];
  const runtime: BrowserSurfaceRuntime = {
    createHandoff: async (target) => {
      handoffs.push(target);
      return { launchUrl: `/browser-handoff/${target.split('/')[2]}`, targetPath: target };
    },
    validateTarget: async (target) => {
      validates.push(target);
      return { available: true };
    },
    copyText: async (value) => {
      copied.push(value);
    },
    origin: () => 'https://host.example',
  };
  const mounted = await mountBrowser(
    runtime,
    '/app/browser?target=%2Fsites%2Fa%2F&session_id=s1&source=chat&return_path=%2Fapp%2Fsessions%2Fs1%2Fchat'
  );
  assert.equal(
    mounted.tree.root.findByType('main').props['data-oysterun-browser-state'],
    'loading'
  );
  await act(async () => {
    await mounted.tree.root.findByType('iframe').props.onLoad();
    await settle();
  });
  assert.equal(mounted.tree.root.findByType('main').props['data-oysterun-browser-state'], 'ready');
  assert.deepEqual(validates, ['/sites/a/']);

  mounted.frame.contentWindow.location.href = 'https://host.example/sites/b/?view=1';
  await act(async () => {
    await mounted.tree.root.findByType('iframe').props.onLoad();
    await settle();
  });
  assert.equal(button(mounted.tree, 'Previous browser page').props.disabled, false);
  await act(async () => {
    button(mounted.tree, 'Previous browser page').props.onClick();
    await settle();
  });
  mounted.frame.contentWindow.location.href = 'https://host.example/sites/a/';
  await act(async () => {
    await mounted.tree.root.findByType('iframe').props.onLoad();
    await settle();
  });
  assert.equal(button(mounted.tree, 'Next browser page').props.disabled, false);
  await act(async () => {
    button(mounted.tree, 'Next browser page').props.onClick();
    await settle();
  });
  mounted.frame.contentWindow.location.href = 'https://host.example/sites/b/?view=1';
  await act(async () => {
    await mounted.tree.root.findByType('iframe').props.onLoad();
    await settle();
  });
  assert.deepEqual(handoffs, ['/sites/a/', '/sites/a/', '/sites/b/?view=1']);

  await act(async () => {
    await button(mounted.tree, 'Copy browser link').props.onClick();
    await settle();
  });
  assert.deepEqual(copied, ['https://host.example/sites/b/?view=1']);
  await act(async () => {
    button(mounted.tree, 'Close browser').props.onClick();
    await settle();
  });
  assert.equal(mounted.router.state.location.pathname, '/app/sessions/s1/chat');
  mounted.tree.unmount();
});

test('mounted Browser preserves invalid target, handoff/auth, availability and target-change branches', async () => {
  const base: BrowserSurfaceRuntime = {
    createHandoff: async (target) => ({ launchUrl: '/browser-handoff/x', targetPath: target }),
    validateTarget: async () => ({
      available: false,
      message: 'Website unavailable. The /sites target returned 404.',
    }),
    copyText: async () => undefined,
    origin: () => 'https://host.example',
  };
  const invalid = await mountBrowser(
    base,
    '/app/browser?target=https%3A%2F%2Fevil.example%2Fsites%2Fx'
  );
  assert.equal(
    invalid.tree.root.findByType('main').props['data-oysterun-browser-state'],
    'unavailable'
  );
  invalid.tree.unmount();

  const unavailable = await mountBrowser(base, '/app/browser?target=%2Fsites%2Fa%2F');
  await act(async () => {
    await unavailable.tree.root.findByType('iframe').props.onLoad();
    await settle();
  });
  assert.equal(text(unavailable.tree.toJSON()).includes('returned 404'), true);
  unavailable.tree.unmount();

  const auth = await mountBrowser(
    {
      ...base,
      createHandoff: async () => {
        throw { status: 401 };
      },
    },
    '/app/browser?target=%2Fsites%2Fa%2F'
  );
  assert.equal(text(auth.tree.toJSON()).includes('Sign in to the Host dashboard to open this website.'), true);
  auth.tree.unmount();

  const changed = await mountBrowser(
    { ...base, validateTarget: async () => ({ available: true }) },
    '/app/browser?target=%2Fsites%2Fa%2F'
  );
  await act(async () => {
    await changed.router.navigate(
      '/app/browser?target=%2Fsites%2Fc%2F&source=web&return_path=%2Fapp%2Fweb'
    );
    await settle();
  });
  assert.equal(
    changed.tree.root.findByType('main').props['data-oysterun-browser-route-target'],
    '/sites/c/'
  );
  assert.equal(
    changed.tree.root.findByType('main').props['data-oysterun-browser-route-source'],
    'web'
  );
  assert.equal(
    changed.tree.root.findByType('main').props['data-oysterun-browser-return-path'],
    '/app/web'
  );
  changed.tree.unmount();
});

test('P350 the mounted Browser lifts the App viewport zoom limit and restores it on close', async () => {
  const viewport = () => document.querySelector('meta[name="viewport"]')?.getAttribute('content');
  const appViewport = 'width=device-width, initial-scale=1.0, maximum-scale=1.0, viewport-fit=cover';
  // Earlier tests in this file leave their Browser mounted; start from the App's index.html value.
  document.querySelector('meta[name="viewport"]')?.setAttribute('content', appViewport);
  const runtime: BrowserSurfaceRuntime = {
    createHandoff: () => new Promise(() => undefined),
    validateTarget: async () => ({ available: true }),
    copyText: async () => undefined,
    origin: () => 'https://host.example',
  };
  const mounted = await mountBrowser(runtime, '/app/browser?target=%2Fsites%2Fagent%2F&source=chat&session_id=s1');
  assert.equal(viewport(), 'width=device-width, initial-scale=1.0, viewport-fit=cover');
  await act(async () => mounted.tree.unmount());
  assert.equal(viewport(), appViewport);
});

