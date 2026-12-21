#!/usr/bin/env node
import "../../../../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM, VirtualConsole } from "jsdom";

const here = dirname(fileURLToPath(import.meta.url));
const chatDir = join(here, "..");
const bootstrapHtml = readFileSync(join(chatDir, "capacitor-bootstrap/index.html"), "utf8");
const navigationJs = readFileSync(
  join(chatDir, "capacitor-bootstrap/oysterun-capacitor-bootstrap-navigation.js"),
  "utf8"
);
const ACCOUNT_SESSION_KEY = "oysterun.account.session.v1";
const ACCOUNT_PENDING_BIND_KEY = "oysterun.account.pending_bind_qr.v1";
const SAVED_TARGET_KEY = "oysterun.stage1.host_target.v1";

async function flush(n = 30) {
  for (let i = 0; i < n; i += 1) await Promise.resolve();
}

function mountBootstrap({
  platform = "ios",
  native = true,
  session = null,
  savedTargets = null,
  dashboardTokens = {},
  query = "",
  responder = null,
} = {}) {
  const virtualConsole = new VirtualConsole();
  const navigationErrors = [];
  virtualConsole.on("jsdomError", (err) => {
    navigationErrors.push(String(err?.message || err));
  });
  const dom = new JSDOM(bootstrapHtml, {
    url: `https://bootstrap.invalid/index.html${query}`,
    runScripts: "outside-only",
    virtualConsole,
  });
  const w = dom.window;
  const fetches = [];
  const scheduledTimers = [];
  let appUrlOpenListener = null;
  let pushUnregisterCalls = 0;
  let clearedTokenOrigins = [];
  let allowedOrigins = [];
  let savedPairingsRecords = savedTargets ? JSON.stringify(savedTargets) : null;

  w.HTMLElement.prototype.getClientRects = function getClientRects() {
    if (this.hidden || this.closest('[hidden], [inert], [aria-hidden="true"]')) return [];
    return [{ width: 40, height: 40, top: 0, left: 0, right: 40, bottom: 40 }];
  };

  w.OYSTERUN_CAPACITOR_BOOTSTRAP_CONFIG = {
    defaultHostOrigin: "",
    hostTargetStorageKey: SAVED_TARGET_KEY,
    installHelpUrl: "https://oysterun.com/getting-started/",
    cloudBackendUrl: "https://api.oysterun.com",
  };
  const tokenStore = { ...dashboardTokens };
  w.Capacitor = {
    isNativePlatform: () => native,
    getPlatform: () => platform,
    Plugins: {
      Browser: { open: async () => {}, close: async () => {} },
      App: {
        addListener: async (name, cb) => {
          if (name === "appUrlOpen") appUrlOpenListener = cb;
          return { remove() {} };
        },
        minimizeApp: async () => {},
      },
      PushNotifications: {
        addListener: async () => ({ remove() {} }),
        unregister: async () => {
          pushUnregisterCalls += 1;
        },
      },
      OysterunAppHosts: {
        loadPairings: async () => ({ records: savedPairingsRecords }),
        savePairings: async ({ records }) => {
          savedPairingsRecords = records;
        },
        bindPair: async () => ({ bound: true }),
        allow: async ({ origin }) => {
          allowedOrigins.push(origin);
        },
      },
      OysterunDashboardAuth: {
        load: async ({ origin }) =>
          tokenStore[origin]
            ? { status: "success_with_token", token: tokenStore[origin] }
            : { status: "item_not_found", token: "" },
        save: async ({ origin, token }) => {
          tokenStore[origin] = token;
        },
        clear: async ({ origin }) => {
          delete tokenStore[origin];
          clearedTokenOrigins.push(origin);
        },
      },
    },
  };
  let nextTimerId = 1;
  w.setTimeout = (fn, delay) => {
    const id = nextTimerId++;
    scheduledTimers.push({ id, fn, delay, cleared: false });
    return id;
  };
  w.clearTimeout = (id) => {
    const entry = scheduledTimers.find((t) => t.id === id);
    if (entry) entry.cleared = true;
  };
  w.fetch = async (url, init = {}) => {
    const urlStr = String(url);
    fetches.push({
      url: urlStr,
      method: (init.method || "GET").toUpperCase(),
      headers: init.headers || {},
      body: init.body || null,
    });
    if (responder) return responder(new URL(urlStr), init);
    return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
  };

  if (session) w.localStorage.setItem(ACCOUNT_SESSION_KEY, JSON.stringify(session));
  if (savedTargets) w.localStorage.setItem(SAVED_TARGET_KEY, JSON.stringify(savedTargets));

  w.eval(navigationJs);
  const inlineScript = [...bootstrapHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
  w.eval(inlineScript);

  return {
    dom,
    w,
    el: (id) => w.document.getElementById(id),
    fetches,
    navigationErrors,
    scheduledTimers,
    getPushUnregisterCalls: () => pushUnregisterCalls,
    getClearedTokenOrigins: () => clearedTokenOrigins,
    getSavedPairings: () => (savedPairingsRecords ? JSON.parse(savedPairingsRecords) : []),
    getAllowedOrigins: () => allowedOrigins,
    triggerAppUrlOpen: (url) => appUrlOpenListener && appUrlOpenListener({ url }),
    finishColdStartPushReplay: async () => {
      await flush(15);
      for (const timer of [...scheduledTimers]) {
        if (!timer.cleared && timer.delay === 250) {
          timer.cleared = true;
          timer.fn();
        }
      }
      await flush(35);
    },
  };
}

test("P849 App T1: Launch screen promotes Scan QR Code as primary CTA above Apple/Google OAuth & 0-Host My Hosts shows Scan QR Code", async (t) => {
  const app = mountBootstrap({ session: null });
  t.after(() => app.dom.window.close());
  await app.finishColdStartPushReplay();

  const welcomeCard = app.el("account-entry-card");
  assert.equal(welcomeCard.hidden, false);
  const scanBtn = app.el("welcome-scan-qr-btn");
  const appleBtn = app.el("signin-apple-btn");
  const googleBtn = app.el("signin-google-btn");
  const passwordBtn = app.el("welcome-use-password-btn");

  assert.ok(scanBtn, "Welcome screen must include #welcome-scan-qr-btn");
  assert.equal(scanBtn.getAttribute("data-oysterun-primary-entry"), "scan-qr");
  assert.match(scanBtn.textContent, /Scan QR Code/);
  // Verify DOM hierarchy: Scan QR Code precedes Sign in with Apple / Google / URL & Password
  assert.ok(
    Boolean(scanBtn.compareDocumentPosition(appleBtn) & app.w.Node.DOCUMENT_POSITION_FOLLOWING),
    "Scan QR Code must appear before Apple Sign In"
  );
  assert.ok(
    Boolean(appleBtn.compareDocumentPosition(googleBtn) & app.w.Node.DOCUMENT_POSITION_FOLLOWING),
    "Apple Sign In must appear before Google Sign In"
  );
  assert.ok(
    Boolean(googleBtn.compareDocumentPosition(passwordBtn) & app.w.Node.DOCUMENT_POSITION_FOLLOWING),
    "URL & Password fallback must appear below OAuth"
  );

  // Account delete overlay copy accurately states immediate Remote/Tunnel teardown & Local only fallback
  const deleteCopy = app.el("account-delete-overlay").textContent;
  assert.match(deleteCopy, /stop immediately/i);
  assert.match(deleteCopy, /Local only/i);
  assert.match(deleteCopy, /local files, chats, and local Host password/i);
});

test("P849 App T2: Signed-in Binding QR preview -> confirm -> wait for Remote Ready -> single-hop /app/sessions (zero second password) + cancel + quota full + expired", async (t) => {
  const session = {
    session_token: "sess-p849",
    user_id: "usr-p849",
    provider: "apple",
    email_display: "owner@example.com",
  };
  let hostsPollCount = 0;
  let cancelCalled = false;
  let previewMode = "ok";
  const bindHostId = "h-aaaaaaaaaaaaaaaa";
  const permanentUrl = "https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com";

  const app = mountBootstrap({
    session,
    responder: (url, init) => {
      const body = init.body ? JSON.parse(init.body) : {};
      if (url.pathname === "/v1/account/bind/preview") {
        if (previewMode === "quota_full") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: bindHostId,
              host_display_name: "Studio Mac",
              expires_at: new Date(Date.now() + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 5,
              max_hosts_per_account: 5,
              quota_exceeded: true,
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            host_id: bindHostId,
            host_display_name: "Studio Mac",
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            already_owned_by_you: false,
            bound_hosts_count: 1,
            max_hosts_per_account: 5,
            quota_exceeded: false,
          }),
        };
      }
      if (url.pathname === "/v1/account/bind/cancel") {
        cancelCalled = body.bind_code === "bind-cancel-1";
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: "cancelled", host_id: bindHostId }) };
      }
      if (url.pathname === "/v1/account/bind") {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            status: "bound",
            host_id: bindHostId,
            user_id: "usr-p849",
            provider: "apple",
            email_display: "owner@example.com",
            claimed_at: new Date().toISOString(),
            bound_hosts_count: 2,
            max_hosts_per_account: 5,
            owner_changed_on_rebind: false,
          }),
        };
      }
      if (url.pathname === "/v1/account/hosts") {
        hostsPollCount += 1;
        // First call is initial mount (0 hosts); second call right after bind -> Host reaches online=true!
        const hosts =
          hostsPollCount >= 2
            ? [
                {
                  host_id: bindHostId,
                  display_name: "Studio Mac",
                  permanent_url: permanentUrl,
                  online: true,
                  bound: true,
                  remote_eligible: true,
                },
              ]
            : [];
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ hosts, bound_hosts_count: hosts.length, max_hosts_per_account: 5 }),
        };
      }
      if (url.pathname === `/v1/account/hosts/${bindHostId}/access-token`) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ access_token: "cloud-access-tok", expires_in_seconds: 900 }),
        };
      }
      if (url.origin === permanentUrl && url.pathname === "/auth/cloud-token-login") {
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ token: "dash-tok-1" }) };
      }
      if (url.origin === permanentUrl && url.pathname === "/auth/app-handoff") {
        assert.equal(body.target_path, "/app/sessions", "Bind QR completion must target /app/sessions directly");
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ code: "handoff-xyz", target_path: "/app/sessions" }),
        };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
    },
  });
  t.after(() => app.dom.window.close());
  await app.finishColdStartPushReplay();

  // 0-Host empty state shows Scan QR Code CTA
  assert.equal(app.el("my-hosts-empty").hidden, false);
  assert.ok(app.el("empty-scan-qr-btn"));

  // Simulate scanning a quota-full Binding QR via BarcodeDetector on camera click
  const futureExp = new Date(Date.now() + 600_000).toISOString();
  const bindPayloadCancel = JSON.stringify({
    type: "oysterun_account_bind",
    version: 1,
    bind_code: "bind-cancel-1",
    host_id: bindHostId,
    host_display_name: "Studio Mac",
    expires_at: futureExp,
  });

  // Wire fake camera + BarcodeDetector returning our QR payload once
  let nextScannedValue = bindPayloadCancel;
  app.w.navigator.mediaDevices = {
    getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
  };
  app.w.HTMLVideoElement.prototype.play = async () => {};
  app.w.requestAnimationFrame = (cb) => {
    void cb();
    return 1;
  };
  app.w.cancelAnimationFrame = () => {};
  app.w.BarcodeDetector = class {
    async detect() {
      const val = nextScannedValue;
      nextScannedValue = "";
      return val ? [{ rawValue: val }] : [];
    }
  };

  // Case A: Quota full -> confirm button disabled + warning visible, Cancel calls /v1/account/bind/cancel
  previewMode = "quota_full";
  app.el("empty-scan-qr-btn").click();
  await flush();
  assert.equal(app.el("account-bind-confirm-overlay").hidden, false);
  assert.equal(app.el("account-bind-confirm-btn").disabled, true, "Quota-full preview must disable Bind & Connect");
  assert.equal(app.el("account-bind-warning").hidden, false);
  app.el("account-bind-cancel-btn").click();
  await flush();
  assert.equal(cancelCalled, true, "Cancel must call POST /v1/account/bind/cancel");
  assert.equal(app.el("account-bind-confirm-overlay").hidden, true);

  // Case B: Normal preview -> confirm -> wait for Remote Ready -> direct /app/sessions navigation
  previewMode = "ok";
  nextScannedValue = JSON.stringify({
    type: "oysterun_account_bind",
    version: 1,
    bind_code: "bind-live-2",
    host_id: bindHostId,
    host_display_name: "Studio Mac",
    expires_at: futureExp,
  });
  app.el("empty-scan-qr-btn").click();
  await flush();
  assert.equal(app.el("account-bind-confirm-overlay").hidden, false);
  assert.equal(app.el("account-bind-confirm-btn").disabled, false);
  assert.equal(app.el("account-bind-host-name").textContent, "Studio Mac");

  app.el("account-bind-confirm-btn").click();
  await flush(120);
  assert.ok(
    app.getAllowedOrigins().includes(permanentUrl),
    `Must allow the bound Host origin before navigating (status=${app.el("status")?.textContent}, fetches=${JSON.stringify(app.fetches.map((f) => `${f.method} ${f.url}`))})`
  );
  const handoffFetch = app.fetches.find(
    (f) => f.url === `${permanentUrl}/auth/app-handoff` && f.method === "POST"
  );
  assert.ok(handoffFetch, "Must request /auth/app-handoff after Host reaches Remote Ready");
  assert.equal(JSON.parse(handoffFetch.body).target_path, "/app/sessions");
  assert.ok(
    app.navigationErrors.some((msg) => /navigation/i.test(msg)),
    "Must invoke top-level navigation into /app/sessions"
  );
  assert.equal(
    app.fetches.filter((f) => f.url.endsWith("/auth/login")).length,
    0,
    "One-scan Binding QR must NOT prompt for Host password"
  );
});

test("P849 App T3: Logged-out Binding QR preserves context across OAuth sign-in and auto-resumes bind preview", async (t) => {
  const futureExp = new Date(Date.now() + 600_000).toISOString();
  const bindHostId = "h-p849oauth0000001";
  let previewBindCode = null;
  const app = mountBootstrap({
    session: null,
    responder: (url, init) => {
      const body = init.body ? JSON.parse(init.body) : {};
      if (url.pathname === "/v1/account/exchange") {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            session_token: "sess-after-oauth",
            user_id: "usr-oauth",
            provider: "google",
            email_display: "bob@example.com",
            expires_at: futureExp,
          }),
        };
      }
      if (url.pathname === "/v1/account/bind/preview") {
        previewBindCode = body.bind_code;
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            host_id: bindHostId,
            host_display_name: "Bob Laptop",
            expires_at: futureExp,
            already_owned_by_you: false,
            bound_hosts_count: 0,
            max_hosts_per_account: 5,
            quota_exceeded: false,
          }),
        };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
    },
  });
  t.after(() => app.dom.window.close());
  await flush();

  let scanned = JSON.stringify({
    type: "oysterun_account_bind",
    version: 1,
    bind_code: "bind-cross-oauth",
    host_id: bindHostId,
    host_display_name: "Bob Laptop",
    expires_at: futureExp,
  });
  app.w.navigator.mediaDevices = {
    getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
  };
  app.w.HTMLVideoElement.prototype.play = async () => {};
  app.w.requestAnimationFrame = (cb) => {
    void cb();
    return 1;
  };
  app.w.cancelAnimationFrame = () => {};
  app.w.BarcodeDetector = class {
    async detect() {
      const val = scanned;
      scanned = "";
      return val ? [{ rawValue: val }] : [];
    }
  };

  // Scan while logged out -> saves pending bind context & shows banner on Welcome
  app.el("welcome-scan-qr-btn").click();
  await flush();
  assert.ok(app.w.localStorage.getItem(ACCOUNT_PENDING_BIND_KEY));
  assert.equal(app.el("pending-bind-signin-banner").hidden, false);
  assert.match(app.el("pending-bind-signin-title").textContent, /Bob Laptop/);

  // Complete Google OAuth -> auto-resumes preview & opens confirm overlay
  app.el("signin-google-btn").click();
  await flush();
  app.triggerAppUrlOpen("oysterun://auth/callback?code=google-code-123");
  await flush(40);
  assert.equal(previewBindCode, "bind-cross-oauth");
  assert.equal(app.el("account-bind-confirm-overlay").hidden, false);
  assert.equal(app.el("account-bind-host-name").textContent, "Bob Laptop");
});

test("P849 App T4: Layer-4 immediate revocation halts auto-reconnect loops, cleans revoked pairing/token/push, and refreshes My Hosts", async (t) => {
  const revokedOrigin = "https://h-revoked000000001.tunnel.oysterun.com";
  const session = {
    session_token: "sess-rev",
    user_id: "usr-rev",
    provider: "apple",
    email_display: "rev@example.com",
  };
  let myHostsFetched = 0;

  const app = mountBootstrap({
    session,
    savedTargets: [
      {
        direct_host_url: revokedOrigin,
        display_name: "Revoked Mac",
        host_id: "h-revoked000000001",
      },
    ],
    dashboardTokens: { [revokedOrigin]: "stale-dash-tok" },
    responder: (url) => {
      if (url.pathname.startsWith("/api/connectivity/listener-name/")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ host_id: "h-revoked000000001", origin: revokedOrigin }),
        };
      }
      if (url.origin === revokedOrigin && url.pathname === "/auth/app-handoff") {
        return {
          ok: false,
          status: 403,
          headers: new Headers({ "X-Oysterun-Error-Code": "account_required_for_managed_tunnel" }),
          json: async () => ({ code: "account_required_for_managed_tunnel", error: "Account binding required" }),
        };
      }
      if (url.pathname === "/v1/account/hosts") {
        myHostsFetched += 1;
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
    },
  });
  t.after(() => app.dom.window.close());

  // Flush loadPairings(), then fire cold-start push replay timeout (250ms) so restoreSavedDashboardSession runs
  await app.finishColdStartPushReplay();
  await flush(50);

  // Revoked Host must be removed from saved pairings, token cleared, push unregistered, My Hosts refreshed, ZERO 3000ms reconnect retries!
  assert.deepEqual(app.getSavedPairings(), []);
  assert.ok(app.getClearedTokenOrigins().includes(revokedOrigin));
  assert.ok(app.getPushUnregisterCalls() >= 1);
  assert.ok(myHostsFetched >= 1, "My Hosts must be refreshed on revocation");
  assert.equal(
    app.scheduledTimers.filter((t) => !t.cleared && t.delay === 3000).length,
    0,
    "Must NOT schedule 3000ms auto-reconnect retry loop after 403 revocation"
  );
  assert.equal(app.el("p449-notice-slot").hidden, false);
  assert.equal(app.el("p449-notice-box").classList.contains("is-error"), true);
  assert.match(app.el("status").textContent, /Local only|no longer bound/i);
});

test("P849 Web T5: OysterunSetupSurface Step 2B and OysterunHostAuthBoundary revocation contracts", () => {
  const setupSrc = readFileSync(
    join(chatDir, "src/oysterun/surfaces/setup/OysterunSetupSurface.tsx"),
    "utf8"
  );
  assert.match(setupSrc, /\/setup\/phone-pair\/start/);
  assert.match(setupSrc, /\/setup\/phone-pair\/status\?bind_code=/);
  assert.match(setupSrc, /Account bound, connecting remote…/);
  assert.match(setupSrc, /Generate New QR Code/);
  assert.match(setupSrc, /Sign in on this computer instead/);

  const boundarySrc = readFileSync(
    join(chatDir, "src/oysterun/OysterunHostAuthBoundary.tsx"),
    "utf8"
  );
  assert.match(boundarySrc, /OYSTERUN_REMOTE_REVOCATION_ERROR_CODES/);
  assert.match(boundarySrc, /account_required_for_managed_tunnel/);
  assert.match(boundarySrc, /reason: 'remote_revoked'/);
});

test("P849 P0-2: parseUtcTimestampMs treats naive UTC ISO strings as UTC under TZ=Asia/Taipei and never falsely expires fresh Binding QRs", async (t) => {
  assert.match(bootstrapHtml, /function parseUtcTimestampMs\(/);
  assert.doesNotMatch(
    bootstrapHtml.replace(/function parseUtcTimestampMs\([\s\S]*?\n        \}/, ""),
    /\bDate\.parse\(/,
    "All ISO timestamp parses in capacitor-bootstrap/index.html must go through parseUtcTimestampMs"
  );

  // Extract the exact parseUtcTimestampMs function from capacitor-bootstrap/index.html and run it under TZ=Asia/Taipei.
  const fnMatch = bootstrapHtml.match(/function parseUtcTimestampMs\([\s\S]*?\n        \}/);
  assert.ok(fnMatch, "parseUtcTimestampMs must be defined in capacitor-bootstrap/index.html");
  const tzProbe = execFileSync(
    process.execPath,
    [
      "-e",
      `
      ${fnMatch[0]}
      const naive = "2026-12-19T12:22:13.735527";
      const explicitZ = "2026-12-19T12:22:13.735527Z";
      const spaceSep = "2026-12-19 12:22:13.735527";
      const offsetPlus8 = "2026-12-19T20:22:13.735+08:00";
      const expected = Date.parse(explicitZ);
      const rawNaive = Date.parse(naive);
      const parsedNaive = parseUtcTimestampMs(naive);
      const parsedZ = parseUtcTimestampMs(explicitZ);
      const parsedSpace = parseUtcTimestampMs(spaceSep);
      const parsedOffset = parseUtcTimestampMs(offsetPlus8);
      console.log(JSON.stringify({ expected, rawNaive, parsedNaive, parsedZ, parsedSpace, parsedOffset }));
      `,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, TZ: "Asia/Taipei" },
    }
  );
  const parsed = JSON.parse(tzProbe.trim());
  assert.notEqual(
    parsed.rawNaive,
    parsed.expected,
    "Sanity check: under TZ=Asia/Taipei, raw Date.parse on naive ISO differs from UTC by 8 hours"
  );
  assert.equal(parsed.parsedNaive, parsed.expected, "Naive UTC ISO string must equal trailing-Z UTC timestamp");
  assert.equal(parsed.parsedZ, parsed.expected);
  assert.equal(parsed.parsedSpace, parsed.expected);
  assert.equal(parsed.parsedOffset, parsed.expected);

  // End-to-end JSDOM flow: a naive UTC expires_at 10 minutes ahead must open bind preview (NOT expire immediately).
  const naiveFutureExp = new Date(Date.now() + 600_000).toISOString().replace(/Z$/, "");
  const bindHostId = "h-p849naiveutc0001";
  let previewCalled = false;
  const app = mountBootstrap({
    session: {
      session_token: "sess-naive-utc",
      user_id: "usr-naive-utc",
      provider: "google",
      email_display: "utc@example.com",
    },
    responder: (url) => {
      if (url.pathname === "/v1/account/bind/preview") {
        previewCalled = true;
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            host_id: bindHostId,
            host_display_name: "UTC Test Host",
            expires_at: naiveFutureExp,
            already_owned_by_you: false,
            bound_hosts_count: 0,
            max_hosts_per_account: 5,
            quota_exceeded: false,
          }),
        };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
    },
  });
  t.after(() => app.dom.window.close());
  await app.finishColdStartPushReplay();

  let scanned = JSON.stringify({
    type: "oysterun_account_bind",
    version: 1,
    bind_code: "bind-naive-utc-1",
    host_id: bindHostId,
    host_display_name: "UTC Test Host",
    expires_at: naiveFutureExp,
  });
  app.w.navigator.mediaDevices = {
    getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
  };
  app.w.HTMLVideoElement.prototype.play = async () => {};
  app.w.requestAnimationFrame = (cb) => {
    void cb();
    return 1;
  };
  app.w.cancelAnimationFrame = () => {};
  app.w.BarcodeDetector = class {
    async detect() {
      const val = scanned;
      scanned = "";
      return val ? [{ rawValue: val }] : [];
    }
  };

  app.el("empty-scan-qr-btn").click();
  await flush(30);
  assert.equal(previewCalled, true, "Naive UTC expires_at 10 min in future must NOT be rejected as expired");
  assert.equal(app.el("account-bind-confirm-overlay").hidden, false);
});

test("P849 S1-A5 T5: OysterunSetupSurface checks local UTC expires_at deadline so persistent poll errors stop polling and transition to expired", async () => {
  const setupSrc = readFileSync(
    join(chatDir, "src/oysterun/surfaces/setup/OysterunSetupSurface.tsx"),
    "utf8"
  );
  // Extract and run the real TypeScript helpers via ts.transpileModule under TZ=Asia/Taipei.
  const tsMod = await import(join(chatDir, "node_modules/typescript/lib/typescript.js"));
  const ts = tsMod.default || tsMod;
  const ast = ts.createSourceFile("OysterunSetupSurface.tsx", setupSrc, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const extractFn = (name) => {
    const node = ast.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === name);
    assert.ok(node, `expected exported function ${name} in OysterunSetupSurface.tsx`);
    return node.getText(ast).replace(/^export\s+/, "");
  };
  const helperCode = ts.transpileModule(
    `${extractFn("parseUtcExpiryMs")}\n${extractFn("isStep2bBindExpiredLocally")}\nexport { parseUtcExpiryMs, isStep2bBindExpiredLocally };`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }
  ).outputText;

  // Verify UTC-safe parsing under TZ=Asia/Taipei (naive UTC ISO must NOT appear 8h expired).
  const probe = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
      const mod = await import("data:text/javascript;base64,${Buffer.from(helperCode).toString("base64")}");
      const futureMs = Date.now() + 600_000;
      const isoZ = new Date(futureMs).toISOString();
      const isoNaive = isoZ.replace(/Z$/, "");
      const parsedZ = mod.parseUtcExpiryMs(isoZ, 600, futureMs - 600_000);
      const parsedNaive = mod.parseUtcExpiryMs(isoNaive, 600, futureMs - 600_000);
      const beforeExpired = mod.isStep2bBindExpiredLocally(parsedNaive, false, futureMs - 1000);
      const atExpired = mod.isStep2bBindExpiredLocally(parsedNaive, false, futureMs);
      const boundPastDeadline = mod.isStep2bBindExpiredLocally(parsedNaive, true, futureMs + 5000);
      console.log(JSON.stringify({ expected: Date.parse(isoZ), parsedZ, parsedNaive, beforeExpired, atExpired, boundPastDeadline }));
      `,
    ],
    { encoding: "utf8", env: { ...process.env, TZ: "Asia/Taipei" } }
  );
  const res = JSON.parse(probe.trim());
  assert.equal(res.parsedZ, res.expected);
  assert.equal(res.parsedNaive, res.expected, "Naive UTC expires_at must parse as UTC in non-UTC timezones");
  assert.equal(res.beforeExpired, false, "must not expire locally before deadline");
  assert.equal(res.atExpired, true, "must expire locally at/after expires_at under persistent poll failures");
  assert.equal(res.boundPastDeadline, false, "already-bound Host waiting for remote_ready must not spuriously expire QR");

  // Verify pollOnce wiring in OysterunSetupSurface.tsx checks local expires_at both before and after failed fetches
  // and emits standard P449 notice + stops timer on expiry.
  const pollBlockStart = setupSrc.indexOf("const expireLocallyIfPastDeadline");
  assert.ok(pollBlockStart > 0, "OysterunSetupSurface must define expireLocallyIfPastDeadline()");
  const pollBlock = setupSrc.slice(pollBlockStart, setupSrc.indexOf("} catch (err) {", pollBlockStart));
  assert.match(pollBlock, /isStep2bBindExpiredLocally\(bindExpiresAtMs,\s*sawBound\)/);
  assert.match(pollBlock, /stopStep2bPolling\(\);\s*setStep2bState\('expired'\);/);
  assert.match(pollBlock, /showOysterunShellNotice\(\s*'Pairing QR code expired\. Generate a new QR code to pair your phone\.',\s*\{\s*error:\s*true,\s*dedupeKey:\s*'setup-phone-pair-expired'\s*\}\s*\)/);
  const beforeFetchIdx = pollBlock.indexOf("if (expireLocallyIfPastDeadline()) return;");
  const fetchIdx = pollBlock.indexOf("await fetch(");
  const afterCatchIdx = pollBlock.indexOf("if (expireLocallyIfPastDeadline()) return;", fetchIdx);
  const nextTimerIdx = pollBlock.indexOf("step2bPollTimerRef.current = window.setTimeout(", afterCatchIdx);
  assert.ok(beforeFetchIdx > 0 && beforeFetchIdx < fetchIdx, "pollOnce must guard local expiry before fetch");
  assert.ok(afterCatchIdx > fetchIdx && afterCatchIdx < nextTimerIdx, "pollOnce must guard local expiry after failed/pending fetch before scheduling next timer");
});

test("P849 S0-A3 T6 (UAT-11 Ledger 4): Web AuthBoundary and Capacitor App treat connectivity_route_suspended as Host suspension revocation", () => {
  const authBoundarySrc = readFileSync(
    join(chatDir, "src/oysterun/OysterunHostAuthBoundary.tsx"),
    "utf8"
  );
  assert.match(
    authBoundarySrc,
    /'connectivity_route_suspended'/,
    "OysterunHostAuthBoundary.tsx must include connectivity_route_suspended in OYSTERUN_REMOTE_REVOCATION_ERROR_CODES"
  );
  assert.match(
    bootstrapHtml,
    /'connectivity_route_suspended'/,
    "capacitor-bootstrap/index.html must include connectivity_route_suspended in REMOTE_REVOCATION_ERROR_CODES"
  );
  assert.match(
    bootstrapHtml,
    /code === 'host_abuse_suspended' \|\| code === 'connectivity_route_suspended'/,
    "capacitor-bootstrap/index.html must show suspended copy for connectivity_route_suspended"
  );
  assert.match(
    bootstrapHtml,
    /if \(headerCode && !\/\^http_\\d\{3\}\$\/i\.test\(headerCode\)\) return headerCode;/,
    "capacitor-bootstrap/index.html extractResponseErrorCode must treat generic http_403 header as fallback-only"
  );
  assert.match(
    bootstrapHtml,
    /host\.suspension === 'host_abuse_suspended' \|\|\s*host\.suspension === 'connectivity_route_suspended'/,
    "capacitor-bootstrap/index.html My Hosts must mark connectivity_route_suspended hosts as suspended"
  );
});

test("P849 S0-UAT11 T7: loadMyHosts 403 account_suspended (even with X-Oysterun-Error-Code: http_403) clears session & saved reconnect targets without offline fallback", async (t) => {
  const activeOrigin = "https://h-suspacct00000001.tunnel.oysterun.com";
  const session = {
    session_token: "sess-suspended-acct",
    user_id: "usr-suspended-acct",
    provider: "google",
    email_display: "suspended@example.com",
  };

  let myHostsCalls = 0;
  const app = mountBootstrap({
    session,
    savedTargets: [
      {
        direct_host_url: activeOrigin,
        display_name: "Suspended User Mac",
        host_id: "h-suspacct00000001",
      },
    ],
    dashboardTokens: { [activeOrigin]: "stale-acct-dash-tok" },
    responder: (url) => {
      if (url.pathname === "/v1/account/hosts") {
        myHostsCalls += 1;
        return {
          ok: false,
          status: 403,
          headers: new Headers({ "X-Oysterun-Error-Code": "http_403" }),
          json: async () => ({ detail: "account_suspended" }),
        };
      }
      if (url.pathname.startsWith("/api/connectivity/listener-name/")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ host_id: "h-suspacct00000001", origin: activeOrigin }),
        };
      }
      if (url.origin === activeOrigin && url.pathname === "/auth/app-handoff") {
        return {
          ok: false,
          status: 401,
          headers: new Headers(),
          json: async () => ({ error: "Authentication required" }),
        };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
    },
  });
  t.after(() => app.dom.window.close());

  app.w.localStorage.setItem(
    "oysterun.account.active_host.v1",
    JSON.stringify({
      host_id: "h-suspacct00000001",
      origin: activeOrigin,
      saved_origin: activeOrigin,
      cloud_origin: "https://api.oysterun.com",
    })
  );

  await app.finishColdStartPushReplay();
  await flush(60);

  assert.ok(myHostsCalls >= 1, "Expected GET /v1/account/hosts to be called");

  // Account session and active/saved remote Host targets MUST be cleared.
  assert.equal(
    app.w.localStorage.getItem(ACCOUNT_SESSION_KEY),
    null,
    "403 account_suspended must clear account session"
  );
  assert.equal(
    app.w.localStorage.getItem("oysterun.account.active_host.v1"),
    null,
    "403 account_suspended must clear active remote Host target"
  );
  assert.deepEqual(
    app.getSavedPairings(),
    [],
    "403 account_suspended must remove active remote Host from saved pairings"
  );
  assert.ok(
    app.getClearedTokenOrigins().includes(activeOrigin),
    "403 account_suspended must clear saved dashboard token"
  );

  // Status MUST show suspended notice, NOT offline fallback and NOT Retry My Hosts.
  const statusText = app.el("status").textContent || "";
  assert.match(statusText, /account has been suspended/i, `Expected suspended notice, got: ${statusText}`);
  assert.doesNotMatch(statusText, /cannot be reached/i, "Must NOT misclassify 403 account_suspended as Cloud unreachable");
  assert.doesNotMatch(
    app.el("manual-back-label").textContent || "",
    /Retry My Hosts/i,
    "Must NOT show Retry My Hosts after 403 account_suspended"
  );
  assert.equal(
    app.el("p449-notice-box").classList.contains("is-error"),
    true,
    "Suspended notice must render as error notice"
  );
  assert.equal(
    app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 3000).length,
    0,
    "Must NOT schedule 3000ms auto-reconnect timers after account_suspended"
  );
});

test("P849 Case1 c-12 T8: Expired pairing QR uses standard P449 showOysterunShellNotice only, preserves Generate New QR Code, adds no extra controls, and keeps cancelled scoped", () => {
  const setupSrc = readFileSync(
    join(chatDir, "src/oysterun/surfaces/setup/OysterunSetupSurface.tsx"),
    "utf8"
  );
  assert.match(
    setupSrc,
    /showOysterunShellNotice\(\s*'Pairing QR code expired\. Generate a new QR code to pair your phone\.',\s*\{\s*error:\s*true,\s*dedupeKey:\s*'setup-phone-pair-expired'\s*\}\s*\)/
  );
  assert.match(setupSrc, /resolveOysterunShellNotice\('setup-phone-pair-expired'\)/);

  const expiredBranchStart = setupSrc.indexOf("data-oysterun-setup-pair-expired={step2bState}");
  assert.ok(expiredBranchStart > 0, "Step 2B must keep data-oysterun-setup-pair-expired container");
  const expiredBranchEnd = setupSrc.indexOf(") : step2bQr?.qr_svg_data_uri ?", expiredBranchStart);
  assert.ok(expiredBranchEnd > expiredBranchStart);
  const expiredBranch = setupSrc.slice(expiredBranchStart, expiredBranchEnd);

  assert.doesNotMatch(
    expiredBranch,
    /Pairing QR code expired/,
    "Expired pairing card must NOT duplicate 'Pairing QR code expired' inline (P449 notice only)"
  );
  assert.doesNotMatch(
    expiredBranch,
    /id="setup-open-account-remote-btn"/,
    "Expired/cancelled branch must NOT add unrequested sign-in button absent from base"
  );
  assert.match(
    expiredBranch,
    /step2bState === 'cancelled'/,
    "Cancelled state keeps its base inline copy scoped"
  );
  assert.match(expiredBranch, /id="setup-pair-regenerate-btn"/);
  assert.match(expiredBranch, /Generate New QR Code/);
});

test("P849 Case1 c-13/c-17 T9: Real guard wrapper + feed controller stale-probe/cookie-only/health safety, neutral generic 403 HTML vs authoritative suspension, and trusted Managed Web /account/status exit", async () => {
  const {
    isManagedHostUnavailableResponse,
    isManagedHostSuspendedHtmlResponse,
  } = await import("../../connectivity/managed-host-unavailable-response.mjs");
  const { createHostNotificationFeedController } = await import(
    "../../web/src/host-notification-feed.mjs"
  );
  const tsMod = await import(join(chatDir, "node_modules/typescript/lib/typescript.js"));
  const ts = tsMod.default || tsMod;

  // 1. Transpile and EXECUTE the real evaluateManagedFeedReconnectRevocation + createManagedFeedRevocationGuard
  //    from OysterunHostClient.ts.
  const hostClientSrc = readFileSync(join(chatDir, "src/oysterun/OysterunHostClient.ts"), "utf8");
  const clientAst = ts.createSourceFile("OysterunHostClient.ts", hostClientSrc, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const getClientDecl = (name) => {
    for (const stmt of clientAst.statements) {
      if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === name) {
        return stmt.getText(clientAst).replace(/^export\s+/, "");
      }
      if (ts.isVariableStatement(stmt)) {
        const match = stmt.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === name);
        if (match) return stmt.getText(clientAst).replace(/^export\s+/, "");
      }
    }
    throw new Error(`Missing declaration ${name} in OysterunHostClient.ts`);
  };
  const evalModuleTs = `
    const isManagedHostSuspendedHtmlResponse = globalThis.__testSuspendedHtmlCheck;
    const normalizeOysterunCloudStage = (s) => {
      const v = String(s || 'prod').trim().toLowerCase();
      return v === 'beta' || v === 'dev' ? v : 'prod';
    };
    ${getClientDecl("HOST_CLIENT_REVOCATION_CODES")}
    ${getClientDecl("extractClientRevocationCode")}
    ${getClientDecl("evaluateManagedFeedReconnectRevocation")}
    ${getClientDecl("createManagedFeedRevocationGuard")}
    export { evaluateManagedFeedReconnectRevocation, createManagedFeedRevocationGuard };
  `;
  const evalModuleJs = ts.transpileModule(evalModuleTs, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  globalThis.__testSuspendedHtmlCheck = isManagedHostSuspendedHtmlResponse;
  const { evaluateManagedFeedReconnectRevocation, createManagedFeedRevocationGuard } = await import(
    `data:text/javascript;base64,${Buffer.from(evalModuleJs).toString("base64")}`
  );
  delete globalThis.__testSuspendedHtmlCheck;

  const abuseHtml = `<!doctype html><html lang="en"><title>Address suspended | Oysterun</title><main><h1>This address is suspended</h1></main></html>`;
  const unavailableHtml = `<!doctype html><html><meta name="oysterun-route-state" content="host-unavailable"></html>`;
  assert.equal(
    await isManagedHostUnavailableResponse(
      new Response(unavailableHtml, { status: 404, headers: { "content-type": "text/html; charset=utf-8" } })
    ),
    true
  );

  const presenceConfig = {
    host_id: "h-case1test0000001",
    cloud_api_url: "https://api.oysterun.com",
    cloud_api_stage: "prod",
  };
  const installationIdentity = {
    installation_id: "inst-case1-001",
    installation_credential: "cred-case1-001",
  };

  // (a) Unbind/delete with lost WS frame + generic HAProxy 403 abuse-suspended.html + Cloud []
  //     -> immediate revocation with NEUTRAL code (MUST NOT mislabel as suspension!)
  const genericHtmlUnbindDecision = await evaluateManagedFeedReconnectRevocation({
    managedTransportEnabled: true,
    token: "dash-tok",
    presenceConfig,
    installationIdentity,
    hadPriorPairing: true,
    fetchImpl: async (url) => {
      if (String(url) === "/auth/status") {
        return new Response(abuseHtml, { status: 403, headers: { "content-type": "text/html; charset=utf-8" } });
      }
      return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  assert.deepEqual(genericHtmlUnbindDecision, {
    action: "revoked",
    code: "connectivity_credential_revoked",
    source: "feed_reconnect_probe",
  });

  // (a2) Generic HAProxy 403 abuse-suspended.html on plain Managed Web (no Cloud installation identity)
  //      -> immediate revocation with NEUTRAL code (still exits immediately to /account/status, 0 reconnects!)
  const webGenericHtmlDecision = await evaluateManagedFeedReconnectRevocation({
    managedTransportEnabled: true,
    token: "dash-tok",
    presenceConfig,
    installationIdentity: null,
    hadPriorPairing: false,
    fetchImpl: async () =>
      new Response(abuseHtml, { status: 403, headers: { "content-type": "text/html; charset=utf-8" } }),
  });
  assert.deepEqual(webGenericHtmlDecision, {
    action: "revoked",
    code: "connectivity_credential_revoked",
    source: "feed_reconnect_probe",
  });

  // (a3) Generic HAProxy 403 abuse-suspended.html + authoritative Cloud 403 account_suspended
  //      -> authoritative suspension code WINS and preserves real suspension notice!
  const confirmedCloudSuspDecision = await evaluateManagedFeedReconnectRevocation({
    managedTransportEnabled: true,
    token: "dash-tok",
    presenceConfig,
    installationIdentity,
    hadPriorPairing: true,
    fetchImpl: async (url) => {
      if (String(url) === "/auth/status") {
        return new Response(abuseHtml, { status: 403, headers: { "content-type": "text/html; charset=utf-8" } });
      }
      return new Response(JSON.stringify({ detail: "account_suspended" }), {
        status: 403,
        headers: { "content-type": "application/json", "X-Oysterun-Error-Code": "http_403" },
      });
    },
  });
  assert.deepEqual(confirmedCloudSuspDecision, {
    action: "revoked",
    code: "account_suspended",
    source: "cloud_pairing_probe",
  });

  // (a4) Explicit authoritative suspension header/body on /auth/status takes priority over HTML!
  const explicitHostSuspDecision = await evaluateManagedFeedReconnectRevocation({
    managedTransportEnabled: true,
    token: "dash-tok",
    presenceConfig,
    installationIdentity,
    hadPriorPairing: true,
    fetchImpl: async () =>
      new Response(abuseHtml, {
        status: 403,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "X-Oysterun-Error-Code": "host_abuse_suspended",
        },
      }),
  });
  assert.deepEqual(explicitHostSuspDecision, {
    action: "revoked",
    code: "host_abuse_suspended",
    source: "feed_reconnect_probe",
  });

  // (b) Close-before-frame + 404 host-unavailable + real paired-only Cloud GET /api/host-installations returning []
  //     WITH prior pairing evidence -> revoked with neutral connectivity_credential_revoked
  const unbindDecision = await evaluateManagedFeedReconnectRevocation({
    managedTransportEnabled: true,
    token: "dash-tok",
    presenceConfig,
    installationIdentity,
    hadPriorPairing: true,
    fetchImpl: async (url) => {
      if (String(url) === "/auth/status") {
        return new Response(unavailableHtml, { status: 404, headers: { "content-type": "text/html" } });
      }
      assert.equal(String(url), "https://api.oysterun.com/api/host-installations");
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  assert.deepEqual(unbindDecision, {
    action: "revoked",
    code: "connectivity_credential_revoked",
    source: "cloud_pairing_probe",
  });

  // (c) Normal offline / Host restart: 404 host-unavailable + Cloud returns paired row -> reconnect (pure, pairingObserved=true)
  const offlineDecision = await evaluateManagedFeedReconnectRevocation({
    managedTransportEnabled: true,
    token: "dash-tok",
    presenceConfig,
    installationIdentity,
    hadPriorPairing: true,
    fetchImpl: async (url) => {
      if (String(url) === "/auth/status") {
        return new Response(unavailableHtml, { status: 404, headers: { "content-type": "text/html" } });
      }
      return new Response(
        JSON.stringify([
          {
            host_id: presenceConfig.host_id,
            installation_id: installationIdentity.installation_id,
            status: "paired",
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    },
  });
  assert.deepEqual(offlineDecision, { action: "reconnect", pairingObserved: true });

  // (d) Never-paired installation (hadPriorPairing: false): 404 + [] -> reconnect (NO false logout!)
  const neverPairedDecision = await evaluateManagedFeedReconnectRevocation({
    managedTransportEnabled: true,
    token: "dash-tok",
    presenceConfig,
    installationIdentity,
    hadPriorPairing: false,
    fetchImpl: async (url) => {
      if (String(url) === "/auth/status") {
        return new Response(unavailableHtml, { status: 404, headers: { "content-type": "text/html" } });
      }
      return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  assert.deepEqual(neverPairedDecision, { action: "reconnect", pairingObserved: false });

  // (e) 404-only with no installation identity -> reconnect (NO 404-only logout!)
  const bare404Decision = await evaluateManagedFeedReconnectRevocation({
    managedTransportEnabled: true,
    token: "dash-tok",
    presenceConfig,
    installationIdentity: null,
    hadPriorPairing: false,
    fetchImpl: async () =>
      new Response(unavailableHtml, { status: 404, headers: { "content-type": "text/html" } }),
  });
  assert.deepEqual(bare404Decision, { action: "reconnect", pairingObserved: false });

  // (f) Site-only suspension (/auth/status returns 200 OK while only /sites/ is blocked) -> reconnect!
  const siteOnlyDecision = await evaluateManagedFeedReconnectRevocation({
    managedTransportEnabled: true,
    token: "dash-tok",
    presenceConfig,
    installationIdentity,
    hadPriorPairing: true,
    fetchImpl: async () => new Response(JSON.stringify({ authenticated: true }), { status: 200 }),
  });
  assert.deepEqual(siteOnlyDecision, { action: "reconnect" });

  // 2. Real createManagedFeedRevocationGuard + createHostNotificationFeedController wired together
  //    with deferred responses, cookie-only & token sign-in transitions, and side-effect assertions!
  let wsOpenCount = 0;
  let lastSocket = null;
  const scheduled = [];
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor() {
      wsOpenCount += 1;
      this.readyState = FakeWebSocket.OPEN;
      lastSocket = this;
    }
    close() {
      this.readyState = 3;
    }
  }
  const createDeferred = () => {
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  let signedOut = false;
  let signInEpoch = 1;
  let currentToken = undefined; // Cookie-only session (scope stays "...:cookie" across logout+re-login!)
  let currentScope = () => `https://h-case1test0000001.tunnel.oysterun.com:${currentToken || "cookie"}`;
  let priorPairingRecorded = true;
  let recordPairingCount = 0;
  let clearPairingCount = 0;
  const revokedAnnouncements = [];
  const authRejectedAnnouncements = [];
  let transportCloseCount = 0;
  let fetchCallCount = 0;
  let nextFetchHandler = null;

  let feed;
  const guard = createManagedFeedRevocationGuard({
    isSignedOut: () => signedOut,
    getSignInEpoch: () => signInEpoch,
    getScope: currentScope,
    getToken: () => currentToken,
    isManagedTransportEnabled: () => true,
    getPresenceConfig: () => presenceConfig,
    loadInstallationIdentity: async () => installationIdentity,
    hasPriorPairing: () => priorPairingRecorded,
    recordPriorPairing: () => {
      recordPairingCount += 1;
      priorPairingRecorded = true;
    },
    clearPriorPairing: () => {
      clearPairingCount += 1;
      priorPairingRecorded = false;
    },
    announceRevoked: (code, source) => {
      revokedAnnouncements.push({ code, source });
      feed.disconnect();
      transportCloseCount += 1;
    },
    announceAuthRejected: (status) => {
      authRejectedAnnouncements.push(status);
    },
    evaluateRevocation: (opts) =>
      evaluateManagedFeedReconnectRevocation({
        ...opts,
        fetchImpl: async (url, init) => {
          fetchCallCount += 1;
          return nextFetchHandler(String(url), init);
        },
      }),
  });

  feed = createHostNotificationFeedController({
    pathname: "/sessions/collection/stream",
    payloadType: "sessions.collection.changed",
    onPayload: () => {},
    onBeforeReconnect: guard.onBeforeReconnect,
    onBeforeReconnectDecision: guard.onBeforeReconnectDecision,
    getToken: () => currentToken,
    WebSocketCtor: FakeWebSocket,
    getLocation: () => ({ protocol: "https:", host: "h-case1test0000001.tunnel.oysterun.com" }),
    setTimeoutImpl: (fn, ms) => {
      const id = scheduled.length + 1;
      scheduled.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeoutImpl: (id) => {
      const item = scheduled.find((entry) => entry.id === id);
      if (item) item.cleared = true;
    },
  });

  const waitTurn = async () => {
    await flush(40);
    await new Promise((r) => setTimeout(r, 15));
    await flush(40);
  };

  // (2a) Disconnect right after close BEFORE microtask runs -> NO stale guard even starts!
  feed.connect();
  assert.equal(wsOpenCount, 1);
  lastSocket.onclose();
  feed.disconnect();
  await waitTurn();
  assert.equal(fetchCallCount, 0, "Stale guard must NOT start after disconnect()");

  // (2b) Cookie-only stale probe with deferred 403 (old probe pending -> logout -> new cookie-only login ->
  //      signedOut is false again and scope is STILL "...:cookie" -> old 403 arrives):
  //      MUST NOT announce revocation/logout, MUST NOT close new socket/transport, MUST NOT clear pairing!
  feed.connect();
  assert.equal(wsOpenCount, 2);
  const deferredOld403 = createDeferred();
  nextFetchHandler = (url) => {
    assert.equal(url, "/auth/status");
    return deferredOld403.promise;
  };
  lastSocket.onclose();
  assert.equal(feed.status().reconnect_guard_pending, true);
  // While probe is pending, resume(), connect(), and handleManagedHostStatus(available) MUST NOT bypass!
  assert.equal(feed.resume(), false, "resume() must not bypass in-flight guard");
  assert.equal(feed.connect(), false, "connect() must not bypass in-flight guard");
  feed.handleManagedHostStatus({ managed_host_unavailable: false });
  assert.equal(wsOpenCount, 2, "handleManagedHostStatus(available) must not bypass in-flight guard");
  await waitTurn();
  assert.equal(fetchCallCount, 1);

  // User logs out and signs in again with a cookie-only session (signedOut=false, same "...:cookie" scope!)
  signedOut = true;
  signInEpoch += 1;
  feed.disconnect();
  signedOut = false;
  signInEpoch += 1;
  feed.connect();
  assert.equal(wsOpenCount, 3);
  const cookieNewSessionSocket = lastSocket;

  // Now the old deferred 403 resolves with authoritative account_suspended!
  deferredOld403.resolve(
    new Response(JSON.stringify({ code: "account_suspended" }), {
      status: 403,
      headers: { "content-type": "application/json" },
    })
  );
  await waitTurn();
  assert.equal(revokedAnnouncements.length, 0, "Stale 403 must NOT announce revocation on new cookie-only sign-in");
  assert.equal(authRejectedAnnouncements.length, 0, "Stale 403 must NOT announce auth rejection");
  assert.equal(clearPairingCount, 0, "Stale 403 must NOT clear pairing state");
  assert.equal(recordPairingCount, 0, "Stale 403 must NOT write pairing state");
  assert.equal(transportCloseCount, 0, "Stale 403 must NOT close new transport");
  assert.equal(feed.status().enabled, true, "New cookie-only sign-in feed must remain enabled");
  assert.equal(cookieNewSessionSocket.readyState, FakeWebSocket.OPEN, "New socket must remain OPEN");

  // (2c) Stale probe with deferred Cloud [] (disappeared pairing) AND deferred Cloud [paired] on new login:
  //      MUST NOT clear pairing, MUST NOT write stale pairing, MUST NOT tear down new session!
  const deferredOldEmptyCloud = createDeferred();
  nextFetchHandler = (url) => {
    if (url === "/auth/status") {
      return Promise.resolve(new Response(unavailableHtml, { status: 404, headers: { "content-type": "text/html" } }));
    }
    return deferredOldEmptyCloud.promise;
  };
  cookieNewSessionSocket.onclose();
  await waitTurn();
  // New sign-in before deferred Cloud [] resolves
  signedOut = true;
  signInEpoch += 1;
  feed.disconnect();
  signedOut = false;
  signInEpoch += 1;
  feed.connect();
  assert.equal(wsOpenCount, 4);
  const thirdSessionSocket = lastSocket;
  deferredOldEmptyCloud.resolve(
    new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } })
  );
  await waitTurn();
  assert.equal(revokedAnnouncements.length, 0, "Stale Cloud [] must NOT announce revocation");
  assert.equal(clearPairingCount, 0, "Stale Cloud [] must NOT clear pairing");
  assert.equal(thirdSessionSocket.readyState, FakeWebSocket.OPEN);

  const deferredOldPairedCloud = createDeferred();
  nextFetchHandler = (url) => {
    if (url === "/auth/status") {
      return Promise.resolve(new Response(unavailableHtml, { status: 404, headers: { "content-type": "text/html" } }));
    }
    return deferredOldPairedCloud.promise;
  };
  thirdSessionSocket.onclose();
  await waitTurn();
  signedOut = true;
  signInEpoch += 1;
  feed.disconnect();
  signedOut = false;
  signInEpoch += 1;
  feed.connect();
  assert.equal(wsOpenCount, 5);
  const fourthSessionSocket = lastSocket;
  deferredOldPairedCloud.resolve(
    new Response(
      JSON.stringify([
        {
          host_id: presenceConfig.host_id,
          installation_id: installationIdentity.installation_id,
          status: "paired",
        },
      ]),
      { status: 200, headers: { "content-type": "application/json" } }
    )
  );
  await waitTurn();
  assert.equal(recordPairingCount, 0, "Stale Cloud [paired] must NOT write pairing on newer sign-in");
  assert.equal(fourthSessionSocket.readyState, FakeWebSocket.OPEN);

  // (2d) Current probe: unbind/delete with lost WS frame + generic HAProxy 403 abuse-suspended.html + Cloud []
  //      -> applies decision cleanly: neutral revocation, clears pairing, closes transport, 0 WS retries!
  const deferredCurrentUnbind = createDeferred();
  nextFetchHandler = (url) => {
    if (url === "/auth/status") {
      return Promise.resolve(
        new Response(abuseHtml, { status: 403, headers: { "content-type": "text/html; charset=utf-8" } })
      );
    }
    return deferredCurrentUnbind.promise;
  };
  fourthSessionSocket.onclose();
  await waitTurn();
  deferredCurrentUnbind.resolve(
    new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } })
  );
  await waitTurn();
  assert.equal(revokedAnnouncements.length, 1);
  assert.deepEqual(revokedAnnouncements[0], {
    code: "connectivity_credential_revoked",
    source: "feed_reconnect_probe",
  });
  assert.equal(clearPairingCount, 1);
  assert.equal(transportCloseCount, 1);
  assert.equal(wsOpenCount, 5, "Revocation must produce ZERO WebSocket retries");
  assert.equal(feed.status().enabled, false);
  assert.equal(feed.status().reconnect_scheduled, false);

  // (2e) Current probe: normal offline recovery (404 + Cloud [paired]) records pairing & reconnects cleanly!
  signInEpoch += 1;
  feed.connect();
  assert.equal(wsOpenCount, 6);
  const offlineSocket = lastSocket;
  nextFetchHandler = (url) => {
    if (url === "/auth/status") {
      return Promise.resolve(new Response(unavailableHtml, { status: 404, headers: { "content-type": "text/html" } }));
    }
    return Promise.resolve(
      new Response(
        JSON.stringify([
          {
            host_id: presenceConfig.host_id,
            installation_id: installationIdentity.installation_id,
            status: "paired",
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
  };
  offlineSocket.onclose();
  await waitTurn();
  assert.equal(recordPairingCount, 1, "Current offline recovery records observed pairing");
  assert.equal(revokedAnnouncements.length, 1, "Normal offline must NOT announce revocation");
  assert.equal(feed.status().reconnect_scheduled, true);
  const pendingTimer = scheduled.find((item) => !item.cleared);
  assert.ok(pendingTimer);
  pendingTimer.fn();
  assert.equal(wsOpenCount, 7, "Normal offline reconnects after approved guard");
  feed.close();

  // 3. Real managed-host-browser.mjs waitForManagedHostAvailability() (/health) tests:
  //    (a) Stale pending /health 403 after invalidateManagedHostAvailabilityProbes() CANNOT announce revocation;
  //    (b) Current /health generic 403 abuse-suspended.html -> neutral connectivity_credential_revoked (NOT suspension!);
  //    (c) Current /health explicit authoritative suspension code -> preserves exact suspension code!
  const prevWindow = globalThis.window;
  const prevLocalStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const prevDispatchEvent = globalThis.dispatchEvent;
  const prevDocument = globalThis.document;
  try {
    const store = new Map();
    const fakeStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    const dispatchedHealthEvents = [];
    let healthFetchImpl = async () => new Response(JSON.stringify({ ok: true }), { status: 200 });
    globalThis.localStorage = fakeStorage;
    globalThis.document = {
      getElementById: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
      visibilityState: "visible",
    };
    globalThis.window = {
      location: {
        href: "https://h-case1test0000001.tunnel.oysterun.com/app/sessions",
        origin: "https://h-case1test0000001.tunnel.oysterun.com",
        hostname: "h-case1test0000001.tunnel.oysterun.com",
        protocol: "https:",
      },
      localStorage: fakeStorage,
      fetch: (...args) => healthFetchImpl(...args),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: (ev) => {
        dispatchedHealthEvents.push(ev);
        return true;
      },
    };
    globalThis.dispatchEvent = (ev) => {
      dispatchedHealthEvents.push(ev);
      return true;
    };
    globalThis.fetch = (...args) => healthFetchImpl(...args);

    const mhbUrl = new URL("../../connectivity/managed-host-browser.mjs", import.meta.url);
    const mhb = await import(`${mhbUrl.href}?t9=${Date.now()}`);
    const conn = mhb.getManagedHostBrowserConnection();
    assert.equal(conn.status().managed_transport_enabled, true);

    // (3a) Pending /health invalidated by cookie-only logout+re-login -> stale 403 MUST NOT fire event or close!
    const deferredHealth = createDeferred();
    healthFetchImpl = () => deferredHealth.promise;
    const staleHealthPromise = mhb.waitForManagedHostAvailability();
    mhb.invalidateManagedHostAvailabilityProbes();
    deferredHealth.resolve(
      new Response(JSON.stringify({ detail: "account_suspended" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      })
    );
    assert.equal(await staleHealthPromise, false);
    assert.equal(dispatchedHealthEvents.length, 0, "Stale pending /health 403 must NOT announce revocation");
    assert.equal(conn.closed, false, "Stale pending /health 403 must NOT close active connection");

    // (3b) Current /health generic HAProxy 403 abuse-suspended.html -> NEUTRAL connectivity_credential_revoked!
    healthFetchImpl = async () =>
      new Response(abuseHtml, { status: 403, headers: { "content-type": "text/html; charset=utf-8" } });
    assert.equal(await mhb.waitForManagedHostAvailability(), false);
    assert.equal(dispatchedHealthEvents.length, 1);
    assert.equal(dispatchedHealthEvents[0].type, mhb.OYSTERUN_MANAGED_REMOTE_REVOKED_EVENT);
    assert.equal(
      dispatchedHealthEvents[0].detail.code,
      "connectivity_credential_revoked",
      "Generic /health 403 abuse-suspended.html must dispatch neutral revocation, NOT suspension"
    );
    assert.equal(conn.closed, true);

    // (3c) Fresh module instance: current /health explicit authoritative suspension code wins over HTML!
    const mhb2 = await import(`${mhbUrl.href}?t9b=${Date.now()}`);
    const conn2 = mhb2.getManagedHostBrowserConnection();
    healthFetchImpl = async () =>
      new Response(JSON.stringify({ detail: "connectivity_route_suspended" }), {
        status: 403,
        headers: { "content-type": "application/json", "X-Oysterun-Error-Code": "http_403" },
      });
    assert.equal(await mhb2.waitForManagedHostAvailability(), false);
    assert.equal(dispatchedHealthEvents.length, 2);
    assert.equal(
      dispatchedHealthEvents[1].detail.code,
      "connectivity_route_suspended",
      "Explicit authoritative /health suspension code must be preserved"
    );
    assert.equal(conn2.closed, true);
    await conn.close();
    await conn2.close();
  } finally {
    globalThis.window = prevWindow;
    globalThis.localStorage = prevLocalStorage;
    globalThis.fetch = prevFetch;
    globalThis.dispatchEvent = prevDispatchEvent;
    globalThis.document = prevDocument;
  }

  // 4. Transpile and EXECUTE real OysterunHostAuthBoundary trusted Managed Web /account/status exit,
  //    generic HAProxy 403 HTML (neutral) vs authoritative suspension code priority, and notice copy.
  const authBoundarySrc = readFileSync(
    join(chatDir, "src/oysterun/OysterunHostAuthBoundary.tsx"),
    "utf8"
  );
  const authAst = ts.createSourceFile("OysterunHostAuthBoundary.tsx", authBoundarySrc, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const getAuthDecl = (name) => {
    for (const stmt of authAst.statements) {
      if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === name) {
        return stmt.getText(authAst).replace(/^export\s+/, "");
      }
      if (ts.isVariableStatement(stmt)) {
        const match = stmt.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === name);
        if (match) return stmt.getText(authAst).replace(/^export\s+/, "");
      }
    }
    throw new Error(`Missing declaration ${name} in OysterunHostAuthBoundary.tsx`);
  };
  const authModuleTs = `
    const document = { getElementById: () => null };
    const window = { location: { href: 'https://h-case1test0000001.tunnel.oysterun.com/app/sessions' } };
    ${getAuthDecl("HOST_SESSION_REMOTE_REVOKED_NOTICE_COPY")}
    ${getAuthDecl("HOST_SESSION_SUSPENDED_NOTICE_COPY")}
    ${getAuthDecl("HOST_SESSION_ACCOUNT_SUSPENDED_NOTICE_COPY")}
    ${getAuthDecl("HOST_SESSION_ACCOUNT_DELETED_NOTICE_COPY")}
    ${getAuthDecl("DEFAULT_MANAGED_TUNNEL_DOMAIN")}
    ${getAuthDecl("DEFAULT_TRUSTED_CLOUD_API_ORIGIN")}
    ${getAuthDecl("OYSTERUN_REMOTE_REVOCATION_ERROR_CODES")}
    ${getAuthDecl("formatHostSessionRemoteRevokedNotice")}
    ${getAuthDecl("isTrustedManagedCloudOrigin")}
    ${getAuthDecl("isManagedWebBrowserHostname")}
    ${getAuthDecl("readTrustedHostDocumentJsonString")}
    ${getAuthDecl("resolveTrustedWebMyHostsExitUrl")}
    ${getAuthDecl("extractRemoteRevocationCode")}
    ${getAuthDecl("decideOysterunDashboardAuthentication")}
    export {
      formatHostSessionRemoteRevokedNotice,
      isTrustedManagedCloudOrigin,
      resolveTrustedWebMyHostsExitUrl,
      extractRemoteRevocationCode,
      decideOysterunDashboardAuthentication,
    };
  `;
  const authModuleJs = ts.transpileModule(authModuleTs, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  const authMod = await import(
    `data:text/javascript;base64,${Buffer.from(authModuleJs).toString("base64")}`
  );

  // Managed Web unbind / host suspension -> trusted Cloud /account/status (My Hosts)
  assert.equal(
    authMod.resolveTrustedWebMyHostsExitUrl({
      locationHref: "https://h-case1test0000001.tunnel.oysterun.com/app/sessions",
      code: "connectivity_credential_revoked",
    }),
    "https://api.oysterun.com/account/status"
  );
  assert.equal(
    authMod.resolveTrustedWebMyHostsExitUrl({
      locationHref: "https://h-case1test0000001.tunnel.oysterun.com/app/sessions",
      code: "connectivity_route_suspended",
    }),
    "https://api.oysterun.com/account/status"
  );
  // Managed Web account suspension -> preserves actual suspension messaging on trusted Cloud account entry
  const acctSuspUrl = authMod.resolveTrustedWebMyHostsExitUrl({
    locationHref: "https://h-case1test0000001.tunnel.oysterun.com/app/sessions",
    code: "account_suspended",
  });
  assert.ok(acctSuspUrl && acctSuspUrl.startsWith("https://api.oysterun.com/account/login?"));
  const acctSuspParams = new URL(acctSuspUrl).searchParams;
  assert.equal(acctSuspParams.get("next"), "/account/status");
  assert.match(acctSuspParams.get("error") || "", /account has been suspended/i);

  // Direct / localhost / LAN -> returns null (never redirects local/direct sign-in off-origin!)
  assert.equal(
    authMod.resolveTrustedWebMyHostsExitUrl({
      locationHref: "http://127.0.0.1:8802/app/sessions",
      code: "account_required_for_managed_tunnel",
    }),
    null
  );
  assert.equal(
    authMod.resolveTrustedWebMyHostsExitUrl({
      locationHref: "http://192.168.1.50:8802/app/sessions",
      code: "connectivity_route_suspended",
    }),
    null
  );

  // Untrusted / arbitrary redirect targets MUST be rejected!
  assert.equal(
    authMod.resolveTrustedWebMyHostsExitUrl({
      locationHref: "https://h-case1test0000001.tunnel.oysterun.com/app/sessions",
      configuredCloudApiUrl: "https://evil.example",
      code: "account_required_for_managed_tunnel",
    }),
    null
  );
  assert.equal(
    authMod.resolveTrustedWebMyHostsExitUrl({
      locationHref: "https://h-case1test0000001.tunnel.oysterun.com/app/sessions",
      configuredCloudApiUrl: "javascript:alert(1)",
      code: "account_required_for_managed_tunnel",
    }),
    null
  );
  assert.equal(
    authMod.resolveTrustedWebMyHostsExitUrl({
      locationHref: "https://h-case1test0000001.tunnel.oysterun.com/app/sessions",
      configuredCloudApiUrl: "https://api.oysterun.com/?redirect=evil",
      code: "account_required_for_managed_tunnel",
    }),
    null
  );

  // Isolated local loopback test Cloud origin is allowed for rehearsal/isolated testing
  assert.equal(
    authMod.resolveTrustedWebMyHostsExitUrl({
      locationHref: "https://h-case1test0000001.tunnel.oysterun.com/app/sessions",
      configuredCloudApiUrl: "http://127.0.0.1:18443",
      code: "account_required_for_managed_tunnel",
    }),
    "http://127.0.0.1:18443/account/status"
  );

  // Generic HAProxy 403 abuse-suspended.html triggers immediate remote_revoked with NEUTRAL code (NOT suspension!)
  const abuseResp = new Response(abuseHtml, {
    status: 403,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
  const genericRevCode = authMod.extractRemoteRevocationCode(abuseResp, {}, abuseHtml);
  assert.equal(genericRevCode, "connectivity_credential_revoked");
  assert.match(
    authMod.formatHostSessionRemoteRevokedNotice(genericRevCode),
    /revoked or disconnected/i,
    "Generic 403 HTML must use neutral revocation copy, NOT suspension copy"
  );
  assert.deepEqual(
    authMod.decideOysterunDashboardAuthentication({
      sentToken: "tok",
      currentToken: "tok",
      responseStatus: 403,
      responseOk: false,
      payload: {},
      revocationCode: genericRevCode,
    }),
    { status: "really_expired", reason: "remote_revoked", code: "connectivity_credential_revoked" }
  );

  // Explicit authoritative header/body suspension code takes priority and preserves real suspension copy!
  const explicitSuspResp = new Response(abuseHtml, {
    status: 403,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "X-Oysterun-Error-Code": "connectivity_route_suspended",
    },
  });
  const explicitRevCode = authMod.extractRemoteRevocationCode(explicitSuspResp, {}, abuseHtml);
  assert.equal(explicitRevCode, "connectivity_route_suspended");
  assert.match(
    authMod.formatHostSessionRemoteRevokedNotice(explicitRevCode),
    /is suspended/i,
    "Authoritative suspension code must preserve real suspension notice"
  );
});
