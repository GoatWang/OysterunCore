// P744 (Owner 2026-12-04/05): websites are served only on their own origin (the websites-only port here; the
// Managed <name>--sites names in the unit cases), never accept the Dashboard sign-in there, the Dashboard keeps only
// the redirect and the Owner handoff, and a cookie-only request that changes something must come from the Dashboard
// origin itself (C1). Runs a real Host (P052 method) with an owner_only, a password and a public website.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  SITE_FRAME_BRIDGE_MESSAGE,
  dashboardOriginForSiteRequest,
  isCookieMutationAllowed,
  listSiteOrigins,
  readSiteFrameLinkTarget,
  resolveSitePort,
  siteOriginForDashboardRequest,
  websitesOriginForManagedOrigin,
} from "./site-origin.mjs";
import { renderManagedFrpcToml } from "./frp-agent.mjs";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(hostServiceDir, "..");

// ── Pure rules ─────────────────────────────────────────────

const ROUTE = {
  managed_hostname: "h-abcdefgh234567ab.tunnel.oysterun.com",
  custom_hostname: "demo-host.tunnel.oysterun.com",
};
const BOTH_ACTIVE = { managed: true, custom: true };

test("P744 websites origin for a Dashboard request: own --sites name, websites port, or none", () => {
  const origin = (hostHeader, extra = {}) =>
    siteOriginForDashboardRequest({
      hostHeader, routeNames: ROUTE, sitesProxyActive: BOTH_ACTIVE, siteListening: true, sitePort: 8803, ...extra,
    });
  assert.equal(origin("demo-host.tunnel.oysterun.com"), "https://demo-host--sites.tunnel.oysterun.com");
  assert.equal(origin("h-abcdefgh234567ab.tunnel.oysterun.com"), "https://h-abcdefgh234567ab--sites.tunnel.oysterun.com");
  assert.equal(origin("localhost:8802"), "http://localhost:8803");
  assert.equal(origin("127.0.0.1:8802"), "http://127.0.0.1:8803");
  assert.equal(origin("192.168.0.5:8802"), "http://192.168.0.5:8803");
  assert.equal(origin("[::1]:8802"), "http://[::1]:8803");
  assert.equal(origin("dev-host.local:8802"), "http://dev-host.local:8803");
  // The user's own domain: the Managed websites address (Owner Q-A2 A).
  assert.equal(origin("oysterun.example.com"), "https://demo-host--sites.tunnel.oysterun.com");
  // Not available now: an explanation, never the old shared origin.
  assert.equal(origin("demo-host.tunnel.oysterun.com", { sitesProxyActive: { managed: true, custom: false } }), null);
  assert.equal(origin("localhost:8802", { siteListening: false }), null);
  assert.equal(origin("oysterun.example.com", { sitesProxyActive: { managed: false, custom: false } }), null);
  assert.equal(origin("demo-host.tunnel.oysterun.com", { routeNames: null }), null, "no route yet");
  assert.equal(origin("bad host/"), null);
});

test("P744 Dashboard origin for a websites request: only this Host's own websites names", () => {
  const origin = (hostHeader, localPort = 8803) =>
    dashboardOriginForSiteRequest({ hostHeader, routeNames: ROUTE, port: 8802, sitePort: 8803, localPort });
  assert.equal(origin("demo-host--sites.tunnel.oysterun.com"), "https://demo-host.tunnel.oysterun.com");
  assert.equal(origin("h-abcdefgh234567ab--sites.tunnel.oysterun.com"), "https://h-abcdefgh234567ab.tunnel.oysterun.com");
  assert.equal(origin("other--sites.tunnel.oysterun.com"), null, "another Host's name is not a parent");
  assert.equal(origin("localhost:8803"), "http://localhost:8802");
  assert.equal(origin("192.168.0.5:8803"), "http://192.168.0.5:8802");
  // The user's own domain on the websites port: its Oysterun page is the same name on the Host port (Verifier D2).
  assert.equal(origin("oysterun.example.com:8803"), "http://oysterun.example.com:8802");
  assert.equal(origin("localhost:8802", 8803), null, "Host header naming another port");
});

test("P744 websites names: 32-character custom name plus --sites; link sharing uses the websites origin", () => {
  const longName = `l${"a".repeat(30)}z`;
  assert.equal(longName.length, 32);
  const toml = renderManagedFrpcToml({
    deviceId: "host-1", localPort: 8802, sitePort: 8803, connectorCredential: "c", connectorInstanceId: "i-1",
    routeToken: "abcdefgh234567ab", customHostname: `${longName}.tunnel.oysterun.com`, trustedCaFile: "/ca.pem",
  });
  const proxies = toml.split("[[proxies]]").slice(1).map((block) => ({
    name: /name = "([^"]+)"/.exec(block)[1], subdomain: /subdomain = "([^"]+)"/.exec(block)[1],
    port: Number(/localPort = (\d+)/.exec(block)[1]),
  }));
  assert.deepEqual(proxies, [
    { name: "bootstrap", subdomain: "h-abcdefgh234567ab", port: 8802 },
    { name: "custom", subdomain: longName, port: 8802 },
    { name: "sites", subdomain: "h-abcdefgh234567ab--sites", port: 8803 },
    { name: "custom-sites", subdomain: `${longName}--sites`, port: 8803 },
  ]);
  assert.ok(`${longName}--sites`.length <= 63, "a DNS label");
  const withoutSites = renderManagedFrpcToml({
    deviceId: "host-1", localPort: 8802, connectorCredential: "c", connectorInstanceId: "i-1",
    routeToken: "abcdefgh234567ab", trustedCaFile: "/ca.pem",
  });
  assert.doesNotMatch(withoutSites, /sites/);
  assert.equal(websitesOriginForManagedOrigin("https://demo-host.tunnel.oysterun.com"), "https://demo-host--sites.tunnel.oysterun.com");
  assert.deepEqual(
    listSiteOrigins({ routeNames: ROUTE, sitesProxyActive: { managed: true, custom: false }, siteListening: true, sitePort: 8803 }),
    ["https://h-abcdefgh234567ab--sites.tunnel.oysterun.com", "http://localhost:8803", "http://127.0.0.1:8803"]
  );
});

test("P744 websites port setting (none set: allocated by site-port.mjs)", () => {
  assert.equal(resolveSitePort({ envValue: undefined, configValue: undefined, port: 8802 }), null);
  assert.equal(resolveSitePort({ envValue: undefined, configValue: 9100, port: 8802 }), 9100);
  assert.equal(resolveSitePort({ envValue: "9200", configValue: 9100, port: 8802 }), 9200);
  assert.throws(() => resolveSitePort({ envValue: "8802", configValue: undefined, port: 8802 }), /differ/);
  assert.throws(() => resolveSitePort({ envValue: "x", configValue: undefined, port: 8802 }), /OYSTERUN_SITE_PORT/);
});

test("P744 C1: cookie-only changes only from the page's own origin", () => {
  const allowed = (method, headers, cookie = true) =>
    isCookieMutationAllowed({ method, headers: { host: "demo-host.tunnel.oysterun.com", "x-forwarded-proto": "https", ...headers }, dashboardCookiePresent: cookie });
  assert.equal(allowed("POST", { origin: "https://demo-host.tunnel.oysterun.com" }), true);
  assert.equal(allowed("POST", { origin: "https://demo-host--sites.tunnel.oysterun.com" }), false, "websites address");
  assert.equal(allowed("POST", { origin: "https://someone.tunnel.oysterun.com" }), false, "another Host's page");
  assert.equal(allowed("POST", {}), false, "no Origin");
  assert.equal(allowed("DELETE", { origin: "null" }), false, "sandboxed page");
  assert.equal(allowed("PUT", { origin: "https://evil.example", authorization: "Bearer x" }), true, "Bearer is not sent by a page that has none");
  assert.equal(allowed("POST", { origin: "https://evil.example" }, false), true, "no cookie: authentication decides");
  assert.equal(allowed("GET", { origin: "https://evil.example" }), true);
  assert.equal(allowed("POST", { origin: "http://demo-host.tunnel.oysterun.com" }), false, "scheme differs");
  const local = (origin) =>
    isCookieMutationAllowed({ method: "POST", headers: { host: "localhost:8802", origin }, dashboardCookiePresent: true });
  assert.equal(local("http://localhost:8802"), true);
  assert.equal(local("http://localhost:8803"), false, "websites port: cookies do not separate ports");
});

test("P744 frame bridge link rules (App only, navigation only)", () => {
  const read = (href) => readSiteFrameLinkTarget(href, "https://demo-host--sites.t.example/sites/a/", "https://demo-host.t.example");
  assert.equal(read("https://demo-host--sites.t.example/sites/b/"), null);
  assert.deepEqual(read("https://demo-host.t.example/app/sessions?x=1#y"), { kind: "app", path: "/app/sessions?x=1#y" });
  assert.equal(read("https://demo-host.t.example/sites/b/"), null);
  assert.deepEqual(read("https://example.com/page"), { kind: "outside", href: "https://example.com/page" });
  assert.equal(read("mailto:a@example.com"), null);
  assert.equal(read("javascript:alert(1)"), null);
});

// ── Real Host ──────────────────────────────────────────────

const tempHome = mkdtempSync(join(tmpdir(), "oysterun-p744-"));
const configDir = join(tempHome, ".oysterun");
const browseRoot = join(tempHome, "browse");
const logPath = join(tempHome, "host.log");
const SITE_PASSWORD = "p744-site-password";
const DASHBOARD_PASSWORD = "p744-dashboard-password";
const HTML = "<!doctype html><title>P744</title><p>P744 website page.</p>";

function site(agentId, access) {
  const folder = join(browseRoot, agentId);
  const root = join(folder, ".oysterun", "site");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(folder, ".oysterun", "config.json"), `${JSON.stringify({ web: { access } }, null, 2)}\n`);
  if (access === "password") {
    writeFileSync(join(folder, ".oysterun", "local.json"), `${JSON.stringify({ web: { password: SITE_PASSWORD } }, null, 2)}\n`);
  }
  writeFileSync(join(root, "index.html"), HTML);
  writeFileSync(join(root, "logo.png"), Buffer.alloc(64, 7));
}
site("p744-owner", "owner_only");
site("p744-private", "password");
site("p744-public", "public");

const delay = (ms) => new Promise((done) => setTimeout(done, ms));
async function reservePort() {
  const server = createServer();
  await new Promise((done, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", done); });
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}

async function writeHostConfig() {
  mkdirSync(configDir, { recursive: true });
  const original = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  const { writeConfig, writeCloudIdentity } = await import("./config.mjs?p744");
  const { hashDashboardPassword } = await import("./dashboard-password.mjs?p744");
  writeConfig({
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword(DASHBOARD_PASSWORD),
    default_browse_path: browseRoot,
  });
  writeCloudIdentity({
    backend_url: "http://127.0.0.1:1",
    host_id: "test-p744-host",
    device_token: "synthetic-p744-device-token",
    bound_provider: "google",
    bound_user_id: "test-owner",
    bound_email_display: "test@example.com",
    claimed_at: "2026-12-12T00:00:00Z",
  });
  if (original === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = original;
}
await writeHostConfig();

const children = [];
async function startHost({ port, sitePort, log }) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith("OYSTERUN_")) env[key] = value;
  Object.assign(env, {
    HOME: tempHome, OYSTERUN_CONFIG_DIR: configDir, OYSTERUN_PORT: String(port), OYSTERUN_SITE_PORT: String(sitePort),
    OYSTERUN_REPO_ROOT: repoRoot, OYSTERUN_BOUNDARY_TEST: "1", OYSTERUN_DEFAULT_BROWSE_PATH: browseRoot,
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
  });
  const logHandle = openSync(log, "a");
  const child = spawn(process.execPath, ["server.mjs"], { cwd: hostServiceDir, env, stdio: ["ignore", logHandle, logHandle] });
  closeSync(logHandle);
  children.push(child);
  const deadline = Date.now() + 30_000;
  for (;;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch {}
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(`Host did not start:\n${readFileSync(log, "utf8")}`);
    await delay(100);
  }
}

test.after(async () => {
  for (const child of children) {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      for (let i = 0; i < 100 && child.exitCode === null; i++) await delay(50);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  }
  rmSync(tempHome, { recursive: true, force: true });
});

const port = await reservePort();
const sitePort = await reservePort();
await startHost({ port, sitePort, log: logPath });
const dash = `http://127.0.0.1:${port}`;
const sites = `http://127.0.0.1:${sitePort}`;
// Wait for the websites port too (it listens beside the Host port).
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`${sites}/health`)).ok) break; } catch {}
  await delay(50);
}

const get = (url, headers = {}) => fetch(url, { redirect: "manual", headers });
const cookieOf = (response) => (response.headers.get("set-cookie") || "").split(";")[0];

async function dashboardLogin() {
  const response = await fetch(`${dash}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: DASHBOARD_PASSWORD }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  const { token } = await response.json();
  return { token, cookie: cookieOf(response) };
}
const owner = await dashboardLogin();

test("P744 Dashboard /sites is only a redirect to the websites port (GET 302, POST 307), keeping path and query", async () => {
  const page = await get(`${dash}/sites/p744-public/index.html?x=1`);
  assert.equal(page.status, 302);
  assert.equal(page.headers.get("location"), `${sites}/sites/p744-public/index.html?x=1`);
  const form = await fetch(`${dash}/sites/p744-private/__auth`, {
    method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: owner.cookie, Origin: dash },
    body: "password=x",
  });
  assert.equal(form.status, 307);
  assert.equal(form.headers.get("location"), `${sites}/sites/p744-private/__auth`);
  // Through localhost the websites port keeps the same name.
  const named = await get(`http://localhost:${port}/sites/p744-public/`);
  assert.equal(named.headers.get("location"), `http://localhost:${sitePort}/sites/p744-public/`);
  const handoff = await get(`${dash}/browser-handoff/abc`);
  assert.equal(handoff.headers.get("location"), `${sites}/browser-handoff/abc`);
  // The Owner cookie no longer opens a website on the Dashboard origin.
  const owned = await get(`${dash}/sites/p744-owner/`, { Cookie: owner.cookie });
  assert.equal(owned.status, 302);
});

test("P744 own domain without a Managed name (Owner Q-G1 A): explanation page with the websites port address", async () => {
  const { request } = await import("node:http");
  const response = await new Promise((done, fail) => {
    request({ host: "127.0.0.1", port, path: "/sites/p744-public/page.html?x=1", headers: { Host: "oysterun.example.com" } }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => done({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    }).on("error", fail).end();
  });
  assert.equal(response.status, 503);
  assert.match(response.body, /websites_address_unavailable/);
  assert.ok(response.body.includes(`http://oysterun.example.com:${sitePort}/sites/p744-public/page.html?x=1`), "websites port address");
  assert.doesNotMatch(response.body, /P744 website page/);
});

test("P744 websites port: only /sites, /browser-handoff and /health; no CORS; Dashboard routes 404", async () => {
  const health = await get(`${sites}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok", surface: "websites" });
  for (const path of ["/app", "/app/", "/auth/status", "/api/browser/handoff", "/_matrix/client/versions", "/dev/preferences", "/static/x.js"]) {
    const response = await get(`${sites}${path}`, { Cookie: owner.cookie, Authorization: `Bearer ${owner.token}` });
    assert.equal(response.status, 404, path);
    await response.arrayBuffer();
  }
  const page = await get(`${sites}/sites/p744-public/`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("access-control-allow-origin"), null);
});

test("P744 the Dashboard sign-in never counts on the websites port (cookie or Bearer)", async () => {
  for (const headers of [{ Cookie: owner.cookie }, { Authorization: `Bearer ${owner.token}` }]) {
    const image = await get(`${sites}/sites/p744-owner/logo.png`, headers);
    assert.equal(image.status, 401, JSON.stringify(Object.keys(headers)));
    await image.arrayBuffer();
    const blocked = await get(`${sites}/sites/p744-owner/`, { ...headers, Cookie: `${headers.Cookie ? `${headers.Cookie}; ` : ""}oysterun_site_handoff_attempt=1` });
    assert.equal(blocked.status, 401);
    assert.match(await blocked.text(), new RegExp(`href="${dash.replace(/[.]/g, "\\.")}/app"`), "Open Oysterun goes to the Dashboard");
  }
});

test("P744 auto handoff (Q-A3 B): protected page -> Dashboard -> one-time code -> website sign-in -> page", async () => {
  const first = await get(`${sites}/sites/p744-owner/?q=1#part`);
  assert.equal(first.status, 302);
  const start = new URL(first.headers.get("location"));
  assert.equal(start.origin, dash);
  assert.equal(start.pathname, "/site-owner-handoff");
  assert.equal(start.searchParams.get("target"), "/sites/p744-owner/?q=1");
  const attempt = cookieOf(first);
  assert.match(attempt, /^oysterun_site_handoff_attempt=1$/);
  assert.match(first.headers.get("set-cookie"), /Path=\/sites\/p744-owner\//);

  // Signed-in Owner: a one-time code on the websites port.
  const issued = await get(start.href, { Cookie: owner.cookie });
  assert.equal(issued.status, 302);
  const launch = new URL(issued.headers.get("location"));
  assert.equal(launch.origin, sites);
  assert.match(launch.pathname, /^\/browser-handoff\//);
  const signedIn = await get(launch.href);
  assert.equal(signedIn.status, 302);
  assert.equal(signedIn.headers.get("location"), "/sites/p744-owner/?q=1");
  const siteCookie = cookieOf(signedIn);
  assert.match(siteCookie, /^oysterun_deliverable_token=/);
  const again = await get(launch.href);
  assert.equal(again.status, 410, "single use");
  await again.arrayBuffer();

  const page = await get(`${sites}/sites/p744-owner/?q=1`, { Cookie: siteCookie });
  assert.equal(page.status, 200);
  const body = await page.text();
  assert.ok(body.startsWith(HTML), "the page itself is unchanged");
  assert.ok(body.includes(SITE_FRAME_BRIDGE_MESSAGE) && body.includes(JSON.stringify(dash)), "frame bridge for this Dashboard");
  assert.doesNotMatch(body, new RegExp(owner.token), "no sign-in in the page");

  // Not signed in: back to the page, where the attempt cookie stops a loop.
  const anonymous = await get(start.href);
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.get("location"), `${sites}/sites/p744-owner/?q=1`);
  const loginPage = await get(`${sites}/sites/p744-owner/?q=1`, { Cookie: attempt });
  assert.equal(loginPage.status, 401);
  await loginPage.arrayBuffer();
});

test("P744 password website: Owner handoff first, otherwise its own password page on the websites port", async () => {
  const first = await get(`${sites}/sites/p744-private/`);
  assert.equal(first.status, 302);
  assert.equal(new URL(first.headers.get("location")).pathname, "/site-owner-handoff");
  const withAttempt = await get(`${sites}/sites/p744-private/`, { Cookie: cookieOf(first) });
  assert.equal(withAttempt.status, 302);
  assert.match(withAttempt.headers.get("location"), /^\/sites\/p744-private\/__login\?next=/);
  const login = await fetch(`${sites}/sites/p744-private/__auth`, {
    method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password: SITE_PASSWORD, next: "/sites/p744-private/" }).toString(),
  });
  assert.equal(login.status, 302);
  const visitor = await get(`${sites}/sites/p744-private/logo.png`, { Cookie: cookieOf(login) });
  assert.equal(visitor.status, 200);
  await visitor.arrayBuffer();
});

test("P744 website view API: handoff launch on the websites port; site status from the Host", async () => {
  const handoff = await fetch(`${dash}/api/browser/handoff`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner.token}` },
    body: JSON.stringify({ target: "/sites/p744-owner/" }),
  });
  assert.equal(handoff.status, 200);
  const data = await handoff.json();
  assert.equal(new URL(data.launch_url).origin, sites);
  assert.equal(data.target_path, "/sites/p744-owner/");
  const status = async (target) => {
    const response = await fetch(`${dash}/api/browser/site-status`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({ target }),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.deepEqual(await status("/sites/p744-owner/"), { available: true, status: 200 });
  assert.deepEqual(await status("/sites/p744-owner/missing.html"), { available: false, status: 404 });
  assert.deepEqual(await status("/sites/nope/"), { available: false, status: 404 });
  const health = await (await fetch(`${dash}/health`)).json();
  assert.deepEqual(health.site_origins, [`http://localhost:${sitePort}`, `http://127.0.0.1:${sitePort}`]);
  assert.ok(!health.host_origins.some((origin) => origin.endsWith(`:${sitePort}`)), "websites addresses are not App addresses");
});

test("P744 C1 on the real Host: a website page cannot send a change with the Owner cookie", async () => {
  const post = (headers, body = JSON.stringify({ target: "/sites/p744-public/" })) =>
    fetch(`${dash}/api/browser/handoff`, { method: "POST", redirect: "manual", headers: { Cookie: owner.cookie, ...headers }, body });
  const fromSite = await post({ Origin: sites, "Content-Type": "text/plain" });
  assert.equal(fromSite.status, 403);
  assert.equal((await fromSite.json()).code, "cross_origin_request_refused");
  const noOrigin = await post({ "Content-Type": "application/json" });
  assert.equal(noOrigin.status, 403);
  await noOrigin.arrayBuffer();
  const logout = await fetch(`${dash}/auth/logout`, { method: "POST", headers: { Cookie: owner.cookie, Origin: sites } });
  assert.equal(logout.status, 403, "the Owner stays signed in");
  await logout.arrayBuffer();
  const fromDashboard = await post({ Origin: dash, "Content-Type": "application/json" });
  assert.equal(fromDashboard.status, 200);
  await fromDashboard.arrayBuffer();
  const bearer = await fetch(`${dash}/api/browser/handoff`, {
    method: "POST",
    headers: { Authorization: `Bearer ${owner.token}`, Origin: "capacitor://localhost", "Content-Type": "application/json" },
    body: JSON.stringify({ target: "/sites/p744-public/" }),
  });
  assert.equal(bearer.status, 200, "the App start screen and CLI use Bearer");
  await bearer.arrayBuffer();
  const status = await fetch(`${dash}/auth/status`, { headers: { Cookie: owner.cookie } });
  assert.equal(status.status, 200, "GET is unaffected");
  await status.arrayBuffer();
});

test("P744 websites port unavailable: explanation page, never the website on the Dashboard origin", async () => {
  const blocker = createServer();
  await new Promise((done) => blocker.listen(0, done));
  const busyPort = blocker.address().port;
  const secondPort = await reservePort();
  try {
    await startHost({ port: secondPort, sitePort: busyPort, log: join(tempHome, "host2.log") });
    const response = await get(`http://127.0.0.1:${secondPort}/sites/p744-public/`);
    assert.equal(response.status, 503);
    const body = await response.text();
    assert.match(body, /websites_address_unavailable/);
    assert.doesNotMatch(body, /P744 website page/);
    const api = await fetch(`http://127.0.0.1:${secondPort}/api/browser/handoff`, {
      method: "POST",
      headers: { Authorization: `Bearer ${(await (await fetch(`http://127.0.0.1:${secondPort}/auth/login`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: DASHBOARD_PASSWORD }),
      })).json()).token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ target: "/sites/p744-public/" }),
    });
    assert.equal(api.status, 503);
    assert.equal((await api.json()).code, "websites_address_unavailable");
  } finally {
    await new Promise((done) => blocker.close(done));
  }
});

test("P744 D1: Oysterun logout ends the normal-tab website sign-in; App-view and password sign-ins keep P675", async () => {
  const session = await dashboardLogin();
  const tabSignIn = async (agent) => {
    const start = await get(`${dash}/site-owner-handoff?target=${encodeURIComponent(`/sites/${agent}/`)}`, { Cookie: session.cookie });
    const launch = await get(start.headers.get("location"));
    return cookieOf(launch);
  };
  const tab = await tabSignIn("p744-owner");
  assert.equal((await get(`${sites}/sites/p744-owner/`, { Cookie: tab })).status, 200, "open while signed in");
  const viewer = await fetch(`${dash}/api/browser/handoff`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.token}` },
    body: JSON.stringify({ target: "/sites/p744-owner/" }),
  });
  const viewerCookie = cookieOf(await get((await viewer.json()).launch_url));
  const password = await fetch(`${sites}/sites/p744-private/__auth`, {
    method: "POST", redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password: SITE_PASSWORD, next: "/sites/p744-private/" }).toString(),
  });
  const passwordCookie = cookieOf(password);

  const logout = await fetch(`${dash}/auth/logout`, { method: "POST", headers: { Cookie: session.cookie, Origin: dash } });
  assert.equal(logout.status, 200);
  await logout.arrayBuffer();
  const after = await get(`${sites}/sites/p744-owner/`, { Cookie: tab });
  assert.equal(after.status, 302, "the tab's sign-in ended with the Oysterun sign-in");
  assert.match(after.headers.get("location"), /\/site-owner-handoff\?/);
  // C15: the handoff no longer signs in, so the Owner sees the login-required page; D3: it clears the attempt.
  const back = await get(after.headers.get("location"), { Cookie: session.cookie });
  assert.equal(back.status, 302);
  const page = await get(back.headers.get("location"), { Cookie: cookieOf(after) });
  assert.equal(page.status, 401);
  assert.match(await page.text(), /Owner Login Required/);
  assert.match(page.headers.get("set-cookie") || "", /oysterun_site_handoff_attempt=; .*Max-Age=0/);

  assert.equal((await get(`${sites}/sites/p744-owner/`, { Cookie: viewerCookie })).status, 200, "App-view sign-in keeps P675");
  assert.equal((await get(`${sites}/sites/p744-private/logo.png`, { Cookie: passwordCookie })).status, 200, "password sign-in keeps P675");
});

test("P744 D2: the login-required page links to the Oysterun page of the same name, never a relative /app", async () => {
  const { request } = await import("node:http");
  const body = await new Promise((done, fail) => {
    request({ host: "127.0.0.1", port: sitePort, path: "/sites/p744-owner/",
      headers: { Host: `oysterun.example.com:${sitePort}`, Cookie: "oysterun_site_handoff_attempt=1" } }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => done(Buffer.concat(chunks).toString()));
    }).on("error", fail).end();
  });
  assert.ok(body.includes(`href="http://oysterun.example.com:${port}/app"`), body.slice(0, 300));
  assert.doesNotMatch(body, /href="\/app"/);
});

test("P744 D1: the binding survives a restart (stored with the website sign-in)", async () => {
  const { WebsiteSessionStore } = await import("./website-session-store.mjs");
  const { DashboardSessionStore, dashboardSessionHash } = await import("./dashboard-session-store.mjs");
  const dir = mkdtempSync(join(tmpdir(), "oysterun-p744b-"));
  try {
    const dashboards = new DashboardSessionStore({ configDir: dir, log: {} });
    dashboards.set("dash-token", { issuedAtMs: Date.now() });
    const first = new WebsiteSessionStore({ configDir: dir });
    const site = { access: "owner_only" };
    const bound = first.create("a", { ...site, dashboardBinding: dashboardSessionHash("dash-token") });
    const free = first.create("a", site);
    // A restart: both stores read their files again.
    const restartedDashboards = new DashboardSessionStore({ configDir: dir, log: {} });
    restartedDashboards.activateRecovered({});
    const restarted = new WebsiteSessionStore({ configDir: dir });
    const active = { dashboardActive: (hash) => restartedDashboards.hasHash(hash) };
    assert.equal(restarted.verify(bound, "a", site, active), true);
    assert.equal(restarted.verify(free, "a", site, active), true);
    restartedDashboards.delete("dash-token");
    assert.equal(restarted.verify(bound, "a", site, active), false, "ends with its Dashboard sign-in");
    assert.equal(restarted.verify(free, "a", site, active), true, "an unbound sign-in is unaffected");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
