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
import { shutdownNodeWebRtcRuntime } from "./connectivity/node-webrtc-runtime.mjs";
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

function bundleBrowserTransport() {
  const entryPath = fileURLToPath(
    new URL("../dev/client/connectivity/managed-host-browser.mjs", import.meta.url)
  );
  return esbuild.buildSync({
    stdin: {
      contents: `
        import {
          ManagedHostBrowserConnection,
          getManagedHostAuthTokenState,
          getManagedHostConfirmedAuthState,
          setManagedHostConfirmedAuthentication,
          getManagedHostBrowserConnection,
          refreshManagedHostAuthentication,
          recordManagedHostBrowserDiagnostic,
        } from ${JSON.stringify(entryPath)};
        window.p867 = {
          ManagedHostBrowserConnection,
          getManagedHostAuthTokenState,
          getManagedHostConfirmedAuthState,
          setManagedHostConfirmedAuthentication,
          getManagedHostBrowserConnection,
          refreshManagedHostAuthentication,
          recordManagedHostBrowserDiagnostic,
        };
      `,
      resolveDir: process.cwd(),
      sourcefile: "p867-browser-entry.mjs",
    },
    bundle: true,
    format: "iife",
    write: false,
  }).outputFiles[0].text;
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

  const bundle = bundleBrowserTransport();
  let service;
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

    if (req.method === "GET" && reqUrl.pathname === "/p867-app") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html><html><head></head><body><script>${bundle}</script></body></html>`);
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/ping") {
      if (!verifiedToken) return respondJson(res, 401, { error: "Authentication required" });
      return respondJson(res, 200, { pong: true, via_token_suffix: verifiedToken.slice(-6) });
    }

    if (reqUrl.pathname.startsWith("/connectivity/webrtc/")) {
      signalingLogs.push({
        method: req.method,
        path: reqUrl.pathname,
        has_auth_header: Boolean(authHeader),
        has_cookie: Boolean(cookies.oysterun_dashboard_token),
        origin: originHeader || null,
      });
      if (!originHeader || originHeader !== expectedOrigin) {
        return respondJson(res, 403, { code: "managed_webrtc_origin_rejected" });
      }
      if (req.method !== "POST") {
        return respondJson(res, 405, { code: "managed_webrtc_method_not_allowed" });
      }
      const body = await readJson(req);
      if (reqUrl.pathname === "/connectivity/webrtc/diagnostic") {
        return respondJson(res, 202, { status: "managed_webrtc_diagnostic_recorded" });
      }
      if (!verifiedToken) {
        return respondJson(res, 401, { code: "managed_webrtc_owner_auth_required" });
      }
      const clientInstanceId = String(body.client_instance_id || "");
      const browserReferenceHash = hashBrowserClientReference(verifiedToken, clientInstanceId);
      if (reqUrl.pathname === "/connectivity/webrtc/configuration") {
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
        return respondJson(res, 201, result);
      }
      if (reqUrl.pathname === "/connectivity/webrtc/status") {
        return respondJson(res, 200, service.status(browserReferenceHash));
      }
      if (reqUrl.pathname === "/connectivity/webrtc/disconnect") {
        const result = await service.disconnectClient(browserReferenceHash, {
          connectionId: body.connection_id,
          reason: body.reason || "browser_connection_closed",
        });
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

  // VC-3 (3): Unauthenticated page opening -> token_state === "absent", 0 WebRTC attempts!
  await tabA.goto(`${hostOrigin}/p867-app`, { waitUntil: "domcontentloaded" });
  const unauthState = await tabA.evaluate(async () => {
    const conn = new window.p867.ManagedHostBrowserConnection({ origin: window.location.origin });
    window.__conn = conn;
    await conn.start();
    return {
      tokenState: window.p867.getManagedHostAuthTokenState(),
      localStorageToken: window.localStorage.getItem("oysterun_token"),
      status: conn.status(),
    };
  });
  assert.equal(unauthState.tokenState, "absent");
  assert.equal(unauthState.localStorageToken, null);
  assert.equal(unauthState.status.active_path_kind, "bootstrap");
  assert.equal(
    signalingLogs.filter((l) => l.path === "/connectivity/webrtc/configuration").length,
    0,
    "Unauthenticated page must make ZERO WebRTC signaling attempts"
  );

  // Set HttpOnly Cookie (simulating P847 single-hop 302 login; localStorage remains empty!)
  await tabA.goto(`${hostOrigin}/p867-set-cookie`, { waitUntil: "domcontentloaded" });
  await tabA.goto(`${hostOrigin}/p867-app`, { waitUntil: "domcontentloaded" });

  // VC-2: Cookie-only Direct WebRTC upgrade with localStorage.oysterun_token === null
  const tabAResult = await tabA.evaluate(async () => {
    window.localStorage.removeItem("oysterun_token");
    // Confirm token_state transitions: absent -> cookie -> bearer -> cookie
    const stateBefore = window.p867.getManagedHostAuthTokenState();
    window.p867.setManagedHostConfirmedAuthentication(true, { authEpoch: 1 });
    const stateCookie = window.p867.getManagedHostAuthTokenState();
    window.localStorage.setItem("oysterun_token", "temp-bearer-check");
    const stateBearer = window.p867.getManagedHostAuthTokenState();
    window.localStorage.removeItem("oysterun_token");
    const stateCookieAgain = window.p867.getManagedHostAuthTokenState();

    const conn = new window.p867.ManagedHostBrowserConnection({ origin: window.location.origin });
    window.__conn = conn;
    await conn.start();
    const pingRes = await conn.fetch("/api/ping", { method: "GET" });
    const pingJson = await pingRes.json();
    const status = conn.status();
    return {
      stateBefore,
      stateCookie,
      stateBearer,
      stateCookieAgain,
      localStorageToken: window.localStorage.getItem("oysterun_token"),
      pingStatus: pingRes.status,
      pingJson,
      activePathKind: status.active_path_kind,
      clientInstanceId: conn.clientInstanceId,
      connectionId: conn.activeConnection?.connectionId || null,
      datachannelRequestCount: status.transport_accounting?.datachannel_request_count || 0,
      diagnostics: (globalThis.__oysterunManagedTransportDiagnostics || []).slice(-10),
    };
  });

  assert.equal(tabAResult.stateBefore, "absent");
  assert.equal(tabAResult.stateCookie, "cookie");
  assert.equal(tabAResult.stateBearer, "bearer");
  assert.equal(tabAResult.stateCookieAgain, "cookie");
  assert.equal(tabAResult.localStorageToken, null);
  assert.equal(
    tabAResult.activePathKind,
    "webrtc",
    `Cookie-only browser must upgrade to Direct WebRTC. diagnostics=${JSON.stringify(tabAResult.diagnostics)} signalingLogs=${JSON.stringify(signalingLogs)} cloudCalls=${JSON.stringify(cloudCalls)}`
  );
  assert.equal(tabAResult.pingStatus, 200);
  assert.equal(tabAResult.pingJson.pong, true);
  assert.ok(tabAResult.datachannelRequestCount > 0, "Expected DataChannel request count > 0");
  assert.ok(tabAResult.connectionId, "Expected active WebRTC connection ID");

  // Verify signaling used Cookie-only (0 Authorization headers) and host_owner_browser ticket (0 app_installation calls!)
  const ticketLogs = signalingLogs.filter((l) => l.path === "/connectivity/webrtc/browser-ticket");
  assert.ok(ticketLogs.length >= 1);
  assert.equal(ticketLogs[0].has_auth_header, false, "Cookie-only signaling must omit Authorization header");
  assert.equal(ticketLogs[0].has_cookie, true, "Cookie-only signaling must carry HttpOnly cookie");
  assert.equal(
    cloudCalls.filter((c) => c.path.includes("client/webrtc-ticket") || c.path.includes("app-installations")).length,
    0,
    "Zero legacy iOS client/webrtc-ticket or app-installations calls allowed"
  );

  // VC-3 (1): Multi-tab isolation + pagehide keepalive disconnect on Tab A does NOT affect Tab B!
  await tabB.bringToFront();
  await tabB.goto(`${hostOrigin}/p867-app`, { waitUntil: "domcontentloaded" });
  const tabBStart = await tabB.evaluate(async () => {
    window.p867.setManagedHostConfirmedAuthentication(true, { authEpoch: 1 });
    const conn = new window.p867.ManagedHostBrowserConnection({ origin: window.location.origin });
    window.__conn = conn;
    await conn.start();
    return {
      visibilityState: document.visibilityState,
      activePathKind: conn.status().active_path_kind,
      clientInstanceId: conn.clientInstanceId,
      connectionId: conn.activeConnection?.connectionId || null,
      diagnostics: (globalThis.__oysterunManagedTransportDiagnostics || []).slice(-12),
    };
  });
  assert.equal(
    tabBStart.activePathKind,
    "webrtc",
    `Tab B must upgrade to WebRTC. tabBStart=${JSON.stringify(tabBStart)} signalingLogs=${JSON.stringify(signalingLogs.slice(-8))}`
  );
  assert.notEqual(tabBStart.clientInstanceId, tabAResult.clientInstanceId, "Tabs must have distinct client_instance_id");

  const hashA = hashBrowserClientReference(cookieToken, tabAResult.clientInstanceId);
  const hashB = hashBrowserClientReference(cookieToken, tabBStart.clientInstanceId);
  assert.notEqual(hashA, hashB);
  assert.equal(service.status().active_peer_count, 2, "Host must track 2 independent peers for 2 Cookie-only tabs");
  assert.equal(service.status(hashA).peers.length, 1);
  assert.equal(service.status(hashB).peers.length, 1);
  assert.notEqual(service.status(hashA).peers[0].selected_path, "turn_udp");
  assert.notEqual(service.status(hashA).peers[0].selected_path, "turn_tcp_tls");

  // Trigger Tab A pagehide -> keepalive disconnect closes ONLY Tab A on Host, Tab B stays alive!
  await tabA.evaluate(() => {
    window.__conn.handlePageHide();
  });
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(service.status(hashA).peers.length, 0, "Tab A pagehide must close Tab A's Host peer");
  assert.equal(service.status(hashB).peers.length, 1, "Tab B's Host peer must stay alive");
  assert.equal(service.status().active_peer_count, 1);

  const tabBPingAfterTabAClose = await tabB.evaluate(async () => {
    const res = await window.__conn.fetch("/api/ping", { method: "GET" });
    return { status: res.status, activePathKind: window.__conn.status().active_path_kind };
  });
  assert.equal(tabBPingAfterTabAClose.status, 200);
  assert.equal(tabBPingAfterTabAClose.activePathKind, "webrtc");

  // VC-3 (2): Auth-epoch transition (logout / switch account) closes old peer and discards stale probe!
  const epochResult = await tabB.evaluate(async () => {
    const conn = window.__conn;
    const oldProbeGuard = conn.captureProbeGuard();
    assertCondition(oldProbeGuard() === true, "oldProbeGuard initially current");
    // Simulate logout -> epoch 2
    window.p867.setManagedHostConfirmedAuthentication(false, { authEpoch: 2 });
    const afterLogoutGuard = oldProbeGuard();
    const afterLogoutTokenState = window.p867.getManagedHostAuthTokenState();
    // Simulate new account login -> epoch 3
    window.p867.setManagedHostConfirmedAuthentication(true, { authEpoch: 3 });
    const afterReloginOldGuard = oldProbeGuard();
    const newProbeGuard = conn.captureProbeGuard();
    const afterReloginNewGuard = newProbeGuard();
    await conn.close();
    return {
      afterLogoutGuard,
      afterLogoutTokenState,
      afterReloginOldGuard,
      afterReloginNewGuard,
    };
    function assertCondition(ok, msg) {
      if (!ok) throw new Error(msg);
    }
  });
  assert.equal(epochResult.afterLogoutGuard, false, "Old probe guard invalidated on logout");
  assert.equal(epochResult.afterLogoutTokenState, "absent");
  assert.equal(epochResult.afterReloginOldGuard, false, "Old epoch probe stays invalid even after new login");
  assert.equal(epochResult.afterReloginNewGuard, true, "New epoch probe is valid");

  await tabA.evaluate(() => window.__conn.close());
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

