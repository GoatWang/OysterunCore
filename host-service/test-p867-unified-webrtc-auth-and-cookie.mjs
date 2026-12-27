// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

import {
  ManagedWebRtcSignalingService,
  hashBrowserClientReference,
} from "./connectivity/webrtc-signaling-service.mjs";
import {
  getNodeWebRtcRuntimeStatus,
  shutdownNodeWebRtcRuntime,
} from "./connectivity/node-webrtc-runtime.mjs";
import { hashDashboardPassword } from "./dashboard-password.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const esbuild = require("../dev/client/web-chat/node_modules/esbuild");

function reservePort() {
  return new Promise((done, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => done(port));
    });
  });
}

function readJson(req) {
  return new Promise((done, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        done(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function respondJson(res, status, body, extraHeaders = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...extraHeaders });
  res.end(JSON.stringify(body));
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

async function bundleBrowserTransport() {
  const managedEntryPath = fileURLToPath(
    new URL("../dev/client/connectivity/managed-host-browser.mjs", import.meta.url)
  );
  const boundaryEntryPath = fileURLToPath(
    new URL("../dev/client/web-chat/src/oysterun/OysterunHostAuthBoundary.tsx", import.meta.url)
  );
  const webChatDir = join(REPO_ROOT, "dev/client/web-chat");
  const result = await esbuild.build({
    stdin: {
      contents: `
        import React, { useEffect } from "react";
        import { createRoot } from "react-dom/client";
        import {
          ManagedHostBrowserConnection,
          getManagedHostAuthTokenState,
          getManagedHostConfirmedAuthState,
          setManagedHostConfirmedAuthentication,
          getManagedHostBrowserConnection,
          refreshManagedHostAuthentication,
          recordManagedHostBrowserDiagnostic,
        } from ${JSON.stringify(managedEntryPath)};
        import {
          OysterunHostAuthBoundary,
          expireOysterunHostSession,
          expireOysterunHostSessionIfRejected,
          logoutOysterunHost,
          OYSTERUN_HOST_AUTH_CHANGED_EVENT,
          OYSTERUN_HOST_SESSION_EXPIRED_EVENT,
          OYSTERUN_UTILITY_LOGIN_NOTICE_STORAGE_KEY,
          HOST_SESSION_INACTIVITY_EXPIRED_NOTICE_COPY,
          HOST_SESSION_EXPIRED_NOTICE_COPY,
        } from ${JSON.stringify(boundaryEntryPath)};

        window.__p867ForceManagedSingleton = true;
        window.__p867ExpiredEventCount = 0;
        window.addEventListener(OYSTERUN_HOST_SESSION_EXPIRED_EVENT, () => {
          window.__p867ExpiredEventCount += 1;
        });

        window.p867 = {
          ManagedHostBrowserConnection,
          getManagedHostAuthTokenState,
          getManagedHostConfirmedAuthState,
          setManagedHostConfirmedAuthentication,
          getManagedHostBrowserConnection,
          refreshManagedHostAuthentication,
          recordManagedHostBrowserDiagnostic,
          expireOysterunHostSession,
          expireOysterunHostSessionIfRejected,
          logoutOysterunHost,
          OYSTERUN_HOST_AUTH_CHANGED_EVENT,
          OYSTERUN_HOST_SESSION_EXPIRED_EVENT,
          OYSTERUN_UTILITY_LOGIN_NOTICE_STORAGE_KEY,
          HOST_SESSION_INACTIVITY_EXPIRED_NOTICE_COPY,
          HOST_SESSION_EXPIRED_NOTICE_COPY,
        };

        function TestSessionsWorkspace() {
          useEffect(() => {
            const conn = getManagedHostBrowserConnection();
            window.__conn = conn;
            void conn.start();
          }, []);
          return React.createElement("div", { "data-testid": "p867-sessions" }, "Sessions Ready");
        }

        const rootEl = document.getElementById("root");
        if (rootEl) {
          createRoot(rootEl).render(
            React.createElement(
              OysterunHostAuthBoundary,
              null,
              React.createElement(TestSessionsWorkspace)
            )
          );
        }
      `,
      resolveDir: webChatDir,
      sourcefile: "p867-browser-entry.tsx",
      loader: "tsx",
    },
    bundle: true,
    format: "iife",
    loader: { ".css": "empty", ".svg": "text" },
    define: { "process.env.NODE_ENV": '"test"' },
    plugins: [
      {
        name: "p867-loopback-managed-origin",
        setup(build) {
          build.onLoad({ filter: /managed-host-browser\.mjs$/ }, (args) => {
            const src = readFileSync(args.path, "utf8").replace(
              "export function classifyManagedHostBrowserOrigin(value = window.location.href) {",
              'export function classifyManagedHostBrowserOrigin(value = window.location.href) { if (globalThis.__p867ForceManagedSingleton) return { kind: "managed_endpoint", managed_transport_enabled: true };'
            );
            return { contents: src, loader: "js" };
          });
        },
      },
    ],
    write: false,
  });
  return result.outputFiles[0].text;
}

test("P867 Part A: iOS WebRTC removes forced App Attest ticket branch while preserving APNs push pairing", () => {
  const hostClientSrc = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"),
    "utf8"
  );
  assert.doesNotMatch(
    hostClientSrc,
    /issueOysterunIOSManagedWebRtcTicket/,
    "iOS forced WebRTC App Attest ticket provider must be removed"
  );
  assert.doesNotMatch(
    hostClientSrc,
    /configureManagedHostTicketProvider\(/,
    "OysterunHostClient must not override Managed WebRTC ticket provider on iOS"
  );
  assert.doesNotMatch(
    hostClientSrc,
    /\/api\/connectivity\/client\/webrtc-ticket/,
    "iOS client must not call Cloud /api/connectivity/client/webrtc-ticket"
  );
  // APNs push installation & pairing remain intact
  assert.match(hostClientSrc, /async function ensureOysterunCloudInstallationIdentity/);
  assert.match(hostClientSrc, /async function ensureOysterunCloudHostPairing/);
  assert.match(hostClientSrc, /export async function registerOysterunPushToken/);
});

test("P867 VC-2 & VC-3: real Chromium Cookie-only Direct WebRTC upgrade, multi-tab pagehide isolation, auth-epoch stale discard, token_state, and Origin/POST enforcement", async (t) => {
  const cookieToken = `cookie-only-session-${randomUUID()}`;
  const otherCookieToken = `cookie-only-session-other-${randomUUID()}`;
  const validTokens = new Set([cookieToken, otherCookieToken]);
  const issuedTickets = new Map();
  const cloudCalls = [];
  const signalingLogs = [];

  const mockCloudServer = createServer(async (req, res) => {
    try {
    const body = await readJson(req);
    cloudCalls.push({ method: req.method, path: req.url, body });
    if (req.method === "POST" && req.url === "/api/connectivity/host/browser-webrtc-ticket") {
      const credential = `p867-ticket-${randomUUID()}`;
      issuedTickets.set(credential, {
        client_reference_hash: body.client_reference_hash,
        connection_attempt_id: body.connection_attempt_id,
        dtls_fingerprint_sha256: body.dtls_fingerprint_sha256,
        consumed: false,
      });
      return respondJson(res, 200, {
        credential,
        credential_id: `cred-${randomUUID()}`,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      });
    }
    if (req.method === "POST" && req.url === "/api/connectivity/host/webrtc-ticket/consume") {
      const rec = issuedTickets.get(body.ticket);
      if (!rec || rec.consumed) {
        return respondJson(res, 403, { error: "invalid_or_consumed_ticket" });
      }
      if (rec.client_reference_hash !== body.client_reference_hash) {
        return respondJson(res, 403, { error: "client_reference_hash_mismatch" });
      }
      rec.consumed = true;
      return respondJson(res, 200, {
        status: "consumed",
        client_authority_kind: "host_owner_browser",
        host_id: "h-p867test00000001",
      });
    }
    if (req.method === "POST" && req.url === "/api/connectivity/host/turn-credential") {
      return respondJson(res, 200, {
        urls: [
          "turn:127.0.0.1:9?transport=udp",
          "turn:127.0.0.1:9?transport=tcp",
          "turns:127.0.0.1:9?transport=tcp",
        ],
        username: "p867-turn-user",
        credential: "p867-turn-password",
        expires_at: new Date(Date.now() + 300_000).toISOString(),
        ttl_seconds: 300,
      });
    }
    if (req.url === "/api/connectivity/host/quota") {
      return respondJson(res, 200, {
        host_id: "h-p867test00000001",
        managed_hostname: "h-p867test00000001.tunnel.oysterun.com",
        custom_hostname: null,
        route_token: "p867test00000001",
        period_start: "2026-12-01",
        relay_egress_bytes: 0,
        monthly_limit_bytes: 10 * 1024 * 1024 * 1024,
        warning_threshold_bytes: 8 * 1024 * 1024 * 1024,
        percent_used: 0,
        state: "normal",
        bootstrap_relay_allowed: true,
        turn_credential_allowed: true,
        stun_direct_allowed: true,
        explicit_direct_allowed: true,
        residual_turn_credential_max_seconds: 3600,
        transport_policy: {
          schema_version: "oysterun.connectivity.transport_policy.v1",
          rollout_mode: "public",
          rollout_cohort: "public",
          bootstrap_enabled: true,
          webrtc_enabled: true,
          turn_enabled: true,
          protocol_min_version: 1,
          protocol_max_version: 1,
        },
      });
    }
    if (req.method === "POST" && req.url === "/api/connectivity/host/usage-report") {
      return respondJson(res, 200, { status: "recorded" });
    }
    return respondJson(res, 404, { error: "not_found" });
    } catch (err) {
      if (!res.headersSent) {
        respondJson(res, 500, { error: err?.message || "internal_error", code: err?.code || "internal_error" });
      }
    }
  });
  await new Promise((done) => mockCloudServer.listen(0, "127.0.0.1", done));
  mockCloudServer.unref();
  const mockCloudUrl = `http://127.0.0.1:${mockCloudServer.address().port}`;

  const bundle = await bundleBrowserTransport();
  let service;
  let authStatusMode = "normal";
  let deferredAuthStatus = null;
  const hostServer = createServer(async (req, res) => {
    try {
    const reqUrl = new URL(req.url, `http://${req.headers.host}`);
    const originHeader = req.headers.origin;
    const expectedOrigin = `http://${req.headers.host}`;
    const cookies = parseCookies(req.headers.cookie);
    const authHeader = req.headers.authorization || "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    // Strict no-fallback credential check (matches server.mjs!)
    const presented = bearer || cookies.oysterun_dashboard_token || "";
    const verifiedToken = validTokens.has(presented) ? presented : null;

    if (req.method === "GET" && reqUrl.pathname === "/p867-set-cookie") {
      const which = reqUrl.searchParams.get("which") === "other" ? otherCookieToken : cookieToken;
      res.writeHead(200, {
        "Content-Type": "text/html",
        "Set-Cookie": `oysterun_dashboard_token=${encodeURIComponent(which)}; Path=/; HttpOnly; SameSite=Lax`,
      });
      res.end("<!doctype html><html><body>cookie set</body></html>");
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/p867-away") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<!doctype html><html><body>navigated away</body></html>");
      return;
    }

    if (req.method === "GET" && (reqUrl.pathname === "/p867-app" || reqUrl.pathname === "/app/sessions")) {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(
        `<!doctype html><html><head></head><body><div id="root"></div><script>window.__p867ForceManagedSingleton=true;</script><script>${bundle}</script></body></html>`
      );
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/auth/status") {
      if (deferredAuthStatus && !deferredAuthStatus.captured) {
        const slot = deferredAuthStatus;
        slot.captured = true;
        slot.arrivedResolve();
        await slot.releasePromise;
        return respondJson(res, slot.status, slot.body);
      }
      if (authStatusMode === "inactivity_expired") {
        return respondJson(res, 401, {
          error: "Authentication required",
          code: "dashboard_session_inactivity_expired",
        });
      }
      if (authStatusMode === "generic_expired") {
        return respondJson(res, 401, { error: "Authentication required" });
      }
      if (authStatusMode === "server_error") {
        return respondJson(res, 503, { error: "Service unavailable" });
      }
      if (!verifiedToken) return respondJson(res, 401, { error: "Authentication required" });
      return respondJson(res, 200, { authenticated: true });
    }

    if (req.method === "GET" && reqUrl.pathname === "/auth/restart-status") {
      return respondJson(res, 200, { status: "ready", login_blocked: false });
    }

    if (req.method === "GET" && reqUrl.pathname === "/auth/account-login-options") {
      return respondJson(res, 200, { account_login_available: false, provider: null });
    }

    if (req.method === "POST" && reqUrl.pathname === "/auth/logout") {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": "oysterun_dashboard_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/ping") {
      if (!verifiedToken) return respondJson(res, 401, { error: "Authentication required" });
      return respondJson(res, 200, { pong: true, via_token_suffix: verifiedToken.slice(-6) });
    }

    if (reqUrl.pathname.startsWith("/connectivity/webrtc/")) {
      const baseLog = {
        method: req.method,
        path: reqUrl.pathname,
        has_auth_header: Boolean(authHeader),
        has_cookie: Boolean(cookies.oysterun_dashboard_token),
        origin: originHeader || null,
        client_instance_id: null,
        status: null,
        ticket_issued: false,
      };
      if (!originHeader || originHeader !== expectedOrigin) {
        signalingLogs.push({ ...baseLog, status: 403 });
        return respondJson(res, 403, { code: "managed_webrtc_origin_rejected" });
      }
      if (req.method !== "POST") {
        signalingLogs.push({ ...baseLog, status: 405 });
        return respondJson(res, 405, { code: "managed_webrtc_method_not_allowed" });
      }
      const body = await readJson(req);
      const clientInstanceId = String(body.client_instance_id || "");
      baseLog.client_instance_id = clientInstanceId || null;
      if (reqUrl.pathname === "/connectivity/webrtc/diagnostic") {
        signalingLogs.push({ ...baseLog, status: 202 });
        return respondJson(res, 202, { status: "managed_webrtc_diagnostic_recorded" });
      }
      if (!verifiedToken) {
        signalingLogs.push({ ...baseLog, status: 401 });
        return respondJson(res, 401, { code: "managed_webrtc_owner_auth_required" });
      }
      const browserReferenceHash = hashBrowserClientReference(verifiedToken, clientInstanceId);
      if (reqUrl.pathname === "/connectivity/webrtc/configuration") {
        signalingLogs.push({ ...baseLog, status: 200 });
        return respondJson(res, 200, {
          ...(await service.browserConfiguration()),
          client_instance_id: clientInstanceId,
        });
      }
      if (reqUrl.pathname === "/connectivity/webrtc/browser-ticket") {
        const ticket = await service.issueBrowserTicket({
          browserReferenceHash,
          connectionAttemptId: body.connection_attempt_id,
          dtlsFingerprintSha256: body.dtls_fingerprint_sha256,
        });
        signalingLogs.push({ ...baseLog, status: 200, ticket_issued: Boolean(ticket.credential) });
        return respondJson(res, 200, {
          status: "managed_webrtc_ticket_issued",
          credential: ticket.credential,
          credential_id: ticket.credential_id,
          expires_at: ticket.expires_at,
          connection_attempt_id: body.connection_attempt_id,
          client_instance_id: clientInstanceId,
        });
      }
      if (reqUrl.pathname === "/connectivity/webrtc/connect") {
        const result = await service.acceptBrowserOffer({
          browserReferenceHash,
          dashboardToken: verifiedToken,
          clientInstanceId,
          clientAuthorityKind: body.client_authority_kind,
          ticket: body.ticket,
          connectionAttemptId: body.connection_attempt_id,
          dtlsFingerprintSha256: body.dtls_fingerprint_sha256,
          photoReads: body.photo_read_v1 === true,
          offer: body.offer,
          candidates: body.candidates,
          authenticatedHostOrigin: "https://h-p867test00000001.tunnel.oysterun.com",
        });
        signalingLogs.push({ ...baseLog, status: 201 });
        return respondJson(res, 201, result);
      }
      if (reqUrl.pathname === "/connectivity/webrtc/status") {
        signalingLogs.push({ ...baseLog, status: 200 });
        return respondJson(res, 200, service.status(browserReferenceHash));
      }
      if (reqUrl.pathname === "/connectivity/webrtc/disconnect") {
        const result = await service.disconnectClient(browserReferenceHash, {
          connectionId: body.connection_id,
          reason: body.reason || "browser_connection_closed",
        });
        signalingLogs.push({ ...baseLog, status: 200 });
        return respondJson(res, 200, { ...result, client_instance_id: clientInstanceId });
      }
    }

    return respondJson(res, 404, { error: "not_found" });
    } catch (err) {
      if (!res.headersSent) {
        respondJson(res, 500, { error: err?.message || "internal_error", code: err?.code || "internal_error" });
      }
    }
  });
  await new Promise((done) => hostServer.listen(0, "127.0.0.1", done));
  hostServer.unref();
  const hostPort = hostServer.address().port;
  const hostOrigin = `http://127.0.0.1:${hostPort}`;

  service = new ManagedWebRtcSignalingService({
    deviceId: "h-p867test00000001",
    deviceToken: "p867-device-token",
    backendUrl: mockCloudUrl,
    backendStage: "prod",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    loopbackOrigin: hostOrigin,
    stunHostname: "127.0.0.1",
    stunPort: 9,
    browserIceServersOverride: [],
    nodeIceServersOverride: [],
    transportUsageReportingEnabled: false,
  });

  const chromePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const browser = await chromium.launch({
    headless: true,
    executablePath: existsSync(chromePath) ? chromePath : undefined,
    args: ["--disable-features=WebRtcHideLocalIpsWithMdns"],
  });

  t.after(async () => {
    await browser.close().catch(() => {});
    await service.closeAllClients("host_shutdown").catch(() => {});
    hostServer.closeAllConnections?.();
    mockCloudServer.closeAllConnections?.();
    await new Promise((done) => hostServer.close(done));
    await new Promise((done) => mockCloudServer.close(done));
    await new Promise((done) => setTimeout(done, 100));
    shutdownNodeWebRtcRuntime();
  });

  // Security checks: cross-origin POST and non-POST rejected even with valid Cookie
  const badOriginRes = await fetch(`${hostOrigin}/connectivity/webrtc/browser-ticket`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://evil.example",
      Cookie: `oysterun_dashboard_token=${encodeURIComponent(cookieToken)}`,
    },
    body: JSON.stringify({ client_instance_id: "tab-x" }),
  });
  assert.equal(badOriginRes.status, 403);
  const badMethodRes = await fetch(`${hostOrigin}/connectivity/webrtc/browser-ticket`, {
    method: "GET",
    headers: {
      Origin: hostOrigin,
      Cookie: `oysterun_dashboard_token=${encodeURIComponent(cookieToken)}`,
    },
  });
  assert.equal(badMethodRes.status, 405);

  const context = await browser.newContext();
  const tabA = await context.newPage();
  const tabB = await context.newPage();

  // VC-3 (3): Unauthenticated page opening via REAL OysterunHostAuthBoundary -> Login screen, token_state === "absent", 0 WebRTC attempts!
  await tabA.goto(`${hostOrigin}/p867-app`, { waitUntil: "domcontentloaded" });
  await tabA.waitForSelector('input[type="password"]', { timeout: 10_000 });
  const unauthState = await tabA.evaluate(() => ({
    sessionsVisible: Boolean(document.querySelector('[data-testid="p867-sessions"]')),
    tokenState: window.p867.getManagedHostAuthTokenState(),
    confirmedAuth: window.p867.getManagedHostConfirmedAuthState(),
    localStorageToken: window.localStorage.getItem("oysterun_token"),
  }));
  assert.equal(unauthState.sessionsVisible, false);
  assert.equal(unauthState.tokenState, "absent");
  assert.equal(unauthState.confirmedAuth.authenticated, false);
  assert.equal(unauthState.localStorageToken, null);
  assert.equal(
    signalingLogs.filter((l) => l.path === "/connectivity/webrtc/configuration").length,
    0,
    "Unauthenticated page must make ZERO WebRTC signaling attempts"
  );

  // Set HttpOnly Cookie (simulating P847 single-hop 302 login; localStorage remains empty!)
  await tabA.bringToFront();
  await tabA.goto(`${hostOrigin}/p867-set-cookie`, { waitUntil: "domcontentloaded" });
  await tabA.goto(`${hostOrigin}/app/sessions`, { waitUntil: "domcontentloaded" });
  await tabA.waitForSelector('[data-testid="p867-sessions"]', { timeout: 10_000 });

  // Wait for REAL OysterunHostAuthBoundary-driven Cookie-only Direct WebRTC upgrade (ZERO manual auth calls!)
  try {
    await tabA.waitForFunction(
      () => window.__conn && window.__conn.status().active_path_kind === "webrtc",
      null,
      { timeout: 15_000 }
    );
  } catch (err) {
    const debugState = await tabA.evaluate(() => ({
      visibilityState: document.visibilityState,
      confirmedAuth: window.p867.getManagedHostConfirmedAuthState(),
      connStatus: window.__conn?.status?.() || null,
      diagnostics: (globalThis.__oysterunManagedTransportDiagnostics || []).slice(-12),
    }));
    throw new Error(
      `Tab A WebRTC upgrade timed out: ${err.message}; debugState=${JSON.stringify(debugState)}; signalingLogs=${JSON.stringify(signalingLogs)}`
    );
  }

  const tabAResult = await tabA.evaluate(async () => {
    const stateCookie = window.p867.getManagedHostAuthTokenState();
    window.localStorage.setItem("oysterun_token", "temp-bearer-check");
    const stateBearer = window.p867.getManagedHostAuthTokenState();
    window.localStorage.removeItem("oysterun_token");
    const stateCookieAgain = window.p867.getManagedHostAuthTokenState();

    const pingRes = await window.__conn.fetch("/api/ping", { method: "GET" });
    const pingJson = await pingRes.json();
    const status = window.__conn.status();
    return {
      stateCookie,
      stateBearer,
      stateCookieAgain,
      localStorageToken: window.localStorage.getItem("oysterun_token"),
      confirmedAuth: window.p867.getManagedHostConfirmedAuthState(),
      pingStatus: pingRes.status,
      pingJson,
      activePathKind: status.active_path_kind,
      clientInstanceId: window.__conn.clientInstanceId,
      connectionId: window.__conn.activeConnection?.connectionId || null,
      datachannelRequestCount: status.transport_accounting?.datachannel_request_count || 0,
      diagnostics: (globalThis.__oysterunManagedTransportDiagnostics || []).slice(-10),
    };
  });

  assert.equal(tabAResult.stateCookie, "cookie");
  assert.equal(tabAResult.stateBearer, "bearer");
  assert.equal(tabAResult.stateCookieAgain, "cookie");
  assert.equal(tabAResult.localStorageToken, null);
  assert.equal(tabAResult.confirmedAuth.authenticated, true);
  assert.equal(tabAResult.activePathKind, "webrtc");
  assert.equal(tabAResult.pingStatus, 200);
  assert.equal(tabAResult.pingJson.pong, true);
  assert.ok(tabAResult.datachannelRequestCount > 0, "Expected DataChannel request count > 0");
  assert.ok(tabAResult.connectionId, "Expected active WebRTC connection ID");

  // VC-2: Explicitly distinguish rejected wrong-Origin/GET probes from accepted same-origin POST tickets!
  const rejectedTicketLogs = signalingLogs.filter(
    (l) => l.path === "/connectivity/webrtc/browser-ticket" && l.ticket_issued === false
  );
  assert.equal(rejectedTicketLogs.length, 2, "Expected 2 rejected probes (403 wrong Origin + 405 GET)");
  assert.equal(rejectedTicketLogs[0].status, 403);
  assert.equal(rejectedTicketLogs[1].status, 405);

  const acceptedTabATickets = signalingLogs.filter(
    (l) =>
      l.path === "/connectivity/webrtc/browser-ticket" &&
      l.method === "POST" &&
      l.origin === hostOrigin &&
      l.status === 200 &&
      l.ticket_issued === true &&
      l.client_instance_id === tabAResult.clientInstanceId
  );
  assert.ok(acceptedTabATickets.length >= 1, "Expected accepted same-origin POST ticket for Tab A");
  for (const ticketLog of acceptedTabATickets) {
    assert.equal(ticketLog.has_cookie, true, "Accepted Cookie-only ticket POST must carry HttpOnly Cookie");
    assert.equal(ticketLog.has_auth_header, false, "Accepted Cookie-only ticket POST must omit Authorization Bearer");
  }
  assert.equal(
    cloudCalls.filter((c) => c.path.includes("client/webrtc-ticket") || c.path.includes("app-installations")).length,
    0,
    "Zero legacy iOS client/webrtc-ticket or app-installations calls allowed"
  );

  // VC-3 (1): Multi-tab isolation via REAL OysterunHostAuthBoundary + REAL navigation away on Tab A!
  await tabB.bringToFront();
  await tabB.goto(`${hostOrigin}/app/sessions`, { waitUntil: "domcontentloaded" });
  await tabB.waitForSelector('[data-testid="p867-sessions"]', { timeout: 10_000 });
  await tabB.waitForFunction(
    () => window.__conn && window.__conn.status().active_path_kind === "webrtc",
    null,
    { timeout: 15_000 }
  );
  const tabBStart = await tabB.evaluate(() => ({
    visibilityState: document.visibilityState,
    activePathKind: window.__conn.status().active_path_kind,
    clientInstanceId: window.__conn.clientInstanceId,
    connectionId: window.__conn.activeConnection?.connectionId || null,
    localStorageToken: window.localStorage.getItem("oysterun_token"),
  }));
  assert.equal(tabBStart.activePathKind, "webrtc");
  assert.equal(tabBStart.localStorageToken, null);
  assert.notEqual(tabBStart.clientInstanceId, tabAResult.clientInstanceId, "Tabs must have distinct client_instance_id");

  const acceptedTabBTickets = signalingLogs.filter(
    (l) =>
      l.path === "/connectivity/webrtc/browser-ticket" &&
      l.method === "POST" &&
      l.origin === hostOrigin &&
      l.status === 200 &&
      l.ticket_issued === true &&
      l.client_instance_id === tabBStart.clientInstanceId
  );
  assert.ok(acceptedTabBTickets.length >= 1, "Expected accepted same-origin POST ticket for Tab B");
  for (const ticketLog of acceptedTabBTickets) {
    assert.equal(ticketLog.has_cookie, true, "Tab B Cookie-only ticket POST must carry HttpOnly Cookie");
    assert.equal(ticketLog.has_auth_header, false, "Tab B Cookie-only ticket POST must omit Authorization Bearer");
  }

  const hashA = hashBrowserClientReference(cookieToken, tabAResult.clientInstanceId);
  const hashB = hashBrowserClientReference(cookieToken, tabBStart.clientInstanceId);
  assert.notEqual(hashA, hashB);
  assert.equal(service.status().active_peer_count, 2, "Host must track 2 independent peers for 2 Cookie-only tabs");
  assert.equal(service.status(hashA).peers.length, 1);
  assert.equal(service.status(hashB).peers.length, 1);
  assert.notEqual(service.status(hashA).peers[0].selected_path, "turn_udp");
  assert.notEqual(service.status(hashA).peers[0].selected_path, "turn_tcp_tls");

  // REAL navigation away on Tab A (triggers browser pagehide + keepalive disconnect; NO manual handlePageHide!)
  await tabA.goto(`${hostOrigin}/p867-away`, { waitUntil: "domcontentloaded" });
  const navDeadline = Date.now() + 5_000;
  while (Date.now() < navDeadline && service.status(hashA).peers.length > 0) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(service.status(hashA).peers.length, 0, "Real navigation away on Tab A must close Tab A's Host peer");
  assert.equal(service.status(hashB).peers.length, 1, "Tab B's Host peer must stay alive");
  assert.equal(service.status().active_peer_count, 1);

  const tabBPingAfterTabANav = await tabB.evaluate(async () => {
    const res = await window.__conn.fetch("/api/ping", { method: "GET" });
    return { status: res.status, activePathKind: window.__conn.status().active_path_kind };
  });
  assert.equal(tabBPingAfterTabANav.status, 200);
  assert.equal(tabBPingAfterTabANav.activePathKind, "webrtc");

  // VC-3 Direct Rejection Regression 1: Cookie-only inactivity_expired 401 via expireOysterunHostSessionIfRejected()
  // WITHOUT any accompanying rejection event -> MUST transition UI to Login, increment auth epoch,
  // AUTOMATICALLY tear down browser & Host WebRTC peer (no manual close!), and make 0 new connection attempts!
  authStatusMode = "inactivity_expired";
  const inactivityBefore = await tabB.evaluate(() => {
    window.__capturedPeerBeforeInactivity = window.__conn.peer;
    return {
      epoch: window.p867.getManagedHostConfirmedAuthState().auth_epoch,
      expiredEvents: window.__p867ExpiredEventCount,
      localStorageToken: window.localStorage.getItem("oysterun_token"),
      peerStateBefore: window.__conn.peer?.connectionState || null,
    };
  });
  assert.equal(inactivityBefore.localStorageToken, null);
  assert.equal(inactivityBefore.peerStateBefore, "connected");
  const configCallsBeforeInactivity = signalingLogs.filter(
    (l) => l.path === "/connectivity/webrtc/configuration"
  ).length;
  const ticketCallsBeforeInactivity = signalingLogs.filter(
    (l) => l.path === "/connectivity/webrtc/browser-ticket"
  ).length;

  const inactivityHandled = await tabB.evaluate(() => window.p867.expireOysterunHostSessionIfRejected());
  assert.equal(inactivityHandled, true);
  await tabB.waitForSelector('input[type="password"]', { timeout: 10_000 });

  // P867 fix-r3: Host signaling service MUST retire the closed peer automatically
  // (active_peer_count === 0, zero matching peer records, runtime active_peer_count === 0)
  // WITHOUT calling closeAllClients(), and sustain 0 leaked peers / 0 retries over >5s!
  const inactivityHostDeadline = Date.now() + 5_000;
  while (
    Date.now() < inactivityHostDeadline &&
    (service.status().active_peer_count > 0 ||
      service.status(hashB).peers.length > 0 ||
      getNodeWebRtcRuntimeStatus().active_peer_count > 0)
  ) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(
    service.status().active_peer_count,
    0,
    "Host active_peer_count must drop to 0 automatically after inactivity_expired (before any manual closeAllClients)"
  );
  assert.equal(
    service.status(hashB).peers.length,
    0,
    "Host must retain 0 peer records for expired Tab B after inactivity_expired"
  );
  assert.equal(
    getNodeWebRtcRuntimeStatus().active_peer_count,
    0,
    "Node WebRTC runtime activePeers must drop to 0 after inactivity_expired"
  );
  // Hold >5s observation window to prove zero leaked peers and zero reconnection retries.
  await new Promise((r) => setTimeout(r, 5_200));

  const inactivityAfter = await tabB.evaluate(() => ({
    sessionsVisible: Boolean(document.querySelector('[data-testid="p867-sessions"]')),
    bodyText: document.body.innerText,
    confirmedAuth: window.p867.getManagedHostConfirmedAuthState(),
    tokenState: window.p867.getManagedHostAuthTokenState(),
    activePathKind: window.__conn.status().active_path_kind,
    hasActivePeer: Boolean(window.__conn.activeConnection || window.__conn.peer),
    connClosed: Boolean(window.__conn.closed),
    capturedPeerStateAfter: window.__capturedPeerBeforeInactivity?.connectionState || null,
    expiredEvents: window.__p867ExpiredEventCount,
  }));
  assert.equal(inactivityAfter.sessionsVisible, false, "Sessions UI must exit to Login on inactivity_expired");
  assert.match(inactivityAfter.bodyText, /30 days of inactivity/i, "Login must display inactivity notice");
  assert.equal(inactivityAfter.confirmedAuth.authenticated, false);
  assert.ok(inactivityAfter.confirmedAuth.auth_epoch > inactivityBefore.epoch, "Auth epoch must increment");
  assert.equal(inactivityAfter.tokenState, "absent");
  assert.equal(inactivityAfter.activePathKind, "bootstrap", "WebRTC peer must tear down automatically");
  assert.equal(inactivityAfter.hasActivePeer, false, "Browser active WebRTC peer must be null");
  assert.equal(inactivityAfter.connClosed, true, "ManagedHostBrowserConnection must close automatically");
  assert.equal(inactivityAfter.capturedPeerStateAfter, "closed", "Real Chromium RTCPeerConnection must be closed");
  assert.equal(inactivityAfter.expiredEvents, inactivityBefore.expiredEvents + 1);
  assert.equal(service.status().active_peer_count, 0, "Host active_peer_count must remain 0 after 5.2s window");
  assert.equal(service.status(hashB).peers.length, 0, "Host peer list for Tab B must remain empty after 5.2s window");
  assert.equal(getNodeWebRtcRuntimeStatus().active_peer_count, 0, "Runtime active_peer_count must remain 0 after 5.2s window");
  assert.equal(
    signalingLogs.filter((l) => l.path === "/connectivity/webrtc/configuration").length,
    configCallsBeforeInactivity,
    "Zero new WebRTC configuration attempts after inactivity_expired"
  );
  assert.equal(
    signalingLogs.filter((l) => l.path === "/connectivity/webrtc/browser-ticket").length,
    ticketCallsBeforeInactivity,
    "Zero new WebRTC ticket attempts after inactivity_expired"
  );
  // Already on Login: repeated direct rejection helper call is a no-op (returns false, no duplicate expiry event)
  const repeatedWhileLoggedOut = await tabB.evaluate(() => window.p867.expireOysterunHostSessionIfRejected());
  assert.equal(repeatedWhileLoggedOut, false);
  assert.equal(
    await tabB.evaluate(() => window.__p867ExpiredEventCount),
    inactivityAfter.expiredEvents
  );

  // VC-3 Direct Rejection Regression 2: Cookie-only generic 401 expiry via expireOysterunHostSessionIfRejected()
  // WITHOUT any accompanying rejection event -> transitions to Login, bumps epoch, tears down browser & Host peer, 0 new attempts!
  authStatusMode = "normal";
  await tabB.goto(`${hostOrigin}/p867-set-cookie`, { waitUntil: "domcontentloaded" });
  await tabB.goto(`${hostOrigin}/app/sessions`, { waitUntil: "domcontentloaded" });
  await tabB.waitForSelector('[data-testid="p867-sessions"]', { timeout: 10_000 });
  await tabB.waitForFunction(
    () => window.__conn && window.__conn.status().active_path_kind === "webrtc",
    null,
    { timeout: 15_000 }
  );
  const genericBefore = await tabB.evaluate(() => {
    window.__capturedPeerBeforeGeneric = window.__conn.peer;
    return {
      epoch: window.p867.getManagedHostConfirmedAuthState().auth_epoch,
      clientInstanceId: window.__conn.clientInstanceId,
      localStorageToken: window.localStorage.getItem("oysterun_token"),
      peerStateBefore: window.__conn.peer?.connectionState || null,
    };
  });
  assert.equal(genericBefore.localStorageToken, null);
  assert.equal(genericBefore.peerStateBefore, "connected");
  const hashB2 = hashBrowserClientReference(cookieToken, genericBefore.clientInstanceId);
  assert.equal(service.status(hashB2).peers.length, 1);

  authStatusMode = "generic_expired";
  const configCallsBeforeGeneric = signalingLogs.filter(
    (l) => l.path === "/connectivity/webrtc/configuration"
  ).length;
  const ticketCallsBeforeGeneric = signalingLogs.filter(
    (l) => l.path === "/connectivity/webrtc/browser-ticket"
  ).length;
  const genericHandled = await tabB.evaluate(() => window.p867.expireOysterunHostSessionIfRejected());
  assert.equal(genericHandled, true);
  await tabB.waitForSelector('input[type="password"]', { timeout: 10_000 });

  const genericHostDeadline = Date.now() + 5_000;
  while (
    Date.now() < genericHostDeadline &&
    (service.status().active_peer_count > 0 ||
      service.status(hashB2).peers.length > 0 ||
      getNodeWebRtcRuntimeStatus().active_peer_count > 0)
  ) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(
    service.status().active_peer_count,
    0,
    "Host active_peer_count must drop to 0 automatically after generic 401 expiry (before any manual closeAllClients)"
  );
  assert.equal(
    service.status(hashB2).peers.length,
    0,
    "Host must retain 0 peer records for expired Tab B after generic 401 expiry"
  );
  assert.equal(
    getNodeWebRtcRuntimeStatus().active_peer_count,
    0,
    "Node WebRTC runtime activePeers must drop to 0 after generic 401 expiry"
  );
  // Hold >5s observation window to prove zero leaked peers and zero reconnection retries.
  await new Promise((r) => setTimeout(r, 5_200));

  const genericAfter = await tabB.evaluate(() => ({
    sessionsVisible: Boolean(document.querySelector('[data-testid="p867-sessions"]')),
    bodyText: document.body.innerText,
    confirmedAuth: window.p867.getManagedHostConfirmedAuthState(),
    activePathKind: window.__conn.status().active_path_kind,
    hasActivePeer: Boolean(window.__conn.activeConnection || window.__conn.peer),
    connClosed: Boolean(window.__conn.closed),
    capturedPeerStateAfter: window.__capturedPeerBeforeGeneric?.connectionState || null,
  }));
  assert.equal(genericAfter.sessionsVisible, false, "Sessions UI must exit to Login on generic 401 expiry");
  assert.match(genericAfter.bodyText, /Your dashboard session expired\. Please log in again\./);
  assert.equal(genericAfter.confirmedAuth.authenticated, false);
  assert.ok(genericAfter.confirmedAuth.auth_epoch > genericBefore.epoch);
  assert.equal(genericAfter.activePathKind, "bootstrap");
  assert.equal(genericAfter.hasActivePeer, false);
  assert.equal(genericAfter.connClosed, true);
  assert.equal(genericAfter.capturedPeerStateAfter, "closed", "Real Chromium RTCPeerConnection must be closed");
  assert.equal(service.status().active_peer_count, 0, "Host active_peer_count must remain 0 after 5.2s window");
  assert.equal(service.status(hashB2).peers.length, 0, "Host peer list for Tab B must remain empty after 5.2s window");
  assert.equal(getNodeWebRtcRuntimeStatus().active_peer_count, 0, "Runtime active_peer_count must remain 0 after 5.2s window");
  assert.equal(
    signalingLogs.filter((l) => l.path === "/connectivity/webrtc/configuration").length,
    configCallsBeforeGeneric,
    "Zero new WebRTC configuration attempts after generic 401 expiry"
  );
  assert.equal(
    signalingLogs.filter((l) => l.path === "/connectivity/webrtc/browser-ticket").length,
    ticketCallsBeforeGeneric,
    "Zero new WebRTC ticket attempts after generic 401 expiry"
  );

  // VC-3 Direct Rejection Regression 3: Deferred stale 401 response arriving AFTER Cookie-only relogin
  // + unknown/503 preservation!
  authStatusMode = "normal";
  await tabB.goto(`${hostOrigin}/p867-set-cookie`, { waitUntil: "domcontentloaded" });
  await tabB.goto(`${hostOrigin}/app/sessions`, { waitUntil: "domcontentloaded" });
  await tabB.waitForSelector('[data-testid="p867-sessions"]', { timeout: 10_000 });
  await tabB.waitForFunction(
    () => window.__conn && window.__conn.status().active_path_kind === "webrtc",
    null,
    { timeout: 15_000 }
  );

  // Unknown 503 response preserves Cookie-only session & WebRTC peer
  authStatusMode = "server_error";
  const serverErrBefore = await tabB.evaluate(() => window.p867.getManagedHostConfirmedAuthState().auth_epoch);
  const serverErrHandled = await tabB.evaluate(() => window.p867.expireOysterunHostSessionIfRejected());
  assert.equal(serverErrHandled, false);
  const serverErrAfter = await tabB.evaluate(() => ({
    sessionsVisible: Boolean(document.querySelector('[data-testid="p867-sessions"]')),
    epoch: window.p867.getManagedHostConfirmedAuthState().auth_epoch,
    activePathKind: window.__conn.status().active_path_kind,
  }));
  assert.equal(serverErrAfter.sessionsVisible, true);
  assert.equal(serverErrAfter.epoch, serverErrBefore);
  assert.equal(serverErrAfter.activePathKind, "webrtc");

  // Deferred 401 from epoch N arrives AFTER Cookie-only relogin bumps epoch to N+1 -> MUST be discarded!
  authStatusMode = "normal";
  let arrivedResolve;
  let releaseResolve;
  deferredAuthStatus = {
    captured: false,
    arrivedPromise: new Promise((r) => {
      arrivedResolve = r;
    }),
    arrivedResolve: null,
    releasePromise: new Promise((r) => {
      releaseResolve = r;
    }),
    status: 401,
    body: { error: "Authentication required" },
  };
  deferredAuthStatus.arrivedResolve = arrivedResolve;

  await tabB.evaluate(() => {
    window.__oldProbeGuard = window.__conn.captureProbeGuard();
    window.__staleExpirePromise = window.p867.expireOysterunHostSessionIfRejected();
  });
  await deferredAuthStatus.arrivedPromise;

  // Simulate same-origin Cookie-only relogin while the old 401 check is still in flight
  await tabB.evaluate(() => {
    window.dispatchEvent(new CustomEvent(window.p867.OYSTERUN_HOST_AUTH_CHANGED_EVENT));
  });
  await tabB.waitForSelector('[data-testid="p867-sessions"]', { timeout: 10_000 });
  await tabB.waitForFunction(
    () => window.__conn && window.__conn.status().active_path_kind === "webrtc",
    null,
    { timeout: 15_000 }
  );
  const epochAfterRelogin = await tabB.evaluate(
    () => window.p867.getManagedHostConfirmedAuthState().auth_epoch
  );

  // Release the deferred stale 401 response from the earlier epoch
  releaseResolve();
  const staleResult = await tabB.evaluate(async () => {
    const handled = await window.__staleExpirePromise;
    const ping = await window.__conn.fetch("/api/ping", { method: "GET" });
    return {
      handled,
      oldProbeStillValid: window.__oldProbeGuard(),
      sessionsVisible: Boolean(document.querySelector('[data-testid="p867-sessions"]')),
      confirmedAuth: window.p867.getManagedHostConfirmedAuthState(),
      activePathKind: window.__conn.status().active_path_kind,
      pingStatus: ping.status,
    };
  });
  assert.equal(staleResult.handled, false, "Stale 401 response after relogin must return false");
  assert.equal(staleResult.oldProbeStillValid, false, "Old epoch probe guard must remain invalidated after relogin");
  assert.equal(staleResult.sessionsVisible, true, "Stale 401 after relogin must NOT kick user out of Sessions");
  assert.equal(staleResult.confirmedAuth.authenticated, true);
  assert.equal(staleResult.confirmedAuth.auth_epoch, epochAfterRelogin);
  assert.equal(staleResult.activePathKind, "webrtc");
  assert.equal(staleResult.pingStatus, 200);

  // P867 fix-r3 Negative Control 1 (Sibling Tab Preservation):
  // Open Tab A alongside Tab B (2 live peers), close Tab A with notifyHost=false (no server
  // /disconnect request), and prove Tab A retires automatically on Host while Tab B stays connected!
  const tabBClientIdForSibling = await tabB.evaluate(() => window.__conn.clientInstanceId);
  const hashB3 = hashBrowserClientReference(cookieToken, tabBClientIdForSibling);
  assert.equal(service.status(hashB3).peers.length, 1);

  await tabA.goto(`${hostOrigin}/app/sessions`, { waitUntil: "domcontentloaded" });
  await tabA.waitForSelector('[data-testid="p867-sessions"]', { timeout: 10_000 });
  await tabA.waitForFunction(
    () => window.__conn && window.__conn.status().active_path_kind === "webrtc",
    null,
    { timeout: 15_000 }
  );
  const tabAClientId2 = await tabA.evaluate(() => window.__conn.clientInstanceId);
  const hashA2 = hashBrowserClientReference(cookieToken, tabAClientId2);
  assert.notEqual(hashA2, hashB3);
  assert.equal(service.status().active_peer_count, 2, "Both Tab A and Tab B peers must be active");

  // Close Tab A's peer WITHOUT notifying Host (simulating silent browser close / auth drop)
  await tabA.evaluate(() => {
    window.__conn.close({ notifyHost: false, reason: "silent_peer_close_control" });
  });
  const siblingDeadline = Date.now() + 5_000;
  while (Date.now() < siblingDeadline && service.status(hashA2).peers.length > 0) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(service.status(hashA2).peers.length, 0, "Silently closed Tab A peer must retire automatically on Host");
  assert.equal(service.status(hashB3).peers.length, 1, "Surviving sibling Tab B peer must remain intact on Host");
  assert.equal(service.status().active_peer_count, 1, "Host active_peer_count must drop cleanly from 2 to 1");
  const tabBPingAfterSilentTabAClose = await tabB.evaluate(async () => {
    const res = await window.__conn.fetch("/api/ping", { method: "GET" });
    return { status: res.status, activePathKind: window.__conn.status().active_path_kind };
  });
  assert.equal(tabBPingAfterSilentTabAClose.status, 200);
  assert.equal(tabBPingAfterSilentTabAClose.activePathKind, "webrtc");

  // P867 fix-r3 Negative Control 2 (Replacement Peer Preservation & Transient Disconnected Control):
  // Trigger a fresh peer replacement on Tab B's same clientInstanceId via page reload / reconnect
  // and prove the older peer's close retires only itself while the replacement connection stays healthy.
  const tabBConnIdBeforeReplace = service.status(hashB3).peers[0].connection_id;
  await tabB.evaluate(() => {
    window.__oldTabBPeer = window.__conn.peer;
  });
  const tabBReplaceRecord = service.activeClients.get(hashB3);
  // Prove transient "disconnected" does NOT retire the active peer record!
  service.emitDiagnostic({
    event_type: "peer_state_changed",
    connection_id: tabBConnIdBeforeReplace,
    client_reference_hash: hashB3,
    state: "disconnected",
  });
  assert.equal(service.activeClients.get(hashB3), tabBReplaceRecord, "Transient disconnected must not retire active peer");
  assert.equal(service.status(hashB3).peers.length, 1);

  // Trigger real reconnect on the same browserReferenceHash (replacement peer)
  await tabB.evaluate(async () => {
    const conn = window.__conn;
    conn.close({ notifyHost: false, reason: "replace_before_reconnect" });
  });
  const replaceRetireDeadline = Date.now() + 5_000;
  while (Date.now() < replaceRetireDeadline && service.status(hashB3).peers.length > 0) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(service.status().active_peer_count, 0, "Silent close on Tab B must also retire automatically to 0");
  assert.equal(getNodeWebRtcRuntimeStatus().active_peer_count, 0);

  // Also test stale old-record terminal close arriving AFTER a newer replacement record is installed
  // for the exact same browserReferenceHash -> newer record stays untouched!
  const fakeHash = hashBrowserClientReference(cookieToken, "replacement-guard-control");
  let oldPeerClosed = 0;
  let newPeerClosed = 0;
  let usageQueued = 0;
  const oldRecord = {
    browserReferenceHash: fakeHash,
    clientInstanceId: "replacement-guard-control",
    clientKind: "browser",
    connectionAttemptId: "attempt-old",
    peer: {
      connectionId: "conn-old",
      state: () => "closed",
      iceState: () => "closed",
      gatheringState: () => "complete",
      selectedCandidatePair: () => null,
      stats: () => ({ bytes_sent: 100, bytes_received: 200, rtt_ms: 5 }),
      close: () => { oldPeerClosed += 1; },
    },
    logicalTransport: { close: async () => {} },
    createdAt: new Date().toISOString(),
    connectedAt: new Date().toISOString(),
    selectedPath: "stun_direct",
    state: "connected",
    transportAccounting: { requests: 0, bytes_in: 0, bytes_out: 0 },
    transportUsageReportTimer: null,
    transportUsageReportPromise: null,
    transportUsagePending: null,
    transportUsagePendingFinal: false,
    transportUsageLastAcked: null,
    transportUsageHighWater: { bytes_sent: 1024, bytes_received: 2048 },
    cleanupComplete: false,
    staleOwnershipReported: false,
  };
  const newRecord = {
    ...oldRecord,
    connectionAttemptId: "attempt-new",
    peer: {
      connectionId: "conn-new",
      state: () => "connected",
      iceState: () => "connected",
      gatheringState: () => "complete",
      selectedCandidatePair: () => null,
      stats: () => ({ bytes_sent: 10, bytes_received: 20, rtt_ms: 2 }),
      close: () => { newPeerClosed += 1; },
    },
    cleanupComplete: false,
    staleOwnershipReported: false,
  };
  const origQueueUsage = service.queueStunDirectUsageReport.bind(service);
  service.queueStunDirectUsageReport = (rec, opts) => {
    if (opts?.final) usageQueued += 1;
    return origQueueUsage(rec, opts);
  };
  service.activeClients.set(fakeHash, newRecord);
  const staleClosed = await service.closeClient(fakeHash, "peer_closed", oldRecord);
  assert.equal(staleClosed, false, "Terminal close of older peer must NOT retire newer replacement peer");
  assert.equal(oldPeerClosed, 1, "Older peer local resources must still be closed");
  assert.equal(newPeerClosed, 0, "Newer replacement peer must NOT be closed");
  assert.equal(service.activeClients.get(fakeHash), newRecord, "Newer replacement peer must stay active");
  assert.equal(service.status(fakeHash).peers[0].connection_id, "conn-new");

  // Terminal close of the active replacement peer retires it cleanly and preserves final usage accounting
  const activeClosed = await service.closeClient(fakeHash, "peer_closed", newRecord);
  assert.equal(activeClosed, true);
  assert.equal(newPeerClosed, 1);
  assert.equal(service.status(fakeHash).peers.length, 0);
  assert.equal(service.status().active_peer_count, 0);
  assert.equal(usageQueued, 1, "Final STUN usage report must be queued on terminal peer retirement");

  // Final global check: every accepted same-origin POST browser-ticket across the entire run
  // carried HttpOnly Cookie and omitted Authorization Bearer.
  const allAcceptedTickets = signalingLogs.filter(
    (l) =>
      l.path === "/connectivity/webrtc/browser-ticket" &&
      l.method === "POST" &&
      l.origin === hostOrigin &&
      l.status === 200 &&
      l.ticket_issued === true
  );
  assert.ok(allAcceptedTickets.length >= 4, `Expected >=4 accepted Cookie-only tickets, got ${allAcceptedTickets.length}`);
  for (const tLog of allAcceptedTickets) {
    assert.equal(tLog.has_cookie, true);
    assert.equal(tLog.has_auth_header, false);
  }
});

test("P867 Part B.3: buildDashboardCookie aligns HTTPS Secure attribute via X-Forwarded-Proto without breaking http://localhost", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p867-cookie-sec-"));
  const configDir = join(root, "host-config");
  const agentsDir = join(root, "agents");
  const logPath = join(root, "host.log");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(agentsDir, { recursive: true });

  const hostPort = await reservePort();
  const sitePort = await reservePort();
  const hostBaseUrl = `http://localhost:${hostPort}`;

  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      port: hostPort,
      site_port: sitePort,
      dashboard_user: "admin",
      dashboard_password_hash: hashDashboardPassword("p867-cookie-pass"),
      default_browse_path: agentsDir,
      debug_fixture_provider_enabled: true,
    })
  );

  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_"))
  );
  Object.assign(env, {
    HOME: root,
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(hostPort),
    OYSTERUN_SITE_PORT: String(sitePort),
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_REPO_ROOT: REPO_ROOT,
  });

  const logHandle = openSync(logPath, "a");
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: __dirname,
    env,
    stdio: ["ignore", logHandle, logHandle],
  });
  closeSync(logHandle);

  t.after(async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((done) => {
        const timer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {}
          done();
        }, 5000);
        child.once("exit", () => {
          clearTimeout(timer);
          done();
        });
      });
    }
    rmSync(root, { recursive: true, force: true });
  });

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${hostBaseUrl}/health`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }

  // 1. Plain http://localhost login -> NO Secure attribute (preserves local HTTP login!)
  const httpLogin = await fetch(`${hostBaseUrl}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: hostBaseUrl },
    body: JSON.stringify({ password: "p867-cookie-pass" }),
  });
  assert.equal(httpLogin.status, 200);
  const httpCookie = httpLogin.headers.get("set-cookie") || "";
  assert.match(httpCookie, /oysterun_dashboard_token=/);
  assert.match(httpCookie, /HttpOnly/);
  assert.match(httpCookie, /SameSite=Lax/);
  assert.doesNotMatch(httpCookie, /;\s*Secure\b/i, "Plain http://localhost cookie must NOT set Secure");

  // 2. HTTPS (X-Forwarded-Proto: https) login -> Secure attribute IS set!
  const httpsLogin = await fetch(`${hostBaseUrl}/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-Proto": "https",
      Origin: `https://localhost:${hostPort}`,
    },
    body: JSON.stringify({ password: "p867-cookie-pass" }),
  });
  assert.equal(httpsLogin.status, 200);
  const httpsCookie = httpsLogin.headers.get("set-cookie") || "";
  assert.match(httpsCookie, /oysterun_dashboard_token=/);
  assert.match(httpsCookie, /HttpOnly/);
  assert.match(httpsCookie, /SameSite=Lax/);
  assert.match(httpsCookie, /;\s*Secure\b/i, "HTTPS dashboard cookie MUST set Secure");
  const httpsBody = await httpsLogin.json();

  // 3. /auth/status renewal also respects X-Forwarded-Proto: https vs http
  const httpsRenew = await fetch(`${hostBaseUrl}/auth/status`, {
    method: "GET",
    headers: {
      "X-Forwarded-Proto": "https",
      Authorization: `Bearer ${httpsBody.token}`,
    },
  });
  assert.equal(httpsRenew.status, 200);
  assert.match(httpsRenew.headers.get("set-cookie") || "", /;\s*Secure\b/i);

  const httpRenew = await fetch(`${hostBaseUrl}/auth/status`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${httpsBody.token}`,
    },
  });
  assert.equal(httpRenew.status, 200);
  assert.doesNotMatch(httpRenew.headers.get("set-cookie") || "", /;\s*Secure\b/i);
});

test("P867 VC-4 & VC-5: push-pairing independence on reconnect, revocation without installation identity, and clientKind=browser diagnostic accounting", async () => {
  const tsMod = await import(join(REPO_ROOT, "dev/client/web-chat/node_modules/typescript/lib/typescript.js"));
  const ts = tsMod.default || tsMod;
  const { isManagedHostSuspendedHtmlResponse } = await import(
    "../dev/client/connectivity/managed-host-unavailable-response.mjs"
  );
  const {
    isTrustedManagedCloudApiOrigin,
    normalizeTrustedManagedCloudStage,
  } = await import("../dev/client/connectivity/managed-host-browser.mjs");

  const hostClientSrc = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"),
    "utf8"
  );
  const clientAst = ts.createSourceFile(
    "OysterunHostClient.ts",
    hostClientSrc,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const getDecl = (name) => {
    for (const stmt of clientAst.statements) {
      if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === name) {
        return stmt.getText(clientAst).replace(/^export\s+/, "");
      }
      if (ts.isVariableStatement(stmt)) {
        const match = stmt.declarationList.declarations.find(
          (d) => ts.isIdentifier(d.name) && d.name.text === name
        );
        if (match) return stmt.getText(clientAst).replace(/^export\s+/, "");
      }
    }
    throw new Error(`Missing declaration ${name}`);
  };
  globalThis.__p867Suspended = isManagedHostSuspendedHtmlResponse;
  globalThis.__p867TrustedCloud = isTrustedManagedCloudApiOrigin;
  globalThis.__p867TrustedStage = normalizeTrustedManagedCloudStage;
  const modJs = ts.transpileModule(
    `
      const isManagedHostSuspendedHtmlResponse = globalThis.__p867Suspended;
      const isTrustedManagedCloudApiOrigin = globalThis.__p867TrustedCloud;
      const normalizeTrustedManagedCloudStage = globalThis.__p867TrustedStage;
      ${getDecl("HOST_CLIENT_REVOCATION_CODES")}
      ${getDecl("extractClientRevocationCode")}
      ${getDecl("evaluateManagedFeedReconnectRevocation")}
      export { evaluateManagedFeedReconnectRevocation };
    `,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }
  ).outputText;
  const { evaluateManagedFeedReconnectRevocation } = await import(
    `data:text/javascript;base64,${Buffer.from(modJs).toString("base64")}`
  );
  delete globalThis.__p867Suspended;
  delete globalThis.__p867TrustedCloud;
  delete globalThis.__p867TrustedStage;

  const presenceConfig = {
    host_id: "h-p867vc4host00001",
    cloud_api_url: "https://api.oysterun.com",
    cloud_api_stage: "prod",
  };

  // VC-4 (2): Phone A had prior push pairing; Phone B took over APNs push pairing (Cloud returns []);
  // Phone A temporarily loses reachability to Host (404 host-unavailable) -> MUST NOT falsely kick Phone A!
  const takeoverDecision = await evaluateManagedFeedReconnectRevocation({
    managedTransportEnabled: true,
    token: null,
    presenceConfig,
    installationIdentity: {
      installation_id: "inst-phone-a",
      installation_credential: "cred-phone-a",
    },
    hadPriorPairing: true,
    fetchImpl: async (url) => {
      if (String(url) === "/auth/status") {
        return new Response('<html><meta name="oysterun-route-state" content="host-unavailable"></html>', {
          status: 404,
          headers: { "content-type": "text/html" },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  assert.deepEqual(takeoverDecision, { action: "reconnect", pairingObserved: false });

  // VC-4 (3): Phone A has NO push permission and NO installation identity; real unbind/disable via Relay 403 HTML -> immediate revocation!
  const unbindNoInstallDecision = await evaluateManagedFeedReconnectRevocation({
    managedTransportEnabled: true,
    token: null,
    presenceConfig,
    installationIdentity: null,
    hadPriorPairing: false,
    fetchImpl: async () =>
      new Response("<!doctype html><html><title>Remote access is disabled | Oysterun</title><h1>Remote access is disabled.</h1></html>", {
        status: 403,
        headers: { "content-type": "text/html" },
      }),
  });
  assert.deepEqual(unbindNoInstallDecision, {
    action: "revoked",
    code: "connectivity_credential_revoked",
    source: "feed_reconnect_probe",
  });

  // VC-4 (3b): Explicit Host 403 account_suspended without installation identity -> immediate authoritative revocation!
  const suspendedNoInstallDecision = await evaluateManagedFeedReconnectRevocation({
    managedTransportEnabled: true,
    token: null,
    presenceConfig,
    installationIdentity: null,
    hadPriorPairing: false,
    fetchImpl: async () =>
      new Response(JSON.stringify({ code: "account_suspended" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
  });
  assert.deepEqual(suspendedNoInstallDecision, {
    action: "revoked",
    code: "account_suspended",
    source: "feed_reconnect_probe",
  });

  // VC-5: signaling service still supports both app_installation (legacy old iOS App) and host_owner_browser (unified iOS/Android/Web)
  const signalingSrc = readFileSync(
    join(REPO_ROOT, "host-service/connectivity/webrtc-signaling-service.mjs"),
    "utf8"
  );
  assert.match(signalingSrc, /\["app_installation", "host_owner_browser"\]/);
  assert.match(signalingSrc, /clientKind:\s*clientAuthorityKind === "app_installation" \? "app" : "browser"/);
});

