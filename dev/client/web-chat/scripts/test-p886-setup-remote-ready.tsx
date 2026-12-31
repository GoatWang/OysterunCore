#!/usr/bin/env node
import '../../../../host-service/production-isolation-test-guard.mjs';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// P886: Web Setup Step 2B Remote Ready UI regressions.
// Mounts the real OysterunSetupSurface + OysterunShellNoticeRegion in JSDOM and verifies:
// - Single heading (Remote Ready) & single primary sentence ("Your Host is ready for remote access.")
// - Bound-account + no-restart metadata retained; never claims phone is connected/signed in
// - Single local primary button ("Open Oysterun on This Computer") -> same-tab same-origin /app/sessions
// - Duplicate footer Open Oysterun button removed in remote_ready; original Back preserved
// - Valid HTTP(S) remote URL displayed & copied verbatim via P449 top beige OysterunNotice ("Copied Remote URL",
//   ~4s auto-hide, x closable); clipboard failure surfaces P449 error notice and never falsely claims success
// - Explicit "Open Remote URL" link opens new tab only on click (target="_blank", rel="noopener noreferrer",
//   never auto-opens on completion, back, or re-entry)
// - Missing/invalid/non-HTTP(S) remote_url hides URL row, Copy, and Open Remote URL, shows Host Preferences note,
//   preserves local primary button, and never fabricates a fallback URL

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost:8802/app/setup?step=phone',
  pretendToBeVisual: true,
});
Object.assign(dom.window, { setTimeout, clearTimeout });
const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.window = dom.window;
globals.document = dom.window.document;
globals.location = dom.window.location;
globals.localStorage = dom.window.localStorage;
globals.sessionStorage = dom.window.sessionStorage;
globals.HTMLElement = dom.window.HTMLElement;
globals.Node = dom.window.Node;

let clipboardWriteImpl: ((text: string) => Promise<void>) | null = async () => {};
let clipboardAvailable = true;
let windowOpenCalls: unknown[][] = [];

Object.defineProperty(dom.window, 'open', {
  configurable: true,
  value: (...args: unknown[]) => {
    windowOpenCalls.push(args);
    return null;
  },
});

const navProxy = new Proxy(dom.window.navigator, {
  get(target, prop, receiver) {
    if (prop === 'clipboard') {
      if (!clipboardAvailable) return undefined;
      return {
        writeText: (text: string) =>
          clipboardWriteImpl ? clipboardWriteImpl(text) : Promise.resolve(),
      };
    }
    return Reflect.get(target, prop, receiver);
  },
});
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: navProxy,
});

type FetchRecord = {
  method: string;
  url: string;
  pathname: string;
  search: string;
};
type FetchResponder = (req: FetchRecord) => Promise<Response> | Response;

let currentResponder: FetchResponder = () =>
  new Response(JSON.stringify({}), { status: 500, headers: { 'Content-Type': 'application/json' } });
let fetchLog: FetchRecord[] = [];

const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const urlStr =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const parsed = new URL(urlStr, 'http://localhost:8802');
  const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const rec: FetchRecord = { method, url: urlStr, pathname: parsed.pathname, search: parsed.search };
  fetchLog.push(rec);
  return await currentResponder(rec);
};

const origFetch = globalThis.fetch;
globals.fetch = mockFetch;
dom.window.fetch = mockFetch;

const React = (await import('react')).default;
const { act } = await import('react-dom/test-utils');
const { createRoot } = await import('react-dom/client');
const { MemoryRouter, Route, Routes } = await import('react-router-dom');
const { OysterunSetupSurface, normalizeSetupRemoteUrl } = await import(
  '../src/oysterun/surfaces/setup/OysterunSetupSurface'
);
const { OysterunShellNoticeRegion, OYSTERUN_NOTICE_AUTO_DISMISS_MS } = await import(
  '../src/oysterun/OysterunShellNotice'
);

const jsonResponse = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const flush = async (n = 12) => {
  for (let i = 0; i < n; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const BIND_QR_SVG = 'data:image/svg+xml;base64,QklORF9RUl9TVkc=';

function defaultSetupStatus(overrides: Record<string, unknown> = {}) {
  return {
    initialized: true,
    setup_required: false,
    local_only: true,
    remote_state: 'local_only',
    remote_ready: false,
    local_origin: 'http://localhost:8802',
    remote_url: null,
    download_url: 'https://oysterun.com/download',
    download_qr_svg_data_uri: 'data:image/svg+xml;base64,RE9XTkxPQUQ=',
    init_token_valid: false,
    ...overrides,
  };
}

function defaultUnboundSyncPayload() {
  return {
    account: { bound: false },
    remote_eligible: false,
    remote_ineligible_reason: 'account_required_for_managed_tunnel',
    remote_state: 'local_only',
    remote_ready: false,
    remote_url: null,
  };
}

async function mountSetup(initialEntry: string, responder: FetchResponder) {
  fetchLog = [];
  windowOpenCalls = [];
  currentResponder = responder;
  const container = document.createElement('div');
  document.body.innerHTML = '';
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [initialEntry] },
        React.createElement(OysterunShellNoticeRegion, {
          className: 'p886-notice',
          errorClassName: 'p886-notice-error',
        }),
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/app/setup',
            element: React.createElement(OysterunSetupSurface),
          }),
          React.createElement(Route, {
            path: '/app/sessions',
            element: React.createElement('div', { id: 'sessions-landed' }, 'Sessions'),
          }),
          React.createElement(Route, {
            path: '/app/settings',
            element: React.createElement('div', { id: 'settings-landed' }, 'Settings'),
          })
        )
      )
    );
  });
  await flush(15);
  return {
    container,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

async function clickById(id: string) {
  const el = document.getElementById(id) as HTMLButtonElement | null;
  assert.ok(el, `expected element #${id} in DOM`);
  await act(async () => {
    el.click();
  });
  await flush(15);
}

try {
  // ── T1: normalizeSetupRemoteUrl strict HTTP(S) validation matrix ───────────
  assert.equal(
    normalizeSetupRemoteUrl('https://myhost.tunnel.oysterun.com'),
    'https://myhost.tunnel.oysterun.com'
  );
  assert.equal(
    normalizeSetupRemoteUrl('  https://studio-mac-mini-2026-engineering-host.tunnel.oysterun.com  '),
    'https://studio-mac-mini-2026-engineering-host.tunnel.oysterun.com'
  );
  assert.equal(normalizeSetupRemoteUrl('http://192.168.1.25:8802'), 'http://192.168.1.25:8802');
  assert.equal(normalizeSetupRemoteUrl('HTTP://EXAMPLE.COM/app'), 'http://example.com/app');
  assert.equal(
    normalizeSetupRemoteUrl('https://host.tunnel.oysterun.com/app'),
    'https://host.tunnel.oysterun.com/app'
  );
  assert.equal(
    normalizeSetupRemoteUrl('https://example.com:8443/path?a=1#h'),
    'https://example.com:8443/path?a=1#h'
  );
  // Positive internationalized controls: ordinary IDN, UTF-8, composed & decomposed accents remain valid.
  assert.equal(
    normalizeSetupRemoteUrl('https://example.com/café'),
    'https://example.com/caf%C3%A9'
  );
  assert.equal(
    normalizeSetupRemoteUrl('https://example.com/cafe\u0301'),
    'https://example.com/cafe%CC%81'
  );
  assert.equal(
    normalizeSetupRemoteUrl('https://example.com/e\u0302\u0301'),
    'https://example.com/e%CC%82%CC%81'
  );
  assert.equal(
    normalizeSetupRemoteUrl('https://example.com/中文'),
    'https://example.com/%E4%B8%AD%E6%96%87'
  );
  assert.equal(
    normalizeSetupRemoteUrl('https://bücher.example/app'),
    'https://xn--bcher-kva.example/app'
  );
  for (const valid of [
    'https://myhost.tunnel.oysterun.com',
    'HTTP://EXAMPLE.COM/app',
    'https://host.tunnel.oysterun.com/app',
    'https://example.com:8443/path?a=1#h',
    'https://example.com/café',
    'https://example.com/cafe\u0301',
    'https://example.com/e\u0302\u0301',
    'https://example.com/中文',
    'https://bücher.example/app',
  ]) {
    const normalized = normalizeSetupRemoteUrl(valid);
    assert.ok(normalized, `valid URL ${valid} must normalize`);
    assert.equal(
      new URL(normalized, 'http://localhost:8802/app/setup').href,
      new URL(normalized).href,
      `validated target ${normalized} must resolve identically against localhost Setup base`
    );
  }
  const invisibleAndDefaultIgnorableInvalidUrls = [
    // Exact 6 Astra r2 cases
    'https://foo\u2060bar.example/app',
    'https://foo\u00ADbar.example/app',
    'https://foo\u034Fbar.example/app',
    'https://foo\u180Ebar.example/app',
    'https://example.com/app\u2060x',
    'https://example.com/app\u202Ex',
    // Adjacent Unicode invisible formatting, bidi, variation selectors, and separators
    'https://foo\u200cbar.example/app',
    'https://foo\u200dbar.example/app',
    'https://example.com/app\u202ax',
    'https://example.com/app\u202bx',
    'https://example.com/app\u202cx',
    'https://example.com/app\u202dx',
    'https://foo\u2061bar.example/app',
    'https://foo\u2062bar.example/app',
    'https://foo\u2063bar.example/app',
    'https://foo\u2064bar.example/app',
    'https://example.com/app\u2066x',
    'https://example.com/app\u2067x',
    'https://example.com/app\u2068x',
    'https://example.com/app\u2069x',
    'https://foo\ufe00bar.example/app',
    'https://foo\ufe0fbar.example/app',
    'https://example.com/app\u061cx',
    'https://foo\u00a0bar.example/app',
    'https://example.com/app\u2028x',
    'https://example.com/app\u2029x',
    '\u2060https://example.com/app',
    'https://example.com/app\u2060',
    'https://example.com/app\uD800x',
    // Exact 8 Astra r3 Unicode noncharacter cases (path, query, fragment)
    'https://example.com/\uFFFEx',
    'https://example.com/\uFFFFx',
    'https://example.com/\uFDD0x',
    'https://example.com/\uFDEFx',
    'https://example.com/\u{1FFFF}x',
    'https://example.com/\u{10FFFF}x',
    'https://example.com/app?q=\uFFFFx',
    'https://example.com/app#\u{10FFFF}x',
    // Exact 2 Astra r3 standalone combining marks after '/' + adjacent delimiter edges
    'https://example.com/\u0301x',
    'https://example.com/\u20DDx',
    '\u0301https://example.com/app',
    'https://example.com/app?q=\u0301x',
    'https://example.com/app#\u0301x',
    'https://example.\u0301com/app',
  ];
  for (const invalid of [
    null,
    undefined,
    '',
    '   ',
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'ftp://myhost.example.com',
    'data:text/html,<h1>hi</h1>',
    '//evil.example.com',
    'myhost.tunnel.oysterun.com',
    'http:foo',
    'https:foo',
    'HTTP:foo',
    'http:/foo',
    'https:/foo',
    'https:///foo',
    'http:///foo',
    'http://',
    'https://',
    'https://   ',
    'https://:443',
    'http://exa mple.com',
    'https://example.com/a b',
    'http://\tfoo',
    'https://foo\tbar',
    'https://example.com/\tfoo',
    'https://foo\nbar',
    'https://example.com/\nfoo',
    'https://example.com/\rfoo',
    '\thttps://example.com',
    'https://example.com\n',
    'https://example.com\\foo',
    'http:\\\\example.com',
    'https://user:pass@example.com',
    'https://user@example.com',
    'https://\u200bexample.com',
    ...invisibleAndDefaultIgnorableInvalidUrls,
  ]) {
    assert.equal(
      normalizeSetupRemoteUrl(invalid),
      null,
      `invalid remote_url ${JSON.stringify(invalid)} must normalize to null`
    );
  }

  // ── T2 + T3 + T4: Standard remote_ready via live entry, Copy success & failure,
  //    single heading/sentence/button, explicit remote link, same-origin local nav
  {
    const remoteUrl = 'https://myhost.tunnel.oysterun.com';
    const copiedTexts: string[] = [];
    clipboardAvailable = true;
    clipboardWriteImpl = async (text: string) => {
      copiedTexts.push(text);
    };

    const app = await mountSetup('/app/setup?step=phone', (req) => {
      if (req.pathname === '/setup/status') return jsonResponse(defaultSetupStatus());
      if (req.pathname === '/dev/preferences/account') {
        return jsonResponse(defaultUnboundSyncPayload());
      }
      if (req.pathname === '/setup/phone-pair/start') {
        return jsonResponse({
          remote_ready: true,
          bound_email_display: 'alex@example.com',
          remote_url: remoteUrl,
        });
      }
      return jsonResponse({ error: `unexpected ${req.method} ${req.url}` }, 404);
    });

    try {
      await clickById('setup-phone-next-btn');
      await clickById('setup-pair-generate-btn');

      // Single heading & exact single primary sentence (Owner 1049861/1049852)
      const h1s = [...document.querySelectorAll('h1')];
      assert.equal(h1s.length, 1, 'T2: must render exactly one <h1> heading');
      assert.equal(h1s[0].textContent?.trim(), 'Remote Ready');
      assert.doesNotMatch(
        document.body.textContent || '',
        /Remote Access is ready/,
        'T2: duplicate "Remote Access is ready" heading must be removed'
      );
      const lead = document.querySelector('.oysterun-setup-ready-lead')?.textContent?.trim();
      assert.equal(
        lead,
        'Your Host is ready for remote access.',
        'T2: must keep ONLY the approved single primary sentence'
      );
      assert.doesNotMatch(
        document.body.textContent || '',
        /You can also access Oysterun remotely\./,
        'T2: second draft sentence must be removed'
      );
      assert.doesNotMatch(
        document.body.textContent || '',
        /phone (is )?connected|phone (is )?signed in/i,
        'T2: must never claim the phone is already connected or signed in'
      );
      assert.equal(
        document.querySelector('.oysterun-setup-ready-meta')?.textContent?.trim(),
        'Bound to alex@example.com · No Host restart required'
      );

      // Single primary local button & duplicate footer open button removed; Back kept
      const primaryBtn = document.getElementById('setup-pair-ready-open-btn');
      assert.equal(primaryBtn?.textContent?.trim(), 'Open Oysterun on This Computer');
      assert.equal(
        document.getElementById('setup-pair-open-local-btn'),
        null,
        'T2: duplicate footer Open Oysterun button must not render in remote_ready'
      );
      assert.ok(document.getElementById('setup-pair-back-btn'), 'T2: footer Back button preserved');

      // URL display & explicit new-tab remote link
      assert.equal(document.getElementById('setup-pair-remote-url')?.textContent?.trim(), remoteUrl);
      const remoteLink = document.getElementById(
        'setup-pair-open-remote-link'
      ) as HTMLAnchorElement | null;
      assert.ok(remoteLink, 'T2: Open Remote URL link must render');
      assert.equal(remoteLink.getAttribute('href'), remoteUrl);
      assert.equal(remoteLink.getAttribute('target'), '_blank');
      assert.equal(remoteLink.getAttribute('rel'), 'noopener noreferrer');
      assert.match(
        document.querySelector('.oysterun-setup-remote-open-note')?.textContent || '',
        /Opens in a new tab\. You may need to sign in if not already signed in remotely\./
      );
      assert.equal(windowOpenCalls.length, 0, 'T2: must NEVER auto-open remote tab on entry');

      // T3a: Copy success -> exact remoteUrl copied + top P449 beige OysterunNotice ("Copied Remote URL", x closable)
      assert.equal(OYSTERUN_NOTICE_AUTO_DISMISS_MS, 4000, 'T3a: P449 beige notice auto-hide ~4s');
      await clickById('setup-pair-copy-remote-url-btn');
      assert.deepEqual(copiedTexts, [remoteUrl]);
      const noticeEl = document.querySelector('.oysterun-notice');
      assert.ok(noticeEl, 'T3a: P449 OysterunNotice must appear after Copy');
      assert.match(noticeEl.textContent || '', /Copied Remote URL/);
      assert.equal(noticeEl.getAttribute('role'), 'status', 'T3a: Copy success uses non-error beige status notice');
      assert.equal(noticeEl.classList.contains('oysterun-notice-error'), false, 'T3a: Copy success is beige (not error)');
      const closeBtn = noticeEl.querySelector('button[aria-label="Dismiss notice"]') as HTMLButtonElement | null;
      assert.ok(closeBtn, 'T3a: P449 notice must be closable with ×');
      await act(async () => {
        closeBtn.click();
      });
      await flush(5);
      assert.equal(document.querySelector('.oysterun-notice'), null, 'T3a: × dismisses notice');

      // T3b: Copy failure (rejected writeText) -> P449 error notice, NEVER falsely shows "Copied Remote URL"
      clipboardWriteImpl = async () => {
        throw new Error('Clipboard permission denied');
      };
      await clickById('setup-pair-copy-remote-url-btn');
      const errNotice = document.querySelector('.oysterun-notice');
      assert.ok(errNotice, 'T3b: clipboard failure must show P449 error notice');
      assert.equal(errNotice.getAttribute('role'), 'alert', 'T3b: copy failure must be an error alert');
      assert.equal(errNotice.classList.contains('oysterun-notice-error'), true, 'T3b: copy failure uses error class');
      assert.doesNotMatch(errNotice.textContent || '', /Copied Remote URL/);
      assert.match(errNotice.textContent || '', /Clipboard permission denied/);
      const closeErr = errNotice.querySelector('button[aria-label="Dismiss notice"]') as HTMLButtonElement | null;
      await act(async () => {
        closeErr?.click();
      });
      await flush(5);

      // T3c: Copy failure (clipboard API absent) -> P449 error notice, NEVER falsely shows "Copied Remote URL"
      clipboardAvailable = false;
      await clickById('setup-pair-copy-remote-url-btn');
      const missingClipNotice = document.querySelector('.oysterun-notice');
      assert.ok(missingClipNotice);
      assert.equal(missingClipNotice.getAttribute('role'), 'alert');
      assert.equal(missingClipNotice.classList.contains('oysterun-notice-error'), true);
      assert.doesNotMatch(missingClipNotice.textContent || '', /Copied Remote URL/);
      assert.match(missingClipNotice.textContent || '', /Could not copy Remote URL/);
      const closeErr2 = missingClipNotice.querySelector('button[aria-label="Dismiss notice"]') as HTMLButtonElement | null;
      await act(async () => {
        closeErr2?.click();
      });
      await flush(5);
      clipboardAvailable = true;
      clipboardWriteImpl = async () => {};

      // T4: Back -> re-entry never auto-opens remote tab; clicking local primary button opens /app/sessions same-origin
      await clickById('setup-pair-back-btn');
      assert.equal(
        document.querySelector('[data-oysterun-setup-step]')?.getAttribute('data-oysterun-setup-step'),
        'phone-download',
        'T4: Back returns to Step 2A'
      );
      await clickById('setup-phone-next-btn');
      await clickById('setup-pair-generate-btn');
      assert.equal(
        document.querySelector('[data-oysterun-setup-pair-state]')?.getAttribute('data-oysterun-setup-pair-state'),
        'remote_ready',
        'T4: re-entering Step 2B on already-ready Host returns cleanly to remote_ready'
      );
      assert.equal(windowOpenCalls.length, 0, 'T4: re-entry must NEVER auto-open remote tab');

      await clickById('setup-pair-ready-open-btn');
      assert.ok(document.getElementById('sessions-landed'), 'T4: Open Oysterun on This Computer navigates to /app/sessions');
      assert.equal(window.location.origin, 'http://localhost:8802', 'T4: remains on same localhost origin');
      assert.equal(windowOpenCalls.length, 0, 'T4: local primary button never opens external tab');
    } finally {
      await app.unmount();
    }
  }

  // ── T5: Missing & invalid/browser-repaired/non-HTTP(S) remote URLs hide URL/Copy/Remote Link & never fabricate URLs ──
  for (const badRemoteUrl of [
    null,
    '',
    '   ',
    'javascript:alert(1)',
    'ftp://host.example.com',
    'http:foo',
    'https:foo',
    'http:/foo',
    'https:/foo',
    'https:///foo',
    'http://',
    'https://   ',
    'https://:443',
    'http://exa mple.com',
    'https://example.com/\tfoo',
    'https://example.com/\nfoo',
    'https://example.com\\foo',
    'https://user:pass@example.com',
    // Exact 6 Astra r2 Unicode invisible/default-ignorable cases + adjacent invisibles
    'https://foo\u2060bar.example/app',
    'https://foo\u00ADbar.example/app',
    'https://foo\u034Fbar.example/app',
    'https://foo\u180Ebar.example/app',
    'https://example.com/app\u2060x',
    'https://example.com/app\u202Ex',
    'https://foo\u200cbar.example/app',
    'https://foo\u200dbar.example/app',
    'https://example.com/app\u202ax',
    'https://foo\u2061bar.example/app',
    'https://example.com/app\u2066x',
    'https://foo\ufe0fbar.example/app',
    'https://example.com/app\u061cx',
    // Exact 8 Astra r3 Unicode noncharacter cases (path, query, fragment)
    'https://example.com/\uFFFEx',
    'https://example.com/\uFFFFx',
    'https://example.com/\uFDD0x',
    'https://example.com/\uFDEFx',
    'https://example.com/\u{1FFFF}x',
    'https://example.com/\u{10FFFF}x',
    'https://example.com/app?q=\uFFFFx',
    'https://example.com/app#\u{10FFFF}x',
    // Exact 2 Astra r3 standalone combining marks after '/'
    'https://example.com/\u0301x',
    'https://example.com/\u20DDx',
  ]) {
    const app = await mountSetup('/app/setup?step=phone', (req) => {
      if (req.pathname === '/setup/status') {
        return jsonResponse(defaultSetupStatus({ remote_url: 'https://should-not-fabricate.example' }));
      }
      if (req.pathname === '/dev/preferences/account') {
        return jsonResponse(defaultUnboundSyncPayload());
      }
      if (req.pathname === '/setup/phone-pair/start') {
        return jsonResponse({
          remote_ready: true,
          bound_email_display: 'alex@example.com',
          remote_url: badRemoteUrl,
        });
      }
      return jsonResponse({ error: `unexpected ${req.method} ${req.url}` }, 404);
    });

    try {
      await clickById('setup-phone-next-btn');
      await clickById('setup-pair-generate-btn');
      assert.equal(
        document.getElementById('setup-pair-remote-url'),
        null,
        `T5 (${JSON.stringify(badRemoteUrl)}): URL row must be hidden`
      );
      assert.equal(
        document.getElementById('setup-pair-copy-remote-url-btn'),
        null,
        `T5 (${JSON.stringify(badRemoteUrl)}): Copy button must be hidden`
      );
      assert.equal(
        document.getElementById('setup-pair-open-remote-link'),
        null,
        `T5 (${JSON.stringify(badRemoteUrl)}): Open Remote URL link must be hidden`
      );
      assert.match(
        document.getElementById('setup-pair-remote-url-missing')?.textContent || '',
        /Remote URL is not available yet\. You can view or copy it later in Host Preferences\./
      );
      assert.doesNotMatch(
        document.body.textContent || '',
        /should-not-fabricate/,
        'T5: must never fabricate a fallback URL'
      );
      assert.equal(
        document.getElementById('setup-pair-ready-open-btn')?.textContent?.trim(),
        'Open Oysterun on This Computer',
        'T5: local primary button remains available when remote URL is missing'
      );
      assert.equal(document.getElementById('setup-pair-open-local-btn'), null);
      assert.ok(document.getElementById('setup-pair-back-btn'));
    } finally {
      await app.unmount();
    }
  }

  // ── T6: Long URL verbatim display & copy + non-remote_ready waiting_scan preserves footer Open Oysterun ──
  {
    const longUrl =
      'https://studio-mac-mini-2026-engineering-host.tunnel.oysterun.com/app/sessions?workspace=alpha-long-segment';
    const copied: string[] = [];
    clipboardAvailable = true;
    clipboardWriteImpl = async (text: string) => {
      copied.push(text);
    };

    const origSetTimeout = dom.window.setTimeout;
    let queuedPoll: (() => void) | null = null;
    dom.window.setTimeout = ((fn: () => void, ms?: number) => {
      if (ms === 2000) {
        queuedPoll = fn;
        return 9999;
      }
      return origSetTimeout(fn, ms);
    }) as typeof dom.window.setTimeout;

    const app = await mountSetup('/app/setup?step=phone', (req) => {
      if (req.pathname === '/setup/status') return jsonResponse(defaultSetupStatus());
      if (req.pathname === '/dev/preferences/account') {
        return jsonResponse(defaultUnboundSyncPayload());
      }
      if (req.pathname === '/setup/phone-pair/start') {
        return jsonResponse({
          bind_code: 'bind-p886-long',
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          expires_in_seconds: 600,
          qr_svg_data_uri: BIND_QR_SVG,
        });
      }
      if (req.pathname === '/setup/phone-pair/status') {
        return jsonResponse({
          status: 'bound',
          bound: true,
          remote_ready: true,
          bound_email_display: 'alex@example.com',
          remote_url: longUrl,
        });
      }
      return jsonResponse({ error: `unexpected ${req.method} ${req.url}` }, 404);
    });

    try {
      await clickById('setup-phone-next-btn');
      await clickById('setup-pair-generate-btn');
      // In waiting_scan, non-remote_ready heading and footer Open Oysterun button remain intact
      assert.equal(
        document.querySelector('[data-oysterun-setup-pair-state]')?.getAttribute('data-oysterun-setup-pair-state'),
        'waiting_scan'
      );
      assert.ok(document.getElementById('setup-pair-open-local-btn'), 'T6: waiting_scan keeps footer Open Oysterun');
      assert.ok(queuedPoll, 'T6: poll timer scheduled');

      // Advance poll -> remote_ready with longUrl (zero auto-redirect, zero auto window.open)
      await act(async () => {
        queuedPoll?.();
      });
      await flush(15);
      assert.equal(
        document.querySelector('[data-oysterun-setup-pair-state]')?.getAttribute('data-oysterun-setup-pair-state'),
        'remote_ready'
      );
      assert.equal(document.getElementById('setup-pair-remote-url')?.textContent?.trim(), longUrl);
      assert.equal(
        document.getElementById('setup-pair-open-remote-link')?.getAttribute('href'),
        longUrl
      );
      assert.equal(document.getElementById('setup-pair-open-local-btn'), null);
      assert.equal(windowOpenCalls.length, 0, 'T6: live transition to remote_ready never auto-opens remote tab');

      await clickById('setup-pair-copy-remote-url-btn');
      assert.deepEqual(copied, [longUrl], 'T6: Copy copies exact long URL verbatim');
    } finally {
      dom.window.setTimeout = origSetTimeout;
      await app.unmount();
    }
  }

  // ── T7: Single validated canonical target across display, Copy, and <a href> (incl. internationalized & decomposed text) ──
  for (const [rawValid, expectedCanonical] of [
    ['HTTP://EXAMPLE.COM/app', 'http://example.com/app'],
    ['https://example.com/café/中文', 'https://example.com/caf%C3%A9/%E4%B8%AD%E6%96%87'],
    ['https://example.com/cafe\u0301', 'https://example.com/cafe%CC%81'],
    ['https://bücher.example/app', 'https://xn--bcher-kva.example/app'],
  ]) {
    const copiedCanonical: string[] = [];
    clipboardAvailable = true;
    clipboardWriteImpl = async (text: string) => {
      copiedCanonical.push(text);
    };
    const app = await mountSetup('/app/setup?step=phone', (req) => {
      if (req.pathname === '/setup/status') return jsonResponse(defaultSetupStatus());
      if (req.pathname === '/dev/preferences/account') return jsonResponse(defaultUnboundSyncPayload());
      if (req.pathname === '/setup/phone-pair/start') {
        return jsonResponse({
          remote_ready: true,
          bound_email_display: 'alex@example.com',
          remote_url: rawValid,
        });
      }
      return jsonResponse({ error: `unexpected ${req.method} ${req.url}` }, 404);
    });
    try {
      await clickById('setup-phone-next-btn');
      await clickById('setup-pair-generate-btn');
      assert.equal(document.getElementById('setup-pair-remote-url')?.textContent?.trim(), expectedCanonical);
      assert.equal(
        document.getElementById('setup-pair-open-remote-link')?.getAttribute('href'),
        expectedCanonical
      );
      await clickById('setup-pair-copy-remote-url-btn');
      assert.deepEqual(copiedCanonical, [expectedCanonical]);
    } finally {
      await app.unmount();
    }
  }

  console.log('P886 Step 2B Remote Ready UI regression PASS');
} finally {
  globals.fetch = origFetch;
  dom.window.close();
}
process.exit(0);
