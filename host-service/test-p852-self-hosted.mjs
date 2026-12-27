#!/usr/bin/env node
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const requireHost = createRequire(import.meta.url);
const { chromium } = requireHost("playwright-core");

import {
  createSelfHostedProbeStore,
  isBlockedSsrfIp,
  isNonLoopbackHttpUrl,
  normalizeSelfHostedUrl,
  readSelfHostedConfig,
  resolveAgentDashboardOrigin,
  resolveAgentWebsitesOrigin,
  resolveDirectPairingQrTarget,
  testSelfHostedConnectivity,
  validateSelfHostedConfig,
} from "./self-hosted.mjs";
import { buildHostAddresses } from "./host-addresses.mjs";
import { dashboardOriginForSiteRequest, siteOriginForDashboardRequest } from "./site-origin.mjs";
import { buildWebsiteCanonicalUrlPayload } from "./website-canonical-url.mjs";
import { assertAccountBoundForWebsiteAccess } from "./host-account-binding.mjs";
import { parseSetupArgs } from "./setup-cli-args.mjs";
import { applySetupInput, readSetupInputFile } from "./setup-input-file.mjs";
import { hashDashboardPassword } from "./dashboard-password.mjs";
import { runCliSelfHosted, runCliShowQr } from "./cli-self-hosted.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");

async function findFreePort() {
  return await new Promise((resolvePort, rejectPort) => {
    const srv = net.createServer();
    srv.once("error", rejectPort);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolvePort(addr.port));
    });
  });
}

async function waitForHealth(port, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return await res.json();
    } catch {
      // Wait for boot.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Host on port ${port} did not become healthy within ${timeoutMs}ms`);
}

function readServiceControlToken(configDir) {
  const candidates = [
    join(configDir, "state", "service-control-token.json"),
    join(configDir, "service-control-token.json"),
  ];
  for (const p of candidates) {
    try {
      const parsed = JSON.parse(readFileSync(p, "utf8"));
      if (parsed?.token) return parsed.token;
    } catch {
      // Try next.
    }
  }
  return null;
}

// ── T1: URL normalization & strict origin separation ────────────────────────
{
  const dash = normalizeSelfHostedUrl("https://Oysterun.Example.COM:443/");
  assert.equal(dash, "https://oysterun.example.com");

  const fixedIp = normalizeSelfHostedUrl("http://203.0.113.10:8802/");
  assert.equal(fixedIp, "http://203.0.113.10:8802");
  assert.equal(isNonLoopbackHttpUrl(fixedIp), true);
  assert.equal(isNonLoopbackHttpUrl("https://oysterun.example.com"), false);
  assert.equal(isNonLoopbackHttpUrl("http://127.0.0.1:8802"), false);

  // Strict origin separation: Websites URL must differ from Dashboard URL.
  assert.throws(
    () =>
      validateSelfHostedConfig({
        self_hosted_enabled: true,
        self_hosted_url: "https://oysterun.example.com",
        self_hosted_sites_url: "https://oysterun.example.com/",
      }),
    (err) => err?.code === "self_hosted_same_origin"
  );

  // Reject path, query, userinfo, loopback, non-http schemes, and Sites without Dashboard.
  for (const bad of [
    "https://oysterun.example.com/app",
    "https://oysterun.example.com/?x=1",
    "https://user:pass@oysterun.example.com",
    "ftp://oysterun.example.com",
    "http://localhost:8802",
    "http://127.0.0.1:8802",
    "http://[::1]:8802",
    "http://0.0.0.0:8802",
  ]) {
    assert.throws(() => normalizeSelfHostedUrl(bad), `expected rejection for ${bad}`);
  }
  assert.throws(() =>
    validateSelfHostedConfig({
      self_hosted_enabled: true,
      self_hosted_url: null,
      self_hosted_sites_url: "https://sites.example.com",
    })
  );

  const valid = validateSelfHostedConfig({
    self_hosted_enabled: true,
    self_hosted_url: "https://dash.example.com/",
    self_hosted_sites_url: "https://sites.example.com/",
    self_hosted_agent_url_preference: "managed_tunnel",
    self_hosted_qr_target_preference: "self_hosted",
  });
  assert.equal(valid.self_hosted_url, "https://dash.example.com");
  assert.equal(valid.self_hosted_sites_url, "https://sites.example.com");
  assert.equal(valid.self_hosted_agent_url_preference, "managed_tunnel");
  assert.equal(valid.self_hosted_qr_target_preference, "self_hosted");
}

// ── T2: Anti-SSRF IP validator, single-use probe challenge & live connectivity test ──
{
  // Blocked SSRF targets (cloud metadata, link-local, multicast, unspecified, IPv4-mapped IPv6, loopback).
  for (const ip of [
    "169.254.169.254",
    "169.254.1.10",
    "0.0.0.0",
    "127.0.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fe80::1",
    "ff02::1",
    "fd00:ec2::254",
    "::ffff:169.254.169.254",
    "::ffff:0.0.0.0",
    "::ffff:127.0.0.1",
  ]) {
    assert.equal(isBlockedSsrfIp(ip), true, `expected SSRF block for ${ip}`);
  }

  // Allowed targets (public IPs, RFC1918 LAN, Tailscale CGNAT).
  for (const ip of ["203.0.113.10", "192.168.1.25", "10.0.0.5", "172.16.4.2", "100.64.0.10"]) {
    assert.equal(isBlockedSsrfIp(ip), false, `expected SSRF allow for ${ip}`);
  }

  // Single-use HMAC probe challenge proof (replay fails, wrong host/surface fails).
  const probeStore = createSelfHostedProbeStore();
  const dashChallenge = probeStore.mint({ expectedSurface: "dashboard", hostId: "host-abc" });
  const dashAnswer = probeStore.answerProbe(dashChallenge.challengeId, {
    actualSurface: "dashboard",
    hostId: "host-abc",
  });
  assert.ok(dashAnswer?.self_hosted_probe_proof);
  assert.equal(
    probeStore.verifyAnswer({
      challengeId: dashChallenge.challengeId,
      secret: dashChallenge.secret,
      expectedSurface: "dashboard",
      hostId: "host-abc",
      payload: dashAnswer,
    }).ok,
    true
  );
  // Single-use: second answerProbe MUST return null.
  assert.equal(
    probeStore.answerProbe(dashChallenge.challengeId, { actualSurface: "dashboard", hostId: "host-abc" }),
    null
  );
  // Wrong surface MUST fail verifyAnswer.
  assert.equal(
    probeStore.verifyAnswer({
      challengeId: dashChallenge.challengeId,
      secret: dashChallenge.secret,
      expectedSurface: "websites",
      hostId: "host-abc",
      payload: dashAnswer,
    }).code,
    "wrong_surface_routing"
  );

  // Live connectivity test: genuine Dashboard + Websites probes succeed, zero credentials forwarded,
  // 30x redirect rejected, wrong surface rejected, SSRF metadata blocked before socket connect.
  const observedHeaders = [];
  const dashSrv = http.createServer((req, res) => {
    observedHeaders.push(req.headers);
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/health") {
      const pid = u.searchParams.get("self_hosted_probe");
      const ans = pid ? probeStore.answerProbe(pid, { actualSurface: "dashboard", hostId: "host-abc" }) : null;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", surface: "dashboard", ...(ans || {}) }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const sitesSrv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/health") {
      const pid = u.searchParams.get("self_hosted_probe");
      const ans = pid ? probeStore.answerProbe(pid, { actualSurface: "websites", hostId: "host-abc" }) : null;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", surface: "websites", ...(ans || {}) }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const redirectSrv = http.createServer((_req, res) => {
    res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
    res.end();
  });
  await new Promise((r) => dashSrv.listen(0, "127.0.0.1", r));
  await new Promise((r) => sitesSrv.listen(0, "127.0.0.1", r));
  await new Promise((r) => redirectSrv.listen(0, "127.0.0.1", r));
  try {
    const dashPort = dashSrv.address().port;
    const sitesPort = sitesSrv.address().port;
    const redirectPort = redirectSrv.address().port;
    const fakeLookup = async () => [{ address: "127.0.0.1", family: 4 }];

    const okRes = await testSelfHostedConnectivity({
      dashboardUrl: `http://dash.p852.test:${dashPort}`,
      websitesUrl: `http://sites.p852.test:${sitesPort}`,
      hostId: "host-abc",
      probeStore,
      resolveDns: fakeLookup,
      allowLoopback: true,
    });
    assert.equal(okRes.ok, true, `expected connectivity test pass, got ${JSON.stringify(okRes)}`);
    assert.equal(okRes.dashboard.ok, true);
    assert.equal(okRes.websites.ok, true);
    assert.equal(observedHeaders[0].cookie, undefined, "probe MUST NOT forward Cookie");
    assert.equal(observedHeaders[0].authorization, undefined, "probe MUST NOT forward Authorization");

    // Wrong surface: Dashboard URL pointing to Websites server MUST fail cleanly.
    const wrongSurface = await testSelfHostedConnectivity({
      dashboardUrl: `http://wrong-surface.p852.test:${sitesPort}`,
      websitesUrl: null,
      hostId: "host-abc",
      probeStore,
      resolveDns: fakeLookup,
      allowLoopback: true,
    });
    assert.equal(wrongSurface.ok, false);
    assert.match(wrongSurface.dashboard.code || "", /wrong_surface|wrong_host|probe/i);

    // 30x Redirect MUST be refused (no redirect following).
    const redirectRes = await testSelfHostedConnectivity({
      dashboardUrl: `http://redir.p852.test:${redirectPort}`,
      websitesUrl: null,
      hostId: "host-abc",
      probeStore,
      resolveDns: fakeLookup,
      allowLoopback: true,
    });
    assert.equal(redirectRes.ok, false);
    assert.match(redirectRes.dashboard.code || "", /redirect/i);

    // SSRF metadata IP returned by DNS MUST fail closed before connecting.
    const ssrfRes = await testSelfHostedConnectivity({
      dashboardUrl: `http://evil.p852.test:${dashPort}`,
      websitesUrl: null,
      hostId: "host-abc",
      probeStore,
      resolveDns: async () => [{ address: "169.254.169.254", family: 4 }],
    });
    assert.equal(ssrfRes.ok, false);
    assert.equal(ssrfRes.dashboard.code, "ssrf_blocked");
  } finally {
    dashSrv.close();
    sitesSrv.close();
    redirectSrv.close();
  }
}

// ── T3: Host addresses, site-origin mapping, canonical URL & account-free Website sharing ──
{
  const dualAddresses = buildHostAddresses({
    port: 8802,
    configManagedEndpoint: "https://h-dual001.tunnel.oysterun.com",
    publicEndpoint: "https://myhost.oysterun.app",
    selfHostedEnabled: true,
    selfHostedUrl: "https://oysterun.example.com",
    selfHostedAgentPreference: "self_hosted",
  });
  assert.equal(dualAddresses.host_address, "https://oysterun.example.com");
  assert.ok(dualAddresses.host_origins.includes("https://oysterun.example.com"));
  assert.ok(dualAddresses.host_origins.includes("https://myhost.oysterun.app"));

  const managedPrefAddresses = buildHostAddresses({
    port: 8802,
    configManagedEndpoint: "https://h-dual001.tunnel.oysterun.com",
    publicEndpoint: "https://myhost.oysterun.app",
    selfHostedEnabled: true,
    selfHostedUrl: "https://oysterun.example.com",
    selfHostedAgentPreference: "managed_tunnel",
  });
  assert.equal(managedPrefAddresses.host_address, "https://myhost.oysterun.app");

  assert.equal(
    siteOriginForDashboardRequest({
      hostHeader: "oysterun.example.com",
      forwardedProto: "https",
      port: 8802,
      sitePort: 8803,
      selfHostedDashboardOrigin: "https://oysterun.example.com",
      selfHostedSitesOrigin: "https://sites.example.com",
    }),
    "https://sites.example.com"
  );
  // Never guess external HTTP Websites port when selfHostedSitesOrigin is omitted!
  assert.equal(
    siteOriginForDashboardRequest({
      hostHeader: "oysterun.example.com",
      forwardedProto: "https",
      port: 8802,
      sitePort: 8803,
      selfHostedDashboardOrigin: "https://oysterun.example.com",
      selfHostedSitesOrigin: null,
    }),
    null
  );
  assert.equal(
    dashboardOriginForSiteRequest({
      hostHeader: "sites.example.com",
      forwardedProto: "https",
      port: 8802,
      sitePort: 8803,
      selfHostedDashboardOrigin: "https://oysterun.example.com",
      selfHostedSitesOrigin: "https://sites.example.com",
    }),
    "https://oysterun.example.com"
  );

  const tmpSiteRoot = mkdtempSync(join(tmpdir(), "oysterun-p852-site-"));
  writeFileSync(join(tmpSiteRoot, "index.html"), "<h1>Demo</h1>");
  try {
    const canonical = buildWebsiteCanonicalUrlPayload({
      projectId: "demo",
      siteRoot: tmpSiteRoot,
      selfHostedSitesOrigin: "https://sites.example.com",
      agentUrlPreference: "self_hosted",
    });
    assert.equal(canonical.origin_kind, "self_hosted");
    assert.equal(canonical.canonical_url, "https://sites.example.com/sites/demo/");
  } finally {
    rmSync(tmpSiteRoot, { recursive: true, force: true });
  }

  // Account-free Website sharing unlocks password/public iff self-hosted Websites URL is active.
  assert.doesNotThrow(() =>
    assertAccountBoundForWebsiteAccess(
      "public",
      { bound: false },
      {
        self_hosted_enabled: true,
        self_hosted_url: "https://oysterun.example.com",
        self_hosted_sites_url: "https://sites.example.com",
      }
    )
  );
  assert.throws(
    () =>
      assertAccountBoundForWebsiteAccess(
        "public",
        { bound: false },
        {
          self_hosted_enabled: true,
          self_hosted_url: "https://oysterun.example.com",
          self_hosted_sites_url: null,
        }
      ),
    (err) => err?.code === "account_required_for_website_sharing"
  );

  // Dual-mode QR & Agent resolvers.
  const qrSh = resolveDirectPairingQrTarget({
    selfHosted: readSelfHostedConfig({
      self_hosted_enabled: true,
      self_hosted_url: "https://oysterun.example.com",
      self_hosted_qr_target_preference: "self_hosted",
    }),
    managedEnabled: true,
    managedReady: true,
    managedDashboardUrl: "https://h-1.tunnel.oysterun.com",
  });
  assert.equal(qrSh.url, "https://oysterun.example.com");
  assert.equal(qrSh.target_kind, "self_hosted");

  const qrManaged = resolveDirectPairingQrTarget({
    selfHosted: readSelfHostedConfig({
      self_hosted_enabled: true,
      self_hosted_url: "https://oysterun.example.com",
      self_hosted_qr_target_preference: "managed_tunnel",
    }),
    managedEnabled: true,
    managedReady: true,
    managedDashboardUrl: "https://h-1.tunnel.oysterun.com",
  });
  assert.equal(qrManaged.url, "https://h-1.tunnel.oysterun.com");
  assert.equal(qrManaged.target_kind, "managed_tunnel");

  assert.equal(
    resolveAgentDashboardOrigin({
      selfHosted: readSelfHostedConfig({
        self_hosted_enabled: true,
        self_hosted_url: "https://oysterun.example.com",
        self_hosted_agent_url_preference: "self_hosted",
      }),
      managedEnabled: true,
      managedReady: true,
      managedDashboardUrl: "https://h-1.tunnel.oysterun.com",
    }).url,
    "https://oysterun.example.com"
  );
  assert.equal(
    resolveAgentWebsitesOrigin({
      selfHosted: readSelfHostedConfig({
        self_hosted_enabled: true,
        self_hosted_url: "https://oysterun.example.com",
        self_hosted_sites_url: "https://sites.example.com",
      }),
      managedEnabled: true,
      managedSitesReady: true,
      managedSitesOrigin: "https://h-1--sites.tunnel.oysterun.com",
    }).url,
    "https://sites.example.com"
  );
}

// ── T4 & T5: Live isolated server.mjs + CORS + 6 WebSockets + live Disable/Clear + CLI self-hosted & show-qr ──
{
  const tmpRoot = mkdtempSync(join(tmpdir(), "oysterun-p852-host-"));
  const configDir = join(tmpRoot, "config");
  const browseRoot = join(tmpRoot, "projects");
  const port = await findFreePort();
  const sitePort = await findFreePort();
  const passwordHash = hashDashboardPassword("p852-test-pass-123");

  // Seed minimal Local-only unbound Host config.
  const cfgPath = join(configDir, "config.json");
  spawnSync("mkdir", ["-p", configDir, browseRoot, join(configDir, "matrix", "media")]);
  writeFileSync(
    cfgPath,
    JSON.stringify(
      {
        port,
        site_port: sitePort,
        display_name: "P852 Test Host",
        local_host_id: "lh-p852-test-001",
        dashboard_user: "admin",
        dashboard_password_hash: passwordHash,
        default_browse_path: browseRoot,
        tunnel_provider: "none",
        managed_tunnel_enabled: false,
        managed_tunnel_status: "disabled",
        managed_endpoint: null,
      },
      null,
      2
    ),
    { mode: 0o600 }
  );

  const serverProc = spawn(process.execPath, [join(__dirname, "server.mjs")], {
    cwd: __dirname,
    env: {
      ...process.env,
      OYSTERUN_CONFIG_DIR: configDir,
      OYSTERUN_PORT: String(port),
      OYSTERUN_SITE_PORT: String(sitePort),
      OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
      OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
      OYSTERUN_BOUNDARY_TEST: "1",
      OYSTERUN_REPO_ROOT: repoRoot,
      OYSTERUN_DISABLE_AUTO_UPDATE_CHECK: "1",
      OYSTERUN_DISABLE_MANAGED_TUNNEL_CONNECTOR: "1",
      OYSTERUN_DISABLE_CLOUD_HEARTBEAT: "1",
      NODE_ENV: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let serverLogs = "";
  serverProc.stdout.on("data", (d) => { serverLogs += d.toString(); });
  serverProc.stderr.on("data", (d) => { serverLogs += d.toString(); });

  const prevConfigDirEnv = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  try {
    const initialHealth = await waitForHealth(port).catch((err) => {
      throw new Error(`${err.message}\nserverLogs:\n${serverLogs}`);
    });
    assert.equal(initialHealth.self_hosted_enabled, false);
    assert.equal(initialHealth.any_remote_ready, false);

    const controlToken = readServiceControlToken(configDir);
    assert.ok(controlToken, "expected service-control-token.json to be created by Host");

    // 4a. Configure self-hosted Dashboard + Websites URLs via CLI runCliSelfHosted (no restart!).
    let cliOut = "";
    let cliErr = "";
    const setCode = await runCliSelfHosted(
      ["set", "--url", "https://dash.p852.invalid", "--sites-url", "https://sites.p852.invalid", "--json"],
      {
        port,
        configDir,
        stdout: { write: (s) => { cliOut += s; } },
        stderr: { write: (s) => { cliErr += s; } },
      }
    );
    assert.equal(setCode, 0, `runCliSelfHosted set failed (${setCode}): out=${cliOut} err=${cliErr}`);
    const setJson = JSON.parse(cliOut);
    assert.equal(setJson.self_hosted_enabled, true);
    assert.equal(setJson.self_hosted_url, "https://dash.p852.invalid");
    assert.equal(setJson.self_hosted_sites_url, "https://sites.p852.invalid");

    // 4b. /health immediately advertises self_hosted_active, any_remote_ready, pairing_qr_available & origins.
    const healthAfter = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.equal(healthAfter.self_hosted_active, true);
    assert.equal(healthAfter.any_remote_ready, true);
    assert.equal(healthAfter.pairing_qr_available, true);
    assert.equal(healthAfter.remote_url, "https://dash.p852.invalid");
    assert.ok(healthAfter.host_origins.includes("https://dash.p852.invalid"));
    assert.ok(healthAfter.site_origins.includes("https://sites.p852.invalid"));

    // 4c. Exact Dashboard CORS (no wildcard *, no Websites origin CORS).
    const corsAllowed = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Origin: "https://dash.p852.invalid" },
    });
    assert.equal(corsAllowed.headers.get("access-control-allow-origin"), "https://dash.p852.invalid");
    const corsSite = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Origin: "https://sites.p852.invalid" },
    });
    assert.equal(corsSite.headers.get("access-control-allow-origin"), null);
    const corsEvil = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(corsEvil.headers.get("access-control-allow-origin"), null);

    // 4d. All 6 WebSockets reject unauthorized / Websites origins with 403!
    const wsPaths = [
      "/terminal/stream",
      "/notifications/complete-message",
      "/notifications/mail",
      "/notifications/agent",
      "/sessions/collection/stream",
      "/session/stream",
    ];
    for (const wsPath of wsPaths) {
      const status = await new Promise((resolveStatus) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`, {
          headers: { Origin: "https://sites.p852.invalid" },
        });
        ws.once("unexpected-response", (_req, res) => {
          resolveStatus(res.statusCode);
        });
        ws.once("open", () => {
          ws.close();
          resolveStatus(101);
        });
        ws.once("error", () => {});
      });
      assert.equal(status, 403, `WS ${wsPath} must reject Websites Origin with 403`);
    }

    // 4e. Offline Pairing QR works with zero Cloud account and targets https://dash.p852.invalid!
    const qrRes = await fetch(`http://127.0.0.1:${port}/auth/pairing-qr`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Oysterun-Service-Control-Token": controlToken,
      },
      body: "{}",
    });
    assert.equal(qrRes.status, 201);
    const qrBody = await qrRes.json();
    assert.equal(qrBody.host_url, "https://dash.p852.invalid");
    assert.equal(qrBody.qr_payload?.type, "oysterun_device_pair");
    assert.equal(qrBody.qr_payload?.target_kind, "self_hosted");

    // 4f. Websites port serves /health with surface: "websites".
    const siteHealth = await (await fetch(`http://127.0.0.1:${sitePort}/health`)).json();
    assert.equal(siteHealth.surface, "websites");

    // 4g. Live Disable IMMEDIATELY rejects external requests targeting disabled self-hosted origin,
    //     while local 127.0.0.1 stays 200 OK!
    const disableCode = await runCliSelfHosted(["disable", "--json"], {
      port,
      configDir,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(disableCode, 0);

    const disabledDashResp = await new Promise((resolveResp, rejectResp) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path: "/app/sessions",
          method: "GET",
          headers: {
            Host: "dash.p852.invalid",
            "X-Forwarded-Proto": "https",
          },
        },
        (res) => {
          let data = "";
          res.on("data", (c) => { data += c; });
          res.on("end", () => resolveResp({ status: res.statusCode, body: data }));
        }
      );
      req.on("error", rejectResp);
      req.end();
    });
    assert.equal(disabledDashResp.status, 403);
    assert.match(disabledDashResp.body, /self_hosted_access_disabled/);

    const disabledSiteResp = await new Promise((resolveResp, rejectResp) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: sitePort,
          path: "/sites/demo/",
          method: "GET",
          headers: {
            Host: "sites.p852.invalid",
            "X-Forwarded-Proto": "https",
          },
        },
        (res) => {
          let data = "";
          res.on("data", (c) => { data += c; });
          res.on("end", () => resolveResp({ status: res.statusCode, body: data }));
        }
      );
      req.on("error", rejectResp);
      req.end();
    });
    assert.equal(disabledSiteResp.status, 403);

    // Localhost remains completely unaffected!
    const localStillOk = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(localStillOk.status, 200);

    // 5a. CLI show-qr (D2-B) HTTP confirmation: switch to fixed-IP http://203.0.113.10:8802
    const setHttpCode = await runCliSelfHosted(
      ["set", "--url", "http://203.0.113.10:8802", "--json"],
      { port, configDir, stdout: { write: () => {} }, stderr: { write: () => {} } }
    );
    assert.equal(setHttpCode, 0);

    // Non-TTY HTTP MUST refuse cleanly without printing QR.
    let errNonTty = "";
    const nonTtyCode = await runCliShowQr([], {
      port,
      configDir,
      isInteractive: false,
      stdout: { write: () => {} },
      stderr: { write: (s) => { errNonTty += s; } },
    });
    assert.notEqual(nonTtyCode, 0);
    assert.match(errNonTty, /unencrypted HTTP|interactive terminal/i);

    // Interactive TTY answering false cancels cleanly.
    let outDeclined = "";
    let errDeclined = "";
    const declinedCode = await runCliShowQr([], {
      port,
      configDir,
      isInteractive: true,
      confirmHttp: async () => false,
      stdout: { write: (s) => { outDeclined += s; } },
      stderr: { write: (s) => { errDeclined += s; } },
    });
    assert.notEqual(declinedCode, 0);
    assert.match(`${outDeclined}${errDeclined}`, /Cancel/i);

    // Interactive TTY answering true issues live QR targeting http://203.0.113.10:8802.
    let outAccepted = "";
    const acceptedCode = await runCliShowQr(["--json"], {
      port,
      configDir,
      isInteractive: true,
      confirmHttp: async () => true,
      stdout: { write: (s) => { outAccepted += s; } },
      stderr: { write: () => {} },
    });
    assert.equal(acceptedCode, 0);
    assert.equal(JSON.parse(outAccepted).host_url, "http://203.0.113.10:8802");

    // Clear without --confirm refuses; with --confirm removes all self-hosted URLs cleanly.
    const clearNoConfirm = await runCliSelfHosted(["clear", "--json"], {
      port,
      configDir,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(clearNoConfirm, 2);
    const clearCode = await runCliSelfHosted(["clear", "--confirm", "--json"], {
      port,
      configDir,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(clearCode, 0);
    const afterClearHealth = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.equal(afterClearHealth.self_hosted_enabled, false);
    assert.equal(afterClearHealth.self_hosted_url, null);

    // ── T7: Real Chromium E2E (desktop 1280x800 + mobile 390x844):
    //        default-collapsed disclosure -> expand account-free -> save fixed-IP HTTP + Websites ->
    //        Pair over HTTP? Portal Cancel default focus + Tab/Shift+Tab focus trap -> QR issued -> mobile 0 overflow ──
    const archiveUiDir = process.env.P852_ARCHIVE_UI_DIR || "";
    const shotDir = archiveUiDir || join(tmpRoot, "shots");
    mkdirSync(shotDir, { recursive: true });
    let browser;
    try {
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const pageErrors = [];
      page.on("pageerror", (e) => pageErrors.push(e.message));

      const baseUrl = `http://127.0.0.1:${port}`;
      await page.goto(`${baseUrl}/app/settings`, { waitUntil: "domcontentloaded" });
      const pwInput = page.locator('input[type="password"]').first();
      await pwInput.waitFor({ state: "visible", timeout: 15_000 });
      await pwInput.fill("p852-test-pass-123");
      await page.locator('button[type="submit"]').first().click();

      const disclosure = page.locator("#host-self-hosted-section");
      await disclosure.waitFor({ state: "visible", timeout: 15_000 });
      await disclosure.scrollIntoViewIfNeeded();
      assert.equal(await disclosure.getAttribute("data-oysterun-self-hosted-expanded"), "false");
      await page.screenshot({ path: join(shotDir, "01-collapsed-local-only.png"), fullPage: false });

      await page.locator("#host-self-hosted-disclosure-btn").click();
      await page.locator("#host-self-hosted-panel").waitFor({ state: "visible", timeout: 5_000 });
      assert.equal(await page.locator("#host-self-hosted-dual-mode-prefs").count(), 0);
      await disclosure.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(shotDir, "02-expanded-account-free.png"), fullPage: false });

      await page.locator("#host-self-hosted-url-input").fill("http://203.0.113.10:8802");
      await page.locator("#host-self-hosted-sites-url-input").fill("https://sites.p852.invalid");
      await page.locator("#host-self-hosted-save-btn").click();
      await page.locator("text=Your domains for Oysterun").waitFor({ state: "visible", timeout: 10_000 });

      await page.locator("#host-login-qr-btn").scrollIntoViewIfNeeded();
      await page.locator("#host-login-qr-btn").click();
      const overlay = page.locator('[data-testid="oysterun-http-pairing-qr-confirm-overlay"]');
      await overlay.waitFor({ state: "visible", timeout: 5_000 });
      await page.screenshot({ path: join(shotDir, "03-pair-over-http-overlay.png"), fullPage: false });

      const initialFocus = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
      assert.equal(initialFocus, "oysterun-http-pairing-qr-cancel", "Default focus must be Cancel");
      await page.keyboard.press("Tab");
      const afterTab = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
      assert.equal(afterTab, "oysterun-http-pairing-qr-continue", "Tab must move to Continue anyway");
      await page.keyboard.press("Shift+Tab");
      const afterShiftTab = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
      assert.equal(afterShiftTab, "oysterun-http-pairing-qr-cancel", "Shift+Tab must loop back to Cancel");

      await page.locator('[data-testid="oysterun-http-pairing-qr-continue"]').click();
      await page.locator("#host-login-qr-image").waitFor({ state: "visible", timeout: 10_000 });
      await page.screenshot({ path: join(shotDir, "04-pairing-qr-issued.png"), fullPage: false });

      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(250);
      await disclosure.scrollIntoViewIfNeeded();
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      assert.ok(
        overflow.scrollWidth <= overflow.innerWidth + 1,
        `Mobile 390px horizontal overflow: ${JSON.stringify(overflow)}`
      );
      await page.screenshot({ path: join(shotDir, "05-mobile-expanded.png"), fullPage: false });
      assert.equal(pageErrors.length, 0, `Unexpected browser page errors: ${JSON.stringify(pageErrors)}`);
    } finally {
      if (browser) await browser.close();
    }
  } finally {
    if (prevConfigDirEnv === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = prevConfigDirEnv;
    if (serverProc.exitCode === null && serverProc.signalCode === null) {
      serverProc.kill("SIGTERM");
      await Promise.race([
        new Promise((r) => serverProc.once("exit", r)),
        new Promise((r) => setTimeout(r, 3000)),
      ]);
      if (serverProc.exitCode === null && serverProc.signalCode === null) {
        serverProc.kill("SIGKILL");
      }
    }
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

// ── T6: Setup CLI flags, chmod 600 setup input file, install.sh & Desktop Tray D1-A ──
{
  const parsed = parseSetupArgs([
    "--self-hosted-url",
    "https://dash.example.com",
    "--self-hosted-sites-url",
    "https://sites.example.com",
    "--test-self-hosted",
  ]);
  assert.equal(parsed.selfHostedUrl, "https://dash.example.com");
  assert.equal(parsed.selfHostedSitesUrl, "https://sites.example.com");
  assert.equal(parsed.testSelfHosted, true);

  const tmpDir = mkdtempSync(join(tmpdir(), "oysterun-p852-input-"));
  try {
    const inputPath = join(tmpDir, "setup.env");
    writeFileSync(
      inputPath,
      [
        "display_name=SelfHost",
        `default_browse_root=${tmpDir}`,
        "dashboard_password=secret-password-123",
        "daily_telemetry_enabled=false",
        "self_hosted_url=https://dash.example.com",
        "self_hosted_sites_url=https://sites.example.com",
        "",
      ].join("\n"),
      { mode: 0o600 }
    );
    chmodSync(inputPath, 0o600);
    const values = readSetupInputFile({ file: inputPath, configDir: tmpDir, unattended: true });
    const opts = parseSetupArgs(["--release-setup", "--setup-input-file", inputPath]);
    applySetupInput(opts, values, {});
    assert.equal(opts.selfHostedUrl, "https://dash.example.com");
    assert.equal(opts.selfHostedSitesUrl, "https://sites.example.com");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  // Linux tray D1-A self-hosted menu state.
  const trayDump = spawnSync(
    "python3",
    [join(repoRoot, "desktop/linux/oysterun-host-tray.py"), "--dump-menu-state", "self-hosted"],
    { encoding: "utf8" }
  );
  assert.equal(trayDump.status, 0, `linux tray dump failed: ${trayDump.stderr}`);
  const trayItems = JSON.parse(trayDump.stdout);
  assert.equal(trayItems.find((i) => i.id === "status")?.title, "Running · Self-Hosted");
  assert.ok(trayItems.some((i) => i.id === "generate_qr_code" && i.enabled === true));
  assert.ok(trayItems.some((i) => i.id === "copy_remote_url" && i.enabled === true));
  assert.equal(trayItems.some((i) => i.id === "enable_remote_access"), false);

  // macOS menu bar & install.sh static contract assertions.
  const swiftSrc = readFileSync(join(repoRoot, "desktop/macos/OysterunHostApp/main.swift"), "utf8");
  assert.match(swiftSrc, /Running · Self-Hosted/);
  assert.match(swiftSrc, /intent=direct_pair/);
  assert.match(swiftSrc, /intent=managed_bind/);

  const installSrc = readFileSync(join(repoRoot, "static/site_source/downloads/install.sh"), "utf8");
  assert.match(installSrc, /--self-hosted-url/);
  assert.match(installSrc, /--self-hosted-sites-url/);
  assert.match(installSrc, /--test-self-hosted/);
}

console.log("test-p852-self-hosted: all 7 test groups passed (including real Chromium desktop+mobile E2E)");
