// P792 (Owner 2026-12-10 A): opening a file of a protected website directly in the browser (a .png link from Chat)
// gets the same Owner handoff as a page; the signed-in Owner sees the file. Embedded requests (<img>, fetch) keep
// their plain 401. Not signed in: the password page (back to the exact file afterwards) or the Owner login-required
// page; the P744 attempt cookie stops a loop. Runs a real Host (P744 method) with an owner_only and a password website.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(hostServiceDir, "..");

// ── Real Host ──────────────────────────────────────────────

const tempHome = mkdtempSync(join(tmpdir(), "oysterun-p792-"));
const configDir = join(tempHome, ".oysterun");
const browseRoot = join(tempHome, "browse");
const logPath = join(tempHome, "host.log");
const SITE_PASSWORD = "p792-site-password";
const DASHBOARD_PASSWORD = "p792-dashboard-password";
const HTML = "<!doctype html><title>P792</title><p>P792 website page.</p>";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(56, 7)]);
const FILE = "圖 1.png";
function site(agentId, access) {
  const folder = join(browseRoot, agentId);
  const root = join(folder, ".oysterun", "site");
  mkdirSync(join(root, "img"), { recursive: true });
  writeFileSync(join(folder, ".oysterun", "config.json"), `${JSON.stringify({ web: { access } }, null, 2)}\n`);
  if (access === "password") {
    writeFileSync(join(folder, ".oysterun", "local.json"), `${JSON.stringify({ web: { password: SITE_PASSWORD } }, null, 2)}\n`);
  }
  writeFileSync(join(root, "index.html"), HTML);
  writeFileSync(join(root, "img", FILE), PNG);
}
site("p792-owner", "owner_only");
site("p792-private", "password");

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
  const { writeConfig, writeAccountBindingSummary } = await import("./config.mjs?p792");
  const { hashDashboardPassword } = await import("./dashboard-password.mjs?p792");
  writeConfig({
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword(DASHBOARD_PASSWORD),
    default_browse_path: browseRoot,
  });
  writeAccountBindingSummary({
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

// Node's fetch adds its own Sec-Fetch-Mode (cors), so the website requests that must look like a browser go through
// node:http with exactly the given headers.
import { request as httpRequest } from "node:http";
function raw(url, headers = {}) {
  const target = new URL(url);
  return new Promise((done, fail) => {
    httpRequest({ host: target.hostname, port: target.port, path: `${target.pathname}${target.search}`, method: "GET", headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const body = Buffer.concat(chunks);
        const header = (name) => {
          const value = res.headers[name.toLowerCase()];
          return value === undefined ? null : Array.isArray(value) ? value.join(", ") : String(value);
        };
        done({ status: res.statusCode, headers: { get: header }, text: async () => body.toString("utf8"), arrayBuffer: async () => body });
      });
    }).on("error", fail).end();
  });
}

// The browser's own headers for typing or clicking a .png link (Chrome sends Dest "document" for a top-level file;
// the rule does not depend on it), and for the same file inside a page.
const NAVIGATE_IMAGE = { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "image", "Sec-Fetch-Site": "cross-site", Accept: "image/avif,image/webp,*/*" };
const NAVIGATE_DOCUMENT = { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document", Accept: "text/html,application/xhtml+xml,*/*;q=0.8" };
const EMBEDDED_IMG = { "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "image", Accept: "image/avif,image/webp,*/*" };
const EMBEDDED_FETCH = { "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty", Accept: "*/*" };
const filePath = (agent) => `/sites/${agent}/img/${encodeURIComponent(FILE)}?v=a%20b&lang=%E4%B8%AD`;
const merge = (...cookies) => cookies.filter(Boolean).join("; ");

async function ownerHandoff(first) {
  assert.equal(first.status, 302);
  const start = new URL(first.headers.get("location"));
  assert.equal(start.origin, dash);
  assert.equal(start.pathname, "/site-owner-handoff");
  assert.match(first.headers.get("set-cookie") || "", /^oysterun_site_handoff_attempt=1; Path=\/sites\/p792-[a-z]+\/; Max-Age=20/);
  const issued = await get(start.href, { Cookie: owner.cookie });
  assert.equal(issued.status, 302);
  const signedIn = await raw(issued.headers.get("location"));
  assert.equal(signedIn.status, 302);
  return { target: start.searchParams.get("target"), back: signedIn.headers.get("location"), cookie: cookieOf(signedIn) };
}

for (const agent of ["p792-private", "p792-owner"]) {
  test(`${agent}: a top-level .png opens through the Owner handoff and comes back as the file (200)`, async () => {
    for (const headers of [NAVIGATE_IMAGE, NAVIGATE_DOCUMENT]) {
      const first = await raw(`${sites}${filePath(agent)}`, headers);
      const { target, back, cookie } = await ownerHandoff(first);
      assert.equal(target, filePath(agent), "the exact file, query and encoding");
      assert.equal(back, filePath(agent));
      const file = await raw(`${sites}${back}`, { ...headers, Cookie: cookie });
      assert.equal(file.status, 200);
      assert.equal(file.headers.get("content-type"), "image/png");
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), PNG);
    }
  });

  test(`${agent}: an embedded image or fetch of the same file keeps the plain 401, no handoff`, async () => {
    for (const headers of [EMBEDDED_IMG, EMBEDDED_FETCH, { Accept: "image/webp,*/*" }, {}]) {
      const response = await raw(`${sites}${filePath(agent)}`, headers);
      assert.equal(response.status, 401, JSON.stringify(headers));
      assert.equal(response.headers.get("location"), null);
      assert.match(await response.text(), agent === "p792-owner" ? /^Owner login required/ : /^Website password required/);
    }
  });
}

test("a browser without fetch metadata is a navigation only when it accepts HTML", async () => {
  const html = await raw(`${sites}${filePath("p792-private")}`, { Accept: "text/html,*/*;q=0.8" });
  assert.equal(html.status, 302);
  assert.equal(new URL(html.headers.get("location")).pathname, "/site-owner-handoff");
  const iframe = await raw(`${sites}${filePath("p792-private")}`, { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "iframe" });
  assert.equal(iframe.status, 302, "a navigation in the App's website view is also a navigation");
});

test("password website, not the Owner: the password page, then back to the exact file", async () => {
  const first = await raw(`${sites}${filePath("p792-private")}`, NAVIGATE_IMAGE);
  const attempt = cookieOf(first);
  const start = new URL(first.headers.get("location"));
  const anonymous = await get(start.href);
  assert.equal(anonymous.status, 302, "no Dashboard sign-in: back to the file");
  assert.equal(anonymous.headers.get("location"), `${sites}${filePath("p792-private")}`);
  const loginRedirect = await raw(anonymous.headers.get("location"), { ...NAVIGATE_IMAGE, Cookie: attempt });
  assert.equal(loginRedirect.status, 302, "no plain 401");
  const loginUrl = new URL(loginRedirect.headers.get("location"), sites);
  assert.equal(loginUrl.pathname, "/sites/p792-private/__login");
  assert.equal(loginUrl.searchParams.get("next"), filePath("p792-private"));
  assert.match(loginRedirect.headers.get("set-cookie") || "", /oysterun_site_handoff_attempt=; .*Max-Age=0/, "the attempt is cleared");
  const page = await raw(loginUrl.href, NAVIGATE_DOCUMENT);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /password/i);
  const signIn = await fetch(`${sites}/sites/p792-private/__auth`, {
    method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password: SITE_PASSWORD, next: loginUrl.searchParams.get("next") }).toString(),
  });
  assert.equal(signIn.status, 302);
  assert.equal(signIn.headers.get("location"), filePath("p792-private"), "back to the exact file");
  const file = await raw(`${sites}${signIn.headers.get("location")}`, { ...NAVIGATE_IMAGE, Cookie: cookieOf(signIn) });
  assert.equal(file.status, 200);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), PNG);
});

test("owner_only website, not the Owner: the login-required page, not plain text; no loop", async () => {
  const first = await raw(`${sites}${filePath("p792-owner")}`, NAVIGATE_IMAGE);
  const attempt = cookieOf(first);
  const back = await get(first.headers.get("location"));
  assert.equal(back.status, 302);
  const page = await raw(back.headers.get("location"), { ...NAVIGATE_IMAGE, Cookie: attempt });
  assert.equal(page.status, 401);
  assert.match(page.headers.get("content-type") || "", /text\/html/);
  assert.match(await page.text(), /Owner Login Required/);
  assert.match(page.headers.get("set-cookie") || "", /oysterun_site_handoff_attempt=; .*Max-Age=0/);
  // With the attempt still present, a second open does not start another handoff (no loop).
  const again = await raw(`${sites}${filePath("p792-owner")}`, { ...NAVIGATE_IMAGE, Cookie: merge(attempt) });
  assert.equal(again.status, 401);
  await again.arrayBuffer();
});

test("source: the rule is Sec-Fetch-Mode navigate (Accept text/html only without metadata), not Sec-Fetch-Dest", () => {
  const server = readFileSync(join(hostServiceDir, "server.mjs"), "utf8");
  const rule = server.slice(server.indexOf("function isSiteBrowserNavigation"), server.indexOf("}\n", server.indexOf("function isSiteBrowserNavigation")));
  assert.match(rule, /headers\["sec-fetch-mode"\]/);
  assert.match(rule, /if \(mode\) return mode === "navigate";/);
  assert.doesNotMatch(rule, /sec-fetch-dest/);
  assert.match(server, /const wantsDocument = isDocumentLikeDeliverablePath\(\s*rawRelativePath,\s*path\s*\) \|\| isSiteBrowserNavigation\(req\.headers\);/);
  // Only the Owner handoff start takes any file; the website view (/api/browser/handoff) still opens only pages.
  assert.equal((server.match(/resolveBrowserHandoffTarget\(rawTarget, \{ anyFile: true \}\)/g) || []).length, 1);
  assert.match(server, /if \(!anyFile && !isDocumentLikeDeliverablePath\(route\.rawRelativePath, pathname\)\)/);
});

test("the website view (/api/browser/handoff) still refuses a file that is not a page", async () => {
  const response = await fetch(`${dash}/api/browser/handoff`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner.token}` },
    body: JSON.stringify({ target: filePath("p792-private") }),
  });
  assert.notEqual(response.status, 200);
  await response.arrayBuffer();
});
