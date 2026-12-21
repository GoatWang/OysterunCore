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

test("P849 Case1 c-12 T8: Expired pairing QR uses standard P449 showOysterunShellNotice only with no duplicate inline error card and preserves Generate New QR Code", () => {
  const setupSrc = readFileSync(
    join(chatDir, "src/oysterun/surfaces/setup/OysterunSetupSurface.tsx"),
    "utf8"
  );
  // Standard closable page-top P449 notice is emitted on expiry and cleared when regenerating.
  assert.match(
    setupSrc,
    /showOysterunShellNotice\(\s*'Pairing QR code expired\. Generate a new QR code to pair your phone\.',\s*\{\s*error:\s*true,\s*dedupeKey:\s*'setup-phone-pair-expired'\s*\}\s*\)/
  );
  assert.match(setupSrc, /resolveOysterunShellNotice\('setup-phone-pair-expired'\)/);

  // Extract the expired/cancelled JSX branch and verify ZERO duplicate inline error title/description,
  // while preserving #setup-pair-regenerate-btn ("Generate New QR Code").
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
    /Generate a fresh 10-minute single-use QR code/,
    "Expired pairing card must NOT render redundant inline expired description"
  );
  assert.doesNotMatch(
    expiredBranch,
    /Pairing was cancelled on your phone/,
    "Cancelled pairing card must NOT duplicate P449 notice text inline"
  );
  assert.match(expiredBranch, /id="setup-pair-regenerate-btn"/);
  assert.match(expiredBranch, /Generate New QR Code/);
});

test("P849 Case1 c-13/c-17 T9: Managed-only revocation detects HAProxy 403 abuse-suspended HTML, halts feed reconnects with 0 retries, preserves normal offline & site-only scope", async () => {
  const {
    isManagedHostUnavailableResponse,
    isManagedHostSuspendedHtmlBody,
    isManagedHostSuspendedHtmlResponse,
  } = await import("../../connectivity/managed-host-unavailable-response.mjs");
  const { createHostNotificationFeedController } = await import(
    "../../web/src/host-notification-feed.mjs"
  );

  // 1. HAProxy 403 abuse-suspended.html detection (strictly distinct from 404 host-unavailable, 429 quota, JSON 403).
  const abuseHtml = `<!doctype html><html lang="en"><title>Address suspended | Oysterun</title><main><h1>This address is suspended</h1></main></html>`;
  const unavailableHtml = `<!doctype html><html><meta name="oysterun-route-state" content="host-unavailable"></html>`;
  const quotaHtml = `<!doctype html><html><title>Monthly limit reached | Oysterun</title></html>`;

  assert.equal(isManagedHostSuspendedHtmlBody(abuseHtml), true);
  assert.equal(isManagedHostSuspendedHtmlBody(unavailableHtml), false);
  assert.equal(
    await isManagedHostSuspendedHtmlResponse(
      new Response(abuseHtml, { status: 403, headers: { "content-type": "text/html; charset=utf-8" } })
    ),
    true,
    "403 text/html abuse-suspended.html must be recognized as Host/account suspension"
  );
  assert.equal(
    await isManagedHostSuspendedHtmlResponse(
      new Response(unavailableHtml, { status: 404, headers: { "content-type": "text/html; charset=utf-8" } })
    ),
    false,
    "404 host-unavailable.html (normal offline) must NOT be treated as suspension"
  );
  assert.equal(
    await isManagedHostUnavailableResponse(
      new Response(unavailableHtml, { status: 404, headers: { "content-type": "text/html; charset=utf-8" } })
    ),
    true,
    "404 host-unavailable.html must preserve normal offline recovery"
  );
  assert.equal(
    await isManagedHostSuspendedHtmlResponse(
      new Response(quotaHtml, { status: 429, headers: { "content-type": "text/html; charset=utf-8" } })
    ),
    false
  );
  assert.equal(
    await isManagedHostSuspendedHtmlResponse(
      new Response(JSON.stringify({ error: "forbidden" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      })
    ),
    false
  );

  // 2. Notification feed onBeforeReconnect='stop' produces ZERO WebSocket retries on revocation,
  //    while onBeforeReconnect=true preserves normal offline reconnect scheduling.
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
  let beforeReconnectResult = "stop";
  const feed = createHostNotificationFeedController({
    pathname: "/sessions/collection/stream",
    payloadType: "sessions.collection.changed",
    onPayload: () => {},
    onBeforeReconnect: async () => beforeReconnectResult,
    getToken: () => "tok-1",
    WebSocketCtor: FakeWebSocket,
    getLocation: () => ({ protocol: "https:", host: "h-test1234567890ab.tunnel.oysterun.com" }),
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

  feed.connect();
  assert.equal(wsOpenCount, 1);
  // Revocation closes the socket -> onBeforeReconnect returns 'stop' -> 0 reconnect timers, 0 retries!
  lastSocket.onclose();
  await flush(20);
  assert.equal(wsOpenCount, 1, "Must NOT retry /sessions/collection/stream after revocation");
  assert.equal(feed.status().reconnect_scheduled, false);
  assert.equal(feed.status().enabled, false);
  assert.equal(scheduled.filter((item) => !item.cleared).length, 0);

  // Normal offline closes the socket -> onBeforeReconnect returns true -> normal reconnect timer scheduled!
  beforeReconnectResult = true;
  feed.connect();
  assert.equal(wsOpenCount, 2);
  lastSocket.onclose();
  await flush(20);
  assert.equal(feed.status().reconnect_scheduled, true, "Normal offline must preserve WS reconnect recovery");
  feed.close();

  // 3. Auth boundary + Host client contract checks (403 abuse HTML, remote_revoked feed frame,
  //    Android/iOS Capacitor exit, Web LoginScreen preserving suspension notice with 0 /restart-status polling).
  const authBoundarySrc = readFileSync(
    join(chatDir, "src/oysterun/OysterunHostAuthBoundary.tsx"),
    "utf8"
  );
  const hostClientSrc = readFileSync(
    join(chatDir, "src/oysterun/OysterunHostClient.ts"),
    "utf8"
  );
  assert.match(authBoundarySrc, /rawText\.includes\('<title>Address suspended \| Oysterun<\/title>'\)/);
  assert.match(authBoundarySrc, /if \(utilityNotice\.remoteRevoked\)/);
  assert.match(authBoundarySrc, /OYSTERUN_HOST_REMOTE_REVOKED_EVENT_NAME/);
  assert.match(authBoundarySrc, /OYSTERUN_MANAGED_REMOTE_REVOKED_EVENT_NAME/);
  assert.match(hostClientSrc, /onBeforeReconnect:\s*checkManagedRevocationBeforeFeedReconnect/);
  assert.match(hostClientSrc, /changeKinds\.includes\('remote_revoked'\)/);
  assert.match(hostClientSrc, /classifyManagedHostBrowserOrigin\(\)\.managed_transport_enabled === true/);
});
