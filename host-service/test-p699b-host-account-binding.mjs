import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  clearAccountBindingSummary,
  getCloudIdentityPath,
  readAccountBindingSummary,
  readCloudIdentity,
  writeAccountBindingSummary,
  writeCloudIdentity,
  writeConfig,
} from "./config.mjs";
import { hashDashboardPassword } from "./dashboard-password.mjs";
import {
  ACCOUNT_REQUIRED_FOR_WEBSITE_SHARING_CODE,
  assertAccountBoundForWebsiteAccess,
  startHostAccountBinding,
  syncHostAccountBinding,
  unbindHostAccount,
} from "./host-account-binding.mjs";
import { runProductCli } from "./cli/product-cli.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function withTempConfigDir(fn) {
  const prev = process.env.OYSTERUN_CONFIG_DIR;
  const dir = mkdtempSync(join(tmpdir(), "p699b-account-"));
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({ port: 18802, display_name: "Mac mini (Studio)" }),
    "utf-8"
  );
  process.env.OYSTERUN_CONFIG_DIR = dir;
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      if (prev === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
      else process.env.OYSTERUN_CONFIG_DIR = prev;
      rmSync(dir, { recursive: true, force: true });
    });
}

test("cloud_identity.json stores only non-secret binding summary and strips OAuth secrets", async () => {
  await withTempConfigDir(async () => {
    writeCloudIdentity({
      backend_url: "https://test-cloud.example.com",
      host_id: "host-p699b-1",
      device_token: "synthetic-device-token-1",
    });

    // Attempt to write extra secret fields via writeCloudIdentity — must be stripped
    writeCloudIdentity({
      bound_provider: "apple",
      bound_email_display: "d49x8q2m@privaterelay.appleid.com",
      claimed_at: "2026-12-12T10:00:00Z",
      bound_user_id: "user-apple-1",
      refresh_token: "SHOULD_NEVER_BE_SAVED",
      oauth_client_secret: "SHOULD_NEVER_BE_SAVED",
      access_token: "SHOULD_NEVER_BE_SAVED",
    });

    const raw = JSON.parse(readFileSync(getCloudIdentityPath(), "utf-8"));
    assert.equal(raw.bound_provider, "apple");
    assert.equal(raw.bound_email_display, "d49x8q2m@privaterelay.appleid.com");
    assert.equal(raw.claimed_at, "2026-12-12T10:00:00Z");
    assert.equal(raw.bound_user_id, "user-apple-1");
    assert.equal(raw.refresh_token, undefined);
    assert.equal(raw.oauth_client_secret, undefined);
    assert.equal(raw.access_token, undefined);
    // Existing host registration stays intact
    assert.equal(raw.host_id, "host-p699b-1");
    assert.equal(raw.device_token, "synthetic-device-token-1");

    const summary = readAccountBindingSummary();
    assert.deepEqual(summary, {
      bound: true,
      bound_provider: "apple",
      bound_email_display: "d49x8q2m@privaterelay.appleid.com",
      claimed_at: "2026-12-12T10:00:00Z",
      bound_user_id: "user-apple-1",
      cloud_registered: true,
    });

    const cleared = clearAccountBindingSummary();
    assert.equal(cleared.bound, false);
    assert.equal(cleared.bound_provider, null);
    assert.equal(cleared.bound_email_display, null);
    assert.equal(cleared.claimed_at, null);
    assert.equal(cleared.bound_user_id, null);
    assert.equal(cleared.cloud_registered, true);

    const afterClear = readCloudIdentity();
    assert.equal(afterClear.host_id, "host-p699b-1");
    assert.equal(afterClear.device_token, "synthetic-device-token-1");
  });
});

test("startHostAccountBinding, syncHostAccountBinding, and unbindHostAccount talk to Cloud and sync summary", async () => {
  await withTempConfigDir(async () => {
    writeCloudIdentity({
      backend_url: "https://test-cloud.example.com",
      host_id: "host-p699b-2",
      device_token: "synthetic-device-token-2",
    });

    const calls = [];
    const fakeFetch = async (url, init = {}) => {
      calls.push({ url, method: init.method || "GET", headers: init.headers, body: init.body });
      if (url.endsWith("/v1/account/bind-code")) {
        const parsed = JSON.parse(init.body);
        assert.equal(parsed.return_url, "https://demo-host.tunnel.oysterun.com/app/settings?account_bind_return=1");
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              bind_code: "one-time-bind-code",
              host_id: "host-p699b-2",
              expires_at: "2026-12-12T10:10:00Z",
              expires_in_seconds: 600,
              login_url: "https://test-cloud.example.com/account/login?intent=bind&bind_code=one-time-bind-code",
            }),
        };
      }
      if (url.endsWith("/v1/account/host-binding")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              bound: true,
              host_id: "host-p699b-2",
              bound_provider: "google",
              bound_email_display: "owner@example.com",
              claimed_at: "2026-12-12T10:01:00Z",
              bound_user_id: "user-google-42",
            }),
        };
      }
      if (url.endsWith("/v1/account/unbind")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              status: "unbound",
              host_id: "host-p699b-2",
              was_bound: true,
            }),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const started = await startHostAccountBinding({
      returnOrigin: "https://demo-host.tunnel.oysterun.com",
      managedEndpoint: "https://demo-host.tunnel.oysterun.com",
      fetchFn: fakeFetch,
    });
    assert.match(started.login_url, /\/account\/login\?intent=bind/);
    assert.equal(calls[0].headers.Authorization, "Bearer synthetic-device-token-2");

    const synced = await syncHostAccountBinding({ fetchFn: fakeFetch });
    assert.equal(synced.bound, true);
    assert.equal(synced.bound_provider, "google");
    assert.equal(synced.bound_email_display, "owner@example.com");
    assert.equal(synced.bound_user_id, "user-google-42");

    const unbound = await unbindHostAccount({ fetchFn: fakeFetch });
    assert.equal(unbound.status, "unbound");
    assert.equal(unbound.was_bound, true);
    assert.equal(unbound.account.bound, false);
    assert.equal(readAccountBindingSummary().bound, false);
  });
});

test("Q10=A2 website sharing gate: unbound allows owner_only, blocks password/public, unlocks after bind, relocks after unbind", async () => {
  await withTempConfigDir(async () => {
    writeCloudIdentity({
      host_id: "host-p699b-gate",
      device_token: "synthetic-device-token-gate",
    });

    // 1. Unbound: owner_only allowed, password & public rejected with 403 structured error
    assert.doesNotThrow(() => assertAccountBoundForWebsiteAccess("owner_only"));
    for (const mode of ["password", "public"]) {
      assert.throws(
        () => assertAccountBoundForWebsiteAccess(mode),
        (err) =>
          err.httpStatus === 403 &&
          err.code === ACCOUNT_REQUIRED_FOR_WEBSITE_SHARING_CODE &&
          err.account_bound === false &&
          err.host_preferences_path === "/app/settings#host-preferences-account-section" &&
          /Host Preferences/.test(err.message)
      );
    }

    // 2. Bind account -> password & public unlocked
    writeAccountBindingSummary({
      bound_provider: "google",
      bound_email_display: "owner@example.com",
      claimed_at: "2026-12-12T10:05:00Z",
      bound_user_id: "user-123",
    });
    assert.doesNotThrow(() => assertAccountBoundForWebsiteAccess("owner_only"));
    assert.doesNotThrow(() => assertAccountBoundForWebsiteAccess("password"));
    assert.doesNotThrow(() => assertAccountBoundForWebsiteAccess("public"));

    // 3. Unbind -> password & public locked again
    clearAccountBindingSummary();
    assert.doesNotThrow(() => assertAccountBoundForWebsiteAccess("owner_only"));
    assert.throws(
      () => assertAccountBoundForWebsiteAccess("public"),
      (err) => err.httpStatus === 403 && err.code === ACCOUNT_REQUIRED_FOR_WEBSITE_SHARING_CODE
    );
  });
});

test("CLI oysterun website access set surfaces clear Host Preferences guidance on 403 account_required_for_website_sharing", async () => {
  const fakeFetch = async (url, init = {}) => {
    assert.match(String(url), /\/website\/access$/);
    assert.equal(init.method, "PATCH");
    return {
      ok: false,
      status: 403,
      headers: { get: () => "application/json" },
      text: async () =>
        JSON.stringify({
          error:
            "Account binding is required to share websites with password or public access. Bind an Apple or Google account in Host Preferences → Account first.",
          error_code: ACCOUNT_REQUIRED_FOR_WEBSITE_SHARING_CODE,
          account_bound: false,
          host_preferences_path: "/app/settings#host-preferences-account-section",
        }),
    };
  };

  let stderrText = "";
  const exitCode = await runProductCli({
    argv: [
      "website",
      "access",
      "set",
      "--host",
      "https://host.example.test",
      "--agent-id",
      "demo-site",
      "--access",
      "public",
      "--token",
      "synthetic-dashboard-token",
      "--confirm",
    ],
    env: {},
    fetchFn: fakeFetch,
    stderr: { write: (chunk) => { stderrText += String(chunk); } },
  });
  assert.match(stderrText, /Account binding is required/, `stderr was: ${stderrText}`);
  assert.match(stderrText, /Host Preferences/, `stderr was: ${stderrText}`);
  assert.notEqual(exitCode, 0);
});

test("Host Preferences places Account section at the top (above Connection), uses P449 notice + overlay, and WebsiteSurface puts Bind Account in card body", () => {
  const hostPrefs = readFileSync(
    join(
      REPO_ROOT,
      "dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx"
    ),
    "utf-8"
  );
  const listIdx = hostPrefs.indexOf('data-oysterun-p75-shared-settings-list="host-preferences"');
  const connIdx = hostPrefs.indexOf('id="host-preferences-connection-section"', listIdx);
  const acctIdx = hostPrefs.indexOf("<HostAccountSection", listIdx);
  assert.ok(listIdx > 0, "settings list container present");
  assert.ok(acctIdx > listIdx, "Account section present inside settings list");
  assert.ok(connIdx > 0, "Connection section present");
  assert.ok(acctIdx < connIdx, "Account section must be placed at the top (before Connection)");

  const accountComp = readFileSync(
    join(
      REPO_ROOT,
      "dev/client/web-chat/src/oysterun/surfaces/settings/HostAccountSection.tsx"
    ),
    "utf-8"
  );
  assert.match(accountComp, /showOysterunShellNotice/);
  assert.match(accountComp, /max_hosts_per_account_reached/);
  assert.match(accountComp, /<OysterunOverlay/);
  assert.match(accountComp, /kind: 'danger'/);
  assert.match(accountComp, /Signed in with Apple/);
  assert.match(accountComp, /Signed in with Google/);

  const overlayComp = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/src/oysterun/OysterunOverlay.tsx"),
    "utf-8"
  );
  assert.match(overlayComp, /createPortal\(overlay,\s*document\.body\)/);

  const overlayCss = readFileSync(
    join(REPO_ROOT, "dev/client/session-data/oysterun-overlay.css"),
    "utf-8"
  );
  assert.match(overlayCss, /\.oysterun-overlay-actions\s+\.btn-danger\s*\{[^}]*background:/);
  assert.match(overlayCss, /\.oysterun-overlay-actions\s+\.btn-primary\s*\{[^}]*background:/);
  assert.match(overlayCss, /\.oysterun-overlay-actions\s+\.btn-ghost\s*\{[^}]*border:/);

  const profile = readFileSync(
    join(
      REPO_ROOT,
      "dev/client/web-chat/src/oysterun/surfaces/profile/ProfileSurface.tsx"
    ),
    "utf-8"
  );
  assert.match(profile, /data-oysterun-website-account-gate="profile"/);
  assert.match(profile, /\/app\/settings#host-preferences-account-section/);

  const setup = readFileSync(
    join(
      REPO_ROOT,
      "dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx"
    ),
    "utf-8"
  );
  assert.match(setup, /data-oysterun-website-account-gate="session-setup"/);
  assert.match(setup, /\/app\/settings#host-preferences-account-section/);

  const website = readFileSync(
    join(
      REPO_ROOT,
      "dev/client/web-chat/src/oysterun/surfaces/standalone/WebsiteSurface.tsx"
    ),
    "utf-8"
  );
  assert.match(website, /data-oysterun-website-account-gate="website-surface"/);
  assert.match(website, /\/app\/settings#host-preferences-account-section/);
  const bindBtnIdx = website.indexOf('data-web-action="bind-account"');
  const rowActionsIdx = website.indexOf("className={css.RowActions}");
  assert.ok(bindBtnIdx > 0 && rowActionsIdx > 0 && bindBtnIdx < rowActionsIdx, "Bind Account button must be rendered in card body (before RowActions), not in narrow RowActions");
  // P802 replaced the large BindActionRow/BindActionButton with the inline title-row StateBindLink ("Bind to share")
  assert.match(website, /className=\{css\.StateBindLink\}/);

  const standaloneCss = readFileSync(
    join(
      REPO_ROOT,
      "dev/client/web-chat/src/oysterun/surfaces/standalone/StandaloneSurface.css.ts"
    ),
    "utf-8"
  );
  assert.match(standaloneCss, /export const StateBindLink = style/);

  const serverSrc = readFileSync(join(REPO_ROOT, "host-service/server.mjs"), "utf-8");
  const pausedIdx = serverSrc.indexOf("Website sharing is paused because this Host is not bound");
  assert.ok(pausedIdx > 0);
  const pausedWindow = serverSrc.slice(pausedIdx - 260, pausedIdx + 260);
  assert.match(pausedWindow, /if \(startOwnerHandoff\(\)\) return;/, "unbound public/password site must attempt silent owner handoff before 403");
  assert.match(pausedWindow, /clearHandoffAttempt/, "403 after failed silent handoff must clear attempt cookie");
});

test("B1 Case 8 regression: unbinding immediately blocks existing password-visitor cookie with 403 while keeping logged-in Owner 200", async () => {
  const delay = (ms) => new Promise((done) => setTimeout(done, ms));
  const reservePort = async () => {
    const srv = createServer();
    await new Promise((done, fail) => {
      srv.once("error", fail);
      srv.listen(0, "127.0.0.1", done);
    });
    const port = srv.address().port;
    await new Promise((done) => srv.close(done));
    return port;
  };
  const cookiePair = (response) => String(response.headers.get("set-cookie") || "").split(";")[0];

  const tempHome = mkdtempSync(join(tmpdir(), "p699b-case8-"));
  const configDir = join(tempHome, ".oysterun");
  const browseRoot = join(tempHome, "browse");
  const logPath = join(tempHome, "host.log");
  const DASHBOARD_PASSWORD = "p699b-case8-dash-password";
  const SITE_PASSWORD = "p699b-case8-site-password";
  const port = await reservePort();
  const sitePort = await reservePort();
  const dash = `http://127.0.0.1:${port}`;
  const sites = `http://127.0.0.1:${sitePort}`;

  let child = null;
  try {
    mkdirSync(configDir, { recursive: true });
    mkdirSync(join(browseRoot, "p699b-pw", ".oysterun", "site"), { recursive: true });
    const prevConfigDir = process.env.OYSTERUN_CONFIG_DIR;
    process.env.OYSTERUN_CONFIG_DIR = configDir;
    const setBoundState = (bound) => {
      const saved = process.env.OYSTERUN_CONFIG_DIR;
      process.env.OYSTERUN_CONFIG_DIR = configDir;
      try {
        if (bound) {
          writeCloudIdentity({
            backend_url: "http://127.0.0.1:1",
            host_id: "host-p699b-case8",
            device_token: "synthetic-token-case8",
            bound_provider: "google",
            bound_email_display: "owner@example.com",
            claimed_at: "2026-12-13T00:00:00Z",
            bound_user_id: "user-case8",
          });
        } else {
          clearAccountBindingSummary();
        }
      } finally {
        if (saved === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
        else process.env.OYSTERUN_CONFIG_DIR = saved;
      }
    };
    try {
      writeConfig({
        port,
        site_port: sitePort,
        dashboard_user: "admin",
        dashboard_password_hash: hashDashboardPassword(DASHBOARD_PASSWORD),
        default_browse_path: browseRoot,
      });
      setBoundState(true);
    } finally {
      if (prevConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
      else process.env.OYSTERUN_CONFIG_DIR = prevConfigDir;
    }

    writeFileSync(
      join(browseRoot, "p699b-pw", ".oysterun", "config.json"),
      `${JSON.stringify({ web: { access: "password" } }, null, 2)}\n`
    );
    writeFileSync(
      join(browseRoot, "p699b-pw", ".oysterun", "local.json"),
      `${JSON.stringify({ web: { password: SITE_PASSWORD } }, null, 2)}\n`
    );
    writeFileSync(
      join(browseRoot, "p699b-pw", ".oysterun", "site", "index.html"),
      "<!doctype html><p>P699B Case 8 password site.</p>"
    );

    const env = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith("OYSTERUN_")) env[k] = v;
    }
    Object.assign(env, {
      HOME: tempHome,
      OYSTERUN_CONFIG_DIR: configDir,
      OYSTERUN_PORT: String(port),
      OYSTERUN_SITE_PORT: String(sitePort),
      OYSTERUN_REPO_ROOT: REPO_ROOT,
      OYSTERUN_BOUNDARY_TEST: "1",
      OYSTERUN_DEFAULT_BROWSE_PATH: browseRoot,
      OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
      OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
    });
    const logHandle = openSync(logPath, "a");
    child = spawn(process.execPath, ["server.mjs"], {
      cwd: join(REPO_ROOT, "host-service"),
      env,
      stdio: ["ignore", logHandle, logHandle],
    });
    closeSync(logHandle);

    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        if ((await fetch(`${dash}/health`)).ok && (await fetch(`${sites}/health`)).ok) break;
      } catch {}
      if (child.exitCode !== null || Date.now() > deadline) {
        throw new Error(`Host did not start:\n${readFileSync(logPath, "utf8")}`);
      }
      await delay(100);
    }

    // 1) While bound: external visitor logs in with website password and receives a password cookie.
    const authResp = await fetch(`${sites}/sites/p699b-pw/__auth`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ password: SITE_PASSWORD, next: "/sites/p699b-pw/" }).toString(),
    });
    assert.equal(authResp.status, 302);
    const visitorPasswordCookie = cookiePair(authResp);
    assert.ok(visitorPasswordCookie, "visitor must receive website password cookie");

    const boundVisit = await fetch(`${sites}/sites/p699b-pw/`, {
      redirect: "manual",
      headers: { Cookie: visitorPasswordCookie },
    });
    assert.equal(boundVisit.status, 200);
    assert.match(await boundVisit.text(), /P699B Case 8 password site/);

    // 2) Host unbinds: same external visitor reloading with the exact same password cookie MUST get 403!
    setBoundState(false);

    const reload1 = await fetch(`${sites}/sites/p699b-pw/`, {
      redirect: "manual",
      headers: { Cookie: visitorPasswordCookie },
    });
    assert.equal(reload1.status, 302, "unbound password site attempts silent owner handoff first");
    const handoffUrl = new URL(reload1.headers.get("location"));
    assert.equal(handoffUrl.pathname, "/site-owner-handoff");
    const attemptCookie = cookiePair(reload1);
    assert.match(attemptCookie, /^oysterun_site_handoff_attempt=1$/);

    const bounced = await fetch(handoffUrl, { redirect: "manual" });
    assert.equal(bounced.status, 302);
    assert.equal(bounced.headers.get("location"), `${sites}/sites/p699b-pw/`);

    const blocked = await fetch(`${sites}/sites/p699b-pw/`, {
      redirect: "manual",
      headers: { Cookie: `${visitorPasswordCookie}; ${attemptCookie}` },
    });
    assert.equal(blocked.status, 403, "existing password-visitor cookie must be blocked with 403 after Host unbind");
    assert.match(
      await blocked.text(),
      /Website sharing is paused because this Host is not bound to an Oysterun account\./
    );

    // 3) Meanwhile, logged-in Host Owner (with dashboardBinding via handoff) still gets 200 while unbound.
    const dashLogin = await fetch(`${dash}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: DASHBOARD_PASSWORD }),
    });
    assert.equal(dashLogin.status, 200);
    const dashboardCookie = cookiePair(dashLogin);

    const ownerHandoff = await fetch(handoffUrl, {
      redirect: "manual",
      headers: { Cookie: dashboardCookie },
    });
    assert.equal(ownerHandoff.status, 302);
    const launchUrl = new URL(ownerHandoff.headers.get("location"));
    assert.match(launchUrl.pathname, /^\/browser-handoff\//);

    const ownerRedeem = await fetch(launchUrl, { redirect: "manual" });
    assert.equal(ownerRedeem.status, 302);
    const ownerSiteCookie = cookiePair(ownerRedeem);

    const ownerPage = await fetch(`${sites}/sites/p699b-pw/`, {
      redirect: "manual",
      headers: { Cookie: ownerSiteCookie },
    });
    assert.equal(ownerPage.status, 200, "logged-in Owner with dashboardBinding must still open site while unbound");
    assert.match(await ownerPage.text(), /P699B Case 8 password site/);
  } finally {
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      for (let i = 0; i < 100 && child.exitCode === null; i++) await delay(50);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    rmSync(tempHome, { recursive: true, force: true });
  }
});
