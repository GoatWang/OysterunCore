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
  bindPairImpl = null,
  savePairingsImpl = null,
  allowImpl = null,
  tokenLoadImpl = null,
  tokenSaveImpl = null,
  tokenClearImpl = null,
  nowFn = null,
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
  let tokenSaveCalls = [];
  let tokenClearCalls = [];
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
  const openedBrowserUrls = [];
  let browserCloseCalls = 0;
  w.Capacitor = {
    isNativePlatform: () => native,
    getPlatform: () => platform,
    Plugins: {
      Browser: {
        open: async (opts) => {
          if (opts?.url) openedBrowserUrls.push(String(opts.url));
        },
        close: async () => {
          browserCloseCalls += 1;
        },
      },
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
          if (savePairingsImpl) {
            await savePairingsImpl({ records, setRecords: (r) => { savedPairingsRecords = r; } });
          } else {
            savedPairingsRecords = records;
          }
        },
        bindPair: async (args) => (bindPairImpl ? bindPairImpl(args) : { bound: true }),
        allow: async ({ origin }) => {
          if (allowImpl) {
            await allowImpl({ origin, pushOrigin: (o) => allowedOrigins.push(o) });
          } else {
            allowedOrigins.push(origin);
          }
        },
      },
      OysterunDashboardAuth: {
        load: async ({ origin }) => {
          if (tokenLoadImpl) {
            return tokenLoadImpl({
              origin,
              getToken: (o) => tokenStore[o],
              setToken: (o, tk) => {
                tokenStore[o] = tk;
              },
              deleteToken: (o) => {
                delete tokenStore[o];
              },
            });
          }
          return tokenStore[origin]
            ? { status: "success_with_token", token: tokenStore[origin] }
            : { status: "item_not_found", token: "" };
        },
        save: async ({ origin, token }) => {
          tokenSaveCalls.push({ origin, token });
          if (tokenSaveImpl) {
            await tokenSaveImpl({ origin, token, setToken: (o, tk) => { tokenStore[o] = tk; } });
          } else {
            tokenStore[origin] = token;
          }
        },
        clear: async ({ origin }) => {
          tokenClearCalls.push({ origin });
          if (tokenClearImpl) {
            await tokenClearImpl({ origin, clearToken: (o) => { delete tokenStore[o]; clearedTokenOrigins.push(o); } });
          } else {
            delete tokenStore[origin];
            clearedTokenOrigins.push(origin);
          }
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

  if (nowFn) {
    w.Date.now = nowFn;
  }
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
    getTokenSaveCalls: () => [...tokenSaveCalls],
    getTokenClearCalls: () => [...tokenClearCalls],
    getClearedTokenOrigins: () => clearedTokenOrigins,
    getSavedPairings: () => (savedPairingsRecords ? JSON.parse(savedPairingsRecords) : []),
    getDashboardTokens: () => ({ ...tokenStore }),
    getAllowedOrigins: () => allowedOrigins,
    getOpenedBrowserUrls: () => [...openedBrowserUrls],
    getBrowserCloseCalls: () => browserCloseCalls,
    buildCloudCallbackFromOpen: (openedUrl, params = {}) => {
      const startUrl = new URL(openedUrl);
      const rawReturnTo = startUrl.searchParams.get("return_to");
      assert.ok(rawReturnTo, `Browser.open URL must carry return_to: ${openedUrl}`);
      const cb = new URL(rawReturnTo);
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null) cb.searchParams.append(k, String(v));
      }
      return cb.toString();
    },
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

  // Scan while logged out -> enters dedicated Pair your Host view (no redundant notice or banner, welcome hidden)
  app.el("welcome-scan-qr-btn").click();
  await flush();
  assert.ok(app.w.localStorage.getItem(ACCOUNT_PENDING_BIND_KEY));
  assert.equal(app.el("pair-signin-section").hidden, false);
  assert.equal(app.el("pair-signin-nav-bar").hidden, false);
  assert.equal(app.el("title").textContent, "Pair your Host");
  assert.equal(app.el("pair-signin-host-name").textContent, "Bob Laptop");
  assert.equal(app.el("account-entry-card").hidden, true);
  assert.equal(app.el("p449-notice-slot").hidden, true, "No redundant top notice on Pair your Host");

  // Complete Google OAuth from Pair your Host -> auto-resumes preview & opens confirm overlay
  app.el("pair-signin-google-btn").click();
  await flush();
  const googleStartUrl = app.getOpenedBrowserUrls().at(-1);
  app.triggerAppUrlOpen(app.buildCloudCallbackFromOpen(googleStartUrl, { code: "google-code-123" }));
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

  // Revoked Host must be removed from saved pairings, token cleared, My Hosts refreshed, ZERO 3000ms reconnect retries!
  // P903-I4 / J07: Because the Account session is still signed in, global PushNotifications.unregister()
  // MUST NOT be called here so push delivery for other valid Account Hosts stays intact.
  assert.deepEqual(app.getSavedPairings(), []);
  assert.ok(app.getClearedTokenOrigins().includes(revokedOrigin));
  assert.equal(
    app.getPushUnregisterCalls(),
    0,
    "Active Account session must NOT wipe global push registration when one Host is revoked"
  );
  assert.ok(myHostsFetched >= 1, "My Hosts must be refreshed on revocation");
  assert.equal(
    app.scheduledTimers.filter((t) => !t.cleared && t.delay === 3000).length,
    0,
    "Must NOT schedule 3000ms auto-reconnect retry loop after 403 revocation"
  );
  assert.equal(app.el("p449-notice-slot").hidden, false);
  assert.equal(app.el("p449-notice-box").classList.contains("is-error"), true);
  assert.match(app.el("status").textContent, /Local only|no longer bound/i);

  // Separate check: when signed out with ZERO remaining Saved Hosts and ZERO Account session,
  // revoking the last local Host DOES unregister global PushNotifications.
  const localOnlyApp = mountBootstrap({
    platform: "ios",
    native: true,
    session: null,
    savedTargets: [
      {
        direct_host_url: revokedOrigin,
        display_name: "Last Local Mac",
        host_id: "h-revoked000000001",
      },
    ],
    dashboardTokens: { [revokedOrigin]: "stale-dash-tok-local" },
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
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
    },
  });
  t.after(() => localOnlyApp.dom.window.close());
  await localOnlyApp.finishColdStartPushReplay();
  await flush(50);
  assert.deepEqual(localOnlyApp.getSavedPairings(), []);
  assert.ok(localOnlyApp.getClearedTokenOrigins().includes(revokedOrigin));
  assert.ok(
    localOnlyApp.getPushUnregisterCalls() >= 1,
    "Revoking the last local Host with no active Account session MUST unregister push"
  );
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
  // P901 removed "Sign in on this computer instead" from Step 2B (phone-first QR only).
  assert.doesNotMatch(setupSrc, /Sign in on this computer instead/);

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
  const {
    isTrustedManagedCloudApiOrigin: realTrustedCloudOrigin,
    normalizeTrustedManagedCloudStage: realTrustedCloudStage,
  } = await import("../../connectivity/managed-host-browser.mjs");
  const evalModuleTs = `
    const isManagedHostSuspendedHtmlResponse = globalThis.__testSuspendedHtmlCheck;
    const isTrustedManagedCloudApiOrigin = globalThis.__testTrustedCloudOrigin;
    const normalizeTrustedManagedCloudStage = globalThis.__testTrustedCloudStage;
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
  globalThis.__testTrustedCloudOrigin = realTrustedCloudOrigin;
  globalThis.__testTrustedCloudStage = realTrustedCloudStage;
  const { evaluateManagedFeedReconnectRevocation, createManagedFeedRevocationGuard } = await import(
    `data:text/javascript;base64,${Buffer.from(evalModuleJs).toString("base64")}`
  );
  delete globalThis.__testSuspendedHtmlCheck;
  delete globalThis.__testTrustedCloudOrigin;
  delete globalThis.__testTrustedCloudStage;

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

  // (b) P867: Close-before-frame + 404 host-unavailable + Cloud GET /api/host-installations returning []
  //     (even WITH prior pairing evidence, e.g. another phone took over single-phone APNs push pairing)
  //     MUST NOT falsely revoke -> reconnect (never treat missing push pairing alone as unbind!)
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
    action: "reconnect",
    pairingObserved: false,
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
    delete globalThis.__t10AuthHarness;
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
    const isTrustedManagedCloudApiOrigin = globalThis.__testAuthTrustedCloudOrigin;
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
  globalThis.__testAuthTrustedCloudOrigin = realTrustedCloudOrigin;
  const authMod = await import(
    `data:text/javascript;base64,${Buffer.from(authModuleJs).toString("base64")}`
  );
  delete globalThis.__testAuthTrustedCloudOrigin;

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

test("P849 Case1 T10: routeUnavailable 404->403 & presence revocation, 4-feed shared guard (0 retries/storms), early trusted Cloud identity, and deferred auth-boundary epoch guards", async () => {
  const { createHostNotificationFeedController } = await import(
    "../../web/src/host-notification-feed.mjs"
  );
  const { isManagedHostSuspendedHtmlResponse } = await import(
    "../../connectivity/managed-host-unavailable-response.mjs"
  );
  const tsMod = await import(join(chatDir, "node_modules/typescript/lib/typescript.js"));
  const ts = tsMod.default || tsMod;

  const createDeferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  const abuseHtml = `<!doctype html><html lang="en"><title>Address suspended | Oysterun</title><main><h1>This address is suspended</h1></main></html>`;
  const unavailableHtml = `<!doctype html><html><meta name="oysterun-route-state" content="host-unavailable"></html>`;
  const unavailableResp = () =>
    new Response(unavailableHtml, {
      status: 404,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-length": String(Buffer.byteLength(unavailableHtml)),
      },
    });
  const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));

  // =========================================================================
  // 1. Finding 2: Real ManagedHostBrowserConnection routeUnavailable 404->403
  //    & presence revocation, early no-WebRTC-config, concurrent loops, stale
  //    probe after re-login, and true 404->200 offline recovery preservation.
  // =========================================================================
  const prevWindow = globalThis.window;
  const prevLocalStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const prevDispatchEvent = globalThis.dispatchEvent;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  try {
    const store = new Map([["oysterun_token", "tok-live-1"]]);
    const fakeStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    let docIdentityPayload = null;
    const dispatchedEvents = [];
    globalThis.localStorage = fakeStorage;
    globalThis.document = {
      getElementById: (id) =>
        id === "host-cloud-identity-json" && docIdentityPayload !== null
          ? { textContent: JSON.stringify(docIdentityPayload) }
          : null,
      addEventListener: () => {},
      removeEventListener: () => {},
      visibilityState: "visible",
    };
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        onLine: true,
        connection: { addEventListener: () => {}, removeEventListener: () => {} },
      },
    });
    const managedOrigin = "https://h-case1t10host0001.tunnel.oysterun.com";
    globalThis.window = {
      location: {
        href: `${managedOrigin}/app/sessions`,
        origin: managedOrigin,
        hostname: "h-case1t10host0001.tunnel.oysterun.com",
        protocol: "https:",
      },
      localStorage: fakeStorage,
      fetch: (...args) => globalThis.fetch(...args),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: (ev) => {
        dispatchedEvents.push(ev);
        return true;
      },
    };
    globalThis.dispatchEvent = (ev) => {
      dispatchedEvents.push(ev);
      return true;
    };

    const mhbUrl = new URL("../../connectivity/managed-host-browser.mjs", import.meta.url);
    const mhb = await import(`${mhbUrl.href}?t10=${Date.now()}`);
    const {
      ManagedHostBrowserConnection,
      OYSTERUN_MANAGED_REMOTE_REVOKED_EVENT,
      readTrustedDocumentManagedHostIdentity,
      isTrustedManagedCloudApiOrigin,
      normalizeTrustedManagedCloudStage,
    } = mhb;

    // (1a) Early no-WebRTC-config (presenceConfiguration = null): 404 activates routeUnavailable,
    //      parked GET waits, then /health returns generic HAProxy 403 abuse-suspended.html ->
    //      dispatches neutral revocation ONCE, rejects parked read, closes transport, stops polling!
    {
      dispatchedEvents.length = 0;
      let healthCalls = 0;
      let healthPhase = "404";
      const conn = new ManagedHostBrowserConnection({
        origin: managedOrigin,
        managedUrlProbeIntervalMs: 15,
        presenceHealthRecoveryDelaysMs: [5],
        fetchImpl: async (input) => {
          const url = new URL(String(input), managedOrigin);
          if (url.pathname === "/health") {
            healthCalls += 1;
            if (healthPhase === "404") return unavailableResp();
            return new Response(abuseHtml, {
              status: 403,
              headers: { "content-type": "text/html; charset=utf-8" },
            });
          }
          return unavailableResp();
        },
      });
      conn.start = async () => {};
      conn.restartWebRtc = async () => {};
      assert.equal(conn.presenceConfiguration, null, "Early state has no WebRTC presence config");

      // Safe GET hits 404 -> enters activateHostUnavailable() and parks on waitForPresenceRecovery()
      const parkedRead = conn.fetch(`${managedOrigin}/sessions/previews`, { method: "GET" });
      await waitMs(35);
      assert.equal(conn.status().managed_host_unavailable, true);
      assert.equal(dispatchedEvents.length, 0, "404 alone must NEVER trigger revocation");

      // Now HAProxy switches to 403 abuse-suspended.html on /health
      healthPhase = "403_html";
      await assert.rejects(parkedRead, (err) => err?.code === "managed_host_remote_revoked");
      await waitMs(40);
      const callsAfterClose = healthCalls;
      await waitMs(45);
      assert.equal(healthCalls, callsAfterClose, "Polling must stop immediately after revocation");
      assert.equal(conn.closed, true);
      assert.equal(dispatchedEvents.length, 1);
      assert.equal(dispatchedEvents[0].type, OYSTERUN_MANAGED_REMOTE_REVOKED_EVENT);
      assert.equal(
        dispatchedEvents[0].detail.code,
        "connectivity_credential_revoked",
        "404->403 generic HTML must dispatch neutral revocation, NOT suspension"
      );
      await conn.close();
    }

    // (1b) Early no-WebRTC-config: 404 -> /health explicit authoritative suspension header -> preserves suspension code!
    {
      dispatchedEvents.length = 0;
      let healthPhase = "404";
      const conn = new ManagedHostBrowserConnection({
        origin: managedOrigin,
        managedUrlProbeIntervalMs: 15,
        presenceHealthRecoveryDelaysMs: [5],
        fetchImpl: async (input) => {
          const url = new URL(String(input), managedOrigin);
          if (url.pathname === "/health") {
            if (healthPhase === "404") return unavailableResp();
            return new Response(abuseHtml, {
              status: 403,
              headers: {
                "content-type": "text/html; charset=utf-8",
                "X-Oysterun-Error-Code": "host_abuse_suspended",
              },
            });
          }
          return unavailableResp();
        },
      });
      conn.start = async () => {};
      conn.restartWebRtc = async () => {};
      const parkedRead = conn.fetch(`${managedOrigin}/sessions/previews`, { method: "GET" });
      await waitMs(25);
      healthPhase = "403_explicit";
      await assert.rejects(parkedRead, (err) => err?.code === "managed_host_remote_revoked");
      await waitMs(25);
      assert.equal(dispatchedEvents.length, 1);
      assert.equal(dispatchedEvents[0].detail.code, "host_abuse_suspended");
      assert.equal(conn.closed, true);
      await conn.close();
    }

    // (1c) Concurrent monitorPresenceRecovery() + probeManagedUrlWhileUnavailable():
    //      Presence returns explicit deprovisioned while /health returns 403 -> EXACTLY ONE exit,
    //      parked read settles, both loops stop cleanly!
    {
      dispatchedEvents.length = 0;
      let presenceCalls = 0;
      let healthCalls = 0;
      const conn = new ManagedHostBrowserConnection({
        origin: managedOrigin,
        managedUrlProbeIntervalMs: 15,
        presenceHealthRecoveryDelaysMs: [5],
        fetchImpl: async (input) => {
          const url = new URL(String(input), managedOrigin);
          if (url.origin === "https://api.oysterun.com") {
            presenceCalls += 1;
            return new Response(
              JSON.stringify({
                schema_version: "oysterun.connectivity.route_presence.v1",
                route_status: "deprovisioned",
                route_available: false,
                presence_revision: 9,
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          if (url.pathname === "/health") {
            healthCalls += 1;
            return new Response(abuseHtml, {
              status: 403,
              headers: { "content-type": "text/html; charset=utf-8" },
            });
          }
          return unavailableResp();
        },
      });
      conn.presenceConfiguration = {
        host_id: "h-case1t10host0001",
        cloud_api_url: "https://api.oysterun.com",
        cloud_api_stage: "prod",
        route_token: "abcdefghijklmnop",
      };
      conn.start = async () => {};
      conn.restartWebRtc = async () => {};
      const parkedRead = conn.fetch(`${managedOrigin}/sessions/previews`, { method: "GET" });
      await assert.rejects(parkedRead, (err) => err?.code === "managed_host_remote_revoked");
      await waitMs(40);
      const pCount = presenceCalls;
      const hCount = healthCalls;
      await waitMs(40);
      assert.equal(presenceCalls, pCount, "Presence polling must stop after revocation");
      assert.equal(healthCalls, hCount, "Health polling must stop after revocation");
      assert.equal(dispatchedEvents.length, 1, "Concurrent presence + health must emit revocation ONCE");
      assert.equal(dispatchedEvents[0].detail.code, "connectivity_credential_revoked");
      assert.equal(conn.closed, true);
      await conn.close();
    }

    // (1d) Stale probe result after re-login (invalidateAuthProbes / token change) MUST NOT revoke!
    {
      dispatchedEvents.length = 0;
      const deferredStaleHealth = createDeferred();
      const conn = new ManagedHostBrowserConnection({
        origin: managedOrigin,
        managedUrlProbeIntervalMs: 500,
        presenceHealthRecoveryDelaysMs: [5],
        fetchImpl: async () => deferredStaleHealth.promise,
      });
      conn.start = async () => {};
      conn.restartWebRtc = async () => {};
      const pendingProbe = conn.probeManagedHealth();
      // User re-logs in before deferred /health 403 returns (even same cookie-only token via invalidateAuthProbes!)
      conn.invalidateAuthProbes();
      deferredStaleHealth.resolve(
        new Response(JSON.stringify({ detail: "account_suspended" }), {
          status: 403,
          headers: { "content-type": "application/json" },
        })
      );
      assert.equal(await pendingProbe, false);
      assert.equal(dispatchedEvents.length, 0, "Stale probeManagedHealth 403 after re-login must NOT fire revocation");
      assert.equal(conn.closed, false, "Stale probeManagedHealth 403 must NOT close active connection");
      await conn.close();
    }

    // (1e) True 404 -> 200 offline recovery + unknown presence route_status NEVER logs out!
    {
      dispatchedEvents.length = 0;
      let recovered = false;
      const conn = new ManagedHostBrowserConnection({
        origin: managedOrigin,
        managedUrlProbeIntervalMs: 15,
        presenceHealthRecoveryDelaysMs: [5],
        fetchImpl: async (input, init = {}) => {
          const url = new URL(String(input), managedOrigin);
          if (url.origin === "https://api.oysterun.com") {
            if (url.pathname.endsWith("/wait")) {
              return new Promise((_, reject) =>
                init.signal?.addEventListener(
                  "abort",
                  () => reject(new DOMException("Aborted", "AbortError")),
                  { once: true }
                )
              );
            }
            return new Response(
              JSON.stringify({
                schema_version: "oysterun.connectivity.route_presence.v1",
                route_status: "unknown_future_offline_state",
                route_available: false,
                presence_revision: 4,
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          if (url.pathname === "/health") {
            return recovered ? Response.json({ status: "ok" }) : unavailableResp();
          }
          return recovered ? Response.json({ sessions: [] }) : unavailableResp();
        },
      });
      conn.presenceConfiguration = {
        host_id: "h-case1t10host0001",
        cloud_api_url: "https://api.oysterun.com",
        cloud_api_stage: "prod",
        route_token: "abcdefghijklmnop",
      };
      conn.start = async () => {};
      conn.restartWebRtc = async () => {};
      const parkedRead = conn.fetch(`${managedOrigin}/sessions/previews`, { method: "GET" });
      await waitMs(40);
      assert.equal(dispatchedEvents.length, 0, "Unknown route_status + 404 must NEVER log out");
      assert.equal(conn.closed, false);
      recovered = true;
      const res = await parkedRead;
      assert.equal(res.status, 200);
      assert.equal(dispatchedEvents.length, 0);
      assert.equal(conn.status().managed_host_unavailable, false);
      await conn.close();
    }

    // =========================================================================
    // 2. Finding 4: Trusted Host/Cloud document identity before WebRTC validation
    //    (rapid unbind, disabled WebRTC, untrusted origin rejection, missing identity).
    // =========================================================================
    assert.equal(isTrustedManagedCloudApiOrigin("https://api.oysterun.com"), true);
    assert.equal(isTrustedManagedCloudApiOrigin("http://127.0.0.1:18443"), true);
    assert.equal(isTrustedManagedCloudApiOrigin("https://evil.example"), false);
    assert.equal(isTrustedManagedCloudApiOrigin("http://api.oysterun.com"), false);
    assert.equal(isTrustedManagedCloudApiOrigin("https://api.oysterun.com/leak?a=1"), false);

    // Valid Host-injected identity on Managed origin resolves cleanly before WebRTC config!
    docIdentityPayload = {
      host_id: "h-case1t10host0001",
      cloud_api_url: "https://api.oysterun.com",
      cloud_api_stage: "prod",
    };
    assert.deepEqual(
      readTrustedDocumentManagedHostIdentity({ documentObj: globalThis.document, origin: managedOrigin }),
      { host_id: "h-case1t10host0001", cloud_api_url: "https://api.oysterun.com", cloud_api_stage: "prod" }
    );
    // Direct/local origin MUST return null
    assert.equal(
      readTrustedDocumentManagedHostIdentity({ documentObj: globalThis.document, origin: "http://127.0.0.1:8802" }),
      null
    );
    // Untrusted Cloud URL in document MUST return null (never invent trust!)
    docIdentityPayload = {
      host_id: "h-case1t10host0001",
      cloud_api_url: "https://evil.example",
      cloud_api_stage: "prod",
    };
    assert.equal(
      readTrustedDocumentManagedHostIdentity({ documentObj: globalThis.document, origin: managedOrigin }),
      null
    );
    // Missing host_id / missing script MUST return null
    docIdentityPayload = null;
    assert.equal(
      readTrustedDocumentManagedHostIdentity({ documentObj: globalThis.document, origin: managedOrigin }),
      null
    );

    // Transpile real evaluateManagedFeedReconnectRevocation + createManagedFeedRevocationGuard
    // to verify Finding 4 (untrusted origin receives 0 credentials; rapid unbind with early identity works;
    // missing identity preserves offline/neutral 403) AND Finding 3 (4 feeds coordinated with 0 retries & 0 storms).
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
      throw new Error(`Missing declaration ${name}`);
    };
    const clientModuleTs = `
      const isManagedHostSuspendedHtmlResponse = globalThis.__t10SuspendedHtml;
      const isTrustedManagedCloudApiOrigin = globalThis.__t10TrustedCloud;
      const normalizeTrustedManagedCloudStage = globalThis.__t10TrustedStage;
      ${getClientDecl("HOST_CLIENT_REVOCATION_CODES")}
      ${getClientDecl("extractClientRevocationCode")}
      ${getClientDecl("evaluateManagedFeedReconnectRevocation")}
      ${getClientDecl("createManagedFeedRevocationGuard")}
      export { evaluateManagedFeedReconnectRevocation, createManagedFeedRevocationGuard };
    `;
    globalThis.__t10SuspendedHtml = isManagedHostSuspendedHtmlResponse;
    globalThis.__t10TrustedCloud = isTrustedManagedCloudApiOrigin;
    globalThis.__t10TrustedStage = normalizeTrustedManagedCloudStage;
    const { evaluateManagedFeedReconnectRevocation, createManagedFeedRevocationGuard } = await import(
      `data:text/javascript;base64,${Buffer.from(
        ts.transpileModule(clientModuleTs, {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        }).outputText
      ).toString("base64")}`
    );
    delete globalThis.__t10SuspendedHtml;
    delete globalThis.__t10TrustedCloud;
    delete globalThis.__t10TrustedStage;

    // Untrusted Cloud URL passed into evaluateManagedFeedReconnectRevocation -> ZERO credentials sent!
    const untrustedCalls = [];
    const untrustedRes = await evaluateManagedFeedReconnectRevocation({
      managedTransportEnabled: true,
      token: "tok",
      presenceConfig: {
        host_id: "h-case1t10host0001",
        cloud_api_url: "https://evil.example",
        cloud_api_stage: "prod",
      },
      installationIdentity: {
        installation_id: "inst-1",
        installation_credential: "secret-install-cred",
      },
      hadPriorPairing: true,
      fetchImpl: async (url) => {
        untrustedCalls.push(String(url));
        return unavailableResp();
      },
    });
    assert.deepEqual(untrustedCalls, ["/auth/status"], "Credentials must NEVER be sent to unvalidated Cloud origin");
    assert.deepEqual(untrustedRes, { action: "reconnect", pairingObserved: false });

    // P867: 404 + prior pairing + Cloud [] (missing push pairing alone) must NOT falsely revoke;
    // explicit Cloud 403 account_suspended DOES immediately revoke.
    docIdentityPayload = {
      host_id: "h-case1t10host0001",
      cloud_api_url: "https://api.oysterun.com",
      cloud_api_stage: "prod",
    };
    const earlyIdentity = readTrustedDocumentManagedHostIdentity({
      documentObj: globalThis.document,
      origin: managedOrigin,
    });
    const missingPushPairingRes = await evaluateManagedFeedReconnectRevocation({
      managedTransportEnabled: true,
      token: "tok",
      presenceConfig: earlyIdentity,
      installationIdentity: {
        installation_id: "inst-1",
        installation_credential: "cred-1",
      },
      hadPriorPairing: true,
      fetchImpl: async (url) => {
        if (String(url) === "/auth/status") return unavailableResp();
        return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
      },
    });
    assert.deepEqual(missingPushPairingRes, {
      action: "reconnect",
      pairingObserved: false,
    });
    const rapidUnbindRes = await evaluateManagedFeedReconnectRevocation({
      managedTransportEnabled: true,
      token: "tok",
      presenceConfig: earlyIdentity,
      installationIdentity: {
        installation_id: "inst-1",
        installation_credential: "cred-1",
      },
      hadPriorPairing: true,
      fetchImpl: async (url) => {
        if (String(url) === "/auth/status") return unavailableResp();
        return new Response(JSON.stringify({ detail: "account_suspended" }), {
          status: 403,
          headers: { "content-type": "application/json" },
        });
      },
    });
    assert.deepEqual(rapidUnbindRes, {
      action: "revoked",
      code: "account_suspended",
      source: "cloud_pairing_probe",
    });

    // Missing identity on generic 403 HTML still exits neutrally (NOT suspension) with 0 Cloud calls!
    const missingIdentity403 = await evaluateManagedFeedReconnectRevocation({
      managedTransportEnabled: true,
      token: "tok",
      presenceConfig: null,
      installationIdentity: null,
      hadPriorPairing: false,
      fetchImpl: async () =>
        new Response(abuseHtml, { status: 403, headers: { "content-type": "text/html; charset=utf-8" } }),
    });
    assert.deepEqual(missingIdentity403, {
      action: "revoked",
      code: "connectivity_credential_revoked",
      source: "feed_reconnect_probe",
    });

    // =========================================================================
    // 3. Finding 3: 4 feeds (collection + 3 Web/Android notification feeds)
    //    coordinated via shared guard: deferred probe delayed BEYOND backoff ->
    //    1 single probe fetch (0 parallel Cloud storms), 0 WS retries across
    //    all 4 feeds, and 1 single revocation exit (0 duplicate exits)!
    // =========================================================================
    const webNotifSrc = readFileSync(join(chatDir, "src/oysterun/OysterunWebNotifications.ts"), "utf8");
    assert.match(webNotifSrc, /getSharedOysterunManagedFeedRevocationGuard/);
    assert.match(webNotifSrc, /onBeforeReconnect:\s*sharedRevocationGuard\.onBeforeReconnect/);
    assert.match(webNotifSrc, /onBeforeReconnectDecision:\s*sharedRevocationGuard\.onBeforeReconnectDecision/);
    assert.match(webNotifSrc, /subscribeOysterunHostSignInState/);

    const socketsByPath = new Map();
    let totalWsOpens = 0;
    class MultiFeedSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      constructor(url) {
        totalWsOpens += 1;
        this.url = url;
        this.readyState = MultiFeedSocket.OPEN;
        const p = new URL(url).pathname;
        socketsByPath.set(p, this);
      }
      close() {
        this.readyState = 3;
      }
    }
    const deferredCloud = createDeferred();
    let authProbeCount = 0;
    let cloudProbeCount = 0;
    let revokeExitCount = 0;
    let clearCount = 0;
    const allFeeds = [];
    const sharedGuard = createManagedFeedRevocationGuard({
      isSignedOut: () => false,
      getSignInEpoch: () => 1,
      getScope: () => `${managedOrigin}:tok-1`,
      getToken: () => "tok-1",
      isManagedTransportEnabled: () => true,
      getPresenceConfig: () => earlyIdentity,
      loadInstallationIdentity: async () => ({
        installation_id: "inst-1",
        installation_credential: "cred-1",
      }),
      hasPriorPairing: () => true,
      recordPriorPairing: () => {},
      clearPriorPairing: () => {
        clearCount += 1;
      },
      announceRevoked: () => {
        revokeExitCount += 1;
        allFeeds.forEach((f) => f.disconnect());
      },
      announceAuthRejected: () => {},
      evaluateRevocation: (opts) =>
        evaluateManagedFeedReconnectRevocation({
          ...opts,
          fetchImpl: async (url) => {
            if (String(url) === "/auth/status") {
              authProbeCount += 1;
              return unavailableResp();
            }
            cloudProbeCount += 1;
            return deferredCloud.promise;
          },
        }),
    });

    const paths = [
      "/sessions/collection/stream",
      "/notifications/complete-message",
      "/notifications/mail",
      "/notifications/agent",
    ];
    for (const pathname of paths) {
      const f = createHostNotificationFeedController({
        pathname,
        payloadType: "test.event",
        onPayload: () => {},
        onBeforeReconnect: sharedGuard.onBeforeReconnect,
        onBeforeReconnectDecision: sharedGuard.onBeforeReconnectDecision,
        getToken: () => "tok-1",
        reconnectDelayMs: 20, // Short backoff (20ms) while deferred probe takes 80ms!
        WebSocketCtor: MultiFeedSocket,
        getLocation: () => ({ protocol: "https:", host: "h-case1t10host0001.tunnel.oysterun.com" }),
        setTimeoutImpl: globalThis.setTimeout.bind(globalThis),
        clearTimeoutImpl: globalThis.clearTimeout.bind(globalThis),
      });
      f.connect();
      allFeeds.push(f);
    }
    assert.equal(totalWsOpens, 4);
    // All 4 feeds drop simultaneously (e.g. lost WS frame on unbind)
    for (const pathname of paths) {
      socketsByPath.get(pathname).onclose();
    }
    // Wait 80ms (4x past the 20ms reconnectDelayMs!) while the shared Cloud probe is still pending
    await waitMs(80);
    assert.equal(totalWsOpens, 4, "ZERO retries across all 4 feeds while shared revocation probe exceeds backoff");
    assert.equal(authProbeCount, 1, "Shared guard deduplicates /auth/status to 1 probe across all 4 feeds");
    assert.equal(cloudProbeCount, 1, "Shared guard deduplicates Cloud /api/host-installations to 1 probe (0 Cloud storms)");

    // Now resolve explicit Cloud 403 revocation -> all 4 feeds stop with 0 retries and EXACTLY 1 revocation exit!
    deferredCloud.resolve(
      new Response(JSON.stringify({ detail: "account_suspended" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      })
    );
    await waitMs(40);
    assert.equal(totalWsOpens, 4, "ZERO WebSocket retries after revocation resolves");
    assert.equal(revokeExitCount, 1, "EXACTLY ONE revocation exit across all 4 feeds (0 duplicate exits)");
    assert.equal(clearCount, 1, "Prior pairing cleared ONCE");
    for (const f of allFeeds) {
      assert.equal(f.status().enabled, false);
      assert.equal(f.status().reconnect_scheduled, false);
      f.close();
    }

    // =========================================================================
    // 4. Finding 5: Deferred auth-boundary stale-result guards (token change AND
    //    same-cookie relogin across decideOysterunDashboardAuthentication,
    //    askSharedHostSignInDecision, expireOysterunHostSessionIfRejected, and
    //    classifyOysterunHostRequestAuthRejection) + stop feeds before redirect.
    // =========================================================================
    const authBoundarySrc = readFileSync(join(chatDir, "src/oysterun/OysterunHostAuthBoundary.tsx"), "utf8");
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

    let currentAuthTok = "tok-old";
    const expireCalls = [];
    let deferredAuthFetch = createDeferred();
    let authFetchCalls = 0;
    const authBoundaryModuleTs = `
      let hostSignInCheck = null;
      const storedToken = () => globalThis.__t10AuthHarness.getToken();
      const authHeaders = () => ({});
      const isOysterunHostAuthRejection = (e) => [401, 403].includes(e?.status);
      const fetchAuthenticationStatus = () => globalThis.__t10AuthHarness.fetchStatus();
      const expireOysterunHostSession = (reason, code) => globalThis.__t10AuthHarness.expire(reason, code);
      ${getAuthDecl("OYSTERUN_REMOTE_REVOCATION_ERROR_CODES")}
      ${getAuthDecl("hostAuthBoundarySessionEpoch")}
      ${getAuthDecl("bumpHostAuthBoundarySessionEpoch")}
      ${getAuthDecl("extractRemoteRevocationCode")}
      ${getAuthDecl("decideOysterunDashboardAuthentication")}
      ${getAuthDecl("askHostSignInDecision")}
      ${getAuthDecl("askSharedHostSignInDecision")}
      ${getAuthDecl("isOysterunHostSignInRejected")}
      ${getAuthDecl("isOysterunHostRequestSignInRejected")}
      ${getAuthDecl("classifyOysterunHostRequestAuthRejection")}
      ${getAuthDecl("expireOysterunHostSessionIfRejected")}
      export {
        bumpHostAuthBoundarySessionEpoch,
        decideOysterunDashboardAuthentication,
        classifyOysterunHostRequestAuthRejection,
        expireOysterunHostSessionIfRejected,
      };
    `;
    globalThis.__t10AuthHarness = {
      getToken: () => currentAuthTok,
      fetchStatus: () => {
        authFetchCalls += 1;
        return deferredAuthFetch.promise;
      },
      expire: (reason, code) => expireCalls.push({ reason, code }),
    };
    const authGuardMod = await import(
      `data:text/javascript;base64,${Buffer.from(
        ts.transpileModule(authBoundaryModuleTs, {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        }).outputText
      ).toString("base64")}`
    );

    // (4a) Direct decideOysterunDashboardAuthentication: token mismatch OR epoch mismatch on 403 remote_revoked -> unknown!
    assert.equal(
      authGuardMod.decideOysterunDashboardAuthentication({
        sentToken: "tok-old",
        currentToken: "tok-new",
        responseStatus: 403,
        responseOk: false,
        payload: { code: "account_suspended" },
      }).status,
      "unknown",
      "Token change must invalidate pending remote_revoked decision"
    );
    assert.equal(
      authGuardMod.decideOysterunDashboardAuthentication({
        sentToken: "",
        currentToken: "",
        sentEpoch: 1,
        currentEpoch: 2,
        responseStatus: 403,
        responseOk: false,
        payload: { code: "account_suspended" },
      }).status,
      "unknown",
      "Same-cookie relogin epoch change must invalidate pending remote_revoked decision"
    );

    // (4b) Deferred expireOysterunHostSessionIfRejected() while token changes before 403 resolves -> false, 0 logout!
    currentAuthTok = "tok-old";
    deferredAuthFetch = createDeferred();
    const pendingTokenExpire = authGuardMod.expireOysterunHostSessionIfRejected();
    currentAuthTok = "tok-new";
    deferredAuthFetch.resolve(
      new Response(JSON.stringify({ code: "account_suspended" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      })
    );
    assert.equal(await pendingTokenExpire, false);
    assert.equal(expireCalls.length, 0, "Token change must prevent stale expireOysterunHostSession call");

    // (4c) Deferred expireOysterunHostSessionIfRejected() + classifyOysterunHostRequestAuthRejection()
    //      during SAME-COOKIE relogin (token === "" before & after, epoch bumped!) -> false / stale_sign_in, 0 logout!
    currentAuthTok = "";
    deferredAuthFetch = createDeferred();
    const pendingCookieExpire = authGuardMod.expireOysterunHostSessionIfRejected();
    const pendingCookieClassify = authGuardMod.classifyOysterunHostRequestAuthRejection({ status: 403 });
    authGuardMod.bumpHostAuthBoundarySessionEpoch();
    deferredAuthFetch.resolve(
      new Response(JSON.stringify({ code: "connectivity_route_suspended" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      })
    );
    assert.equal(await pendingCookieExpire, false);
    assert.equal(await pendingCookieClassify, "stale_sign_in");
    assert.equal(expireCalls.length, 0, "Same-cookie relogin must prevent stale logout/navigation");

    // (4d) Current session (unchanged token & epoch) confirmed 403 remote_revoked -> expires cleanly!
    currentAuthTok = "";
    deferredAuthFetch = createDeferred();
    const currentExpire = authGuardMod.expireOysterunHostSessionIfRejected();
    deferredAuthFetch.resolve(
      new Response(JSON.stringify({ code: "host_abuse_suspended" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      })
    );
    assert.equal(await currentExpire, true);
    assert.deepEqual(expireCalls, [{ reason: "remote_revoked", code: "host_abuse_suspended" }]);
    assert.equal(authFetchCalls, 3);
  } finally {
    delete globalThis.__t10AuthHarness;
    globalThis.window = prevWindow;
    globalThis.localStorage = prevLocalStorage;
    globalThis.fetch = prevFetch;
    globalThis.dispatchEvent = prevDispatchEvent;
    globalThis.document = prevDocument;
    if (prevNavigator !== undefined) {
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNavigator });
    }
  }
});

test("P849 Case1 T11: Shared strict Cloud origin/stage validation (denies tenant/tunnel/--sites, fail-closed stage before identity read), closed-singleton same-page relogin recovery, and enterExpiredSignIn deferred browser-check rejection guard", async () => {
  const { isManagedHostSuspendedHtmlResponse } = await import(
    "../../connectivity/managed-host-unavailable-response.mjs"
  );
  const tsMod = await import(join(chatDir, "node_modules/typescript/lib/typescript.js"));
  const ts = tsMod.default || tsMod;

  const prevWindow = globalThis.window;
  const prevLocalStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const prevDispatchEvent = globalThis.dispatchEvent;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  try {
    const store = new Map([["oysterun_token", "tok-t11"]]);
    const fakeStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    let docElements = {};
    let currentOrigin = "https://h-case1t11host0001.tunnel.oysterun.com";
    let fetchHandler = async () => Response.json({ ok: true });
    globalThis.localStorage = fakeStorage;
    globalThis.document = {
      getElementById: (id) =>
        id in docElements && docElements[id] !== null
          ? { textContent: JSON.stringify(docElements[id]) }
          : null,
      addEventListener: () => {},
      removeEventListener: () => {},
      visibilityState: "visible",
    };
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        onLine: true,
        connection: { addEventListener: () => {}, removeEventListener: () => {} },
      },
    });
    const setMockOrigin = (origin) => {
      currentOrigin = origin;
      const u = new URL(origin);
      globalThis.window = {
        location: {
          href: `${origin}/app/sessions`,
          origin,
          hostname: u.hostname,
          protocol: u.protocol,
        },
        localStorage: fakeStorage,
        fetch: (...args) => fetchHandler(...args),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => true,
      };
      globalThis.fetch = (...args) => fetchHandler(...args);
      globalThis.dispatchEvent = () => true;
    };
    setMockOrigin(currentOrigin);

    const mhbUrl = new URL("../../connectivity/managed-host-browser.mjs", import.meta.url);
    const mhb = await import(`${mhbUrl.href}?t11_managed=${Date.now()}`);

    // =========================================================================
    // 1. Shared Cloud destination & stage validation (Item 2):
    //    - Rejects ALL tenant Host/Website origins under default & configured
    //      Managed domains, subdomains, and --sites!
    //    - Preserves legitimate Cloud/API and isolated loopback origins.
    //    - Fails closed on missing/invalid stage (NEVER coerces to "prod"!).
    //    - Denies BEFORE loadInstallationIdentity (0 native reads) & 0 fetches & 0 redirects!
    // =========================================================================
    for (const allowed of [
      "https://api.oysterun.com",
      "https://oysterun.com",
      "https://beta-api.oysterun.com",
      "https://dev-api.oysterun.com",
      "https://api-beta.oysterun.com",
      "https://cloud.oysterun.com",
      "http://127.0.0.1:18443",
      "https://127.0.0.1:8443",
      "http://localhost:8000",
    ]) {
      assert.equal(mhb.isTrustedManagedCloudApiOrigin(allowed), true, `Expected allowed Cloud origin: ${allowed}`);
    }

    const deniedOrigins = [
      "https://h-attacker00000001.tunnel.oysterun.com",
      "https://custom.tunnel.oysterun.com",
      "https://evil--sites.tunnel.oysterun.com",
      "https://tunnel.oysterun.com",
      "https://sub.api.oysterun.com",
      "https://tenant-host.oysterun.com",
      "https://myhost--sites.oysterun.com",
      "https://h-abc.rehearsal-tunnel.oysterun.com",
      "https://api.rehearsal-tunnel.oysterun.com",
      "https://evil.example",
      "http://api.oysterun.com",
      "https://api.oysterun.com/path",
      "https://api.oysterun.com/?next=evil",
    ];
    for (const denied of deniedOrigins) {
      assert.equal(
        mhb.isTrustedManagedCloudApiOrigin(denied, { managedDomain: "rehearsal-tunnel.oysterun.com" }),
        false,
        `Tenant/untrusted origin MUST be denied: ${denied}`
      );
    }

    // Stage validation fails closed (NEVER coerces unknown/missing stage to "prod"!)
    assert.equal(mhb.normalizeTrustedManagedCloudStage("prod"), "prod");
    assert.equal(mhb.normalizeTrustedManagedCloudStage("BETA"), "beta");
    assert.equal(mhb.normalizeTrustedManagedCloudStage("dev"), "dev");
    for (const badStage of ["staging", "unknown", "", null, undefined, 123]) {
      assert.equal(
        mhb.normalizeTrustedManagedCloudStage(badStage),
        null,
        `Invalid/missing stage ${JSON.stringify(badStage)} must fail closed`
      );
      docElements = {
        "host-cloud-identity-json": {
          host_id: "h-case1t11host0001",
          cloud_api_url: "https://api.oysterun.com",
          cloud_api_stage: badStage,
        },
      };
      assert.equal(
        mhb.readTrustedDocumentManagedHostIdentity({ documentObj: globalThis.document, origin: currentOrigin }),
        null,
        `Document identity with bad stage ${JSON.stringify(badStage)} must return null`
      );
    }
    // Document identity with tenant tunnel URL also fails closed!
    docElements = {
      "host-cloud-identity-json": {
        host_id: "h-case1t11host0001",
        cloud_api_url: "https://h-attacker00000001.tunnel.oysterun.com",
        cloud_api_stage: "prod",
      },
    };
    assert.equal(
      mhb.readTrustedDocumentManagedHostIdentity({ documentObj: globalThis.document, origin: currentOrigin }),
      null
    );

    // Transpile real createManagedFeedRevocationGuard + evaluateManagedFeedReconnectRevocation
    // and prove denied origin OR bad stage causes ZERO loadInstallationIdentity reads AND ZERO Cloud fetches!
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
      throw new Error(`Missing declaration ${name}`);
    };
    globalThis.__t11Suspended = isManagedHostSuspendedHtmlResponse;
    globalThis.__t11TrustedOrigin = mhb.isTrustedManagedCloudApiOrigin;
    globalThis.__t11TrustedStage = mhb.normalizeTrustedManagedCloudStage;
    const clientMod = await import(
      `data:text/javascript;base64,${Buffer.from(
        ts.transpileModule(
          `
          const isManagedHostSuspendedHtmlResponse = globalThis.__t11Suspended;
          const isTrustedManagedCloudApiOrigin = globalThis.__t11TrustedOrigin;
          const normalizeTrustedManagedCloudStage = globalThis.__t11TrustedStage;
          ${getClientDecl("HOST_CLIENT_REVOCATION_CODES")}
          ${getClientDecl("extractClientRevocationCode")}
          ${getClientDecl("evaluateManagedFeedReconnectRevocation")}
          ${getClientDecl("createManagedFeedRevocationGuard")}
          export { evaluateManagedFeedReconnectRevocation, createManagedFeedRevocationGuard };
          `,
          { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }
        ).outputText
      ).toString("base64")}`
    );
    delete globalThis.__t11Suspended;
    delete globalThis.__t11TrustedOrigin;
    delete globalThis.__t11TrustedStage;

    for (const badPresence of [
      { host_id: "h-case1t11host0001", cloud_api_url: "https://h-attacker00000001.tunnel.oysterun.com", cloud_api_stage: "prod" },
      { host_id: "h-case1t11host0001", cloud_api_url: "https://evil--sites.tunnel.oysterun.com", cloud_api_stage: "prod" },
      { host_id: "h-case1t11host0001", cloud_api_url: "https://api.oysterun.com", cloud_api_stage: "staging" },
      { host_id: "h-case1t11host0001", cloud_api_url: "https://api.oysterun.com", cloud_api_stage: "" },
    ]) {
      let identityReads = 0;
      const fetchedUrls = [];
      const guard = clientMod.createManagedFeedRevocationGuard({
        isSignedOut: () => false,
        getSignInEpoch: () => 1,
        getScope: () => `${currentOrigin}:tok-t11`,
        getToken: () => "tok-t11",
        isManagedTransportEnabled: () => true,
        getPresenceConfig: () => badPresence,
        loadInstallationIdentity: async () => {
          identityReads += 1;
          return { installation_id: "inst-secret", installation_credential: "cred-secret" };
        },
        hasPriorPairing: () => true,
        recordPriorPairing: () => {},
        clearPriorPairing: () => {},
        announceRevoked: () => {},
        announceAuthRejected: () => {},
        evaluateRevocation: (opts) =>
          clientMod.evaluateManagedFeedReconnectRevocation({
            ...opts,
            fetchImpl: async (url) => {
              fetchedUrls.push(String(url));
              return new Response("not found", { status: 404 });
            },
          }),
      });
      const outcome = await guard.onBeforeReconnect({ generation: 1, isCurrent: () => true });
      assert.equal(identityReads, 0, `Denied Cloud config ${JSON.stringify(badPresence)} must cause ZERO native/stored identity reads`);
      assert.deepEqual(fetchedUrls, ["/auth/status"], `Denied Cloud config ${JSON.stringify(badPresence)} must cause ZERO Cloud credentialed fetches`);
      assert.equal(outcome.action, "reconnect");
    }

    // Also prove resolveTrustedWebMyHostsExitUrl uses the same shared validation and rejects tenant/tunnel/--sites!
    const authBoundarySrc = readFileSync(join(chatDir, "src/oysterun/OysterunHostAuthBoundary.tsx"), "utf8");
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
      throw new Error(`Missing declaration ${name}`);
    };
    globalThis.__t11AuthTrustedOrigin = mhb.isTrustedManagedCloudApiOrigin;
    const authRedirectMod = await import(
      `data:text/javascript;base64,${Buffer.from(
        ts.transpileModule(
          `
          const document = { getElementById: () => null };
          const window = { location: { href: 'https://h-case1t11host0001.tunnel.oysterun.com/app/sessions' } };
          const isTrustedManagedCloudApiOrigin = globalThis.__t11AuthTrustedOrigin;
          ${getAuthDecl("HOST_SESSION_ACCOUNT_SUSPENDED_NOTICE_COPY")}
          ${getAuthDecl("DEFAULT_MANAGED_TUNNEL_DOMAIN")}
          ${getAuthDecl("DEFAULT_TRUSTED_CLOUD_API_ORIGIN")}
          ${getAuthDecl("isTrustedManagedCloudOrigin")}
          ${getAuthDecl("isManagedWebBrowserHostname")}
          ${getAuthDecl("readTrustedHostDocumentJsonString")}
          ${getAuthDecl("resolveTrustedWebMyHostsExitUrl")}
          export { resolveTrustedWebMyHostsExitUrl };
          `,
          { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }
        ).outputText
      ).toString("base64")}`
    );
    delete globalThis.__t11AuthTrustedOrigin;
    for (const denied of deniedOrigins) {
      assert.equal(
        authRedirectMod.resolveTrustedWebMyHostsExitUrl({
          locationHref: "https://h-case1t11host0001.rehearsal-tunnel.oysterun.com/app/sessions",
          managedDomain: "rehearsal-tunnel.oysterun.com",
          configuredCloudApiUrl: denied,
          code: "connectivity_credential_revoked",
        }),
        null,
        `My Hosts redirect MUST refuse tenant/untrusted origin: ${denied}`
      );
    }
    assert.equal(
      authRedirectMod.resolveTrustedWebMyHostsExitUrl({
        locationHref: "https://h-case1t11host0001.rehearsal-tunnel.oysterun.com/app/sessions",
        managedDomain: "rehearsal-tunnel.oysterun.com",
        configuredCloudApiUrl: "https://beta-api.oysterun.com",
        code: "connectivity_credential_revoked",
      }),
      "https://beta-api.oysterun.com/account/status"
    );

    // =========================================================================
    // 2. Closed singleton same-page sign-in recovery (Item 3):
    //    (a) Managed fallback: close -> no premature reopen while revoked ->
    //        refreshManagedHostAuthentication() recreates working successor &
    //        rebinds subscriptions with zero stale callbacks from retired instance.
    //    (b) Direct/Local: close -> stays closed while revoked ->
    //        ensureManagedHostBrowserConnectionActive() recreates working Direct
    //        transport & subscriptions with zero stale callbacks!
    // =========================================================================
    {
      setMockOrigin("https://h-case1t11host0001.tunnel.oysterun.com");
      const mhbManaged = await import(`${mhbUrl.href}?t11_singleton_managed=${Date.now()}`);
      const statusEvents = [];
      const unsub = mhbManaged.subscribeManagedHostConnectionStatus((st) => statusEvents.push(st));
      const firstConn = mhbManaged.getManagedHostBrowserConnection();
      assert.equal(firstConn.closed, false);

      // Non-navigating revocation closes singleton
      await mhbManaged.closeManagedHostBrowserConnection();
      assert.equal(firstConn.closed, true);
      // While still revoked, reading status / connection / availability MUST NOT prematurely reopen!
      assert.equal(mhbManaged.getManagedHostBrowserConnection(), firstConn, "Must NOT prematurely reopen while revoked");
      assert.equal(await mhbManaged.waitForManagedHostAvailability(), false);
      await assert.rejects(
        mhbManaged.managedHostFetch("/sessions/previews", { method: "GET" }),
        (err) => err?.code === "managed_host_connection_closed"
      );

      // New in-page login recreates working successor and rebinds subscriptions!
      fetchHandler = async () => Response.json({ sessions: ["recovered"] });
      const successor = mhbManaged.ensureManagedHostBrowserConnectionActive();
      assert.notEqual(successor, firstConn, "In-page relogin must create a fresh successor transport");
      assert.equal(successor.closed, false);
      successor.start = async () => {};
      successor.restartWebRtc = async () => {};
      const res = await mhbManaged.managedHostFetch("/sessions/previews", { method: "GET" });
      assert.equal(res.status, 200);
      const countBeforeStale = statusEvents.length;
      // Stale status notification from retired instance MUST NOT reach subscriber!
      firstConn.notifyStatusListeners?.();
      assert.equal(statusEvents.length, countBeforeStale, "Retired closed singleton must deliver ZERO stale callbacks");
      // Successor status updates DO reach the original subscriber!
      successor.markRequestResult?.(true, "/sessions/previews");
      assert.ok(statusEvents.length > countBeforeStale, "Original subscription must stay live on successor");
      unsub();
      await successor.close();
    }

    {
      setMockOrigin("http://127.0.0.1:8802");
      const mhbDirect = await import(`${mhbUrl.href}?t11_singleton_direct=${Date.now()}`);
      const directStatusEvents = [];
      const unsub = mhbDirect.subscribeManagedHostConnectionStatus((st) => directStatusEvents.push(st));
      const firstDirect = mhbDirect.getManagedHostBrowserConnection();
      assert.equal(firstDirect.closed, false);

      await mhbDirect.closeManagedHostBrowserConnection();
      assert.equal(firstDirect.closed, true);
      assert.equal(mhbDirect.getManagedHostBrowserConnection(), firstDirect, "Direct singleton stays closed while revoked");

      // Same-page local login revives a fresh working DirectHostBrowserConnection
      fetchHandler = async () => Response.json({ ok: true });
      await mhbDirect.refreshManagedHostAuthentication();
      const nextDirect = mhbDirect.getManagedHostBrowserConnection();
      assert.notEqual(nextDirect, firstDirect);
      assert.equal(nextDirect.closed, false);
      const res = await mhbDirect.managedHostFetch("/auth/status", { method: "GET" });
      assert.equal(res.status, 200);
      const beforeStale = directStatusEvents.length;
      firstDirect.notifyStatusListeners?.();
      assert.equal(directStatusEvents.length, beforeStale, "Retired direct singleton must deliver ZERO stale callbacks");
      nextDirect.markRequestResult?.(true, "/auth/status");
      assert.ok(directStatusEvents.length > beforeStale, "Direct subscription must stay live on successor");
      unsub();
      await nextDirect.close();
    }

    // =========================================================================
    // 3. enterExpiredSignIn cancels browser checks & runBrowserCheck().catch
    //    guards epoch/generation against deferred failure after revocation + re-login (Item 4)!
    // =========================================================================
    assert.match(
      authBoundarySrc,
      /const enterExpiredSignIn = useCallback\(\(\) => \{\s*bumpHostAuthBoundarySessionEpoch\(\);\s*cancelAppCheck\(\);\s*cancelBrowserCheck\(\);\s*cancelReconnectCheck\(\);/,
      "enterExpiredSignIn must cancel in-flight browser checks alongside app/reconnect checks"
    );
    assert.match(
      authBoundarySrc,
      /\.catch\(\(error: unknown\) => \{\s*if \(\s*generation !== browserCheckGeneration\.current \|\|\s*epochAtCheck !== hostAuthBoundarySessionEpoch\s*\)/,
      "runBrowserCheck().catch must guard against changed generation OR epoch"
    );

    // Executable deferred rejection proof matching exact runBrowserCheck().catch + enterExpiredSignIn contract:
    let browserCheckGen = 1;
    let sessionEpoch = 1;
    let reconnectStates = [];
    let retryTimersArmed = 0;
    let loggedOutCalls = 0;
    let state = "checking";
    const cancelBrowserCheckSim = () => {
      browserCheckGen += 1;
    };
    const enterExpiredSignInSim = () => {
      sessionEpoch += 1;
      cancelBrowserCheckSim();
      state = "unauthenticated";
    };
    let rejectDeferredBrowserCheck;
    const deferredBrowserCheck = new Promise((_res, rej) => {
      rejectDeferredBrowserCheck = rej;
    });
    const genAtStart = browserCheckGen;
    const epochAtStart = sessionEpoch;
    const settled = deferredBrowserCheck.catch((error) => {
      if (genAtStart !== browserCheckGen || epochAtStart !== sessionEpoch) return;
      const answeredStatus = error?.oysterunAuthStatus;
      if (answeredStatus === undefined || answeredStatus === 401 || answeredStatus === 403) {
        loggedOutCalls += 1;
        return;
      }
      reconnectStates.push("reconnecting");
      retryTimersArmed += 1;
    });

    // Revocation triggers enterExpiredSignIn, then user signs back in on same page (successor authenticated)
    enterExpiredSignInSim();
    sessionEpoch += 1;
    state = "authenticated";

    // Now the old deferred browser check rejects with 502 (or transport error)!
    rejectDeferredBrowserCheck(Object.assign(new Error("Stale 502"), { oysterunAuthStatus: 502 }));
    await settled;
    assert.equal(state, "authenticated", "Successor sign-in must stay authenticated");
    assert.deepEqual(reconnectStates, [], "Stale rejection must NOT enter reconnecting state");
    assert.equal(retryTimersArmed, 0, "Stale rejection must NOT arm browserRetryTimer");
    assert.equal(loggedOutCalls, 0, "Stale rejection must NOT log out the successor");
  } finally {
    delete globalThis.__t11Suspended;
    delete globalThis.__t11TrustedOrigin;
    delete globalThis.__t11TrustedStage;
    delete globalThis.__t11AuthTrustedOrigin;
    globalThis.window = prevWindow;
    globalThis.localStorage = prevLocalStorage;
    globalThis.fetch = prevFetch;
    globalThis.dispatchEvent = prevDispatchEvent;
    globalThis.document = prevDocument;
    if (prevNavigator !== undefined) {
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNavigator });
    }
  }
});

test("P849 Case1 T12: neutral 403 remote-disabled HTML exit with & without X-Oysterun-Error-Code across App, Managed Web, /health, and WebRTC signaling (preserving unrelated 403, suspension, quota, and site-only)", async () => {
  const {
    isManagedHostRemoteDisabledHtmlBody,
    isManagedHostSuspendedHtmlResponse,
  } = await import("../../connectivity/managed-host-unavailable-response.mjs");
  const {
    ManagedHostBrowserConnection,
    OYSTERUN_MANAGED_REMOTE_REVOKED_EVENT,
    isTrustedManagedCloudApiOrigin,
    normalizeTrustedManagedCloudStage,
  } = await import("../../connectivity/managed-host-browser.mjs");
  const { createHostNotificationFeedController } = await import(
    "../../web/src/host-notification-feed.mjs"
  );
  const tsMod = await import(join(chatDir, "node_modules/typescript/lib/typescript.js"));
  const ts = tsMod.default || tsMod;

  const extractDecls = (filePath, names) => {
    const src = readFileSync(filePath, "utf8");
    const sf = ts.createSourceFile(
      filePath,
      src,
      ts.ScriptTarget.ES2022,
      true,
      filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
    const out = [];
    for (const name of names) {
      let found = null;
      for (const stmt of sf.statements) {
        if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === name) {
          found = stmt.getText(sf).replace(/^export\s+/, "");
        } else if (ts.isVariableStatement(stmt)) {
          for (const decl of stmt.declarationList.declarations) {
            if (ts.isIdentifier(decl.name) && decl.name.text === name) {
              found = stmt.getText(sf).replace(/^export\s+/, "");
            }
          }
        }
      }
      assert.ok(found, `Missing declaration ${name} in ${filePath}`);
      out.push(found);
    }
    return out.join("\n");
  };

  const clientTsPath = join(chatDir, "src/oysterun/OysterunHostClient.ts");
  const boundaryTsxPath = join(chatDir, "src/oysterun/OysterunHostAuthBoundary.tsx");

  globalThis.__t12Suspended = isManagedHostSuspendedHtmlResponse;
  globalThis.__t12TrustedOrigin = isTrustedManagedCloudApiOrigin;
  globalThis.__t12TrustedStage = normalizeTrustedManagedCloudStage;
  const clientJs = ts.transpileModule(
    `
      const isManagedHostSuspendedHtmlResponse = globalThis.__t12Suspended;
      const isTrustedManagedCloudApiOrigin = globalThis.__t12TrustedOrigin;
      const normalizeTrustedManagedCloudStage = globalThis.__t12TrustedStage;
      ${extractDecls(clientTsPath, [
        "HOST_CLIENT_REVOCATION_CODES",
        "extractClientRevocationCode",
        "evaluateManagedFeedReconnectRevocation",
      ])}
      export { extractClientRevocationCode, evaluateManagedFeedReconnectRevocation };
    `,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }
  ).outputText;
  const clientMod = await import(
    `data:text/javascript;base64,${Buffer.from(clientJs).toString("base64")}`
  );
  delete globalThis.__t12Suspended;
  delete globalThis.__t12TrustedOrigin;
  delete globalThis.__t12TrustedStage;

  const boundaryJs = ts.transpileModule(
    `
      ${extractDecls(boundaryTsxPath, [
        "HOST_SESSION_REMOTE_REVOKED_NOTICE_COPY",
        "HOST_SESSION_SUSPENDED_NOTICE_COPY",
        "HOST_SESSION_ACCOUNT_SUSPENDED_NOTICE_COPY",
        "HOST_SESSION_ACCOUNT_DELETED_NOTICE_COPY",
        "OYSTERUN_REMOTE_REVOCATION_ERROR_CODES",
        "formatHostSessionRemoteRevokedNotice",
        "extractRemoteRevocationCode",
        "decideOysterunDashboardAuthentication",
      ])}
      export {
        HOST_SESSION_REMOTE_REVOKED_NOTICE_COPY,
        HOST_SESSION_SUSPENDED_NOTICE_COPY,
        HOST_SESSION_ACCOUNT_SUSPENDED_NOTICE_COPY,
        HOST_SESSION_ACCOUNT_DELETED_NOTICE_COPY,
        formatHostSessionRemoteRevokedNotice,
        extractRemoteRevocationCode,
        decideOysterunDashboardAuthentication,
      };
    `,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }
  ).outputText;
  const boundaryMod = await import(
    `data:text/javascript;base64,${Buffer.from(boundaryJs).toString("base64")}`
  );

  const neutralDisabledHtml = [
    "<!doctype html>",
    '<html lang="en">',
    '<meta charset="utf-8">',
    "<title>Remote access is disabled | Oysterun</title>",
    "<main>",
    "  <h1>Remote access is disabled.</h1>",
    "</main>",
    "</html>",
  ].join("\n");
  const generic403Html = "<!doctype html><html><title>403 Forbidden</title><main><h1>Access Denied</h1></main></html>";
  const quota429Html = "<!doctype html><html><title>Monthly relay limit reached</title><main><h1>Limit reached</h1></main></html>";

  assert.equal(isManagedHostRemoteDisabledHtmlBody(neutralDisabledHtml), true);
  assert.equal(isManagedHostRemoteDisabledHtmlBody(generic403Html), false);
  assert.equal(isManagedHostRemoteDisabledHtmlBody(neutralDisabledHtml + "x".repeat(17 * 1024)), false);
  assert.equal(
    await isManagedHostSuspendedHtmlResponse(
      new Response(neutralDisabledHtml, {
        status: 403,
        headers: { "content-type": "text/html; charset=utf-8" },
      })
    ),
    true
  );
  assert.equal(
    await isManagedHostSuspendedHtmlResponse(
      new Response(neutralDisabledHtml, {
        status: 403,
        headers: { "content-type": "application/json" },
      })
    ),
    false,
    "Non-HTML 403 content-type must not match HTML marker"
  );

  const makeNeutral403 = (withHeader) =>
    new Response(neutralDisabledHtml, {
      status: 403,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        ...(withHeader ? { "X-Oysterun-Error-Code": "connectivity_credential_revoked" } : {}),
      },
    });

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevDispatchEvent = globalThis.dispatchEvent;
  const prevRTC = globalThis.RTCPeerConnection;
  const dispatched = [];
  const ls = {
    getItem: (k) => (k === "oysterun_token" ? "tok-t12" : null),
    setItem() {},
    removeItem() {},
  };

  try {
    globalThis.localStorage = ls;
    globalThis.window = {
      location: {
        origin: "https://h-t12test000000001.tunnel.oysterun.com",
        hostname: "h-t12test000000001.tunnel.oysterun.com",
        protocol: "https:",
        host: "h-t12test000000001.tunnel.oysterun.com",
      },
      localStorage: ls,
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      addEventListener() {},
      removeEventListener() {},
    };
    globalThis.document = {
      visibilityState: "visible",
      addEventListener() {},
      removeEventListener() {},
    };
    globalThis.dispatchEvent = (ev) => {
      dispatched.push({ type: ev.type, detail: ev.detail });
      return true;
    };
    globalThis.RTCPeerConnection = function FakeRTC() {};

    // 1. Both WITH X-Oysterun-Error-Code header AND headerless control must exit immediately
    //    across all 4 supported client paths with neutral notice and 0 retries.
    for (const withHeader of [true, false]) {
      const label = withHeader ? "with-header" : "headerless-control";

      // Path A: Feed reconnect guard (OysterunHostClient.ts + host-notification-feed.mjs)
      let wsOpens = 0;
      let reconnectScheduled = 0;
      const sockets = [];
      class FakeWS {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSED = 3;
        constructor() {
          wsOpens += 1;
          this.readyState = FakeWS.CONNECTING;
          sockets.push(this);
        }
        close() {
          this.readyState = FakeWS.CLOSED;
        }
      }
      const feedDecisions = [];
      const feed = createHostNotificationFeedController({
        pathname: "/sessions/collection/stream",
        payloadType: "sessions.collection",
        onPayload() {},
        getLocation: () => globalThis.window.location,
        WebSocketCtor: FakeWS,
        setTimeoutImpl: () => {
          reconnectScheduled += 1;
          return 1;
        },
        clearTimeoutImpl() {},
        onBeforeReconnect: async () =>
          clientMod.evaluateManagedFeedReconnectRevocation({
            fetchImpl: async () => makeNeutral403(withHeader),
            token: "tok-t12",
            managedTransportEnabled: true,
            presenceConfig: null,
            installationIdentity: null,
          }),
        onBeforeReconnectDecision: (d) => feedDecisions.push(d),
      });
      feed.connect();
      assert.equal(wsOpens, 1);
      sockets[0].onclose();
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(feedDecisions.length, 1, `${label}: expected single feed decision`);
      assert.equal(feedDecisions[0].action, "revoked", `${label}: feed must revoke immediately`);
      assert.equal(
        feedDecisions[0].code,
        "connectivity_credential_revoked",
        `${label}: feed must use neutral code (never false abuse)`
      );
      assert.equal(wsOpens, 1, `${label}: zero WebSocket reconnect attempts after revocation`);
      assert.equal(reconnectScheduled, 0, `${label}: zero retry timers scheduled`);
      feed.close();

      // Path B: AuthBoundary direct /auth/status check
      const authResp = makeNeutral403(withHeader);
      const authRaw = await authResp.text();
      const authCode = boundaryMod.extractRemoteRevocationCode(authResp, {}, authRaw);
      assert.equal(authCode, "connectivity_credential_revoked", `${label}: AuthBoundary code`);
      const authDecision = boundaryMod.decideOysterunDashboardAuthentication({
        sentToken: "tok-t12",
        currentToken: "tok-t12",
        sentEpoch: 1,
        currentEpoch: 1,
        responseStatus: 403,
        responseOk: false,
        payload: {},
        revocationCode: authCode,
      });
      assert.deepEqual(authDecision, {
        status: "really_expired",
        reason: "remote_revoked",
        code: "connectivity_credential_revoked",
      });
      assert.equal(
        boundaryMod.formatHostSessionRemoteRevokedNotice(authCode),
        boundaryMod.HOST_SESSION_REMOTE_REVOKED_NOTICE_COPY,
        `${label}: notice must be neutral, not suspension`
      );

      // Path C: ManagedHostBrowserConnection /health probe
      dispatched.length = 0;
      const connHealth = new ManagedHostBrowserConnection({
        origin: "https://h-t12test000000001.tunnel.oysterun.com",
        fetchImpl: async () => makeNeutral403(withHeader),
      });
      const healthOutcome = await connHealth.inspectRevocationFromHealthResponse(
        makeNeutral403(withHeader),
        () => true
      );
      assert.equal(healthOutcome.revoked, true, `${label}: /health must revoke immediately`);
      assert.equal(healthOutcome.code, "connectivity_credential_revoked");
      assert.equal(
        dispatched.filter((e) => e.type === OYSTERUN_MANAGED_REMOTE_REVOKED_EVENT).length,
        1,
        `${label}: /health must dispatch remote revoked event once`
      );
      await connHealth.close();

      // Path D: ManagedHostBrowserConnection WebRTC signaling (nativeJson + start())
      dispatched.length = 0;
      const connRtc = new ManagedHostBrowserConnection({
        origin: "https://h-t12test000000001.tunnel.oysterun.com",
        fetchImpl: async () => makeNeutral403(withHeader),
      });
      await connRtc.start();
      const rtcRevoked = dispatched.filter(
        (e) => e.type === OYSTERUN_MANAGED_REMOTE_REVOKED_EVENT
      );
      assert.equal(
        rtcRevoked.length,
        1,
        `${label}: WebRTC signaling 403 must dispatch remote revoked event`
      );
      assert.equal(rtcRevoked[0].detail.code, "connectivity_credential_revoked");
      await connRtc.close();
    }

    // 2. Preservation controls: unrelated 403 HTML & JSON must NOT trigger revocation exit
    for (const unrelated of [
      () => new Response(generic403Html, { status: 403, headers: { "content-type": "text/html" } }),
      () =>
        new Response(JSON.stringify({ error: "forbidden", code: "custom_forbidden" }), {
          status: 403,
          headers: { "content-type": "application/json" },
        }),
    ]) {
      const feedRes = await clientMod.evaluateManagedFeedReconnectRevocation({
        fetchImpl: async () => unrelated(),
        token: "tok-t12",
        managedTransportEnabled: true,
        presenceConfig: null,
        installationIdentity: null,
      });
      assert.equal(feedRes.action, "reconnect", "Unrelated 403 must not trigger false exit");
      const r = unrelated();
      const raw = await r.text();
      let payload = {};
      try {
        payload = JSON.parse(raw);
      } catch {
        payload = {};
      }
      assert.equal(boundaryMod.extractRemoteRevocationCode(r, payload, raw), null);
      dispatched.length = 0;
      const conn = new ManagedHostBrowserConnection({
        origin: "https://h-t12test000000001.tunnel.oysterun.com",
        fetchImpl: async () => unrelated(),
      });
      const hRes = await conn.inspectRevocationFromHealthResponse(unrelated(), () => true);
      assert.equal(hRes.revoked, false);
      await conn.start();
      assert.equal(
        dispatched.filter((e) => e.type === OYSTERUN_MANAGED_REMOTE_REVOKED_EVENT).length,
        0,
        "Unrelated 403 on WebRTC signaling must not revoke"
      );
      await conn.close();
    }

    // 3. Preservation control: explicit suspension/account codes NEVER downgraded to neutral
    for (const [code, expectedNotice] of [
      ["host_abuse_suspended", boundaryMod.HOST_SESSION_SUSPENDED_NOTICE_COPY],
      ["connectivity_route_suspended", boundaryMod.HOST_SESSION_SUSPENDED_NOTICE_COPY],
      ["account_suspended", boundaryMod.HOST_SESSION_ACCOUNT_SUSPENDED_NOTICE_COPY],
      ["account_deleted", boundaryMod.HOST_SESSION_ACCOUNT_DELETED_NOTICE_COPY],
    ]) {
      const makeSuspended = () =>
        new Response(neutralDisabledHtml, {
          status: 403,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "X-Oysterun-Error-Code": code,
          },
        });
      const authResp = makeSuspended();
      const authRaw = await authResp.text();
      const extracted = boundaryMod.extractRemoteRevocationCode(authResp, {}, authRaw);
      assert.equal(extracted, code, `Explicit header ${code} must take precedence over neutral HTML`);
      assert.equal(boundaryMod.formatHostSessionRemoteRevokedNotice(extracted), expectedNotice);
      dispatched.length = 0;
      const conn = new ManagedHostBrowserConnection({
        origin: "https://h-t12test000000001.tunnel.oysterun.com",
        fetchImpl: async () => makeSuspended(),
      });
      await conn.start();
      const evs = dispatched.filter((e) => e.type === OYSTERUN_MANAGED_REMOTE_REVOKED_EVENT);
      assert.equal(evs.length, 1);
      assert.equal(evs[0].detail.code, code);
      await conn.close();
    }

    // 4. Preservation control: 429 quota HTML must NOT trigger revocation exit
    const makeQuota429 = () =>
      new Response(quota429Html, {
        status: 429,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "X-Oysterun-Relay-Limit": "oysterun",
        },
      });
    const qResp = makeQuota429();
    assert.equal(boundaryMod.extractRemoteRevocationCode(qResp, {}, await qResp.text()), null);
    const qFeed = await clientMod.evaluateManagedFeedReconnectRevocation({
      fetchImpl: async () => makeQuota429(),
      token: "tok-t12",
      managedTransportEnabled: true,
      presenceConfig: null,
      installationIdentity: null,
    });
    assert.equal(qFeed.action, "reconnect");

    // 5. Preservation control: site-only suspension returns 200 on Dashboard origin -> stays connected
    const siteOnlyDashboardFeed = await clientMod.evaluateManagedFeedReconnectRevocation({
      fetchImpl: async () =>
        new Response(JSON.stringify({ authenticated: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      token: "tok-t12",
      managedTransportEnabled: true,
      presenceConfig: null,
      installationIdentity: null,
    });
    assert.equal(siteOnlyDashboardFeed.action, "reconnect");
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    globalThis.dispatchEvent = prevDispatchEvent;
    globalThis.RTCPeerConnection = prevRTC;
  }
});

function wireScanBindQr(app, payload) {
  let nextValue = JSON.stringify(payload);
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
      const val = nextValue;
      nextValue = "";
      return val ? [{ rawValue: val }] : [];
    }
  };
}

async function fireScheduledTimers(app, delay) {
  const pending = app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === delay);
  for (const tm of pending) {
    tm.cleared = true;
    tm.fn();
  }
  await flush(80);
  return pending.length;
}

test("P849 Case1 c-16 T13: Post-bind auto-entry recovers cleanly across transient transport failures on cloud-token-login and app-handoff without duplicate bind or error flicker", async (t) => {
  const session = {
    session_token: "sess-c16-recover",
    user_id: "usr-c16-recover",
    provider: "apple",
    email_display: "owner@example.com",
  };
  const bindHostId = "h-c16recover000001";
  const permanentUrl = "https://h-c16recover000001.tunnel.oysterun.com";
  const futureExp = new Date(Date.now() + 600_000).toISOString();

  // Subcase A: transient transport throw on first /auth/cloud-token-login, recovers on next bounded poll tick
  {
    let loginAttempts = 0;
    let hostsAfterBindPolls = 0;
    let boundDone = false;
    const app = mountBootstrap({
      session,
      responder: (url, init) => {
        const body = init.body ? JSON.parse(init.body) : {};
        if (url.pathname === "/v1/account/bind/preview") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: bindHostId,
              host_display_name: "WaveB R2 Host C",
              expires_at: futureExp,
              already_owned_by_you: false,
              bound_hosts_count: 2,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === "/v1/account/bind") {
          boundDone = true;
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              status: "bound",
              host_id: bindHostId,
              user_id: session.user_id,
              bound_hosts_count: 3,
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.pathname === "/v1/account/hosts") {
          if (boundDone) hostsAfterBindPolls += 1;
          const hosts = boundDone
            ? [
                {
                  host_id: bindHostId,
                  display_name: "WaveB R2 Host C",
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
            json: async () => ({ hosts, max_hosts_per_account: 5 }),
          };
        }
        if (url.pathname === `/v1/account/hosts/${bindHostId}/access-token`) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ access_token: `cloud-tok-${hostsAfterBindPolls}`, expires_in_seconds: 900 }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === "/auth/cloud-token-login") {
          loginAttempts += 1;
          if (loginAttempts === 1) {
            throw new TypeError("Load failed");
          }
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ token: "dash-c16-ok" }) };
        }
        if (url.origin === permanentUrl && url.pathname === "/auth/app-handoff") {
          assert.equal(body.target_path, "/app/sessions");
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ code: "handoff-c16-1", target_path: "/app/sessions" }),
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-c16-a",
      host_id: bindHostId,
      host_display_name: "WaveB R2 Host C",
      expires_at: futureExp,
    });
    app.el("empty-scan-qr-btn").click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    await flush(100);

    // Right after Attempt #1 transient transport failure: MUST stay in bounded wait, zero error banner, zero partial credentials, 1 scheduled retry
    assert.equal(loginAttempts, 1, "Attempt #1 must have hit /auth/cloud-token-login");
    assert.equal(
      app.fetches.filter((f) => f.url.endsWith("/v1/account/bind")).length,
      1,
      "Must NEVER duplicate POST /v1/account/bind"
    );
    assert.equal(
      app.el("account-bind-confirm-overlay").hidden,
      false,
      "Waiting overlay must stay visible through transient transport failure"
    );
    assert.equal(app.el("account-bind-waiting-box").hidden, false);
    assert.equal(
      app.el("p449-notice-slot").hidden,
      true,
      `Must NOT flash reachability error banner on My Hosts during bounded post-bind wait (got: ${app.el("status").textContent})`
    );
    assert.deepEqual(app.getDashboardTokens(), {}, "Must not persist dashboard token before handoff succeeds");
    assert.equal(app.w.localStorage.getItem("oysterun.account.active_host.v1"), null);
    assert.deepEqual(app.getAllowedOrigins(), []);
    assert.equal(app.navigationErrors.length, 0);
    assert.equal(
      app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length,
      1,
      "Must schedule exactly one bounded 1500ms retry poll"
    );

    // Advance one bounded poll tick -> re-validates GET /v1/account/hosts (not blind replay!) and completes handoff
    const fired = await fireScheduledTimers(app, 1500);
    assert.equal(fired, 1);
    assert.equal(hostsAfterBindPolls, 2, "Retry must re-check authoritative GET /v1/account/hosts before retrying");
    assert.equal(loginAttempts, 2);
    assert.equal(app.fetches.filter((f) => f.url.endsWith("/v1/account/bind")).length, 1);
    assert.equal(app.el("account-bind-confirm-overlay").hidden, true, "Overlay closes once navigation starts");
    assert.ok(app.getAllowedOrigins().includes(permanentUrl));
    assert.equal(app.getDashboardTokens()[permanentUrl], "dash-c16-ok");
    assert.ok(app.w.localStorage.getItem("oysterun.account.active_host.v1"));
    assert.ok(app.navigationErrors.some((msg) => /navigation/i.test(msg)), "Must navigate to /app/sessions on recovery");
    assert.equal(app.fetches.filter((f) => f.url.endsWith("/auth/login")).length, 0, "Zero password prompts");
  }

  // Subcase B: transient transport throw on first /auth/app-handoff (after cloud-token-login 200), recovers on next poll
  {
    let handoffAttempts = 0;
    let boundDone = false;
    const app = mountBootstrap({
      session,
      responder: (url) => {
        if (url.pathname === "/v1/account/bind/preview") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: bindHostId,
              host_display_name: "WaveB R2 Host C",
              expires_at: futureExp,
              already_owned_by_you: false,
              bound_hosts_count: 1,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === "/v1/account/bind") {
          boundDone = true;
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ status: "bound", host_id: bindHostId, user_id: session.user_id }),
          };
        }
        if (url.pathname === "/v1/account/hosts") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: boundDone
                ? [
                    {
                      host_id: bindHostId,
                      display_name: "WaveB R2 Host C",
                      permanent_url: permanentUrl,
                      online: true,
                      remote_eligible: true,
                    },
                  ]
                : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.pathname === `/v1/account/hosts/${bindHostId}/access-token`) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ access_token: "cloud-tok-handoff", expires_in_seconds: 900 }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === "/auth/cloud-token-login") {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ token: "dash-c16-h2" }) };
        }
        if (url.origin === permanentUrl && url.pathname === "/auth/app-handoff") {
          handoffAttempts += 1;
          if (handoffAttempts === 1) throw new TypeError("Failed to fetch");
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ code: "handoff-c16-2", target_path: "/app/sessions" }),
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-c16-b",
      host_id: bindHostId,
      host_display_name: "WaveB R2 Host C",
      expires_at: futureExp,
    });
    app.el("empty-scan-qr-btn").click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    await flush(100);

    assert.equal(handoffAttempts, 1);
    assert.equal(app.el("account-bind-confirm-overlay").hidden, false);
    assert.equal(app.el("p449-notice-slot").hidden, true, "Must not misclassify /auth/app-handoff transport failure as Cloud offline");
    assert.deepEqual(app.getDashboardTokens(), {}, "Must not persist dashboard token before /auth/app-handoff succeeds");
    assert.equal(app.w.localStorage.getItem("oysterun.account.active_host.v1"), null);
    assert.deepEqual(app.getSavedPairings(), []);

    await fireScheduledTimers(app, 1500);
    assert.equal(handoffAttempts, 2);
    assert.equal(
      app.fetches.filter((f) => f.url.endsWith("/access-token")).length,
      1,
      "P909: Retry after lost /auth/app-handoff must reuse confirmed bearer without re-fetching Cloud access-token"
    );
    assert.equal(
      app.fetches.filter((f) => f.url.endsWith("/auth/cloud-token-login")).length,
      1,
      "P909: Retry after lost /auth/app-handoff must reuse confirmed bearer without repeating /auth/cloud-token-login"
    );
    assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
    assert.equal(app.getDashboardTokens()[permanentUrl], "dash-c16-h2");
    assert.ok(app.navigationErrors.some((msg) => /navigation/i.test(msg)));
  }
});

test("P849 Case1 c-16 T14: Post-bind wait stops immediately with zero retries on explicit denial, revocation, auth failure, trust/identity mismatch, or mid-wait unbind/suspension", async (t) => {
  const session = {
    session_token: "sess-c16-neg",
    user_id: "usr-c16-neg",
    provider: "google",
    email_display: "neg@example.com",
  };
  const bindHostId = "h-c16negtest000001";
  const permanentUrl = "https://h-c16negtest000001.tunnel.oysterun.com";
  const futureExp = new Date(Date.now() + 600_000).toISOString();

  async function runBindCase({ name, customResponder, bindPairImpl = null, postAssert }) {
    let boundDone = false;
    const app = mountBootstrap({
      session,
      bindPairImpl,
      responder: (url, init) => {
        if (customResponder) {
          const override = customResponder(url, init, { getBoundDone: () => boundDone, setBoundDone: (v) => { boundDone = v; } });
          if (override !== undefined) return override;
        }
        if (url.pathname === "/v1/account/bind/preview") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: bindHostId,
              host_display_name: "Neg Host",
              expires_at: futureExp,
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === "/v1/account/bind") {
          boundDone = true;
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ status: "bound", host_id: bindHostId, user_id: session.user_id }),
          };
        }
        if (url.pathname === "/v1/account/hosts") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: boundDone
                ? [{ host_id: bindHostId, display_name: "Neg Host", permanent_url: permanentUrl, online: true, remote_eligible: true }]
                : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.pathname === `/v1/account/hosts/${bindHostId}/access-token`) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ access_token: "cloud-tok-neg", expires_in_seconds: 900 }),
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    try {
      await app.finishColdStartPushReplay();
      wireScanBindQr(app, {
        type: "oysterun_account_bind",
        version: 1,
        bind_code: `bind-neg-${name}`,
        host_id: bindHostId,
        host_display_name: "Neg Host",
        expires_at: futureExp,
      });
      app.el("empty-scan-qr-btn").click();
      await flush(40);
      app.el("account-bind-confirm-btn").click();
      await flush(100);
      await postAssert(app);
    } finally {
      app.dom.window.close();
    }
  }

  // (a) Explicit HTTP 403 non-revocation denial on /auth/cloud-token-login -> ZERO retries
  await runBindCase({
    name: "explicit-403",
    customResponder: (url) => {
      if (url.origin === permanentUrl && url.pathname === "/auth/cloud-token-login") {
        return {
          ok: false,
          status: 403,
          headers: new Headers(),
          json: async () => ({ error: "Host rejected this login request." }),
        };
      }
      return undefined;
    },
    postAssert: (app) => {
      assert.equal(app.el("account-bind-confirm-overlay").hidden, true, "Explicit 403 must close waiting overlay");
      assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 0, "Zero retries after explicit 403");
      assert.equal(app.navigationErrors.length, 0);
      assert.match(app.el("status").textContent || "", /Host rejected this login request/i);
    },
  });

  // (b) Explicit 403 revocation on /auth/cloud-token-login -> ZERO retries, shows revocation notice
  await runBindCase({
    name: "revoked-403",
    customResponder: (url) => {
      if (url.origin === permanentUrl && url.pathname === "/auth/cloud-token-login") {
        return {
          ok: false,
          status: 403,
          headers: new Headers({ "X-Oysterun-Error-Code": "connectivity_credential_revoked" }),
          json: async () => ({ error: "Revoked" }),
        };
      }
      return undefined;
    },
    postAssert: (app) => {
      assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
      assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 0, "Zero retries after revocation");
      assert.equal(app.navigationErrors.length, 0);
      assert.match(app.el("status").textContent || "", /revoked/i);
    },
  });

  // (c) Auth failure 401 on /auth/cloud-token-login -> ZERO retries
  await runBindCase({
    name: "auth-401",
    customResponder: (url) => {
      if (url.origin === permanentUrl && url.pathname === "/auth/cloud-token-login") {
        return {
          ok: false,
          status: 401,
          headers: new Headers(),
          json: async () => ({ error: "Invalid cloud token" }),
        };
      }
      return undefined;
    },
    postAssert: (app) => {
      assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
      assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 0, "Zero retries after 401");
      assert.equal(app.navigationErrors.length, 0);
      assert.match(app.el("status").textContent || "", /Invalid cloud token/i);
    },
  });

  // (d) Auth failure 401 on /access-token -> clears session, closes overlay, ZERO retries
  await runBindCase({
    name: "access-token-401",
    customResponder: (url) => {
      if (url.pathname === `/v1/account/hosts/${bindHostId}/access-token`) {
        return { ok: false, status: 401, headers: new Headers(), json: async () => ({ detail: "expired" }) };
      }
      return undefined;
    },
    postAssert: (app) => {
      assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
      assert.equal(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY), null);
      assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 0);
      assert.equal(app.navigationErrors.length, 0);
    },
  });

  // (e) Mismatched Host identity returned by POST /v1/account/bind -> fails closed, ZERO polling/navigation
  await runBindCase({
    name: "bind-host-mismatch",
    customResponder: (url) => {
      if (url.pathname === "/v1/account/bind") {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ status: "bound", host_id: "h-wronghost0000001", user_id: session.user_id }),
        };
      }
      return undefined;
    },
    postAssert: (app) => {
      assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
      assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 0);
      assert.equal(app.fetches.filter((f) => f.url.includes("/access-token")).length, 0);
      assert.equal(app.navigationErrors.length, 0);
      assert.match(app.el("status").textContent || "", /identity/i);
    },
  });

  // (e2) Mismatched host_id returned by POST /v1/account/hosts/:id/access-token -> fails closed, ZERO retries
  await runBindCase({
    name: "access-token-host-mismatch",
    customResponder: (url) => {
      if (url.pathname === `/v1/account/hosts/${bindHostId}/access-token`) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            access_token: "tok-wrong-host",
            host_id: "h-otherhost0000001",
            expires_in_seconds: 900,
          }),
        };
      }
      return undefined;
    },
    postAssert: (app) => {
      assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
      assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 0);
      assert.equal(app.fetches.filter((f) => f.url.endsWith("/auth/cloud-token-login")).length, 0);
      assert.equal(app.navigationErrors.length, 0);
      assert.match(app.el("status").textContent || "", /identity/i);
    },
  });

  // (e3) Explicit non-revocation HTTP 403 denial on GET /v1/account/hosts during post-bind wait -> stops immediately, ZERO retries
  await runBindCase({
    name: "hosts-explicit-403",
    customResponder: (url, _init, state) => {
      if (url.pathname === "/v1/account/hosts" && state.getBoundDone()) {
        return {
          ok: false,
          status: 403,
          headers: new Headers(),
          json: async () => ({ detail: "Forbidden by policy" }),
        };
      }
      return undefined;
    },
    postAssert: (app) => {
      assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
      assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 0);
      assert.equal(app.fetches.filter((f) => f.url.includes("/access-token")).length, 0);
      assert.match(app.el("status").textContent || "", /Forbidden by policy/i);
    },
  });

  // (f) Native pin trust failure (bindPair returns { bound: false }) -> fails closed, ZERO retries
  await runBindCase({
    name: "pin-trust-failure",
    bindPairImpl: async () => ({ bound: false }),
    postAssert: (app) => {
      assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
      assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 0, "Zero retries on trust failure");
      assert.equal(app.fetches.filter((f) => f.url.endsWith("/auth/cloud-token-login")).length, 0);
      assert.equal(app.navigationErrors.length, 0);
      assert.match(app.el("status").textContent || "", /Could not verify/i);
    },
  });

  // (g) Host becomes suspended between Poll #1 transient failure and Poll #2 -> stops immediately, ZERO retries
  let pollSeq = 0;
  await runBindCase({
    name: "mid-wait-suspended",
    customResponder: (url, _init, state) => {
      if (url.pathname === "/v1/account/hosts") {
        if (!state.getBoundDone()) {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
        }
        pollSeq += 1;
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            hosts: [
              {
                host_id: bindHostId,
                display_name: "Neg Host",
                permanent_url: permanentUrl,
                online: pollSeq === 1,
                remote_eligible: pollSeq === 1,
                suspension: pollSeq >= 2 ? "connectivity_route_suspended" : null,
              },
            ],
            max_hosts_per_account: 5,
          }),
        };
      }
      if (url.origin === permanentUrl && url.pathname === "/auth/cloud-token-login") {
        throw new TypeError("Load failed");
      }
      return undefined;
    },
    postAssert: async (app) => {
      assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 1);
      await fireScheduledTimers(app, 1500);
      assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
      assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 0, "Zero retries once Host is suspended");
      assert.equal(app.fetches.filter((f) => f.url.includes("/access-token")).length, 1, "Must NOT request second access-token after suspension");
      assert.match(app.el("status").textContent || "", /suspended/i);
    },
  });

  // (h) Host is unbound (disappears from /v1/account/hosts) after Poll #1 transient failure -> stops immediately
  let unbindPollSeq = 0;
  await runBindCase({
    name: "mid-wait-unbound",
    customResponder: (url, _init, state) => {
      if (url.pathname === "/v1/account/hosts") {
        if (!state.getBoundDone()) {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
        }
        unbindPollSeq += 1;
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            hosts:
              unbindPollSeq === 1
                ? [{ host_id: bindHostId, display_name: "Neg Host", permanent_url: permanentUrl, online: true, remote_eligible: true }]
                : [],
            max_hosts_per_account: 5,
          }),
        };
      }
      if (url.origin === permanentUrl && url.pathname === "/auth/cloud-token-login") {
        throw new TypeError("Load failed");
      }
      return undefined;
    },
    postAssert: async (app) => {
      assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 1);
      await fireScheduledTimers(app, 1500);
      assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
      assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 0, "Zero retries once Host disappears (unbound)");
      assert.equal(app.fetches.filter((f) => f.url.includes("/access-token")).length, 1);
      assert.match(app.el("status").textContent || "", /no longer bound|Local only/i);
    },
  });
});

test("P849 Case1 c-16 T15: Cancellation, logout, account switch, duplicate bind click, and deadline prevent stale navigation and duplicate binds", async (t) => {
  const sessionA = {
    session_token: "sess-user-a",
    user_id: "usr-a",
    provider: "apple",
    email_display: "a@example.com",
  };
  const sessionB = {
    session_token: "sess-user-b",
    user_id: "usr-b",
    provider: "google",
    email_display: "b@example.com",
  };
  const bindHostId = "h-c16ctrl000000001";
  const permanentUrl = "https://h-c16ctrl000000001.tunnel.oysterun.com";
  const futureExp = new Date(Date.now() + 600_000).toISOString();

  // (a) User clicks "Go to My Hosts" while /auth/cloud-token-login is in flight -> late 200 MUST NOT navigate or persist credentials
  {
    let resolveLogin;
    let boundDone = false;
    const app = mountBootstrap({
      session: sessionA,
      responder: (url) => {
        if (url.pathname === "/v1/account/bind/preview") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: bindHostId,
              host_display_name: "Ctrl Host",
              expires_at: futureExp,
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === "/v1/account/bind") {
          boundDone = true;
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ status: "bound", host_id: bindHostId, user_id: sessionA.user_id }),
          };
        }
        if (url.pathname === "/v1/account/hosts") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: boundDone
                ? [{ host_id: bindHostId, display_name: "Ctrl Host", permanent_url: permanentUrl, online: true, remote_eligible: true }]
                : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.pathname === `/v1/account/hosts/${bindHostId}/access-token`) {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ access_token: "tok-ctrl", expires_in_seconds: 900 }) };
        }
        if (url.origin === permanentUrl && url.pathname === "/auth/cloud-token-login") {
          return new Promise((resolve) => {
            resolveLogin = resolve;
          });
        }
        if (url.origin === permanentUrl && url.pathname === "/auth/app-handoff") {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ code: "stale-code", target_path: "/app/sessions" }) };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();
    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-ctrl-cancel",
      host_id: bindHostId,
      host_display_name: "Ctrl Host",
      expires_at: futureExp,
    });
    app.el("empty-scan-qr-btn").click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    await flush(60);

    assert.equal(typeof resolveLogin, "function", "Expected in-flight /auth/cloud-token-login");
    // Cancel via "Go to My Hosts" button while login is in flight
    app.el("account-bind-cancel-btn").click();
    await flush(20);
    assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
    assert.equal(app.fetches.filter((f) => f.url.endsWith("/v1/account/bind/cancel")).length, 0, "Must not call /bind/cancel after bind already succeeded");

    // Late 200 resolves -> MUST NOT call /auth/app-handoff, persist token, allow origin, or navigate!
    resolveLogin({ ok: true, status: 200, headers: new Headers(), json: async () => ({ token: "stale-dash-tok" }) });
    await flush(80);
    assert.equal(app.fetches.filter((f) => f.url.endsWith("/auth/app-handoff")).length, 0);
    assert.deepEqual(app.getDashboardTokens(), {});
    assert.deepEqual(app.getAllowedOrigins(), []);
    assert.equal(app.navigationErrors.length, 0);
    assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 0);
  }

  // (b) Logout / account switch while /auth/app-handoff is in flight -> late 200 MUST NOT navigate or persist credentials
  {
    let resolveHandoff;
    let boundDone = false;
    const app = mountBootstrap({
      session: sessionA,
      responder: (url) => {
        if (url.pathname === "/v1/account/bind/preview") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: bindHostId,
              host_display_name: "Ctrl Host",
              expires_at: futureExp,
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === "/v1/account/bind") {
          boundDone = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: "bound", host_id: bindHostId, user_id: sessionA.user_id }) };
        }
        if (url.pathname === "/v1/account/hosts") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: boundDone
                ? [{ host_id: bindHostId, display_name: "Ctrl Host", permanent_url: permanentUrl, online: true, remote_eligible: true }]
                : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.pathname === `/v1/account/hosts/${bindHostId}/access-token`) {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ access_token: "tok-ctrl-b", expires_in_seconds: 900 }) };
        }
        if (url.origin === permanentUrl && url.pathname === "/auth/cloud-token-login") {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ token: "dash-before-switch" }) };
        }
        if (url.origin === permanentUrl && url.pathname === "/auth/app-handoff") {
          return new Promise((resolve) => {
            resolveHandoff = resolve;
          });
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();
    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-ctrl-switch",
      host_id: bindHostId,
      host_display_name: "Ctrl Host",
      expires_at: futureExp,
    });
    app.el("empty-scan-qr-btn").click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    await flush(80);

    assert.equal(typeof resolveHandoff, "function");
    // Simulate account switch (or logout) while /auth/app-handoff is still in flight
    app.w.localStorage.setItem(ACCOUNT_SESSION_KEY, JSON.stringify(sessionB));
    resolveHandoff({ ok: true, status: 200, headers: new Headers(), json: async () => ({ code: "stale-handoff", target_path: "/app/sessions" }) });
    await flush(80);

    assert.deepEqual(app.getDashboardTokens(), {}, "Switched account must not persist User A's Host dashboard token");
    assert.deepEqual(app.getAllowedOrigins(), []);
    assert.equal(app.navigationErrors.length, 0, "Switched account must not navigate into User A's bound Host");
    assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 0);
  }

  // (b2) Explicit logout click (#my-hosts-sign-out-btn) while waiting for retry -> clears session, closes overlay, ZERO retries
  {
    let boundDone = false;
    const app = mountBootstrap({
      session: sessionA,
      responder: (url) => {
        if (url.pathname === "/v1/account/bind/preview") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: bindHostId,
              host_display_name: "Ctrl Host",
              expires_at: futureExp,
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === "/v1/account/bind") {
          boundDone = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: "bound", host_id: bindHostId, user_id: sessionA.user_id }) };
        }
        if (url.pathname === "/v1/account/hosts") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: boundDone
                ? [{ host_id: bindHostId, display_name: "Ctrl Host", permanent_url: permanentUrl, online: true, remote_eligible: true }]
                : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.pathname === `/v1/account/hosts/${bindHostId}/access-token`) {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ access_token: "tok-logout", expires_in_seconds: 900 }) };
        }
        if (url.origin === permanentUrl && url.pathname === "/auth/cloud-token-login") {
          throw new TypeError("Load failed");
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();
    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-ctrl-logout",
      host_id: bindHostId,
      host_display_name: "Ctrl Host",
      expires_at: futureExp,
    });
    app.el("empty-scan-qr-btn").click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    await flush(100);
    assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 1);

    app.el("my-hosts-sign-out-btn").click();
    await flush(40);
    assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
    assert.equal(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY), null);
    assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 0, "Sign-out must clear pending 1500ms retry timer");
    assert.equal(app.navigationErrors.length, 0);
  }

  // (c) Double-click Bind & Connect while POST /v1/account/bind is in flight -> ZERO duplicate bind
  {
    let resolveBind;
    const app = mountBootstrap({
      session: sessionA,
      responder: (url) => {
        if (url.pathname === "/v1/account/bind/preview") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: bindHostId,
              host_display_name: "Ctrl Host",
              expires_at: futureExp,
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === "/v1/account/bind") {
          return new Promise((resolve) => {
            resolveBind = resolve;
          });
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();
    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-ctrl-double",
      host_id: bindHostId,
      host_display_name: "Ctrl Host",
      expires_at: futureExp,
    });
    app.el("empty-scan-qr-btn").click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    app.el("account-bind-confirm-btn").disabled = false;
    app.el("account-bind-confirm-btn").click();
    await flush(30);
    assert.equal(
      app.fetches.filter((f) => f.url.endsWith("/v1/account/bind")).length,
      1,
      "Re-entrant Bind & Connect click must never send a duplicate POST /v1/account/bind"
    );
    resolveBind({ ok: true, status: 200, headers: new Headers(), json: async () => ({ status: "bound", host_id: bindHostId, user_id: sessionA.user_id }) });
    await flush(40);
  }

  // (d) Persistent transport failure reaches BIND_REMOTE_READY_MAX_WAIT_MS deadline -> exits cleanly to My Hosts, zero further retries
  {
    let fakeNow = 1_700_000_000_000;
    let boundDone = false;
    const app = mountBootstrap({
      session: sessionA,
      nowFn: () => fakeNow,
      responder: (url) => {
        if (url.pathname === "/v1/account/bind/preview") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: bindHostId,
              host_display_name: "Deadline Host",
              expires_at: new Date(fakeNow + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === "/v1/account/bind") {
          boundDone = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: "bound", host_id: bindHostId, user_id: sessionA.user_id }) };
        }
        if (url.pathname === "/v1/account/hosts") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: boundDone
                ? [{ host_id: bindHostId, display_name: "Deadline Host", permanent_url: permanentUrl, online: true, remote_eligible: true }]
                : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.pathname === `/v1/account/hosts/${bindHostId}/access-token`) {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ access_token: "tok-deadline", expires_in_seconds: 900 }) };
        }
        if (url.origin === permanentUrl && url.pathname === "/auth/cloud-token-login") {
          throw new TypeError("Load failed");
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();
    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-ctrl-deadline",
      host_id: bindHostId,
      host_display_name: "Deadline Host",
      expires_at: new Date(fakeNow + 600_000).toISOString(),
    });
    app.el("empty-scan-qr-btn").click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    await flush(100);
    assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 1);

    // Advance clock past BIND_REMOTE_READY_MAX_WAIT_MS (45000ms) and fire the pending retry
    fakeNow += 46_000;
    await fireScheduledTimers(app, 1500);
    assert.equal(app.el("account-bind-confirm-overlay").hidden, true, "Deadline must close waiting overlay");
    assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 0, "Zero retries after deadline");
    assert.equal(app.navigationErrors.length, 0);
    assert.equal(app.fetches.filter((f) => f.url.endsWith("/v1/account/bind")).length, 1);
    assert.match(
      app.el("status").textContent || "",
      /Deadline Host is bound to your account, but Cannot reach an Oysterun Host at https:\/\/h-c16ctrl000000001\.tunnel\.oysterun\.com/i
    );
    assert.doesNotMatch(
      app.el("status").textContent || "",
      /Oysterun Cloud cannot be reached/i,
      "P909: Persistent Host deadline failure must never misattribute to Oysterun Cloud"
    );
    assert.equal(app.el("p449-notice-box").classList.contains("is-error"), true, "P909: Host unreachable deadline uses P449 error notice");
  }
});

test("P849 Case1 c-16 T16: Manual My Hosts Open preserves immediate single-shot error, Cloud offline fallback, and cross-version 404/405 handoff notice", async (t) => {
  const session = {
    session_token: "sess-c16-manual",
    user_id: "usr-c16-manual",
    provider: "apple",
    email_display: "manual@example.com",
  };
  const hostId = "h-c16manual0000001";
  const permanentUrl = "https://h-c16manual0000001.tunnel.oysterun.com";

  // (a) Manual Open with Host transport failure -> single shot, immediate P449 pink reachability notice, zero 1500ms retry
  {
    const app = mountBootstrap({
      session,
      responder: (url) => {
        if (url.pathname === "/v1/account/hosts") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: [{ host_id: hostId, display_name: "Manual Mac", permanent_url: permanentUrl, online: true, remote_eligible: true }],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.pathname === `/v1/account/hosts/${hostId}/access-token`) {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ access_token: "tok-man-1", expires_in_seconds: 900 }) };
        }
        if (url.origin === permanentUrl && url.pathname === "/auth/cloud-token-login") {
          throw new TypeError("Load failed");
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    const openBtn = app.w.document.querySelector('[data-host-action="open"]');
    assert.ok(openBtn, "My Hosts must render Open button for online Host");
    openBtn.click();
    await flush(80);
    assert.equal(app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 1500).length, 0, "Manual Open must NOT schedule post-bind retry");
    assert.match(app.el("status").textContent || "", /Cannot reach an Oysterun Host at/i);
    assert.equal(app.el("p449-notice-box").classList.contains("is-error"), true);
  }

  // (b) Manual Open with Cloud /access-token network failure -> preserves exact Cloud unreachable fallback to Host password
  {
    const app = mountBootstrap({
      session,
      responder: (url) => {
        if (url.pathname === "/v1/account/hosts") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: [{ host_id: hostId, display_name: "Manual Mac", permanent_url: permanentUrl, online: true, remote_eligible: true }],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.pathname === `/v1/account/hosts/${hostId}/access-token`) {
          throw new TypeError("Failed to fetch");
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    const openBtn = app.w.document.querySelector('[data-host-action="open"]');
    openBtn.click();
    await flush(80);
    assert.match(app.el("status").textContent || "", /Oysterun Cloud cannot be reached right now/i);
    assert.match(app.el("manual-back-label").textContent || "", /Retry My Hosts/i);
  }

  // (c) Manual Open with older Host returning 404 on /auth/app-handoff -> preserves cross-version update notice and does not persist active host
  {
    const app = mountBootstrap({
      session,
      responder: (url) => {
        if (url.pathname === "/v1/account/hosts") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: [{ host_id: hostId, display_name: "Manual Mac", permanent_url: permanentUrl, online: true, remote_eligible: true }],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.pathname === `/v1/account/hosts/${hostId}/access-token`) {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ access_token: "tok-man-old", expires_in_seconds: 900 }) };
        }
        if (url.origin === permanentUrl && url.pathname === "/auth/cloud-token-login") {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ token: "dash-man-old" }) };
        }
        if (url.origin === permanentUrl && url.pathname === "/auth/app-handoff") {
          return { ok: false, status: 404, headers: new Headers(), json: async () => ({ error: "Not found" }) };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    const openBtn = app.w.document.querySelector('[data-host-action="open"]');
    openBtn.click();
    await flush(80);
    assert.match(app.el("status").textContent || "", /This App requires a newer Oysterun Host/i);
    assert.equal(app.w.localStorage.getItem("oysterun.account.active_host.v1"), null);
  }
});

test("P849 Case1 c-16 T17: Wall-clock 45s budget enforces timeout on never-settling hosts fetch, invalidates delayed handoff crossing deadline, cleans all timers, and prevents stale timer interference with newer attempt", async (t) => {
  const session = {
    session_token: "sess-c16-deadline",
    user_id: "usr-c16-deadline",
    provider: "apple",
    email_display: "deadline@example.com",
  };
  const hostIdA = "h-c16dead000000001";
  const urlA = "https://h-c16dead000000001.tunnel.oysterun.com";
  const hostIdB = "h-c16dead000000002";
  const urlB = "https://h-c16dead000000002.tunnel.oysterun.com";

  // (a) Never-settling GET /v1/account/hosts -> 45s wall-clock deadline timer exits timely, aborts signal, cleans all timers, ignores late response, and never touches a newer attempt
  {
    let fakeNow = 1_700_100_000_000;
    let boundCount = 0;
    let resolveStalledHostsA = null;
    let hostsSignalA = null;
    const app = mountBootstrap({
      session,
      nowFn: () => fakeNow,
      responder: (url, init) => {
        if (url.pathname === "/v1/account/bind/preview") {
          const body = JSON.parse(init.body);
          const isB = body.bind_code === "bind-t17-b";
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: isB ? hostIdB : hostIdA,
              host_display_name: isB ? "Fresh Host B" : "Stalled Host A",
              expires_at: new Date(fakeNow + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 1,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === "/v1/account/bind") {
          boundCount += 1;
          const body = JSON.parse(init.body);
          const isB = body.bind_code === "bind-t17-b";
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ status: "bound", host_id: isB ? hostIdB : hostIdA, user_id: session.user_id }),
          };
        }
        if (url.pathname === "/v1/account/hosts") {
          if (boundCount === 1 && !resolveStalledHostsA) {
            hostsSignalA = init.signal || null;
            return new Promise((resolve) => {
              resolveStalledHostsA = resolve;
            });
          }
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts:
                boundCount >= 2
                  ? [{ host_id: hostIdB, display_name: "Fresh Host B", permanent_url: urlB, online: false, remote_eligible: true }]
                  : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-t17-a",
      host_id: hostIdA,
      host_display_name: "Stalled Host A",
      expires_at: new Date(fakeNow + 600_000).toISOString(),
    });
    app.el("empty-scan-qr-btn").click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    await flush(60);

    assert.equal(typeof resolveStalledHostsA, "function", "Expected stalled GET /v1/account/hosts");
    assert.equal(app.el("account-bind-confirm-overlay").hidden, false);
    const deadlineTimersA = app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 45000);
    assert.equal(deadlineTimersA.length, 1, "Must arm exactly one 45000ms wall-clock deadline timer");
    const staleDeadlineFnA = deadlineTimersA[0].fn;

    // Fire wall-clock deadline while /v1/account/hosts is still unsettled
    fakeNow += 45_000;
    const fired = await fireScheduledTimers(app, 45000);
    assert.equal(fired, 1);
    assert.equal(hostsSignalA?.aborted, true, "Deadline must abort in-flight request signal");
    assert.equal(app.el("account-bind-confirm-overlay").hidden, true, "Deadline must close waiting overlay even when fetch never settled");
    assert.match(app.el("status").textContent || "", /Stalled Host A is bound to your account and still enabling Remote Access/i);
    assert.equal(app.el("p449-notice-box").classList.contains("is-error"), false);
    assert.equal(
      app.scheduledTimers.filter((tm) => !tm.cleared && (tm.delay === 1500 || tm.delay === 45000)).length,
      0,
      "All post-bind timers must be cleaned on deadline exit"
    );

    // Late resolution of stalled /v1/account/hosts MUST NOT trigger access-token, login, navigation, or new timers
    resolveStalledHostsA({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        hosts: [{ host_id: hostIdA, display_name: "Stalled Host A", permanent_url: urlA, online: true, remote_eligible: true }],
        max_hosts_per_account: 5,
      }),
    });
    await flush(80);
    assert.equal(app.fetches.filter((f) => f.url.includes("/access-token")).length, 0);
    assert.deepEqual(app.getDashboardTokens(), {});
    assert.deepEqual(app.getSavedPairings(), []);
    assert.deepEqual(app.getAllowedOrigins(), []);
    assert.equal(app.navigationErrors.length, 0);

    // Start a brand-new bind attempt B and prove invoking stale deadline callback A cannot close or affect attempt B
    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-t17-b",
      host_id: hostIdB,
      host_display_name: "Fresh Host B",
      expires_at: new Date(fakeNow + 600_000).toISOString(),
    });
    app.el("empty-scan-qr-btn").click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    await flush(60);
    assert.equal(app.el("account-bind-confirm-overlay").hidden, false);
    assert.match(app.el("account-bind-waiting-copy").textContent || "", /Fresh Host B/);

    staleDeadlineFnA();
    await flush(30);
    assert.equal(app.el("account-bind-confirm-overlay").hidden, false, "Stale deadline callback from attempt A must NEVER close newer attempt B");
    assert.equal(
      app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 45000).length,
      1,
      "Newer attempt B's deadline timer must remain armed"
    );
  }

  // (b) Delayed successful /auth/app-handoff started BEFORE deadline but resolving AFTER deadline -> timely exit, ZERO navigation/credentials/pairings/allow/timers
  {
    let fakeNow = 1_700_200_000_000;
    let boundDone = false;
    let resolveHandoff = null;
    const app = mountBootstrap({
      session,
      nowFn: () => fakeNow,
      responder: (url) => {
        if (url.pathname === "/v1/account/bind/preview") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: hostIdA,
              host_display_name: "Delayed Handoff Host",
              expires_at: new Date(fakeNow + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === "/v1/account/bind") {
          boundDone = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: "bound", host_id: hostIdA, user_id: session.user_id }) };
        }
        if (url.pathname === "/v1/account/hosts") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: boundDone
                ? [{ host_id: hostIdA, display_name: "Delayed Handoff Host", permanent_url: urlA, online: true, remote_eligible: true }]
                : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.pathname === `/v1/account/hosts/${hostIdA}/access-token`) {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ access_token: "tok-delayed", expires_in_seconds: 900 }) };
        }
        if (url.origin === urlA && url.pathname === "/auth/cloud-token-login") {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ token: "dash-delayed-cross-deadline" }) };
        }
        if (url.origin === urlA && url.pathname === "/auth/app-handoff") {
          return new Promise((resolve) => {
            resolveHandoff = resolve;
          });
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-t17-handoff",
      host_id: hostIdA,
      host_display_name: "Delayed Handoff Host",
      expires_at: new Date(fakeNow + 600_000).toISOString(),
    });
    app.el("empty-scan-qr-btn").click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    await flush(80);

    assert.equal(typeof resolveHandoff, "function", "Expected in-flight /auth/app-handoff started before deadline");
    // Advance clock past 45s deadline BEFORE deadline timer fires, then resolve handoff with 200!
    fakeNow += 46_000;
    resolveHandoff({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ code: "late-handoff-code", target_path: "/app/sessions" }),
    });
    await flush(100);

    assert.equal(app.el("account-bind-confirm-overlay").hidden, true, "Delayed handoff crossing deadline must close overlay cleanly");
    assert.equal(
      app.el("status").textContent || "",
      "Your account is bound, but the Host did not finish opening. Open it again from My Hosts.",
      "P909: Confirmed login crossing deadline during handoff must report open-incomplete copy"
    );
    assert.equal(app.el("p449-notice-box").classList.contains("is-error"), false);
    assert.deepEqual(app.getDashboardTokens(), {}, "Delayed handoff past deadline must not persist dashboard token");
    assert.deepEqual(app.getSavedPairings(), [], "Delayed handoff past deadline must not persist saved pairing");
    assert.deepEqual(app.getAllowedOrigins(), [], "Delayed handoff past deadline must not call allowAppHostOrigin");
    assert.equal(app.w.localStorage.getItem("oysterun.account.active_host.v1"), null);
    assert.equal(app.navigationErrors.length, 0, "Delayed handoff past deadline must NEVER navigate");
    assert.equal(
      app.scheduledTimers.filter((tm) => !tm.cleared && (tm.delay === 1500 || tm.delay === 45000)).length,
      0,
      "All timers must be cleaned after crossing deadline"
    );
  }
});

test("P849 Case1 c-16 T18: Post-bind queued/native write ownership prevents stale pairings/allow/tokens on cancel or failure and never deletes existing or newer same-origin credentials", async (t) => {
  const sessionA = {
    session_token: "sess-t18-a",
    user_id: "usr-t18-a",
    provider: "apple",
    email_display: "a@example.com",
  };
  const sessionB = {
    session_token: "sess-t18-b",
    user_id: "usr-t18-b",
    provider: "google",
    email_display: "b@example.com",
  };
  const hostId = "h-c16own0000000001";
  const hostUrl = "https://h-c16own0000000001.tunnel.oysterun.com";
  const futureExp = new Date(Date.now() + 600_000).toISOString();

  function makeStandardResponder(state, { loginTok = "dash-tok-a" } = {}) {
    return (url) => {
      if (url.pathname === "/v1/account/bind/preview") {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            host_id: hostId,
            host_display_name: "Owned Host",
            expires_at: futureExp,
            already_owned_by_you: false,
            bound_hosts_count: 1,
            max_hosts_per_account: 5,
            quota_exceeded: false,
          }),
        };
      }
      if (url.pathname === "/v1/account/bind") {
        state.bound = true;
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: "bound", host_id: hostId, user_id: sessionA.user_id }) };
      }
      if (url.pathname === "/v1/account/hosts") {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            hosts: state.bound || state.listHost
              ? [{ host_id: hostId, display_name: "Owned Host", permanent_url: hostUrl, online: true, remote_eligible: true }]
              : [],
            max_hosts_per_account: 5,
          }),
        };
      }
      if (url.pathname === `/v1/account/hosts/${hostId}/access-token`) {
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ access_token: "cloud-tok-t18", expires_in_seconds: 900 }) };
      }
      if (url.origin === hostUrl && url.pathname === "/auth/cloud-token-login") {
        const tok = typeof loginTok === "function" ? loginTok() : loginTok;
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ token: tok }) };
      }
      if (url.origin === hostUrl && url.pathname === "/auth/app-handoff") {
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ code: "handoff-t18", target_path: "/app/sessions" }) };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
    };
  }

  // (a) Cancel while deferred savePairings is in flight -> rolls back stale pairing, NEVER saves token or calls allowAppHostOrigin or navigates
  {
    const state = { bound: false };
    let resolveSavePairings = null;
    let saveCalls = 0;
    const app = mountBootstrap({
      session: sessionA,
      responder: makeStandardResponder(state),
      savePairingsImpl: async ({ records, setRecords }) => {
        saveCalls += 1;
        if (saveCalls === 1) {
          await new Promise((resolve) => {
            resolveSavePairings = () => {
              setRecords(records);
              resolve();
            };
          });
        } else {
          setRecords(records);
        }
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();
    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-t18-save",
      host_id: hostId,
      host_display_name: "Owned Host",
      expires_at: futureExp,
    });
    app.el("empty-scan-qr-btn").click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    await flush(80);

    assert.equal(typeof resolveSavePairings, "function", "Expected deferred savePairings call");
    app.el("account-bind-cancel-btn").click();
    await flush(20);
    resolveSavePairings();
    await flush(100);

    assert.deepEqual(app.getSavedPairings(), [], "Stale pairing written during cancellation must be rolled back");
    assert.deepEqual(app.getDashboardTokens(), {}, "Cancelled write must never save dashboard token");
    assert.deepEqual(app.getAllowedOrigins(), [], "Cancelled write must never call allowAppHostOrigin");
    assert.equal(app.w.localStorage.getItem("oysterun.account.active_host.v1"), null);
    assert.equal(app.navigationErrors.length, 0);
  }

  // (b) Same-origin newer session writes its credential & pairing while stale post-bind is awaiting allowAppHostOrigin -> stale rollback MUST NOT delete or overwrite newer session's credential or pairing!
  {
    const state = { bound: false, listHost: false };
    let loginSeq = 0;
    let resolveFirstAllow = null;
    let allowCalls = 0;
    const app = mountBootstrap({
      session: sessionA,
      responder: makeStandardResponder(state, {
        loginTok: () => {
          loginSeq += 1;
          return loginSeq === 1 ? "dash-tok-stale-A" : "dash-tok-newer-B";
        },
      }),
      allowImpl: async ({ origin, pushOrigin }) => {
        allowCalls += 1;
        if (allowCalls === 1) {
          await new Promise((resolve) => {
            resolveFirstAllow = () => {
              pushOrigin(origin);
              resolve();
            };
          });
        } else {
          pushOrigin(origin);
        }
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();
    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-t18-newer",
      host_id: hostId,
      host_display_name: "Owned Host",
      expires_at: futureExp,
    });
    app.el("empty-scan-qr-btn").click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    await flush(100);

    assert.equal(typeof resolveFirstAllow, "function", "Expected deferred allowAppHostOrigin on attempt A");
    assert.equal(app.getDashboardTokens()[hostUrl], "dash-tok-stale-A");

    // Account switches to Session B and User B opens the SAME origin from My Hosts while A's allow() is pending
    state.listHost = true;
    app.w.localStorage.setItem(ACCOUNT_SESSION_KEY, JSON.stringify(sessionB));
    app.el("account-bind-cancel-btn").click();
    await flush(80);
    const openBtnB = app.w.document.querySelector('#my-hosts-list [data-host-action="open"]');
    assert.ok(openBtnB, "Session B must see Open button for same Host on My Hosts");
    openBtnB.click();
    await flush(120);
    assert.equal(app.getDashboardTokens()[hostUrl], "dash-tok-newer-B", "Newer session B saved its own token");

    // Now stale attempt A's deferred allow() finishes -> MUST NOT clear Session B's token or pairing!
    const navBefore = app.navigationErrors.length;
    resolveFirstAllow();
    await flush(120);

    assert.equal(
      app.getDashboardTokens()[hostUrl],
      "dash-tok-newer-B",
      "Stale post-bind cleanup must NEVER delete or overwrite a newer same-origin session's credential"
    );
    assert.equal(
      app.getSavedPairings().some((p) => p.direct_host_url === hostUrl),
      true,
      "Stale post-bind cleanup must NEVER delete a newer same-origin session's pairing"
    );
    assert.equal(app.navigationErrors.length, navBefore, "Stale attempt A must not trigger a second navigation");
  }

  // (c) Failure cleanup during allowAppHostOrigin preserves pre-existing token & pairing (does not wipe pre-existing state!) and clears newly-created state when none existed
  {
    const state = { bound: false };
    const existingTarget = {
      direct_host_url: hostUrl,
      display_name: "Existing Saved Mac",
      host_id: hostId,
    };
    const app = mountBootstrap({
      session: sessionA,
      savedTargets: [existingTarget],
      dashboardTokens: { [hostUrl]: "pre-existing-token-keep" },
      responder: makeStandardResponder(state, { loginTok: "new-failed-allow-token" }),
      allowImpl: async () => {
        throw new Error("OysterunAppHosts allow failed");
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();
    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-t18-fail-restore",
      host_id: hostId,
      host_display_name: "Owned Host",
      expires_at: futureExp,
    });
    app.el("my-hosts-scan-qr-btn").click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    await flush(120);

    assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
    assert.match(app.el("status").textContent || "", /OysterunAppHosts allow failed/i);
    assert.equal(
      app.getDashboardTokens()[hostUrl],
      "pre-existing-token-keep",
      "Failure rollback must restore pre-existing credential rather than deleting it"
    );
    assert.equal(
      app.getSavedPairings()[0]?.display_name,
      "Existing Saved Mac",
      "Failure rollback must restore pre-existing saved pairing"
    );
    assert.equal(app.w.localStorage.getItem("oysterun.account.active_host.v1"), null);
    assert.equal(app.navigationErrors.length, 0);
    assert.equal(
      app.scheduledTimers.filter((tm) => !tm.cleared && (tm.delay === 1500 || tm.delay === 45000)).length,
      0,
      "Failure during allowAppHostOrigin must clean all timers"
    );
  }

  // (d) Failure cleanup during allowAppHostOrigin when NO prior token/pairing existed -> cleans up both token and pairing cleanly
  {
    const state = { bound: false };
    const app = mountBootstrap({
      session: sessionA,
      responder: makeStandardResponder(state, { loginTok: "ephemeral-token-clean" }),
      allowImpl: async () => {
        throw new Error("allow bridge error");
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();
    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-t18-fail-empty",
      host_id: hostId,
      host_display_name: "Owned Host",
      expires_at: futureExp,
    });
    app.el("empty-scan-qr-btn").click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    await flush(120);

    assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
    assert.deepEqual(app.getDashboardTokens(), {}, "Failure rollback must clear newly-written token when none existed before");
    assert.deepEqual(app.getSavedPairings(), [], "Failure rollback must clear newly-written pairing when none existed before");
    assert.equal(app.w.localStorage.getItem("oysterun.account.active_host.v1"), null);
    assert.equal(app.navigationErrors.length, 0);
  }

  // (e) Cancellation while deferred dashboard token save is in flight -> rolls back ONLY our own token & pairing, NEVER calls allowAppHostOrigin
  {
    const state = { bound: false };
    let resolveTokenSave = null;
    const app = mountBootstrap({
      session: sessionA,
      responder: makeStandardResponder(state, { loginTok: "deferred-tok-cancel" }),
      tokenSaveImpl: async ({ origin, token, setToken }) => {
        if (token === "deferred-tok-cancel") {
          await new Promise((resolve) => {
            resolveTokenSave = () => {
              setToken(origin, token);
              resolve();
            };
          });
        } else {
          setToken(origin, token);
        }
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();
    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-t18-tok-defer",
      host_id: hostId,
      host_display_name: "Owned Host",
      expires_at: futureExp,
    });
    app.el("empty-scan-qr-btn").click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    await flush(100);

    assert.equal(typeof resolveTokenSave, "function", "Expected deferred OysterunDashboardAuth.save");
    app.el("account-bind-cancel-btn").click();
    await flush(20);
    resolveTokenSave();
    await flush(120);

    assert.deepEqual(app.getDashboardTokens(), {}, "Cancelled deferred token save must be rolled back");
    assert.deepEqual(app.getSavedPairings(), [], "Cancelled deferred token save must also roll back pairing");
    assert.deepEqual(app.getAllowedOrigins(), [], "Cancelled deferred token save must NEVER call allowAppHostOrigin");
    assert.equal(app.w.localStorage.getItem("oysterun.account.active_host.v1"), null);
    assert.equal(app.navigationErrors.length, 0);
  }
});

test("P849 Case1 c-16 T19: Owned dashboard token save/rollback distinguishes confirmed item_not_found from unknown/failed native reads and never overwrites, resurrects, or clears unowned credentials", async (t) => {
  const session = {
    session_token: "sess-t19",
    user_id: "usr-t19",
    provider: "apple",
    email_display: "t19@example.com",
  };
  const hostId = "h-c16tok0000000001";
  const hostUrl = "https://h-c16tok0000000001.tunnel.oysterun.com";
  const futureExp = new Date(Date.now() + 600_000).toISOString();

  function makeResponder(state, { loginTok = "new-post-bind-tok" } = {}) {
    return (url) => {
      if (url.pathname === "/v1/account/bind/preview") {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            host_id: hostId,
            host_display_name: "Token Guard Host",
            expires_at: futureExp,
            already_owned_by_you: false,
            bound_hosts_count: 1,
            max_hosts_per_account: 5,
            quota_exceeded: false,
          }),
        };
      }
      if (url.pathname === "/v1/account/bind") {
        state.bound = true;
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ status: "bound", host_id: hostId, user_id: session.user_id }),
        };
      }
      if (url.pathname === "/v1/account/hosts") {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            hosts:
              state.bound || state.listHost
                ? [
                    {
                      host_id: hostId,
                      display_name: "Token Guard Host",
                      permanent_url: hostUrl,
                      online: true,
                      remote_eligible: true,
                    },
                  ]
                : [],
            max_hosts_per_account: 5,
          }),
        };
      }
      if (url.pathname === `/v1/account/hosts/${hostId}/access-token`) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ access_token: "cloud-tok-t19", expires_in_seconds: 900 }),
        };
      }
      if (url.origin === hostUrl && url.pathname === "/auth/cloud-token-login") {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ token: loginTok }),
        };
      }
      if (url.origin === hostUrl && url.pathname === "/auth/app-handoff") {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ code: "handoff-t19", target_path: "/app/sessions" }),
        };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
    };
  }

  async function startBindConfirm(app, bindCode) {
    wireScanBindQr(app, {
      type: "oysterun_account_bind",
      version: 1,
      bind_code: bindCode,
      host_id: hostId,
      host_display_name: "Token Guard Host",
      expires_at: futureExp,
    });
    const scanBtn = app.el("empty-scan-qr-btn");
    scanBtn.click();
    await flush(40);
    app.el("account-bind-confirm-btn").click();
    await flush(120);
  }

  await t.test("(a) unknown/failed prior native reads never overwrite or clear prior credential", async () => {
  const unknownPriorCases = [
    { label: "temporarily_unavailable + allow failure", mode: "allow_fail", load: () => ({ status: "temporarily_unavailable", token: "" }) },
    { label: "temporarily_unavailable + cancel during allow", mode: "cancel_allow", load: () => ({ status: "temporarily_unavailable", token: "" }) },
    { label: "bridge_unavailable + allow failure", mode: "allow_fail", load: () => ({ status: "bridge_unavailable", token: "" }) },
    { label: "unexpected_error + allow failure", mode: "allow_fail", load: () => ({ status: "unexpected_error", token: "" }) },
    { label: "unclassified empty object + cancel during allow", mode: "cancel_allow", load: () => ({}) },
    { label: "unclassified status + allow failure", mode: "allow_fail", load: () => ({ status: "vendor_locked_retry", token: "" }) },
    { label: "success_with_token empty token + allow failure", mode: "allow_fail", load: () => ({ status: "success_with_token", token: "" }) },
    { label: "contradictory item_not_found with token + allow failure", mode: "allow_fail", load: () => ({ status: "item_not_found", token: "stale-tok" }) },
    { label: "thrown load error + allow failure", mode: "allow_fail", load: () => { throw new Error("keychain read locked"); } },
  ];

  for (const [idx, tc] of unknownPriorCases.entries()) {
    const state = { bound: false };
    let resolveAllow = null;
    const app = mountBootstrap({
      session,
      dashboardTokens: { [hostUrl]: "prior-real-token-must-survive" },
      responder: makeResponder(state, { loginTok: `new-tok-unknown-${idx}` }),
      tokenLoadImpl: async () => tc.load(),
      allowImpl:
        tc.mode === "allow_fail"
          ? async () => {
              throw new Error("OysterunAppHosts allow failed");
            }
          : async ({ origin, pushOrigin }) => {
              await new Promise((resolve) => {
                resolveAllow = () => {
                  pushOrigin(origin);
                  resolve();
                };
              });
            },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();
    await startBindConfirm(app, `bind-t19-prior-${idx}`);

    if (tc.mode === "cancel_allow") {
      assert.equal(typeof resolveAllow, "function", `${tc.label}: expected deferred allow()`);
      app.el("account-bind-cancel-btn").click();
      await flush(30);
      resolveAllow();
      await flush(120);
    }

    assert.equal(
      app.getTokenSaveCalls().length,
      0,
      `${tc.label}: must NEVER overwrite an unknown prior sign-in`
    );
    assert.equal(
      app.getTokenClearCalls().length,
      0,
      `${tc.label}: must NEVER clear an unknown prior sign-in`
    );
    assert.equal(
      app.getDashboardTokens()[hostUrl],
      "prior-real-token-must-survive",
      `${tc.label}: pre-existing credential must survive untouched`
    );
    assert.deepEqual(app.getSavedPairings(), [], `${tc.label}: newly created target must still roll back`);
    assert.equal(app.w.localStorage.getItem("oysterun.account.active_host.v1"), null);
    assert.equal(app.navigationErrors.length, 0);
    assert.equal(
      app.scheduledTimers.filter((tm) => !tm.cleared && (tm.delay === 1500 || tm.delay === 45000)).length,
      0
    );
  }
  });

  await t.test("(b) failed/unclassified rollback load never restores or clears unverified credential", async () => {
  const failedRollbackCases = [
    { label: "rollback temporarily_unavailable (existing prior)", prior: "prior-tok-b", rollbackLoad: () => ({ status: "temporarily_unavailable", token: "" }) },
    { label: "rollback bridge_unavailable (absent prior)", prior: null, rollbackLoad: () => ({ status: "bridge_unavailable", token: "" }) },
    { label: "rollback unexpected_error (existing prior)", prior: "prior-tok-b2", rollbackLoad: () => ({ status: "unexpected_error", token: "" }) },
    { label: "rollback unclassified {} (absent prior)", prior: null, rollbackLoad: () => ({}) },
    { label: "rollback thrown error (existing prior)", prior: "prior-tok-b3", rollbackLoad: () => { throw new Error("keychain locked during rollback"); } },
  ];

  for (const [idx, tc] of failedRollbackCases.entries()) {
    const state = { bound: false };
    let loadCallCount = 0;
    const newTok = `owned-tok-rb-fail-${idx}`;
    const app = mountBootstrap({
      session,
      dashboardTokens: tc.prior ? { [hostUrl]: tc.prior } : {},
      responder: makeResponder(state, { loginTok: newTok }),
      tokenLoadImpl: async ({ origin, getToken }) => {
        loadCallCount += 1;
        if (loadCallCount === 1) {
          const cur = getToken(origin);
          return cur
            ? { status: "success_with_token", token: cur }
            : { status: "item_not_found", token: "" };
        }
        return tc.rollbackLoad();
      },
      allowImpl: async () => {
        throw new Error("allow failed after save");
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();
    await startBindConfirm(app, `bind-t19-rbfail-${idx}`);

    assert.equal(loadCallCount, 2, `${tc.label}: expected prior load + rollback load`);
    assert.equal(
      app.getTokenSaveCalls().length,
      1,
      `${tc.label}: failed rollback read must NOT write/restore`
    );
    assert.equal(
      app.getTokenClearCalls().length,
      0,
      `${tc.label}: failed rollback read must NOT clear`
    );
    assert.equal(
      app.getDashboardTokens()[hostUrl],
      newTok,
      `${tc.label}: store must remain unmutated by failed rollback`
    );
    assert.equal(app.navigationErrors.length, 0);
  }
  });

  await t.test("(c) absent current credential during rollback never resurrects prior token or clears", async () => {
  {
    const state = { bound: false };
    let resolveAllow = null;
    let externalDelete = null;
    const app = mountBootstrap({
      session,
      dashboardTokens: { [hostUrl]: "prior-tok-do-not-resurrect" },
      responder: makeResponder(state, { loginTok: "owned-tok-removed-ext" }),
      tokenLoadImpl: async ({ origin, getToken, deleteToken }) => {
        externalDelete = () => deleteToken(origin);
        const cur = getToken(origin);
        return cur
          ? { status: "success_with_token", token: cur }
          : { status: "item_not_found", token: "" };
      },
      allowImpl: async ({ origin, pushOrigin }) => {
        await new Promise((resolve) => {
          resolveAllow = () => {
            pushOrigin(origin);
            resolve();
          };
        });
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();
    await startBindConfirm(app, "bind-t19-absent-rb");

    assert.equal(typeof resolveAllow, "function");
    assert.equal(app.getTokenSaveCalls().length, 1);
    assert.equal(app.getDashboardTokens()[hostUrl], "owned-tok-removed-ext");

    // External clearance removes the stored credential before cancellation rollback runs
    externalDelete();
    app.el("account-bind-cancel-btn").click();
    await flush(30);
    resolveAllow();
    await flush(120);

    assert.equal(
      app.getTokenSaveCalls().length,
      1,
      "Absent current credential during rollback must NOT resurrect prior token"
    );
    assert.equal(
      app.getTokenClearCalls().length,
      0,
      "Absent current credential during rollback must NOT invoke clear"
    );
    assert.equal(
      app.getDashboardTokens()[hostUrl],
      undefined,
      "Externally cleared credential must remain absent"
    );
    assert.equal(app.navigationErrors.length, 0);
  }
  });

  await t.test("(d) superseded current credential during rollback preserves newer credential", async () => {
  {
    const state = { bound: false };
    let resolveAllow = null;
    let externalReplace = null;
    const app = mountBootstrap({
      session,
      dashboardTokens: { [hostUrl]: "prior-tok-old" },
      responder: makeResponder(state, { loginTok: "owned-tok-superseded" }),
      tokenLoadImpl: async ({ origin, getToken, setToken }) => {
        externalReplace = (val) => setToken(origin, val);
        const cur = getToken(origin);
        return cur
          ? { status: "success_with_token", token: cur }
          : { status: "item_not_found", token: "" };
      },
      allowImpl: async ({ origin, pushOrigin }) => {
        await new Promise((resolve) => {
          resolveAllow = () => {
            pushOrigin(origin);
            resolve();
          };
        });
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();
    await startBindConfirm(app, "bind-t19-superseded-rb");

    assert.equal(typeof resolveAllow, "function");
    assert.equal(app.getTokenSaveCalls().length, 1);

    // Another context updates the same-origin credential directly in native storage
    externalReplace("newer-external-login-tok");
    app.el("account-bind-cancel-btn").click();
    await flush(30);
    resolveAllow();
    await flush(120);

    assert.equal(
      app.getTokenSaveCalls().length,
      1,
      "Superseded current credential must NOT be overwritten by rollback"
    );
    assert.equal(
      app.getTokenClearCalls().length,
      0,
      "Superseded current credential must NOT be cleared by rollback"
    );
    assert.equal(
      app.getDashboardTokens()[hostUrl],
      "newer-external-login-tok",
      "Newer same-origin credential must remain intact"
    );
    assert.equal(app.navigationErrors.length, 0);
  }
  });

  await t.test("(e) positive controls: manual Open unchanged when native load is unavailable", async () => {
  {
    const state = { bound: false, listHost: true };
    const app = mountBootstrap({
      session,
      responder: makeResponder(state, { loginTok: "manual-open-tok" }),
      tokenLoadImpl: async () => ({ status: "temporarily_unavailable", token: "" }),
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();
    const openBtn = app.w.document.querySelector('[data-host-action="open"]');
    assert.ok(openBtn, "Expected Open button on My Hosts");
    openBtn.click();
    await flush(120);

    assert.equal(
      app.getDashboardTokens()[hostUrl],
      "manual-open-tok",
      "Manual My Hosts Open must preserve direct persistDashboardTokenForLogin behavior"
    );
    assert.equal(app.getAllowedOrigins().includes(hostUrl), true);
    assert.ok(app.navigationErrors.length >= 1, "Manual Open should still navigate to the Host");
  }
  });
});

test("c-10 Signed-out Scan-to-Pair: dedicated Pair your Host view, Back/Android back, cancel OAuth retry, and expiry-during-sign-in-only", async (t) => {
  const ACCOUNT_PENDING_BIND_EXPIRED_KEY = "oysterun.account.pending_bind_expired.v1";
  const EXPIRED_MSG =
    "This pairing QR code has expired. Generate a new QR code on your computer and scan again.";

  function wireQrScanner(app, getQr) {
    let emitted = false;
    let rafId = 0;
    const cancelled = new Set();
    app.w.navigator.mediaDevices = {
      getUserMedia: async () => {
        emitted = false;
        return { getTracks: () => [{ stop() {} }] };
      },
    };
    app.w.HTMLVideoElement.prototype.play = async () => {};
    app.w.requestAnimationFrame = (cb) => {
      const id = ++rafId;
      if (emitted) return id;
      Promise.resolve().then(() => {
        if (!cancelled.has(id)) void cb();
      });
      return id;
    };
    app.w.cancelAnimationFrame = (id) => {
      cancelled.add(id);
    };
    app.w.BarcodeDetector = class {
      async detect() {
        if (emitted) return [];
        emitted = true;
        const raw = getQr();
        return raw ? [{ rawValue: raw }] : [];
      }
    };
  }

  await t.test("(1) Dedicated Pair your Host layout, long Host name, Back button & Android back clear pending pairing", async () => {
    const longHostName = "GoatWang-Mac-Studio-Production-Lab-2026-Long-Display-Name";
    let androidBackCb = null;
    let now = 1_760_000_000_000;
    const app = mountBootstrap({
      platform: "android",
      session: null,
      nowFn: () => now,
    });
    t.after(() => app.dom.window.close());
    // Hook Android backButton listener cleanly via remount? Let's verify Back button directly + data-oysterun-back-action="primary".
    await app.finishColdStartPushReplay();

    wireQrScanner(app, () =>
      JSON.stringify({
        version: 1,
        type: "oysterun_account_bind",
        bind_code: "bind-c10-long",
        host_id: "h-c10long000001",
        host_display_name: longHostName,
        expires_at: new Date(now + 10 * 60 * 1000).toISOString(),
      })
    );

    app.el("welcome-scan-qr-btn").click();
    await flush(30);

    // Dedicated view assertions
    assert.equal(app.el("pair-signin-section").hidden, false);
    assert.equal(app.el("pair-signin-nav-bar").hidden, false);
    assert.equal(app.el("title").textContent, "Pair your Host");
    assert.equal(app.el("pair-signin-host-name").textContent, longHostName);
    assert.equal(app.el("pair-signin-back-btn").getAttribute("data-oysterun-back-action"), "primary");
    assert.equal(app.el("account-entry-card").hidden, true, "Welcome card must be hidden on Pair your Host");
    assert.equal(app.el("connect-form").hidden, true, "Manual URL form must be hidden on Pair your Host");
    assert.equal(app.el("p449-notice-slot").hidden, true, "Zero redundant top notice on Pair your Host");
    assert.equal(app.el("pending-bind-signin-banner"), null, "Old redundant inline banner must be removed");

    // Cancel OAuth keeps pairing on Pair your Host for retry while valid.
    app.el("pair-signin-apple-btn").click();
    await flush(15);
    const cancelStartUrl = app.getOpenedBrowserUrls().at(-1);
    app.triggerAppUrlOpen(app.buildCloudCallbackFromOpen(cancelStartUrl, { status: "cancelled" }));
    await flush(25);
    assert.ok(app.w.localStorage.getItem(ACCOUNT_PENDING_BIND_KEY), "Pending bind must remain after OAuth cancel");
    assert.equal(app.el("pair-signin-section").hidden, false, "Stays on Pair your Host for retry");

    // Back clears local pending pairing and returns to Welcome screen cleanly.
    app.el("pair-signin-back-btn").click();
    await flush(20);
    assert.equal(app.w.localStorage.getItem(ACCOUNT_PENDING_BIND_KEY), null);
    assert.equal(app.w.localStorage.getItem(ACCOUNT_PENDING_BIND_EXPIRED_KEY), null);
    assert.equal(app.el("pair-signin-section").hidden, true);
    assert.equal(app.el("account-entry-card").hidden, false);
    assert.equal(app.el("title").textContent, "Oysterun");
    void androidBackCb;
  });

  await t.test("(2) Expiry during sign-in (with & without intermediate UI refresh): pink notice once on My Hosts, preserves login & hosts, skips preview/bind, never replays", async () => {
    let now = 1_760_000_000_000;
    let previewCalls = 0;
    let bindCalls = 0;
    const existingHosts = [
      {
        host_id: "h-existing00001",
        display_name: "Existing Mac",
        permanent_url: "https://h-existing00001.tunnel.oysterun.com",
        online: true,
        remote_eligible: true,
      },
    ];
    const app = mountBootstrap({
      session: null,
      nowFn: () => now,
      responder: (url) => {
        if (url.pathname === "/v1/account/exchange") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              session_token: "sess-expired-during-signin",
              user_id: "usr-c10",
              provider: "apple",
              email_display: "c10@example.com",
              expires_at: new Date(now + 86_400_000).toISOString(),
            }),
          };
        }
        if (url.pathname === "/v1/account/hosts") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ hosts: existingHosts, max_hosts_per_account: 5 }),
          };
        }
        if (url.pathname === "/v1/account/bind/preview") {
          previewCalls += 1;
        }
        if (url.pathname === "/v1/account/bind") {
          bindCalls += 1;
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    wireQrScanner(app, () =>
      JSON.stringify({
        version: 1,
        type: "oysterun_account_bind",
        bind_code: "bind-expires-in-oauth",
        host_id: "h-expiring00001",
        host_display_name: "Expiring Host",
        expires_at: new Date(now + 60_000).toISOString(),
      })
    );

    app.el("welcome-scan-qr-btn").click();
    await flush(30);
    assert.equal(app.el("pair-signin-section").hidden, false);

    // Start OAuth sign-in while QR is still valid.
    app.el("pair-signin-apple-btn").click();
    await flush(15);
    const expStartUrl = app.getOpenedBrowserUrls().at(-1);

    // Advance clock past QR expiry while OAuth is in flight + trigger an intermediate UI refresh (visibilitychange).
    now += 120_000;
    app.w.document.dispatchEvent(new app.w.Event("visibilitychange"));
    await flush(15);
    assert.equal(app.el("p449-notice-slot").hidden, true, "No premature notice before sign-in completes");

    // Complete OAuth callback.
    const expCbUrl = app.buildCloudCallbackFromOpen(expStartUrl, { code: "apple-code-exp" });
    app.triggerAppUrlOpen(expCbUrl);
    await flush(50);

    // Login & existing hosts preserved; preview/bind skipped; pink expired error shown ONCE on My Hosts.
    assert.ok(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY), "Account login must be preserved");
    assert.equal(app.el("my-hosts-section").hidden, false, "Should land on My Hosts");
    assert.equal(previewCalls, 0, "Must skip /v1/account/bind/preview when expired during sign-in");
    assert.equal(bindCalls, 0, "Must skip /v1/account/bind when expired during sign-in");
    assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
    assert.equal(app.el("p449-notice-slot").hidden, false);
    assert.equal(app.el("p449-notice-box").classList.contains("is-error"), true);
    assert.equal(app.el("status").textContent, EXPIRED_MSG);
    assert.equal(app.w.localStorage.getItem(ACCOUNT_PENDING_BIND_KEY), null);
    assert.equal(app.w.localStorage.getItem(ACCOUNT_PENDING_BIND_EXPIRED_KEY), null, "Expired marker cleared after showing once");

    // Dismissing notice + duplicate callback / foreground refresh must NOT replay the expired notice.
    app.el("p449-notice-close").click();
    assert.equal(app.el("p449-notice-slot").hidden, true);
    app.triggerAppUrlOpen(expCbUrl);
    app.w.document.dispatchEvent(new app.w.Event("visibilitychange"));
    await flush(30);
    assert.equal(app.el("p449-notice-slot").hidden, true, "Expired notice must never replay");
  });

  await t.test("(3) Negative controls: no false expiry on ordinary sign-in, backed-out pairing, or corrupted pending data", async () => {
    let now = 1_760_000_000_000;
    const app = mountBootstrap({
      session: null,
      nowFn: () => now,
      responder: (url) => {
        if (url.pathname === "/v1/account/exchange") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              session_token: "sess-normal",
              user_id: "usr-normal",
              provider: "google",
              email_display: "normal@example.com",
              expires_at: new Date(now + 86_400_000).toISOString(),
            }),
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
      },
    });
    t.after(() => app.dom.window.close());
    // Seed corrupted pending bind record (missing saved_at and expires_at) BEFORE startup.
    app.w.localStorage.setItem(ACCOUNT_PENDING_BIND_KEY, JSON.stringify({ bind_code: "corrupt-no-ts" }));
    await app.finishColdStartPushReplay();

    // Corrupted data must be cleanly discarded without entering Pair your Host or setting expired marker.
    assert.equal(app.w.localStorage.getItem(ACCOUNT_PENDING_BIND_KEY), null);
    assert.equal(app.w.localStorage.getItem(ACCOUNT_PENDING_BIND_EXPIRED_KEY), null);
    assert.equal(app.el("account-entry-card").hidden, false);

    // Ordinary sign-in shows normal success notice, never false expiry.
    app.el("signin-google-btn").click();
    await flush(15);
    const normalStartUrl = app.getOpenedBrowserUrls().at(-1);
    app.triggerAppUrlOpen(app.buildCloudCallbackFromOpen(normalStartUrl, { code: "normal-google" }));
    await flush(40);
    assert.equal(app.el("status").textContent, "Signed in to your Oysterun account.");
    assert.equal(app.el("p449-notice-box").classList.contains("is-error"), false);
  });

  await t.test("(4) B4 QR1 -> login -> Back -> QR2 -> old OAuth1 return must NOT preview/consume/overwrite QR2 or open Pair this Host?", async () => {
    let now = 1_760_000_000_000;
    let exchangeCalls = 0;
    const previewedBindCodes = [];
    const app = mountBootstrap({
      session: null,
      nowFn: () => now,
      responder: (url, init) => {
        if (url.pathname === "/v1/account/exchange") {
          exchangeCalls += 1;
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              session_token: "sess-stale-oauth1",
              user_id: "usr-b4",
              provider: "apple",
              email_display: "b4@example.com",
              expires_at: new Date(now + 86_400_000).toISOString(),
            }),
          };
        }
        if (url.pathname === "/v1/account/bind/preview") {
          const parsed = JSON.parse(init?.body || "{}");
          previewedBindCodes.push(parsed.bind_code);
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: "h-qr20000001",
              host_display_name: "Host Two",
              expires_at: new Date(now + 600_000).toISOString(),
            }),
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    let nextQrPayload = JSON.stringify({
      version: 1,
      type: "oysterun_account_bind",
      bind_code: "bind-qr-1",
      host_id: "h-qr10000001",
      host_display_name: "Host One",
      expires_at: new Date(now + 600_000).toISOString(),
    });
    wireQrScanner(app, () => nextQrPayload);

    // 1. Scan QR1 -> enter Pair your Host -> start OAuth1.
    app.el("welcome-scan-qr-btn").click();
    await flush(30);
    assert.equal(app.el("pair-signin-section").hidden, false);
    assert.equal(app.el("pair-signin-host-name").textContent, "Host One");
    app.el("pair-signin-apple-btn").click();
    await flush(15);
    const oauth1StartUrl = app.getOpenedBrowserUrls().at(-1);

    // 2. Tap Back -> clears QR1 and invalidates OAuth1 intent.
    app.el("pair-signin-back-btn").click();
    await flush(20);
    assert.equal(app.el("pair-signin-section").hidden, true);
    assert.equal(app.el("account-entry-card").hidden, false);

    // 3. Scan QR2 -> enters Pair your Host for Host Two.
    now += 1000;
    nextQrPayload = JSON.stringify({
      version: 1,
      type: "oysterun_account_bind",
      bind_code: "bind-qr-2",
      host_id: "h-qr20000001",
      host_display_name: "Host Two",
      expires_at: new Date(now + 600_000).toISOString(),
    });
    app.el("welcome-scan-qr-btn").click();
    await flush(30);
    assert.equal(app.el("pair-signin-section").hidden, false);
    assert.equal(app.el("pair-signin-host-name").textContent, "Host Two");

    // 4. Stale OAuth1 callback arrives -> MUST NOT exchange, MUST NOT preview QR2, MUST keep QR2 intact!
    app.triggerAppUrlOpen(app.buildCloudCallbackFromOpen(oauth1StartUrl, { code: "stale-oauth-1" }));
    await flush(40);
    assert.equal(exchangeCalls, 0, "Stale OAuth1 callback after Back + QR2 must not exchange");
    assert.deepEqual(previewedBindCodes, [], "Old callback must never preview QR2");
    assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
    assert.equal(app.el("pair-signin-section").hidden, false);
    assert.equal(app.el("pair-signin-host-name").textContent, "Host Two");
    const keptPending = JSON.parse(app.w.localStorage.getItem(ACCOUNT_PENDING_BIND_KEY) || "null");
    assert.equal(keptPending?.bind_code, "bind-qr-2", "QR2 must remain untouched");
  });

  await t.test("(5) B4 In-flight exchange superseded by Back + QR2 must NOT overwrite session, QR2, expiry, or intent", async () => {
    let now = 1_760_000_000_000;
    let resolveExchange;
    const exchangePromise = new Promise((r) => {
      resolveExchange = r;
    });
    const previewedBindCodes = [];
    const app = mountBootstrap({
      session: null,
      nowFn: () => now,
      responder: (url, init) => {
        if (url.pathname === "/v1/account/exchange") {
          return exchangePromise;
        }
        if (url.pathname === "/v1/account/bind/preview") {
          const parsed = JSON.parse(init?.body || "{}");
          previewedBindCodes.push(parsed.bind_code);
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    let nextQrPayload = JSON.stringify({
      version: 1,
      type: "oysterun_account_bind",
      bind_code: "bind-inflight-1",
      host_id: "h-inf1000001",
      host_display_name: "Inflight One",
      expires_at: new Date(now + 600_000).toISOString(),
    });
    wireQrScanner(app, () => nextQrPayload);

    app.el("welcome-scan-qr-btn").click();
    await flush(30);
    app.el("pair-signin-apple-btn").click();
    await flush(15);
    const inflightStart1 = app.getOpenedBrowserUrls().at(-1);

    // Start OAuth1 callback (exchange now in flight).
    app.triggerAppUrlOpen(app.buildCloudCallbackFromOpen(inflightStart1, { code: "inflight-oauth-1" }));
    await flush(15);

    // While exchange is in flight, user taps Back and scans QR2, then starts OAuth2.
    app.el("pair-signin-back-btn").click();
    await flush(15);
    now += 1000;
    nextQrPayload = JSON.stringify({
      version: 1,
      type: "oysterun_account_bind",
      bind_code: "bind-inflight-2",
      host_id: "h-inf2000002",
      host_display_name: "Inflight Two",
      expires_at: new Date(now + 600_000).toISOString(),
    });
    app.el("welcome-scan-qr-btn").click();
    await flush(30);
    app.el("pair-signin-google-btn").click();
    await flush(15);

    // Now the stale in-flight OAuth1 exchange resolves -> must be discarded cleanly!
    resolveExchange({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        session_token: "sess-stale-inflight",
        user_id: "usr-stale",
        provider: "apple",
        email_display: "stale@example.com",
        expires_at: new Date(now + 86_400_000).toISOString(),
      }),
    });
    await flush(40);

    assert.equal(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY), null, "Stale in-flight exchange must not write session");
    assert.deepEqual(previewedBindCodes, [], "Stale in-flight exchange must never preview QR2");
    assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
    const keptPending = JSON.parse(app.w.localStorage.getItem(ACCOUNT_PENDING_BIND_KEY) || "null");
    assert.equal(keptPending?.bind_code, "bind-inflight-2", "QR2 must remain untouched");
    const keptIntent = JSON.parse(app.w.localStorage.getItem("oysterun.account.pending_auth_intent.v1") || "null");
    assert.equal(keptIntent?.pending_bind_code, "bind-inflight-2", "QR2 auth intent must not be cleared by stale exchange");
  });

  await t.test("(6) B4 QR expires DURING in-flight /v1/account/exchange + concurrent redraw preserves once-only My Hosts expired notice", async () => {
    let now = 1_760_000_000_000;
    let resolveExchange;
    const exchangePromise = new Promise((r) => {
      resolveExchange = r;
    });
    let previewCalls = 0;
    const app = mountBootstrap({
      session: null,
      nowFn: () => now,
      responder: (url) => {
        if (url.pathname === "/v1/account/exchange") {
          return exchangePromise;
        }
        if (url.pathname === "/v1/account/bind/preview") {
          previewCalls += 1;
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    wireQrScanner(app, () =>
      JSON.stringify({
        version: 1,
        type: "oysterun_account_bind",
        bind_code: "bind-expire-during-exchange",
        host_id: "h-exch000001",
        host_display_name: "Exchange Host",
        expires_at: new Date(now + 20_000).toISOString(),
      })
    );

    app.el("welcome-scan-qr-btn").click();
    await flush(30);
    app.el("pair-signin-apple-btn").click();
    await flush(15);
    const exchStartUrl = app.getOpenedBrowserUrls().at(-1);

    // Callback arrives while QR is STILL valid; /v1/account/exchange is now in flight.
    app.triggerAppUrlOpen(app.buildCloudCallbackFromOpen(exchStartUrl, { code: "code-exch-1" }));
    await flush(15);

    // While exchange is in flight, clock passes QR expiry AND a concurrent redraw / visibility refresh runs!
    now += 60_000;
    app.w.document.dispatchEvent(new app.w.Event("visibilitychange"));
    await flush(15);
    assert.ok(
      app.w.localStorage.getItem(ACCOUNT_PENDING_BIND_EXPIRED_KEY) ||
        app.w.localStorage.getItem(ACCOUNT_PENDING_BIND_KEY),
      "Expiry must be preserved through in-flight exchange + concurrent redraw"
    );

    // Now /v1/account/exchange resolves -> MUST show once-only My Hosts expired notice!
    resolveExchange({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        session_token: "sess-exch-ok",
        user_id: "usr-exch",
        provider: "apple",
        email_display: "exch@example.com",
        expires_at: new Date(now + 86_400_000).toISOString(),
      }),
    });
    await flush(50);

    assert.ok(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY), "Valid login must be preserved");
    assert.equal(app.el("my-hosts-section").hidden, false);
    assert.equal(previewCalls, 0);
    assert.equal(app.el("p449-notice-slot").hidden, false);
    assert.equal(app.el("p449-notice-box").classList.contains("is-error"), true);
    assert.equal(app.el("status").textContent, EXPIRED_MSG);
    assert.equal(app.w.localStorage.getItem(ACCOUNT_PENDING_BIND_EXPIRED_KEY), null, "Marker cleared after once-only alert");
  });

  await t.test("(7) B4-R1/R2 QR1 -> login1 -> Back -> QR2 -> login2: late success/cancel/error1 and missing/conflicting/duplicate flow IDs rejected before side effects; valid callback2 succeeds", async () => {
    let now = 1_760_000_000_000;
    const exchangedCodes = [];
    const previewedCodes = [];
    let actualBindCalls = 0;
    const app = mountBootstrap({
      session: null,
      nowFn: () => now,
      responder: (url, init) => {
        if (url.pathname === "/v1/account/exchange") {
          const parsed = JSON.parse(init?.body || "{}");
          exchangedCodes.push(parsed.code);
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              session_token: `sess-${parsed.code}`,
              user_id: "usr-b4r1",
              provider: "google",
              email_display: "b4r1@example.com",
              expires_at: new Date(now + 86_400_000).toISOString(),
            }),
          };
        }
        if (url.pathname === "/v1/account/bind/preview") {
          const parsed = JSON.parse(init?.body || "{}");
          previewedCodes.push(parsed.bind_code);
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: "h-b4r1qr2001",
              host_display_name: "Host Two",
              expires_at: new Date(now + 600_000).toISOString(),
            }),
          };
        }
        if (url.pathname === "/v1/account/bind") {
          actualBindCalls += 1;
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    let nextQrPayload = JSON.stringify({
      version: 1,
      type: "oysterun_account_bind",
      bind_code: "bind-r1-qr1",
      host_id: "h-b4r1qr1001",
      host_display_name: "Host One",
      expires_at: new Date(now + 600_000).toISOString(),
    });
    wireQrScanner(app, () => nextQrPayload);

    // QR1 -> login1
    app.el("welcome-scan-qr-btn").click();
    await flush(30);
    app.el("pair-signin-apple-btn").click();
    await flush(15);
    const login1Url = app.getOpenedBrowserUrls().at(-1);
    const login1ReturnTo = new URL(login1Url).searchParams.get("return_to");
    const flow1 = new URL(login1ReturnTo).searchParams.get("oysterun_auth_flow");
    assert.ok(flow1 && !flow1.includes("bind-r1-qr1") && !flow1.includes("h-b4r1qr1001"), "Opaque per-login correlation ID");

    // Back -> QR2 -> login2
    app.el("pair-signin-back-btn").click();
    await flush(15);
    now += 1000;
    nextQrPayload = JSON.stringify({
      version: 1,
      type: "oysterun_account_bind",
      bind_code: "bind-r1-qr2",
      host_id: "h-b4r1qr2001",
      host_display_name: "Host Two",
      expires_at: new Date(now + 600_000).toISOString(),
    });
    app.el("welcome-scan-qr-btn").click();
    await flush(30);
    app.el("pair-signin-google-btn").click();
    await flush(15);
    const login2Url = app.getOpenedBrowserUrls().at(-1);
    const login2ReturnTo = new URL(login2Url).searchParams.get("return_to");
    const flow2 = new URL(login2ReturnTo).searchParams.get("oysterun_auth_flow");
    assert.ok(flow2 && flow2 !== flow1, "Distinct per-login correlation IDs");

    // Late OAuth1 success, cancel, error, plus missing/conflicting/duplicate flow IDs -> ALL rejected before any side effect!
    const rejectedCallbacks = [
      app.buildCloudCallbackFromOpen(login1Url, { code: "oauth1-late-code" }),
      app.buildCloudCallbackFromOpen(login1Url, { status: "cancelled" }),
      app.buildCloudCallbackFromOpen(login1Url, { status: "error", error: "access_denied" }),
      "oysterun://auth/callback?code=missing-flow-code",
      `oysterun://auth/callback?oysterun_auth_flow=${encodeURIComponent(flow1)}&oysterun_auth_flow=${encodeURIComponent(flow2)}&code=conflict-flow`,
      `oysterun://auth/callback?oysterun_auth_flow=${encodeURIComponent(flow2)}&oysterun_auth_flow=${encodeURIComponent(flow2)}&code=dup-flow`,
    ];
    for (const badCb of rejectedCallbacks) {
      app.triggerAppUrlOpen(badCb);
      await flush(25);
    }
    assert.deepEqual(exchangedCodes, [], "Zero exchanges from stale/malformed callbacks");
    assert.deepEqual(previewedCodes, [], "Zero previews from stale/malformed callbacks");
    assert.equal(actualBindCalls, 0);
    assert.equal(app.getBrowserCloseCalls(), 0, "Stale callbacks must NOT close OAuth2 browser");
    assert.equal(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY), null);
    assert.equal(app.el("account-bind-confirm-overlay").hidden, true);
    const preservedIntent = JSON.parse(app.w.localStorage.getItem("oysterun.account.pending_auth_intent.v1") || "null");
    assert.equal(preservedIntent?.auth_flow_id, flow2, "OAuth2 pending intent must stay intact");

    // Valid callback2 arrives -> completes cleanly!
    const validCb2 = app.buildCloudCallbackFromOpen(login2Url, { code: "oauth2-valid-code" });
    app.triggerAppUrlOpen(validCb2);
    await flush(50);
    assert.deepEqual(exchangedCodes, ["oauth2-valid-code"]);
    assert.deepEqual(previewedCodes, ["bind-r1-qr2"]);
    assert.equal(actualBindCalls, 0);
    assert.equal(app.getBrowserCloseCalls(), 1, "Browser closed once by owning attempt");
    assert.equal(JSON.parse(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY)).session_token, "sess-oauth2-valid-code");
    assert.equal(app.el("account-bind-confirm-overlay").hidden, false);

    // Same-attempt duplicate after completion is ignored.
    app.triggerAppUrlOpen(validCb2);
    await flush(25);
    assert.deepEqual(exchangedCodes, ["oauth2-valid-code"]);
    assert.equal(app.getBrowserCloseCalls(), 1);
  });

  await t.test("(8) B4-R3 Valid callback2 while stale exchange1 still pending succeeds in BOTH completion orderings without dropping callback2 or closing OAuth2 browser", async () => {
    for (const ordering of ["ex2_first", "ex1_first"]) {
      let now = 1_760_000_000_000;
      let resolveEx1;
      let resolveEx2;
      const ex1Promise = new Promise((r) => {
        resolveEx1 = r;
      });
      const ex2Promise = new Promise((r) => {
        resolveEx2 = r;
      });
      const exchangedCodes = [];
      const previewedCodes = [];

      const app = mountBootstrap({
        session: null,
        nowFn: () => now,
        responder: (url, init) => {
          if (url.pathname === "/v1/account/exchange") {
            const parsed = JSON.parse(init?.body || "{}");
            exchangedCodes.push(parsed.code);
            return parsed.code === "slow-oauth1" ? ex1Promise : ex2Promise;
          }
          if (url.pathname === "/v1/account/bind/preview") {
            const parsed = JSON.parse(init?.body || "{}");
            previewedCodes.push(parsed.bind_code);
            return {
              ok: true,
              status: 200,
              headers: new Headers(),
              json: async () => ({
                host_id: "h-b4r3qr2001",
                host_display_name: "Host Two R3",
                expires_at: new Date(now + 600_000).toISOString(),
              }),
            };
          }
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
        },
      });
      t.after(() => app.dom.window.close());
      await app.finishColdStartPushReplay();

      let nextQrPayload = JSON.stringify({
        version: 1,
        type: "oysterun_account_bind",
        bind_code: "bind-r3-qr1",
        host_id: "h-b4r3qr1001",
        host_display_name: "Host One R3",
        expires_at: new Date(now + 600_000).toISOString(),
      });
      wireQrScanner(app, () => nextQrPayload);

      // QR1 -> login1 -> callback1 starts exchange1 (stays pending)
      app.el("welcome-scan-qr-btn").click();
      await flush(30);
      app.el("pair-signin-apple-btn").click();
      await flush(15);
      const login1Url = app.getOpenedBrowserUrls().at(-1);
      app.triggerAppUrlOpen(app.buildCloudCallbackFromOpen(login1Url, { code: "slow-oauth1" }));
      await flush(15);

      // Back -> QR2 -> login2 -> valid callback2 arrives WHILE exchange1 is STILL pending!
      app.el("pair-signin-back-btn").click();
      await flush(15);
      now += 1000;
      nextQrPayload = JSON.stringify({
        version: 1,
        type: "oysterun_account_bind",
        bind_code: "bind-r3-qr2",
        host_id: "h-b4r3qr2001",
        host_display_name: "Host Two R3",
        expires_at: new Date(now + 600_000).toISOString(),
      });
      app.el("welcome-scan-qr-btn").click();
      await flush(30);
      app.el("pair-signin-google-btn").click();
      await flush(15);
      const login2Url = app.getOpenedBrowserUrls().at(-1);
      const cb2Url = app.buildCloudCallbackFromOpen(login2Url, { code: "valid-oauth2" });
      app.triggerAppUrlOpen(cb2Url);
      await flush(15);
      // Same-attempt duplicate of cb2 while exchange2 is in flight must be ignored!
      app.triggerAppUrlOpen(cb2Url);
      await flush(15);
      assert.deepEqual(exchangedCodes, ["slow-oauth1", "valid-oauth2"], `${ordering}: callback2 must NOT be dropped while exchange1 is pending`);
      assert.equal(app.getBrowserCloseCalls(), 0, `${ordering}: neither exchange finished yet`);

      const ex1Resp = {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          session_token: "sess-stale-ex1",
          user_id: "usr-stale",
          provider: "apple",
          email_display: "stale@example.com",
          expires_at: new Date(now + 86_400_000).toISOString(),
        }),
      };
      const ex2Resp = {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          session_token: "sess-valid-ex2",
          user_id: "usr-valid",
          provider: "google",
          email_display: "valid@example.com",
          expires_at: new Date(now + 86_400_000).toISOString(),
        }),
      };

      if (ordering === "ex2_first") {
        resolveEx2(ex2Resp);
        await flush(45);
        assert.equal(app.getBrowserCloseCalls(), 1, "ex2_first: owning attempt closes browser once");
        resolveEx1(ex1Resp);
        await flush(45);
      } else {
        resolveEx1(ex1Resp);
        await flush(45);
        assert.equal(app.getBrowserCloseCalls(), 0, "ex1_first: stale exchange1 finally must NOT close OAuth2 browser");
        assert.equal(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY), null, "ex1_first: stale exchange1 must NOT save session");
        resolveEx2(ex2Resp);
        await flush(45);
      }

      assert.equal(app.getBrowserCloseCalls(), 1, `${ordering}: Browser.close called strictly once by owning attempt`);
      assert.equal(JSON.parse(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY)).session_token, "sess-valid-ex2", `${ordering}: OAuth2 session preserved`);
      assert.deepEqual(previewedCodes, ["bind-r3-qr2"], `${ordering}: only QR2 previewed`);
      assert.equal(app.el("account-bind-confirm-overlay").hidden, false, `${ordering}: Pair this Host? opened for QR2`);
    }
  });
});

test("P849 c-24-03: Oysterun App download QR and non-Oysterun QRs show plain P449 notices with zero network calls and preserved state across all scan entry points", async (t) => {
  const DOWNLOAD_QR_NOTICE =
    'This is the Oysterun App download QR code, not a pairing or login code. On your computer, click "I have the Oysterun App" to show the pairing QR code.';
  const NON_OYSTERUN_QR_NOTICE = "This QR code isn't an Oysterun pairing or login code.";

  function wireScanner(app, getQr) {
    let emitted = false;
    let rafId = 0;
    const cancelled = new Set();
    app.w.navigator.mediaDevices = {
      getUserMedia: async () => {
        emitted = false;
        return { getTracks: () => [{ stop() {} }] };
      },
    };
    app.w.HTMLVideoElement.prototype.play = async () => {};
    app.w.requestAnimationFrame = (cb) => {
      const id = ++rafId;
      if (emitted) return id;
      Promise.resolve().then(() => {
        if (!cancelled.has(id)) void cb();
      });
      return id;
    };
    app.w.cancelAnimationFrame = (id) => {
      cancelled.add(id);
    };
    app.w.BarcodeDetector = class {
      async detect() {
        if (emitted) return [];
        emitted = true;
        const raw = getQr();
        return raw ? [{ rawValue: raw }] : [];
      }
    };
  }

  function wirePhotoDecode(app, getPhotoQr) {
    const revokedUrls = [];
    app.w.URL.createObjectURL = () => "blob:synthetic-qr-photo";
    app.w.URL.revokeObjectURL = (u) => {
      revokedUrls.push(u);
    };
    app.w.Image = class FakeImage {
      constructor() {
        this.src = "";
        this.naturalWidth = 256;
        this.naturalHeight = 256;
      }
      async decode() {}
    };
    // Photo mode uses camera failure fallback so scanning stays open for photo selection without auto-emitting from video
    app.w.navigator.mediaDevices = {
      getUserMedia: async () => {
        throw new Error("camera unavailable in photo test");
      },
    };
    app.w.BarcodeDetector = class {
      async detect(source) {
        if (source && source.src === "blob:synthetic-qr-photo") {
          const raw = getPhotoQr();
          return raw ? [{ rawValue: raw }] : [];
        }
        return [];
      }
    };
    return { revokedUrls };
  }

  function assertP449ErrorNotice(app, expectedText) {
    assert.equal(app.el("qr-scanner-view").classList.contains("open"), false, "scanner closes after scan");
    assert.equal(app.el("p449-notice-slot").hidden, false, "P449 notice slot must be visible");
    assert.equal(app.el("p449-notice-box").classList.contains("is-error"), true, "P449 notice must use error style");
    assert.equal(app.el("p449-notice-box").getAttribute("role"), "alert", "P449 error notice must have role=alert");
    assert.equal(app.el("status").textContent, expectedText);
    assert.equal(
      app.scheduledTimers.filter((tm) => !tm.cleared && tm.delay === 4000).length,
      0,
      "P449 error notice must stay until dismissed (no 4000ms auto-hide timer)"
    );
  }

  await t.test("(1) Signed-out Welcome & Manual entry points: download QR variants + non-Oysterun/spoofed/non-object JSON QRs + dismiss & re-scan valid pairing QR", async () => {
    const app = mountBootstrap({ session: null });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    let nextQr = "";
    wireScanner(app, () => nextQr);

    const downloadVariants = [
      "https://oysterun.com/download",
      "https://oysterun.com/download/",
      "https://www.oysterun.com/download",
      "https://www.oysterun.com/download/",
      "https://oysterun.com/download?utm_source=setup#ios",
      "https://OYSTERUN.COM/download/?ref=qr#top",
      "  https://oysterun.com/download  ",
    ];

    for (const payload of downloadVariants) {
      nextQr = payload;
      app.el("welcome-scan-qr-btn").click();
      await flush(30);
      assertP449ErrorNotice(app, DOWNLOAD_QR_NOTICE);
      assert.equal(app.fetches.length, 0, `download QR must trigger 0 network fetches (${payload})`);
      assert.equal(app.getOpenedBrowserUrls().length, 0, `download QR must NOT open Browser/App Store (${payload})`);
      assert.equal(app.navigationErrors.length, 0, `download QR must NOT navigate (${payload})`);
      assert.equal(app.w.localStorage.getItem(ACCOUNT_PENDING_BIND_KEY), null);
      assert.equal(app.el("account-entry-card").hidden, false, "Welcome screen stays intact");

      // Dismiss notice -> scanner button immediately re-enabled and re-openable
      app.el("p449-notice-close").click();
      await flush(10);
      assert.equal(app.el("p449-notice-slot").hidden, true);
      assert.equal(app.el("welcome-scan-qr-btn").disabled, false);
    }

    const nonOysterunPayloads = [
      "https://example.com/hello",
      "https://oysterun.com/docs",
      "https://oysterun.com/",
      "https://oysterun.com/download/mac",
      "https://oysterun.com/foo/../download",
      "https://oysterun.com.evil.example/download",
      "https://sub.oysterun.com/download",
      "https://oysterun.com@evil.example/download",
      "https://user:pass@oysterun.com/download",
      "https://oysterun.com:8443/download",
      "http://oysterun.com/download",
      "https:\\\\oysterun.com/download",
      "WIFI:S:OfficeNet;T:WPA;P:pass123;;",
      "not json at all",
      "null",
      "12345",
      "true",
      '["array","not","object"]',
      '"https://oysterun.com/download"',
    ];

    // Also verify Manual screen Scan QR button preserves existing host input
    app.el("welcome-use-password-btn").click();
    await flush(15);
    app.el("host-url").value = "https://existing-manual.example";
    for (const payload of nonOysterunPayloads) {
      nextQr = payload;
      app.el("scan-qr-button").click();
      await flush(30);
      assertP449ErrorNotice(app, NON_OYSTERUN_QR_NOTICE);
      assert.equal(app.fetches.length, 0, `non-Oysterun QR must trigger 0 network fetches (${payload})`);
      assert.equal(app.getOpenedBrowserUrls().length, 0);
      assert.equal(app.navigationErrors.length, 0);
      assert.equal(app.el("host-url").value, "https://existing-manual.example", "manual host input untouched");
      app.el("p449-notice-close").click();
      await flush(10);
      assert.equal(app.el("p449-notice-slot").hidden, true);
      assert.equal(app.el("scan-qr-button").disabled, false);
    }

    // Reopen scanner immediately after dismissing notice and scan valid signed-out pairing QR -> Pair your Host opens
    app.el("manual-back-button").click();
    await flush(15);
    nextQr = JSON.stringify({
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-after-download-qr",
      host_id: "h-c2403pair00001",
      host_display_name: "C2403 Mac",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    });
    app.el("welcome-scan-qr-btn").click();
    await flush(30);
    assert.equal(app.el("pair-signin-section").hidden, false);
    assert.equal(app.el("pair-signin-host-name").textContent, "C2403 Mac");
    assert.equal(app.fetches.length, 0);
  });

  await t.test("(2) Signed-in My Hosts (populated & empty): download QR & non-Oysterun QR preserve account/My Hosts/tokens with zero network calls, then dismiss & re-scan valid pairing QR", async () => {
    const session = {
      session_token: "sess-c2403-keep",
      user_id: "usr-c2403",
      provider: "apple",
      email_display: "owner@example.com",
    };
    let bindPairCalls = 0;
    let hostsResponse = [
      {
        host_id: "h-existing000001",
        display_name: "Existing Studio Mac",
        permanent_url: "https://h-existing000001.tunnel.oysterun.com",
        online: true,
        bound: true,
        remote_eligible: true,
      },
    ];
    let previewCalledCode = null;
    const app = mountBootstrap({
      session,
      savedTargets: null,
      dashboardTokens: { "https://h-existing000001.tunnel.oysterun.com": "tok-existing-dash" },
      bindPairImpl: async () => {
        bindPairCalls += 1;
        return { bound: true };
      },
      responder: (url, init) => {
        if (url.pathname === "/v1/account/hosts") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ hosts: hostsResponse, bound_hosts_count: hostsResponse.length, max_hosts_per_account: 5 }),
          };
        }
        if (url.pathname === "/v1/account/bind/preview") {
          previewCalledCode = JSON.parse(init?.body || "{}").bind_code;
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: "h-c2403new000002",
              host_display_name: "New Studio Mac",
              expires_at: new Date(Date.now() + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 1,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    assert.equal(app.el("my-hosts-section").hidden, false);
    assert.equal(app.el("my-hosts-list").querySelectorAll(".my-host-card").length, 1);

    let nextQr = "";
    wireScanner(app, () => nextQr);

    const fetchesBefore = app.fetches.length;
    const tokenSavesBefore = app.getTokenSaveCalls().length;
    const tokenClearsBefore = app.getTokenClearCalls().length;

    // Populated My Hosts Scan QR button -> download QR
    nextQr = "https://oysterun.com/download";
    app.el("my-hosts-scan-qr-btn").click();
    await flush(30);
    assertP449ErrorNotice(app, DOWNLOAD_QR_NOTICE);
    assert.equal(app.fetches.length, fetchesBefore, "0 network requests on signed-in download QR");
    assert.equal(bindPairCalls, 0);
    assert.equal(app.getOpenedBrowserUrls().length, 0);
    assert.equal(app.getTokenSaveCalls().length, tokenSavesBefore);
    assert.equal(app.getTokenClearCalls().length, tokenClearsBefore);
    assert.equal(JSON.parse(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY)).session_token, "sess-c2403-keep");
    assert.equal(app.el("my-hosts-list").querySelectorAll(".my-host-card").length, 1);
    assert.equal(app.getDashboardTokens()["https://h-existing000001.tunnel.oysterun.com"], "tok-existing-dash");

    // Dismiss -> immediately reopen & scan non-Oysterun QR
    app.el("p449-notice-close").click();
    await flush(10);
    assert.equal(app.el("p449-notice-slot").hidden, true);
    assert.equal(app.el("my-hosts-scan-qr-btn").disabled, false);

    nextQr = "https://example.org/not-oysterun";
    app.el("my-hosts-scan-qr-btn").click();
    await flush(30);
    assertP449ErrorNotice(app, NON_OYSTERUN_QR_NOTICE);
    assert.equal(app.fetches.length, fetchesBefore, "0 network requests on signed-in non-Oysterun QR");
    assert.equal(JSON.parse(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY)).session_token, "sess-c2403-keep");
    assert.equal(app.el("my-hosts-list").querySelectorAll(".my-host-card").length, 1);

    // Dismiss -> immediately reopen & scan valid pairing QR -> preview overlay opens
    app.el("p449-notice-close").click();
    await flush(10);
    nextQr = JSON.stringify({
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "bind-signedin-continue",
      host_id: "h-c2403new000002",
      host_display_name: "New Studio Mac",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    });
    app.el("my-hosts-scan-qr-btn").click();
    await flush(30);
    assert.equal(previewCalledCode, "bind-signedin-continue");
    assert.equal(app.el("account-bind-confirm-overlay").hidden, false);
    assert.equal(app.el("account-bind-host-name").textContent, "New Studio Mac");

    // Empty My Hosts entry point (#empty-scan-qr-btn) also handles download QR with zero fetches
    app.el("account-bind-confirm-overlay").hidden = true;
    hostsResponse = [];
    app.el("my-hosts-refresh-btn").click();
    await flush(30);
    assert.equal(app.el("my-hosts-empty").hidden, false);
    const fetchesAtEmpty = app.fetches.length;
    nextQr = "https://www.oysterun.com/download/?from=empty#qr";
    app.el("empty-scan-qr-btn").click();
    await flush(30);
    assertP449ErrorNotice(app, DOWNLOAD_QR_NOTICE);
    assert.equal(app.fetches.length, fetchesAtEmpty, "0 network requests from empty My Hosts scan");
  });

  await t.test("(3) Photo Library QR path: download QR & non-Oysterun QR show exact P449 notices, zero network calls, dismiss & reopen works", async () => {
    const app = mountBootstrap({ session: null });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    let photoQr = "";
    const { revokedUrls } = wirePhotoDecode(app, () => photoQr);

    function triggerPhotoUpload(payload) {
      photoQr = payload;
      const input = app.el("qr-photo-input");
      Object.defineProperty(input, "files", {
        configurable: true,
        value: [{ name: "qr.png", type: "image/png" }],
      });
      input.dispatchEvent(new app.w.Event("change", { bubbles: true }));
    }

    // Open scanner -> select photo containing download QR
    app.el("welcome-scan-qr-btn").click();
    await flush(20);
    assert.equal(app.el("qr-scanner-view").classList.contains("open"), true);
    triggerPhotoUpload("https://oysterun.com/download");
    await flush(40);
    assertP449ErrorNotice(app, DOWNLOAD_QR_NOTICE);
    assert.equal(app.fetches.length, 0);
    assert.equal(app.getOpenedBrowserUrls().length, 0);
    assert.equal(revokedUrls.length, 1);

    // Dismiss -> reopen scanner -> select photo containing unrelated QR
    app.el("p449-notice-close").click();
    await flush(10);
    app.el("welcome-scan-qr-btn").click();
    await flush(20);
    assert.equal(app.el("qr-scanner-view").classList.contains("open"), true);
    triggerPhotoUpload("https://example.com/random-qr");
    await flush(40);
    assertP449ErrorNotice(app, NON_OYSTERUN_QR_NOTICE);
    assert.equal(app.fetches.length, 0);
    assert.equal(revokedUrls.length, 2);
  });

  await t.test("(4) Existing setup/login QR and invalid/expired Oysterun JSON payloads preserve existing behavior", async () => {
    const setupOrigin = "https://h-c2403setup0001.tunnel.oysterun.com";
    const app = mountBootstrap({
      session: null,
      responder: (url) => {
        if (url.pathname.startsWith("/api/connectivity/listener-name/")) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ host_id: "h-c2403setup0001", origin: setupOrigin }),
          };
        }
        if (url.origin === setupOrigin && url.pathname === "/auth/login") {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ token: "dash-setup-tok" }) };
        }
        if (url.origin === setupOrigin && url.pathname === "/dev/preferences") {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ preferences: { display_name: "Setup Mac" } }) };
        }
        if (url.origin === setupOrigin && url.pathname === "/auth/app-handoff") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ code: "setup-handoff-code", target_path: "/app/setup" }),
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    let nextQr = "";
    wireScanner(app, () => nextQr);

    // Invalid Oysterun JSON object missing Host URL / bootstrap token -> existing message preserved
    nextQr = JSON.stringify({ foo: "bar" });
    app.el("welcome-scan-qr-btn").click();
    await flush(30);
    assertP449ErrorNotice(app, "QR payload is missing Host URL or login token.");
    assert.equal(app.fetches.length, 0);

    // Unsupported pairing QR version -> existing message preserved
    nextQr = JSON.stringify({ type: "oysterun_account_bind", version: 99, bind_code: "b", host_id: "h-1" });
    app.el("welcome-scan-qr-btn").click();
    await flush(30);
    assertP449ErrorNotice(app, "Unsupported pairing QR code version. Update the Oysterun app and try again.");
    assert.equal(app.fetches.length, 0);

    // Missing required Host info in pairing QR -> existing message preserved
    nextQr = JSON.stringify({ type: "oysterun_account_bind", version: 1, bind_code: "", host_id: "h-1" });
    app.el("welcome-scan-qr-btn").click();
    await flush(30);
    assertP449ErrorNotice(app, "Pairing QR code is missing required Host information.");
    assert.equal(app.fetches.length, 0);

    // Expired pairing QR -> existing message preserved
    nextQr = JSON.stringify({
      type: "oysterun_account_bind",
      version: 1,
      bind_code: "b-exp",
      host_id: "h-1",
      host_display_name: "Old Mac",
      expires_at: new Date(Date.now() - 60_000).toISOString(),
    });
    app.el("welcome-scan-qr-btn").click();
    await flush(30);
    assertP449ErrorNotice(
      app,
      "This pairing QR code has expired. Generate a new QR code on your computer and scan again."
    );
    assert.equal(app.fetches.length, 0);

    // Valid setup/login QR -> proceeds through bootstrap login & app-handoff identically
    nextQr = JSON.stringify({ u: setupOrigin, b: "boot-tok-valid", h: "h-c2403setup0001" });
    app.el("welcome-scan-qr-btn").click();
    await flush(80);
    assert.ok(
      app.fetches.some(
        (f) =>
          f.url === `${setupOrigin}/auth/login` &&
          f.method === "POST" &&
          JSON.parse(f.body || "{}").bootstrap_token === "boot-tok-valid"
      ),
      "valid setup/login QR must POST bootstrap_token to /auth/login"
    );
    assert.ok(
      app.fetches.some((f) => f.url === `${setupOrigin}/auth/app-handoff` && f.method === "POST"),
      "valid setup/login QR must call /auth/app-handoff"
    );
  });

  await t.test("(5) Malformed nested qr_payload with outer u/b login fields never falls back to outer object (0 network requests, preserved signed-in/My Hosts state); valid nested qr_payload still works", async () => {
    const setupOrigin = "https://h-c2403nested001.tunnel.oysterun.com";
    const session = {
      session_token: "sess-c2403-nested-keep",
      user_id: "usr-c2403-nested",
      provider: "apple",
      email_display: "owner@example.com",
    };
    const hostsResponse = [
      {
        host_id: "h-existing000009",
        display_name: "Kept Host",
        permanent_url: "https://h-existing000009.tunnel.oysterun.com",
        online: true,
        bound: true,
        remote_eligible: true,
      },
    ];
    let loginCalls = 0;
    const app = mountBootstrap({
      session,
      savedTargets: null,
      dashboardTokens: { "https://h-existing000009.tunnel.oysterun.com": "tok-kept-dash" },
      responder: (url) => {
        if (url.pathname === "/v1/account/hosts") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ hosts: hostsResponse, bound_hosts_count: hostsResponse.length, max_hosts_per_account: 5 }),
          };
        }
        if (url.pathname.startsWith("/api/connectivity/listener-name/")) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ host_id: "h-c2403nested001", origin: setupOrigin }),
          };
        }
        if (url.origin === setupOrigin && url.pathname === "/auth/login") {
          loginCalls += 1;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ token: "dash-nested-tok" }) };
        }
        if (url.origin === setupOrigin && url.pathname === "/dev/preferences") {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ preferences: { display_name: "Nested Mac" } }) };
        }
        if (url.origin === setupOrigin && url.pathname === "/auth/app-handoff") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ code: "nested-handoff-code", target_path: "/app/setup" }),
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await app.finishColdStartPushReplay();

    assert.equal(app.el("my-hosts-section").hidden, false);
    assert.equal(app.el("my-hosts-list").querySelectorAll(".my-host-card").length, 1);

    let nextQr = "";
    wireScanner(app, () => nextQr);

    const fetchesBefore = app.fetches.length;
    const malformedNestedValues = ["bad-string", "", ["nested", "array"], 12345, 0, true, false, null];

    for (const badNested of malformedNestedValues) {
      nextQr = JSON.stringify({
        qr_payload: badNested,
        u: setupOrigin,
        b: "outer-should-never-be-used",
        h: "h-c2403nested001",
      });
      app.el("my-hosts-scan-qr-btn").click();
      await flush(30);
      assertP449ErrorNotice(app, NON_OYSTERUN_QR_NOTICE);
      assert.equal(app.fetches.length, fetchesBefore, `malformed qr_payload=${JSON.stringify(badNested)} must trigger 0 network fetches`);
      assert.equal(loginCalls, 0, `malformed qr_payload=${JSON.stringify(badNested)} must never reach /auth/login`);
      assert.equal(JSON.parse(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY)).session_token, "sess-c2403-nested-keep");
      assert.equal(app.el("my-hosts-list").querySelectorAll(".my-host-card").length, 1);
      assert.equal(app.getDashboardTokens()["https://h-existing000009.tunnel.oysterun.com"], "tok-kept-dash");
      app.el("p449-notice-close").click();
      await flush(10);
      assert.equal(app.el("p449-notice-slot").hidden, true);
      assert.equal(app.el("my-hosts-scan-qr-btn").disabled, false);
    }

    // Empty nested qr_payload object with outer u/b also never falls back to outer fields
    nextQr = JSON.stringify({
      qr_payload: {},
      u: setupOrigin,
      b: "outer-should-never-be-used",
      h: "h-c2403nested001",
    });
    app.el("my-hosts-scan-qr-btn").click();
    await flush(30);
    assertP449ErrorNotice(app, "QR payload is missing Host URL or login token.");
    assert.equal(app.fetches.length, fetchesBefore);
    assert.equal(loginCalls, 0);
    app.el("p449-notice-close").click();
    await flush(10);

    // Valid nested qr_payload object continues to work cleanly
    nextQr = JSON.stringify({
      qr_payload: {
        u: setupOrigin,
        b: "boot-tok-valid-nested",
        h: "h-c2403nested001",
      },
    });
    app.el("my-hosts-scan-qr-btn").click();
    await flush(80);
    assert.equal(loginCalls, 1, "valid nested qr_payload object must still reach /auth/login");
    assert.ok(
      app.fetches.some(
        (f) =>
          f.url === `${setupOrigin}/auth/login` &&
          f.method === "POST" &&
          JSON.parse(f.body || "{}").bootstrap_token === "boot-tok-valid-nested"
      ),
      "valid nested qr_payload object must POST its nested bootstrap_token"
    );
  });
});
