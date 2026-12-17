// P699 D1 (ROUND_20261212 paper walk): an account deleted or unbound on the Cloud side
// (App, web) must unbind the Host too. Runs a real Host against a fake Cloud: the
// startup sync and GET /dev/preferences/account?sync=1 clear the local binding summary
// and pause public website sharing; an unreachable Cloud keeps the summary and answers
// 200 with sync_error.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { refreshHostAccountBinding } from "./host-account-binding.mjs";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(hostServiceDir, "..");
const tempHome = mkdtempSync(join(tmpdir(), "oysterun-p699-d1-"));
const configDir = join(tempHome, ".oysterun");
const browseRoot = join(tempHome, "browse");
const logPath = join(tempHome, "host.log");
const DASHBOARD_PASSWORD = "p699-d1-dashboard-password";
const HOST_ID = "11111111-2222-4333-8444-555555555555";
const DEVICE_TOKEN = "p699-d1-synthetic-device-token";
const BOUND = {
  bound_provider: "apple",
  bound_email_display: "d1walk@privaterelay.appleid.com",
  claimed_at: "2026-12-12T10:00:00Z",
  bound_user_id: "user-p699-d1",
};

const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const children = [];
const servers = [];

// ── Fake Cloud: GET /v1/account/host-binding answers from `cloud.state` ──
const cloud = { state: "bound", calls: 0 };
const cloudServer = createHttpServer((req, res) => {
  if (req.url.startsWith("/v1/account/host-binding")) {
    cloud.calls += 1;
    assert.equal(req.headers.authorization, `Bearer ${DEVICE_TOKEN}`);
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify(cloud.state === "bound"
      ? { bound: true, host_id: HOST_ID, ...BOUND }
      : { bound: false, host_id: HOST_ID }));
  }
  res.statusCode = 404;
  res.end("{}");
});
await new Promise((done) => cloudServer.listen(0, "127.0.0.1", done));
servers.push(cloudServer);
const cloudUrl = `http://127.0.0.1:${cloudServer.address().port}`;

// Host storage layout: credentials/cloud_identity.json under the config folder.
const identityPath = join(configDir, "credentials", "cloud_identity.json");
function writeIdentity(bound) {
  mkdirSync(dirname(identityPath), { recursive: true });
  writeFileSync(identityPath, `${JSON.stringify({
    backend_url: cloudUrl, host_id: HOST_ID, device_token: DEVICE_TOKEN, ...(bound ? BOUND : {}),
  }, null, 2)}\n`);
}
const identity = () => JSON.parse(readFileSync(identityPath, "utf8"));

function site(agentId, access, password = null) {
  const folder = join(browseRoot, agentId);
  mkdirSync(join(folder, ".oysterun", "site"), { recursive: true });
  writeFileSync(join(folder, ".oysterun", "config.json"), `${JSON.stringify({ web: { access } }, null, 2)}\n`);
  if (password) {
    writeFileSync(join(folder, ".oysterun", "local.json"), `${JSON.stringify({ web: { password } }, null, 2)}\n`);
  }
  writeFileSync(join(folder, ".oysterun", "site", "index.html"), `<!doctype html><p>P699 D1 ${access} page.</p>`);
}
site("p699-d1-public", "public");
site("p699-d1-password", "password", "p699-d1-site-password");

async function reservePort() {
  const server = createServer();
  await new Promise((done, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", done); });
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}

mkdirSync(configDir, { recursive: true });
{
  const original = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  const { writeConfig } = await import("./config.mjs?p699d1");
  const { hashDashboardPassword } = await import("./dashboard-password.mjs?p699d1");
  writeConfig({
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword(DASHBOARD_PASSWORD),
    default_browse_path: browseRoot,
  });
  if (original === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = original;
}

async function startHost({ port, sitePort }) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith("OYSTERUN_")) env[key] = value;
  Object.assign(env, {
    HOME: tempHome, OYSTERUN_CONFIG_DIR: configDir, OYSTERUN_PORT: String(port), OYSTERUN_SITE_PORT: String(sitePort),
    OYSTERUN_REPO_ROOT: repoRoot, OYSTERUN_BOUNDARY_TEST: "1", OYSTERUN_DEFAULT_BROWSE_PATH: browseRoot,
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
  });
  const logHandle = openSync(logPath, "a");
  const child = spawn(process.execPath, ["server.mjs"], { cwd: hostServiceDir, env, stdio: ["ignore", logHandle, logHandle] });
  closeSync(logHandle);
  children.push(child);
  const deadline = Date.now() + 30_000;
  for (;;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch {}
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(`Host did not start:\n${readFileSync(logPath, "utf8")}`);
    await delay(100);
  }
  return child;
}

async function stopHost(child) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  for (let i = 0; i < 100 && child.exitCode === null; i++) await delay(50);
  if (child.exitCode === null) child.kill("SIGKILL");
}

test.after(async () => {
  for (const child of children) await stopHost(child);
  for (const server of servers) server.close();
  rmSync(tempHome, { recursive: true, force: true });
});

async function waitFor(predicate, label) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await delay(50);
  }
  throw new Error(`timed out waiting for ${label}`);
}

test("P699 D1 unit: refreshHostAccountBinding revokes on a Cloud-side unbind and keeps the summary when Cloud fails", async () => {
  const previous = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  try {
    writeIdentity(true);
    const revoked = [];
    const unbound = await refreshHostAccountBinding({
      fetchFn: async () => new Response(JSON.stringify({ bound: false, host_id: HOST_ID }), { status: 200 }),
      onUnbound: (account) => revoked.push(account),
    });
    assert.equal(unbound.unbound, true);
    assert.equal(unbound.account.bound, false);
    assert.equal(revoked.length, 1);
    assert.equal(identity().bound_user_id, undefined);

    // Already unbound: no second revoke.
    const again = await refreshHostAccountBinding({
      fetchFn: async () => new Response(JSON.stringify({ bound: false, host_id: HOST_ID }), { status: 200 }),
      onUnbound: (account) => revoked.push(account),
    });
    assert.equal(again.unbound, false);
    assert.equal(revoked.length, 1);

    writeIdentity(true);
    const offline = await refreshHostAccountBinding({
      fetchFn: async () => { throw new TypeError("fetch failed"); },
      onUnbound: (account) => revoked.push(account),
    });
    assert.equal(offline.account.bound, true);
    assert.equal(offline.sync_error.code, "cloud_unreachable");
    assert.equal(identity().bound_user_id, BOUND.bound_user_id);
    const refused = await refreshHostAccountBinding({
      fetchFn: async () => new Response(JSON.stringify({ detail: { error_code: "device_auth_failed" } }), { status: 401 }),
    });
    assert.equal(refused.account.bound, true);
    assert.ok(refused.sync_error);
    assert.equal(revoked.length, 1);
  } finally {
    if (previous === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = previous;
  }
});

test("P699 D1 real Host: startup sync and ?sync=1 unbind after a Cloud-side delete; offline Cloud keeps the summary", async () => {
  const port = await reservePort();
  const sitePort = await reservePort();
  const dash = `http://127.0.0.1:${port}`;
  const sites = `http://127.0.0.1:${sitePort}`;

  // 1. The account was deleted while the Host was down: the startup sync unbinds it.
  writeIdentity(true);
  cloud.state = "unbound";
  const first = await startHost({ port, sitePort });
  await waitFor(() => identity().bound_user_id === undefined, "startup sync to clear the binding");
  assert.equal(identity().host_id, HOST_ID, "Host registration stays");
  assert.equal(identity().device_token, DEVICE_TOKEN);
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${sites}/health`)).ok) break; } catch {}
    await delay(50);
  }
  const cookiePair = (response) => String(response.headers.get("set-cookie") || "").split(";")[0];

  // Unauthenticated visitor (incognito / no Host cookie): silent handoff returns immediately to
  // --sites (never stops at Host login page) and serves 403 Website sharing is paused...
  const openAsVisitor = async (sitePath) => {
    const first = await fetch(`${sites}${sitePath}`, { redirect: "manual" });
    assert.equal(first.status, 302, `expected silent handoff redirect for ${sitePath}`);
    const handoffUrl = new URL(first.headers.get("location"));
    assert.equal(handoffUrl.pathname, "/site-owner-handoff");
    const attemptCookie = cookiePair(first);
    assert.match(attemptCookie, /^oysterun_site_handoff_attempt=1$/);

    const bounced = await fetch(handoffUrl, { redirect: "manual" });
    assert.equal(bounced.status, 302, "unauthenticated visitor must silently bounce back, not stop at login");
    assert.equal(bounced.headers.get("location"), `${sites}${sitePath}`);

    const paused = await fetch(`${sites}${sitePath}`, {
      redirect: "manual",
      headers: { Cookie: attemptCookie },
    });
    assert.equal(paused.status, 403);
    assert.match(paused.headers.get("set-cookie") || "", /oysterun_site_handoff_attempt=; .*Max-Age=0/);
    const body = await paused.text();
    assert.match(body, /Website sharing is paused/);
    return paused;
  };

  // Logged-in Host owner browser: silent handoff succeeds and serves 200 (never blocked by unbound 403).
  const openAsLoggedInOwner = async (sitePath, dashboardCookie) => {
    const first = await fetch(`${sites}${sitePath}`, { redirect: "manual" });
    assert.equal(first.status, 302, `expected silent handoff redirect for ${sitePath}`);
    const handoffUrl = new URL(first.headers.get("location"));
    assert.equal(handoffUrl.pathname, "/site-owner-handoff");

    const granted = await fetch(handoffUrl, {
      redirect: "manual",
      headers: { Cookie: dashboardCookie },
    });
    assert.equal(granted.status, 302);
    const launchUrl = new URL(granted.headers.get("location"));
    assert.match(launchUrl.pathname, /^\/browser-handoff\//);

    const redeem = await fetch(launchUrl, { redirect: "manual" });
    assert.equal(redeem.status, 302);
    assert.equal(redeem.headers.get("location"), sitePath);
    const siteCookie = cookiePair(redeem);
    assert.ok(siteCookie, "browser handoff must issue site owner cookie");

    const page = await fetch(`${sites}${sitePath}`, {
      redirect: "manual",
      headers: { Cookie: siteCookie },
    });
    assert.equal(page.status, 200, `logged-in owner must open unbound ${sitePath}`);
    assert.equal(page.headers.get("cache-control"), "private, no-cache");
    return page;
  };

  await openAsVisitor("/sites/p699-d1-public/");
  await openAsVisitor("/sites/p699-d1-password/");

  const login = await fetch(`${dash}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: DASHBOARD_PASSWORD }),
  });
  assert.equal(login.status, 200);
  const dashboardCookie = cookiePair(login);
  assert.ok(dashboardCookie, "dashboard login must set session cookie");
  const { token } = await login.json();
  const auth = { Authorization: `Bearer ${token}` };

  // Logged-in owner browser opens both public and password websites even while Host is unbound.
  assert.match(await (await openAsLoggedInOwner("/sites/p699-d1-public/", dashboardCookie)).text(), /P699 D1 public page/);
  assert.match(await (await openAsLoggedInOwner("/sites/p699-d1-password/", dashboardCookie)).text(), /P699 D1 password page/);

  const readAccount = async (query = "") => {
    const response = await fetch(`${dash}/dev/preferences/account${query}`, { headers: auth });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };

  // 2. Bound again on the Cloud: ?sync=1 restores the summary and sharing works.
  cloud.state = "bound";
  const rebound = await readAccount("?sync=1");
  assert.equal(rebound.account.bound, true);
  assert.equal(rebound.sync_error, undefined);
  assert.equal((await fetch(`${sites}/sites/p699-d1-public/`, { redirect: "manual" })).status, 200);

  // 3. Deleted in the App / on the web: opening Host Preferences (?sync=1) unbinds and pauses sharing for visitors.
  cloud.state = "unbound";
  const deleted = await readAccount("?sync=1");
  assert.equal(deleted.account.bound, false);
  assert.equal(identity().bound_user_id, undefined);
  await openAsVisitor("/sites/p699-d1-public/");
  // The password session is not account-sourced and stays valid.
  assert.equal((await readAccount()).account.bound, false);

  // 4. Cloud offline: the summary stays, HTTP 200 with sync_error, sharing unchanged.
  cloud.state = "bound";
  await readAccount("?sync=1");
  servers.pop().close();
  cloudServer.closeAllConnections?.();
  await delay(100);
  const offline = await readAccount("?sync=1");
  assert.equal(offline.account.bound, true);
  assert.equal(offline.sync_error.code, "cloud_unreachable");
  assert.equal(identity().bound_user_id, BOUND.bound_user_id);
  assert.equal((await fetch(`${sites}/sites/p699-d1-public/`, { redirect: "manual" })).status, 200);
  await stopHost(first);
});

test("P699 D1 Host Preferences opens with a silent background sync", () => {
  const source = readFileSync(join(repoRoot, "dev/client/web-chat/src/oysterun/surfaces/settings/HostAccountSection.tsx"), "utf8");
  const effect = source.slice(source.indexOf("P699 D1"), source.indexOf("P699 D1") + 1200);
  assert.match(effect, /'\/dev\/preferences\/account\?sync=1'/);
  assert.match(effect, /cloudRegistered === false/);
  assert.match(effect, /result\.sync_error/);
  assert.doesNotMatch(effect, /showOysterunShellNotice/, "the background check never shows a notice");
});
