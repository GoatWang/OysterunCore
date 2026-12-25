#!/usr/bin/env node
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createServer, request as httpRequest } from "node:http";
import { createServer as createNetServer } from "node:net";
import { ensureLocalHostId, resolveLocalHostIdentity } from "./config.mjs";
import { DashboardSessionStore } from "./dashboard-session-store.mjs";
import { buildHostAddresses } from "./host-addresses.mjs";
import { attachHostListenerIdentity } from "./host-listener-identity.mjs";
import {
  qualifyContinuityHost,
  qualifyContinuityTunnel,
} from "./lifecycle-continuity.mjs";
import { resolveContinuityQualificationOrigin } from "./lifecycle-continuity-runner.mjs";
import { parseSetupArgs } from "./setup-cli-args.mjs";
import {
  clearSetupInitToken,
  consumeSetupInitToken,
  issueSetupInitToken,
  verifySetupInitToken,
} from "./setup-init-token.mjs";
import { readSetupInputFile } from "./setup-input-file.mjs";
import { buildWebsiteCanonicalUrlPayload } from "./website-canonical-url.mjs";
import { selectHostRoute } from "./cli/host-route.mjs";
import { getNodeNpmRuntimeIdentityPath } from "./node-npm-runtime-identity.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");

const tmp = mkdtempSync(join(tmpdir(), "oysterun-p848-test-"));
const origConfigDir = process.env.OYSTERUN_CONFIG_DIR;

try {
  // 1. 8-point decoupling: setup-input-file treats Local-only config as ready without managed_endpoint or device_id.
  const localReadyDir = join(tmp, "local-ready-cfg");
  mkdirSync(localReadyDir, { recursive: true });
  writeFileSync(
    join(localReadyDir, "config.json"),
    JSON.stringify({
      port: 4402,
      dashboard_password_hash: "scrypt$test$hash",
      default_browse_path: "/tmp/projects",
      daily_telemetry_enabled: true,
      daily_telemetry_consent_recorded_at: "2026-12-19T00:00:00.000Z",
      managed_tunnel_enabled: false,
    }),
    "utf8"
  );
  assert.deepEqual(
    readSetupInputFile({ configDir: localReadyDir, unattended: true }),
    {},
    "setup-input-file must accept Local-only config as ready without managed_endpoint or device_id"
  );
  const incompleteDir = join(tmp, "local-incomplete-cfg");
  mkdirSync(incompleteDir, { recursive: true });
  writeFileSync(
    join(incompleteDir, "config.json"),
    JSON.stringify({
      port: 4402,
      default_browse_path: "/tmp/projects",
    }),
    "utf8"
  );
  assert.throws(
    () => readSetupInputFile({ configDir: incompleteDir, unattended: true }),
    /Missing onboarding inputs/i
  );

  // 2. Shell setup_config_ready in oysterun_setup_input.sh accepts Local-only config dir.
  execFileSync(
    "bash",
    [
      "-c",
      `source "${join(repoRoot, "tool_scripts/oysterun_setup_input.sh")}" && setup_config_ready "${localReadyDir}"`,
    ],
    { stdio: "pipe" }
  );

  // 3. setup-cli-args: local-first default, --local-only accepted, --enable-cloud explicit, --local still retired.
  const defaultArgs = parseSetupArgs([]);
  assert.equal(defaultArgs.enableCloud, false);
  const localOnlyArgs = parseSetupArgs(["--local-only"]);
  assert.equal(localOnlyArgs.enableCloud, false);
  assert.equal(localOnlyArgs.localOnly, true);
  const cloudArgs = parseSetupArgs(["--enable-cloud"]);
  assert.equal(cloudArgs.enableCloud, true);
  assert.equal(cloudArgs.explicitEnableCloud, true);
  assert.throws(() => parseSetupArgs(["--local"]), /was removed/i);

  // 4. host-addresses.mjs: Local only returns host_address: null and never leaks stale managed_endpoint.
  const localAddrs = buildHostAddresses({
    port: 4402,
    configManagedEndpoint: "https://stale.oysterun.app",
    tunnelPublicUrl: "https://stale-tunnel.oysterun.app",
    remoteEnabled: false,
  });
  assert.equal(localAddrs.host_address, null);
  assert.deepEqual(localAddrs.host_origins, ["http://localhost:4402", "http://127.0.0.1:4402"]);

  const remoteAddrs = buildHostAddresses({
    port: 4402,
    configManagedEndpoint: "https://active.oysterun.app",
    tunnelPublicUrl: null,
    remoteEnabled: true,
  });
  assert.equal(remoteAddrs.host_address, "https://active.oysterun.app");
  assert.ok(remoteAddrs.host_origins.includes("https://active.oysterun.app"));

  // 5. lifecycle-continuity.mjs: Local-only Host & Tunnel qualification (null device_id / null managed_endpoint).
  const baseHost = {
    version: "1.6.0-beta.61",
    node_version: "v22.23.3",
    runtime_identity_digest: "digest-1",
    service_definition_sha256: "def-1",
    config_dir: "/tmp/cfg",
    browser_root: "/tmp/projects",
    host_folder: "/tmp/host",
    port: 4402,
    stack: "production",
    pid: 1001,
    device_id: null,
    managed_endpoint: null,
    managed_tunnel_enabled: false,
  };
  const nextHost = { ...baseHost, pid: 1002 };
  const hostQual = qualifyContinuityHost(baseHost, nextHost, {
    version: "1.6.0-beta.61",
    runtimeIdentityDigest: "digest-1",
    definitionDigest: "def-1",
  });
  assert.equal(hostQual.passed, true);
  const tunnelQual = qualifyContinuityTunnel(
    { origin: "http://127.0.0.1:4402", device_id: null, operation_id: "op-1" },
    { origin: "http://127.0.0.1:4402", device_id: null, operation_id: "op-1", authenticated: true, http_status: 200 }
  );
  assert.equal(tunnelQual.passed, true);
  // Still fails closed if a previously registered Cloud device_id mutates to a different ID.
  assert.throws(
    () =>
      qualifyContinuityHost(
        { ...baseHost, device_id: "dev-1" },
        { ...nextHost, device_id: "dev-2" },
        { version: "1.6.0-beta.61", runtimeIdentityDigest: "digest-1", definitionDigest: "def-1" }
      ),
    /Retained Host device_id changed/i
  );
  // Loopback qualification origin in Local only without managed endpoint.
  assert.equal(
    resolveContinuityQualificationOrigin({
      loopbackOrigin: "http://127.0.0.1:4402",
      managedEndpoint: "https://stale.oysterun.app",
      managedTunnelEnabled: false,
    }),
    "http://127.0.0.1:4402"
  );

  // 6. Setup Init Token security: 0600 file, hashed-only at rest, single-use consumption & replay rejection.
  const tokenCfgDir = join(tmp, "token-host");
  const issued = issueSetupInitToken({ configDir: tokenCfgDir, now: 1_000_000 });
  assert.ok(issued.token && issued.token.length >= 32);
  assert.equal(statSync(issued.path).mode & 0o777, 0o600, "setup-init-token.json must be 0600");
  const onDisk = readFileSync(issued.path, "utf8");
  assert.equal(onDisk.includes(issued.token), false, "raw init token must never be stored on disk");
  assert.equal(verifySetupInitToken({ configDir: tokenCfgDir, token: issued.token, now: 1_005_000 }).ok, true);
  assert.equal(verifySetupInitToken({ configDir: tokenCfgDir, token: "wrong-token", now: 1_005_000 }).ok, false);
  assert.equal(
    verifySetupInitToken({ configDir: tokenCfgDir, token: issued.token, now: 1_000_000 + 35 * 60 * 1000 }).reason,
    "token_expired"
  );
  assert.equal(consumeSetupInitToken({ configDir: tokenCfgDir, token: issued.token, now: 1_005_000 }).ok, true);
  assert.equal(verifySetupInitToken({ configDir: tokenCfgDir, token: issued.token, now: 1_006_000 }).reason, "token_consumed");
  clearSetupInitToken({ configDir: tokenCfgDir });
  assert.equal(existsSync(issued.path), false, "cleared init token file must be deleted");
  assert.equal(verifySetupInitToken({ configDir: tokenCfgDir, token: issued.token, now: 1_006_000 }).ok, false);

  // 7. 30-day sliding session continuity across restarts (>10m gap!).
  const sessionCfgDir = join(tmp, "session-host");
  mkdirSync(sessionCfgDir, { recursive: true });
  let fakeNow = 1_700_000_000_000;
  const quiet = () => {};
  const store1 = new DashboardSessionStore({
    configDir: sessionCfgDir,
    now: () => fakeNow,
    log: quiet,
  });
  store1.set("p848-sliding-token", { issuedAtMs: fakeNow });
  // Simulate Host stop + restart 3 hours later (>10 minutes!).
  fakeNow += 3 * 60 * 60 * 1000;
  const store2 = new DashboardSessionStore({
    configDir: sessionCfgDir,
    now: () => fakeNow,
    log: quiet,
  });
  store2.activateRecovered({ readyAtMs: fakeNow });
  assert.ok(
    store2.get("p848-sliding-token"),
    "Dashboard session must survive Host restart >10 minutes within 30-day window"
  );
  // Simulate 15 more days of sliding usage + another restart.
  fakeNow += 15 * 24 * 60 * 60 * 1000;
  const store3 = new DashboardSessionStore({
    configDir: sessionCfgDir,
    now: () => fakeNow,
    log: quiet,
  });
  store3.activateRecovered({ readyAtMs: fakeNow });
  assert.ok(
    store3.get("p848-sliding-token"),
    "Sliding 30-day session must remain valid after 15 days + restart"
  );
  // Explicit logout revokes immediately across restarts.
  store3.delete("p848-sliding-token");
  const store4 = new DashboardSessionStore({
    configDir: sessionCfgDir,
    now: () => fakeNow + 1000,
    log: quiet,
  });
  store4.activateRecovered({ readyAtMs: fakeNow + 1000 });
  assert.equal(
    store4.get("p848-sliding-token"),
    undefined,
    "Explicit logout must revoke session immediately across restarts"
  );
  // >30 days inactivity expires cleanly.
  store4.set("p848-idle-token", { issuedAtMs: fakeNow });
  fakeNow += 31 * 24 * 60 * 60 * 1000;
  const store5 = new DashboardSessionStore({
    configDir: sessionCfgDir,
    now: () => fakeNow,
    log: quiet,
  });
  store5.activateRecovered({ readyAtMs: fakeNow });
  assert.equal(
    store5.get("p848-idle-token"),
    undefined,
    "Session idle for >30 days must expire"
  );

  // 8. Stable Local Host Identity (local_host_id) for Voice Input & local state.
  const localIdCfgDir = join(tmp, "local-id-host");
  process.env.OYSTERUN_CONFIG_DIR = localIdCfgDir;
  const generatedId = ensureLocalHostId();
  assert.match(generatedId, /^local-[0-9a-f-]{36}$/i);
  assert.equal(ensureLocalHostId(), generatedId, "local_host_id must remain stable across reloads");
  assert.equal(resolveLocalHostIdentity({ local_host_id: generatedId }), generatedId);

  // Existing Cloud-registered Host seeds local_host_id from existing Cloud host_id so Voice drafts never orphan.
  const existingCloudCfgDir = join(tmp, "existing-cloud-host");
  process.env.OYSTERUN_CONFIG_DIR = existingCloudCfgDir;
  mkdirSync(existingCloudCfgDir, { recursive: true });
  writeFileSync(join(existingCloudCfgDir, "config.json"), JSON.stringify({ port: 4402 }), "utf8");
  const cloudIdentityFile = join(existingCloudCfgDir, "cloud_identity.json");
  writeFileSync(cloudIdentityFile, JSON.stringify({ host_id: "cloud-host-abc123" }), "utf8");
  chmodSync(cloudIdentityFile, 0o600);
  assert.equal(ensureLocalHostId(), "cloud-host-abc123");

  // 9. CLI Listener Identity Continuity across Local only -> Cloud bound transition (real HTTP+TLS1.3 listener).
  const listenerCfgDir = join(tmp, "listener-host");
  mkdirSync(listenerCfgDir, { recursive: true });
  let listener;
  const realServer = createServer((req, res) => {
    if (req.url?.startsWith("/health")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", cli_listener: listener.describe() }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolveListen) => realServer.listen(0, "127.0.0.1", resolveListen));
  const realPort = realServer.address().port;
  try {
    let registeredCloud = null;
    listener = attachHostListenerIdentity(realServer, {
      root: listenerCfgDir,
      port: realPort,
      registration: () => registeredCloud,
      addresses: () => ({ host_origins: [`http://localhost:${realPort}`] }),
      fetchFn: async () => new Response(null, { status: 404 }),
    });
    const localBinding = listener.binding();
    assert.equal(localBinding.host_id, `local-${localBinding.pin}`);
    assert.equal(localBinding.local_host_id, `local-${localBinding.pin}`);
    // Now simulate first-time Cloud binding while a Session/Agent still holds local-<pin>.
    registeredCloud = {
      deviceId: "cloud-device-xyz",
      deviceToken: "token",
      backendUrl: "http://127.0.0.1:1",
      backendStage: "prod",
    };
    const boundBinding = listener.binding();
    assert.equal(boundBinding.host_id, "cloud-device-xyz");
    assert.equal(boundBinding.local_host_id, localBinding.local_host_id);
    const route = await selectHostRoute(
      {
        origin: `http://127.0.0.1:${realPort}`,
        requireLocal: true,
        profile: { host_id: localBinding.local_host_id },
        binding: boundBinding,
      },
      { restartWaitMs: 200 }
    );
    try {
      assert.equal(
        route.hostId,
        "cloud-device-xyz",
        "CLI route must survive local-<pin> -> cloud device_id transition when TLS pin matches"
      );
    } finally {
      route.close?.();
    }
    await assert.rejects(
      () =>
        selectHostRoute(
          {
            origin: `http://127.0.0.1:${realPort}`,
            requireLocal: true,
            profile: { host_id: "unrelated-other-host" },
            binding: boundBinding,
          },
          { restartWaitMs: 200 }
        ),
      /does not match/i,
      "CLI route must still fail closed on mismatched non-local host_id"
    );
  } finally {
    realServer.unref();
    realServer.close();
    realServer.closeAllConnections?.();
  }

  // 10. Local Website Preview vs Remote URL separation.
  const siteRoot = join(tmp, "site-demo");
  mkdirSync(siteRoot, { recursive: true });
  writeFileSync(join(siteRoot, "index.html"), "<h1>Hello</h1>", "utf8");

  const localSitePayload = buildWebsiteCanonicalUrlPayload({
    projectId: "demo",
    siteRoot,
    requestedPath: "",
    routeReadback: null,
    localSiteOrigin: "http://localhost:4403",
  });
  assert.equal(localSitePayload.origin_kind, "local_preview_only");
  assert.equal(localSitePayload.remote_ready, false);
  assert.equal(localSitePayload.canonical_url, null);
  assert.equal(localSitePayload.local_preview_url, "http://localhost:4403/sites/demo/");
  assert.equal(localSitePayload.open_path, "/sites/demo/");

  const remoteSitePayload = buildWebsiteCanonicalUrlPayload({
    projectId: "demo",
    siteRoot,
    requestedPath: "",
    routeReadback: {
      origin_kind: "registered_oysterun_managed_tunnel",
      canonical_origin: "https://h-pabc2345efgh5672.tunnel.oysterun.com",
      status: "healthy",
      healthy: true,
    },
    localSiteOrigin: "http://localhost:4403",
  });
  assert.equal(remoteSitePayload.origin_kind, "registered_oysterun_managed_tunnel");
  assert.equal(remoteSitePayload.remote_ready, true);
  assert.equal(
    remoteSitePayload.canonical_url,
    "https://h-pabc2345efgh5672--sites.tunnel.oysterun.com/sites/demo/"
  );
  assert.equal(remoteSitePayload.local_preview_url, "http://localhost:4403/sites/demo/");

  // 11. Override 1 Menu Bar structure (macOS Info.plist + Linux tray descriptor).
  const macPlist = readFileSync(join(repoRoot, "desktop/macos/OysterunHostApp/Info.plist"), "utf8");
  assert.match(macPlist, /<key>LSUIElement<\/key>\s*<true\/>/);
  const linuxLocalMenu = JSON.parse(
    execFileSync(
      "python3",
      [join(repoRoot, "desktop/linux/oysterun-host-tray.py"), "--dump-menu-state", "local-only"],
      { encoding: "utf8" }
    )
  );
  assert.ok(linuxLocalMenu.some((i) => i.id === "enable_remote_access" && i.title === "Enable Remote Access…"));
  assert.equal(linuxLocalMenu.some((i) => i.id === "copy_remote_url"), false, "Local only menu MUST NOT show Copy Remote URL");
  const linuxRemoteMenu = JSON.parse(
    execFileSync(
      "python3",
      [join(repoRoot, "desktop/linux/oysterun-host-tray.py"), "--dump-menu-state", "remote-ready"],
      { encoding: "utf8" }
    )
  );
  assert.ok(linuxRemoteMenu.some((i) => i.id === "generate_qr_code"));
  assert.ok(linuxRemoteMenu.some((i) => i.id === "copy_remote_url"));

  // 12. Override 2 Telemetry default ON & SSH parity in setup.mjs and install.sh.
  const setupSrc = readFileSync(join(repoRoot, "host-service/setup.mjs"), "utf8");
  assert.match(setupSrc, /ssh -L/);
  assert.match(setupSrc, /promptDailyTelemetryConsentForSetup/);
  const installSrc = readFileSync(join(repoRoot, "static/site_source/downloads/install.sh"), "utf8");
  assert.match(installSrc, /setup_config_ready/);
  assert.equal(installSrc.includes("managed_endpoint must be set"), false);

  // 13. P0-B: macOS and Linux desktop launchers default to port 8802 (never 4402) and check v2 config/host.json first.
  for (const rel of [
    "desktop/macos/OysterunHostApp/main.swift",
    "desktop/linux/oysterun-host-launcher.sh",
    "desktop/linux/oysterun-host-tray.py",
  ]) {
    const src = readFileSync(join(repoRoot, rel), "utf8");
    assert.ok(src.includes("8802"), `${rel} must default to port 8802`);
    assert.equal(src.includes("4402"), false, `${rel} must not hardcode stale port 4402`);
    const v2Idx = src.indexOf("host.json");
    const legacyIdx = src.indexOf("config.json");
    assert.ok(v2Idx !== -1 && (legacyIdx === -1 || v2Idx < legacyIdx), `${rel} must check config/host.json before config.json`);
  }

  // 13b. S0 A1 + S2 C1: macOS app bundles self-contained private runtime, crisp cutout icon,
  // custom NSPopover card, and explicit failure alert (never silent hang).
  const macMainSrc = readFileSync(join(repoRoot, "desktop/macos/OysterunHostApp/main.swift"), "utf8");
  assert.match(macMainSrc, /appendingPathComponent\("runtime"/, "main.swift must resolve bundled runtime/");
  assert.match(macMainSrc, /app\/bin\/oysterun\.mjs/, "main.swift must resolve bundled runtime/app/bin/oysterun.mjs");
  assert.match(macMainSrc, /OYSTERUN_NODE_BIN/, "main.swift must pass private OYSTERUN_NODE_BIN to spawned Host process");
  assert.match(macMainSrc, /OYSTERUN_NPM_CLI/, "main.swift must pass private OYSTERUN_NPM_CLI to spawned Host process");
  assert.match(macMainSrc, /OYSTERUN_PRIVATE_BUNDLED_RUNTIME/, "main.swift must tag private bundled runtime for Session PATH isolation");
  assert.match(macMainSrc, /finished\.terminationStatus == 75/, "main.swift must treat exit code 75 (EX_TEMPFAIL) as slow boot, not runtime unavailable");
  assert.match(macMainSrc, /Host runtime unavailable/, "main.swift must expose explicit Host runtime unavailable status");
  assert.match(macMainSrc, /reportRuntimeUnavailable/, "main.swift must surface visible NSAlert on runtime failure");
  assert.match(macMainSrc, /HostMenuPopoverViewController/, "main.swift must render custom NSPopover menu card");
  assert.match(macMainSrc, /AppearanceAwareSurfaceView/, "main.swift must use AppearanceAwareSurfaceView for dynamic Dark/Light Mode layer colors (UAT-02)");
  assert.match(macMainSrc, /override func updateLayer\(\)/, "main.swift must override updateLayer() for Dark Mode layer updates (UAT-02)");
  assert.match(macMainSrc, /override func viewDidMoveToWindow\(\)/, "main.swift must override viewDidMoveToWindow() for Dark Mode attachment sync (UAT-02)");
  assert.match(macMainSrc, /popover\.appearance = nil/, "main.swift must let NSPopover inherit system Dark/Light appearance");
  assert.match(macMainSrc, /NSPopover/, "main.swift must use NSPopover");
  assert.match(macMainSrc, /applicationShouldHandleReopen/, "main.swift must handle Spotlight/Finder reopen cleanly (UAT-02)");
  const binSrc = readFileSync(join(repoRoot, "bin/oysterun.mjs"), "utf8");
  assert.match(binSrc, /OYSTERUN_ROUTEC_STACK_NAME/, "bin/oysterun.mjs start must populate stack env for Host Preferences Restart Host (UAT-03)");
  assert.match(binSrc, /oysterun-host\.origin\.tsv/, "bin/oysterun.mjs start must write standard stack origin TSV for Host Preferences Restart Host (UAT-03)");
  assert.match(binSrc, /90_000/, "bin/oysterun.mjs start must use 90s slow-disk cold-boot health-wait timeout (UAT-03)");
  const serviceCommonSrc = readFileSync(join(repoRoot, "tool_scripts/oysterun_service_common.sh"), "utf8");
  const restartShSrc = readFileSync(join(repoRoot, "tool_scripts/restart_oysterun.sh"), "utf8");
  assert.match(serviceCommonSrc, /desktop_host_pid_from_file\(\)/, "oysterun_service_common.sh must provide desktop_host_pid_from_file fallback (UAT-03)");
  assert.match(restartShSrc, /desktop_host_pid_from_file/, "restart_oysterun.sh must fall back to desktop-host.pid when stack pid file is absent (UAT-03)");
  const macBuildSrc = readFileSync(join(repoRoot, "tool_scripts/build_macos_desktop_app.sh"), "utf8");
  assert.match(macBuildSrc, /Contents\/Resources\/runtime/, "build_macos_desktop_app.sh must bundle private runtime/");
  assert.match(macBuildSrc, /\$\{RUNTIME_DIR\}\/bin\/npm/, "build_macos_desktop_app.sh must assert runtime/bin/npm does not exist");
  assert.match(macBuildSrc, /\$\{RUNTIME_DIR\}\/bin\/npx/, "build_macos_desktop_app.sh must assert runtime/bin/npx does not exist");
  assert.doesNotMatch(macBuildSrc, /ln -s[^\n]*\$\{RUNTIME_DIR\}\/bin\/npm/, "build_macos_desktop_app.sh must not create runtime/bin/npm symlink");
  assert.match(macBuildSrc, /sign_macho_file/, "build_macos_desktop_app.sh must sign nested Mach-O binaries");
  assert.match(macBuildSrc, /codesign --verify --deep --strict/, "build_macos_desktop_app.sh must verify deep strict signature");
  assert.match(macBuildSrc, /Sobel luminance gradient/, "build_macos_desktop_app.sh must preserve inner oyster shell cutout contrast");
  const macBuildCode = macBuildSrc
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
  assert.doesNotMatch(macBuildCode, /npm config set|~\/\.npmrc/, "build_macos_desktop_app.sh must never mutate user npm config");
  const nodeEntitlementsPath = join(repoRoot, "desktop/macos/OysterunHostApp/node-runtime.entitlements.plist");
  assert.equal(existsSync(nodeEntitlementsPath), true, "node-runtime.entitlements.plist must exist for Hardened Runtime Node");
  const nodeEntitlementsSrc = readFileSync(nodeEntitlementsPath, "utf8");
  assert.match(nodeEntitlementsSrc, /com\.apple\.security\.cs\.allow-jit/);
  assert.match(nodeEntitlementsSrc, /com\.apple\.security\.cs\.allow-unsigned-executable-memory/);
  assert.doesNotMatch(nodeEntitlementsSrc, /com\.apple\.security\.get-task-allow/, "Notarized Node entitlements must never include get-task-allow");
  assert.match(macBuildSrc, /--entitlements "\$\{entitlements\}"/, "build_macos_desktop_app.sh must apply minimal V8 JIT entitlements to Developer ID signed bundled node");
  const notarizeSrc = readFileSync(join(repoRoot, "tool_scripts/sign_and_notarize_macos_dmg.sh"), "utf8");
  assert.match(notarizeSrc, /OYSTERUN_MACOS_SIGN_IDENTITY="\$\{DEVELOPER_ID_IDENTITY\}"/, "sign_and_notarize_macos_dmg.sh must pass Developer ID identity to build_macos_desktop_app.sh");
  assert.doesNotMatch(notarizeSrc, /OYSTERUN_MACOS_SIGN_IDENTITY="-"/, "sign_and_notarize_macos_dmg.sh must not leave nested runtime Mach-O files ad-hoc signed");
  assert.match(notarizeSrc, /Authority=Developer ID Application:/, "sign_and_notarize_macos_dmg.sh must verify Developer ID signature on nested runtime Mach-O files");
  assert.match(notarizeSrc, /xcrun stapler staple "\$\{APP_BUNDLE\}"/, "sign_and_notarize_macos_dmg.sh must staple .app before DMG packaging for offline Gatekeeper");
  assert.match(notarizeSrc, /xcrun stapler staple "\$\{DMG_PATH\}"/, "sign_and_notarize_macos_dmg.sh must staple .dmg");

  // 13c. S1 B2: install_linux_desktop_entry.sh skips headless/SSH and installs desktop entry with --force-desktop.
  const linuxDesktopHome = join(tmp, "linux-desktop-home");
  mkdirSync(linuxDesktopHome, { recursive: true });
  const headlessEnv = { ...process.env, HOME: linuxDesktopHome, SSH_CONNECTION: "1.2.3.4 22 5.6.7.8 54321" };
  delete headlessEnv.DISPLAY;
  delete headlessEnv.WAYLAND_DISPLAY;
  delete headlessEnv.XDG_CURRENT_DESKTOP;
  const headlessOut = execFileSync(
    "bash",
    [join(repoRoot, "tool_scripts/install_linux_desktop_entry.sh"), "--dest-home", linuxDesktopHome],
    { encoding: "utf8", env: headlessEnv }
  );
  assert.match(headlessOut, /skipping/i, "headless/SSH Linux must skip desktop entry install");
  assert.equal(existsSync(join(linuxDesktopHome, ".local/share/applications/oysterun-host.desktop")), false);
  const desktopOut = execFileSync(
    "bash",
    [join(repoRoot, "tool_scripts/install_linux_desktop_entry.sh"), "--force-desktop", "--dest-home", linuxDesktopHome],
    { encoding: "utf8", env: headlessEnv }
  );
  assert.match(desktopOut, /INSTALLED_DESKTOP_ENTRY=/);
  assert.ok(existsSync(join(linuxDesktopHome, ".local/share/applications/oysterun-host.desktop")));
  assert.ok(existsSync(join(linuxDesktopHome, ".local/share/oysterun-host/oysterun-host-launcher.sh")));
  assert.ok(existsSync(join(linuxDesktopHome, ".local/share/oysterun-host/oysterun-host-tray.py")));
  assert.ok(existsSync(join(linuxDesktopHome, ".local/share/icons/hicolor/256x256/apps/oysterun-host.png")));

  // 14. P0-B + P0-C: Clean-machine `oysterun start` / `oysterun stop` & real server.mjs cold boot
  // WITHOUT OYSTERUN_BOUNDARY_TEST=1 and WITHOUT node-npm-runtime-identity.json.
  const reserveFreePort = () =>
    new Promise((resolvePort, rejectPort) => {
      const srv = createNetServer();
      srv.once("error", rejectPort);
      srv.listen(0, "127.0.0.1", () => {
        const { port } = srv.address();
        srv.close(() => resolvePort(port));
      });
    });

  const cleanHostPort = await reserveFreePort();
  const cleanSitePort = await reserveFreePort();
  const cleanHome = join(tmp, "clean-home");
  const cleanConfigDir = join(cleanHome, ".oysterun");
  mkdirSync(cleanHome, { recursive: true });
  const cleanEnv = {
    ...process.env,
    HOME: cleanHome,
    OYSTERUN_CONFIG_DIR: cleanConfigDir,
    OYSTERUN_PORT: String(cleanHostPort),
    OYSTERUN_SITE_PORT: String(cleanSitePort),
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(cleanHome, "matrix", "homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(cleanHome, "matrix", "media"),
  };
  delete cleanEnv.OYSTERUN_BOUNDARY_TEST;
  delete cleanEnv.OYSTERUN_RELEASE_STACK;

  const binPath = join(repoRoot, "bin/oysterun.mjs");
  // Read-only --help for start/stop must exit 0 without creating configDir.
  const startHelp = execFileSync(process.execPath, [binPath, "start", "--help"], {
    encoding: "utf8",
    env: cleanEnv,
  });
  assert.match(startHelp, /Usage: oysterun start/);
  const stopHelp = execFileSync(process.execPath, [binPath, "stop", "--help"], {
    encoding: "utf8",
    env: cleanEnv,
  });
  assert.match(stopHelp, /Usage: oysterun stop/);
  assert.equal(existsSync(cleanConfigDir), false, "--help must not create ~/.oysterun");

  try {
    const startOut = execFileSync(process.execPath, [binPath, "start"], {
      encoding: "utf8",
      env: cleanEnv,
      timeout: 25_000,
    });
    assert.match(startOut, /Oysterun Host started/);
    const pidFile = join(cleanConfigDir, "runtime", "desktop-host.pid");
    assert.ok(existsSync(pidFile), "oysterun start must record desktop-host.pid");

    const healthRes = await fetch(`http://127.0.0.1:${cleanHostPort}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.host_local_ready, true);
    assert.equal(healthJson.setup_required, true);
    assert.equal(healthJson.remote_state, "local_only");
    assert.equal(healthJson.remote_ready, false);

    const rootRes = await fetch(`http://127.0.0.1:${cleanHostPort}/`, { redirect: "manual" });
    assert.equal(rootRes.status, 302);
    assert.equal(rootRes.headers.get("location"), "/app/setup");

    // Polish 2: Verify bundled Oysterun logo asset in web-chat/dist/assets loads HTTP 200 image/png.
    const distAssetsDir = join(repoRoot, "dev/client/web-chat/dist/assets");
    if (existsSync(distAssetsDir)) {
      const logoAsset = readdirSync(distAssetsDir).find((name) => /^oysterun-.*\.png$/i.test(name));
      assert.ok(logoAsset, "Bundled oysterun-*.png logo asset must exist in dev/client/web-chat/dist/assets");
      const logoRes = await fetch(`http://127.0.0.1:${cleanHostPort}/app/chat-assets/assets/${logoAsset}`);
      assert.equal(logoRes.status, 200, "Bundled /app/chat-assets/assets/oysterun-*.png logo must return HTTP 200");
      assert.match(logoRes.headers.get("content-type") || "", /image\/png/i);
    }

    // P0-D + UAT-01 browse-root auto-creation:
    // (a) Reject an existing regular file path cleanly (400) without consuming init_token;
    // (b) Auto-create a brand-new non-existent custom default_browse_root folder and succeed 200;
    // (c) Confirm node-npm-runtime-identity.json written + session cookie returned ->
    //     oysterun stop -> oysterun start (initialized!) -> /health setup_required=false + /auth/status 200!
    const issuedInit = issueSetupInitToken({ configDir: cleanConfigDir });
    const regularFilePath = join(cleanHome, "not-a-directory.txt");
    writeFileSync(regularFilePath, "plain file\n", "utf8");
    const fileRejectRes = await fetch(`http://127.0.0.1:${cleanHostPort}/setup/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        init_token: issuedInit.token,
        display_name: "P848 Restart Test Host",
        default_browse_root: regularFilePath,
        password: "p848-strong-test-password",
        daily_telemetry_enabled: true,
      }),
    });
    assert.equal(fileRejectRes.status, 400, "POST /setup/complete must reject an existing regular file as default_browse_root");
    const fileRejectJson = await fileRejectRes.json();
    assert.equal(fileRejectJson.code, "setup_browse_root_invalid");

    const cleanProjectsDir = join(cleanHome, "CustomWorkspace", "AutoCreatedProjects");
    assert.equal(existsSync(cleanProjectsDir), false, "Custom default_browse_root must not exist prior to /setup/complete");
    const completeRes = await fetch(`http://127.0.0.1:${cleanHostPort}/setup/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        init_token: issuedInit.token,
        display_name: "P848 Restart Test Host",
        default_browse_root: cleanProjectsDir,
        password: "p848-strong-test-password",
        daily_telemetry_enabled: true,
      }),
    });
    assert.equal(completeRes.status, 200, `POST /setup/complete failed: ${await completeRes.clone().text()}`);
    assert.equal(existsSync(cleanProjectsDir) && statSync(cleanProjectsDir).isDirectory(), true, "POST /setup/complete must auto-create non-existent custom default_browse_root");
    const setCookies =
      typeof completeRes.headers.getSetCookie === "function"
        ? completeRes.headers.getSetCookie()
        : [completeRes.headers.get("set-cookie")].filter(Boolean);
    const cookieHeader = setCookies.map((raw) => raw.split(";")[0]).filter(Boolean).join("; ");
    assert.ok(cookieHeader.length > 0, "POST /setup/complete must issue a session cookie");

    const identityPath = getNodeNpmRuntimeIdentityPath(cleanConfigDir);
    assert.ok(existsSync(identityPath), "POST /setup/complete must persist node-npm-runtime-identity.json");

    const authBeforeRestart = await fetch(`http://127.0.0.1:${cleanHostPort}/auth/status`, {
      headers: { Cookie: cookieHeader, Connection: "close" },
    });
    assert.equal(authBeforeRestart.status, 200);
    const authBeforeJson = await authBeforeRestart.json();
    assert.equal(authBeforeJson.authenticated, true);

    const midStopOut = execFileSync(process.execPath, [binPath, "stop"], {
      encoding: "utf8",
      env: cleanEnv,
      timeout: 15_000,
    });
    assert.match(midStopOut, /Oysterun Host stopped/);
    assert.equal(existsSync(pidFile), false);

    // Post-setup restart via `oysterun start` MUST pass strict runtime identity verification!
    const restartOut = execFileSync(process.execPath, [binPath, "start"], {
      encoding: "utf8",
      env: cleanEnv,
      timeout: 25_000,
    });
    assert.match(restartOut, /Oysterun Host started/);

    // Use a fresh non-pooled HTTP request after restart so undici's keep-alive pool
    // cannot reuse a closed TCP socket from the pre-restart Host PID.
    const httpGetFresh = (reqPath, headers = {}) =>
      new Promise((resolveReq, rejectReq) => {
        const req = httpRequest(
          { hostname: "127.0.0.1", port: cleanHostPort, path: reqPath, method: "GET", headers, agent: false },
          (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () =>
              resolveReq({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") })
            );
          }
        );
        req.on("error", rejectReq);
        req.end();
      });

    const postRestartHealth = await httpGetFresh("/health");
    assert.equal(postRestartHealth.status, 200);
    const postRestartHealthJson = JSON.parse(postRestartHealth.body);
    assert.equal(postRestartHealthJson.host_local_ready, true);
    assert.equal(postRestartHealthJson.setup_required, false);
    assert.equal(postRestartHealthJson.remote_state, "local_only");

    const authAfterRestart = await httpGetFresh("/auth/status", { Cookie: cookieHeader });
    assert.equal(
      authAfterRestart.status,
      200,
      "Pre-restart session cookie must remain valid after oysterun stop -> oysterun start"
    );
    const authAfterJson = JSON.parse(authAfterRestart.body);
    assert.equal(authAfterJson.authenticated, true);
  } finally {
    const stopOut = execFileSync(process.execPath, [binPath, "stop"], {
      encoding: "utf8",
      env: cleanEnv,
      timeout: 15_000,
    });
    assert.match(stopOut, /Oysterun Host (stopped|is not running)/);
  }
  assert.equal(existsSync(join(cleanConfigDir, "runtime", "desktop-host.pid")), false);
  let reachableAfterStop = false;
  try {
    const res = await fetch(`http://127.0.0.1:${cleanHostPort}/health`);
    reachableAfterStop = res.status === 200;
  } catch {
    reachableAfterStop = false;
  }
  assert.equal(reachableAfterStop, false, "Host must not remain reachable after oysterun stop");

  // 15. Defect #2 regression: `oysterun start` exits 75 (EX_TEMPFAIL) when child stays alive past
  // a short health-wait deadline (preserving PID files), vs exits 1 on early child crash (cleaning up PID files).
  const slowHome = join(tmp, "slow-boot-home");
  const slowConfigDir = join(slowHome, ".oysterun");
  mkdirSync(slowHome, { recursive: true });
  const slowFakeNode = join(tmp, "slow-fake-node.sh");
  writeFileSync(
    slowFakeNode,
    "#!/bin/sh\nif [ \"$1\" = \"-e\" ]; then exit 1; fi\nexec /bin/sleep 30\n",
    { mode: 0o755 }
  );
  const crashFakeNode = join(tmp, "crash-fake-node.sh");
  writeFileSync(
    crashFakeNode,
    "#!/bin/sh\nif [ \"$1\" = \"-e\" ]; then exit 1; fi\necho 'simulated crash' >&2\nexit 2\n",
    { mode: 0o755 }
  );
  const slowPort = await reserveFreePort();
  const slowEnv = {
    PATH: process.env.PATH,
    HOME: slowHome,
    TMPDIR: process.env.TMPDIR || tmpdir(),
    OYSTERUN_CONFIG_DIR: slowConfigDir,
    OYSTERUN_PORT: String(slowPort),
    OYSTERUN_NODE_BIN: slowFakeNode,
    OYSTERUN_START_HEALTH_TIMEOUT_MS: "250",
  };
  try {
    const slowRes = spawnSync(process.execPath, [binPath, "start"], {
      encoding: "utf8",
      env: slowEnv,
      timeout: 10_000,
    });
    assert.equal(slowRes.status, 75, `slow alive child must exit 75 (EX_TEMPFAIL), got ${slowRes.status}: ${slowRes.stderr}`);
    assert.match(slowRes.stderr, /is still starting on port/i);
    assert.equal(existsSync(join(slowConfigDir, "runtime", "desktop-host.pid")), true, "exit 75 must keep desktop-host.pid intact");
  } finally {
    spawnSync(process.execPath, [binPath, "stop"], { encoding: "utf8", env: slowEnv, timeout: 10_000 });
  }
  const crashEnv = { ...slowEnv, OYSTERUN_NODE_BIN: crashFakeNode, OYSTERUN_START_HEALTH_TIMEOUT_MS: "5000" };
  const crashRes = spawnSync(process.execPath, [binPath, "start"], {
    encoding: "utf8",
    env: crashEnv,
    timeout: 10_000,
  });
  assert.equal(crashRes.status, 1, `early crashed child must exit 1, got ${crashRes.status}: ${crashRes.stderr}`);
  assert.match(crashRes.stderr, /Host exited before listening/i);
  assert.equal(existsSync(join(slowConfigDir, "runtime", "desktop-host.pid")), false, "early crash must clean up desktop-host.pid");

  console.log("PASS test-p848-local-first-host (all 15 P848 backend/CLI/security/desktop/P0-B/P0-C/S0 checks)");
} finally {
  if (origConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = origConfigDir;
  rmSync(tmp, { recursive: true, force: true });
}
