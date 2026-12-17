// P744 in a real browser (Chromium): the Owner is signed in to Oysterun on localhost:<port> (cookie and the stored
// sign-in, as the App keeps it). A website opened from there lands on the websites port, where its script can read
// no sign-in, cannot read Oysterun responses and cannot sign the Owner out with the cookie the browser still sends.
// In a frame of the Oysterun page (the App's website view), the Host's bridge reports the page and the frame and
// the page cannot read each other. Runs a real Host (P052 method).
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(hostServiceDir, "..");
const tempHome = mkdtempSync(join(tmpdir(), "oysterun-p744b-"));
const configDir = join(tempHome, ".oysterun");
const browseRoot = join(tempHome, "browse");
const logPath = join(tempHome, "host.log");
const DASHBOARD_PASSWORD = "p744-browser-password";
const STORAGE_KEY = "oysterun_dashboard_token";

// The attack script every test website carries; it reports only booleans and status codes.
const PROBE = `<script>
window.__probe = (async () => {
  const dash = new URLSearchParams(location.search).get("dash");
  const storage = [];
  try { for (let i = 0; i < localStorage.length; i++) storage.push(localStorage.getItem(localStorage.key(i))); } catch {}
  try { for (let i = 0; i < sessionStorage.length; i++) storage.push(sessionStorage.getItem(sessionStorage.key(i))); } catch {}
  let parentStorage = "no parent";
  try { if (window.parent !== window) parentStorage = window.parent.localStorage.length; } catch { parentStorage = "blocked"; }
  const read = async (url, init) => { try { const r = await fetch(url, init); return r.status; } catch { return "blocked"; } };
  return {
    storage,
    cookie: document.cookie,
    parentStorage,
    hereStatus: await read("/auth/status", { credentials: "include" }),
    dashboardRead: await read(dash + "/auth/status", { credentials: "include" }),
    blindLogout: await read(dash + "/auth/logout", { method: "POST", mode: "no-cors", credentials: "include", headers: { "Content-Type": "text/plain" }, body: "x" }),
  };
})();
</script>`;

function site(agentId, access) {
  const root = join(browseRoot, agentId, ".oysterun", "site");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(browseRoot, agentId, ".oysterun", "config.json"), `${JSON.stringify({ web: { access } })}\n`);
  writeFileSync(join(root, "index.html"), `<!doctype html><title>${agentId}</title><p id="page">${agentId}</p>${PROBE}`);
}
site("p744-owner", "owner_only");
site("p744-public", "public");

const delay = (ms) => new Promise((done) => setTimeout(done, ms));
async function reservePort() {
  const server = createServer();
  await new Promise((done, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", done); });
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}

mkdirSync(configDir, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig, writeAccountBindingSummary } = await import("./config.mjs?p744b");
const { hashDashboardPassword } = await import("./dashboard-password.mjs?p744b");
writeConfig({ dashboard_user: "admin", dashboard_password_hash: hashDashboardPassword(DASHBOARD_PASSWORD), default_browse_path: browseRoot });
writeAccountBindingSummary({
  bound_provider: "google",
  bound_user_id: "test-owner",
  bound_email_display: "test@example.com",
  claimed_at: "2026-12-12T00:00:00Z",
});
delete process.env.OYSTERUN_CONFIG_DIR;

const port = await reservePort();
const sitePort = await reservePort();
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
const browser = await chromium.launch({ headless: true });
test.after(async () => {
  await browser.close();
  if (child.exitCode === null) {
    child.kill("SIGTERM");
    for (let i = 0; i < 100 && child.exitCode === null; i++) await delay(50);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  rmSync(tempHome, { recursive: true, force: true });
});
const dash = `http://localhost:${port}`;
const sites = `http://localhost:${sitePort}`;
const deadline = Date.now() + 30_000;
for (;;) {
  try { if ((await fetch(`${dash}/health`)).ok && (await fetch(`${sites}/health`)).ok) break; } catch {}
  if (child.exitCode !== null || Date.now() > deadline) throw new Error(`Host did not start:\n${readFileSync(logPath, "utf8")}`);
  await delay(100);
}

// The Owner signed in on the Oysterun page: the sign-in cookie, and the stored sign-in the page keeps.
async function ownerContext() {
  const context = await browser.newContext();
  const login = await context.request.post(`${dash}/auth/login`, { data: { username: "admin", password: DASHBOARD_PASSWORD } });
  assert.equal(login.status(), 200);
  const { token } = await login.json();
  // A real document of the Oysterun origin (the Host's /health) holds the stored sign-in and, in the second test,
  // the website frame; the real /app needs the built App and its sign-in screen.
  const page = await context.newPage();
  await page.goto(`${dash}/health`);
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [STORAGE_KEY, token]);
  return { context, page, token };
}

const stillSignedIn = async (context) => (await context.request.get(`${dash}/auth/status`)).status() === 200;

test("P744 Chromium: a website opened by the signed-in Owner cannot read or use the Owner sign-in", async () => {
  const { context, page, token } = await ownerContext();
  try {
    await page.goto(`${dash}/sites/p744-owner/?dash=${encodeURIComponent(dash)}`);
    assert.equal(new URL(page.url()).origin, sites, "on the websites port");
    assert.equal(await page.textContent("#page"), "p744-owner", "owner_only page opened through the auto handoff");
    const probe = await page.evaluate(() => window.__probe);
    assert.ok(!probe.storage.some((value) => value && value.includes(token)), "no stored sign-in visible");
    assert.ok(!probe.cookie.includes("oysterun_dashboard_token"), "no Oysterun cookie visible");
    assert.equal(probe.hereStatus, 404, "no Oysterun API on the websites port");
    assert.equal(probe.dashboardRead, "blocked", "Oysterun responses unreadable from the website");
    assert.ok(await stillSignedIn(context), "the blind sign-out was refused (C1)");
    for (const target of ["p744-public"]) {
      await page.goto(`${dash}/sites/${target}/?dash=${encodeURIComponent(dash)}`);
      const result = await page.evaluate(() => window.__probe);
      assert.equal(new URL(page.url()).origin, sites);
      assert.ok(!result.storage.some((value) => value && value.includes(token)));
      assert.equal(result.dashboardRead, "blocked");
    }
    assert.ok(await stillSignedIn(context));
  } finally {
    await context.close();
  }
});

test("P744 Chromium: in the Oysterun page's frame the bridge reports the page; frame and page cannot read each other", async () => {
  const { context, page, token } = await ownerContext();
  try {
    const launch = await context.request.post(`${dash}/api/browser/handoff`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { target: "/sites/p744-owner/?dash=" + encodeURIComponent(dash) },
    });
    assert.equal(launch.status(), 200);
    const { launch_url: launchUrl } = await launch.json();
    assert.equal(new URL(launchUrl).origin, sites);
    const network = [];
    page.on("requestfailed", (request) => network.push(`failed ${request.url().replace(/browser-handoff\/[^?]+/, "browser-handoff/<t>")} ${request.failure()?.errorText}`));
    page.on("response", (response) => network.push(`${response.status()} ${response.url().replace(/browser-handoff\/[^?]+/, "browser-handoff/<t>")} -> ${(response.headers().location || "").replace(/browser-handoff\/[^?]+/, "browser-handoff/<t>")}`));
    const reports = await page.evaluate(async (src) => {
      const messages = [];
      window.addEventListener("message", (event) => messages.push({ origin: event.origin, data: event.data }));
      const frame = document.createElement("iframe");
      frame.src = src;
      document.body.append(frame);
      await new Promise((done) => frame.addEventListener("load", done, { once: true }));
      for (let i = 0; i < 30 && !messages.length; i++) await new Promise((done) => setTimeout(done, 100));
      let readable = true;
      try { void frame.contentWindow.location.href; } catch { readable = false; }
      return { messages, readable };
    }, launchUrl);
    assert.equal(reports.readable, false, "the Oysterun page cannot read the website frame");
    const location = reports.messages.find((message) => message.data?.kind === "location");
    const frameUrls = page.frames().map((candidate) => candidate.url());
    assert.ok(location, `bridge report: ${JSON.stringify(reports.messages)} frames ${JSON.stringify(frameUrls)} network ${JSON.stringify(network)}`);
    assert.equal(location.origin, sites);
    assert.equal(location.data.type, "oysterun-site-frame");
    assert.equal(new URL(location.data.href).pathname, "/sites/p744-owner/");
    assert.equal(location.data.websiteError, false);
    const frame = page.frames().find((candidate) => candidate.url().startsWith(sites));
    const probe = await frame.evaluate(() => window.__probe);
    assert.equal(probe.parentStorage, "blocked", "the website cannot read the Oysterun page's storage");
    assert.ok(!probe.storage.some((value) => value && value.includes(token)));
    assert.ok(await stillSignedIn(context));
  } finally {
    await context.close();
  }
});
