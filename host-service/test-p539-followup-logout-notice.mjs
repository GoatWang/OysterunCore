// P539 follow-up (Verifier 1, 2026-11-14): (1) a deliberate Logout must not show "Your dashboard session expired".
// P539's branch for a tab with no stored sign-in stored that notice after any Logout, so the next reload showed it.
// (2) On the expired login, the page's refused requests (the Sessions list poll) must not reopen the login: each
// reopening checked the Host restart state again, which disabled the password field and Log in button meanwhile, so an
// Enter could be dropped (the intermittent test-p539 failure). Real Host process, real built pages, real Chromium.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = dirname(fileURLToPath(import.meta.url));
assert.ok(
  existsSync(join(__dirname, "../dev/client/web-chat/dist/index.html")),
  "build the web chat first (the Host serves its dist)"
);
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p539-logout-notice-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
mkdirSync(browseRoot, { recursive: true });
let password = "p539-first-password";

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p539f=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p539f=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  device_id: "p539-followup-host",
  device_token: ["p539f", "auth", "credential"].join("-"),
  cloud_registration_state: "registered",
});
if (originalConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
else process.env.OYSTERUN_CONFIG_DIR = originalConfigDir;

const port = await new Promise((resolve, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const { port: free } = server.address();
    server.close((err) => (err ? reject(err) : resolve(free)));
  });
});
assert.notEqual(port, 8802);
const baseUrl = `http://127.0.0.1:${port}`;
const childEnv = { ...process.env };
for (const key of Object.keys(childEnv)) if (key.startsWith("OYSTERUN_")) delete childEnv[key];
Object.assign(childEnv, {
  HOME: testRoot,
  CODEX_HOME: join(testRoot, ".codex"),
  OYSTERUN_CONFIG_DIR: configDir,
  OYSTERUN_PORT: String(port),
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
  OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
  OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_REPO_ROOT: join(__dirname, ".."),
});
const logs = [];
const host = spawn(process.execPath, ["server.mjs"], { cwd: __dirname, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
host.stdout.on("data", (chunk) => logs.push(chunk.toString()));
host.stderr.on("data", (chunk) => logs.push(chunk.toString()));

async function waitFor(label, fn, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
const post = async (path, body, token) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
};
// The password changes elsewhere (another browser): every earlier sign-in ends.
async function changePasswordElsewhere() {
  const login = await post("/auth/login", { username: "admin", password });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const next = `${password}-x`;
  const changed = await post("/auth/change-password", { old_password: password, new_password: next }, login.body.token);
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  password = next;
}
const LOGIN = "#oysterun-host-login-password";
const EXPIRED = /Your dashboard session expired\. Please log in again\./;

async function signIn(page, path) {
  await page.goto(`${baseUrl}${path}`);
  await page.locator(LOGIN).fill(password);
  await page.locator(LOGIN).press("Enter");
  await page.waitForURL((url) => url.pathname === path, { timeout: 20_000 });
  await page.locator('[data-oysterun-sidebar-item="block:mail"]').waitFor({ timeout: 20_000 });
}

test.before(async () => {
  await waitFor("Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
});
test.after(async () => {
  const exited = new Promise((resolve) => host.once("exit", resolve));
  host.kill("SIGTERM");
  await exited;
  rmSync(testRoot, { recursive: true, force: true });
});

test("a deliberate Logout with the Host up shows the login without the expired notice, also after a reload", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await signIn(page, "/app/usage");
  await page.locator('button[aria-haspopup="menu"]').first().click();
  await page.getByRole("menuitem", { name: "Logout" }).click();
  await page.locator(LOGIN).waitFor({ timeout: 15_000 });
  assert.doesNotMatch(await page.locator("body").innerText(), EXPIRED, "no expired notice right after Logout");
  // On the next load the page's first requests are refused before the login shows; that reached P539's branch for a
  // tab with no stored sign-in, which stored the expired notice.
  await page.reload();
  await page.locator(LOGIN).waitFor({ timeout: 20_000 });
  assert.doesNotMatch(await page.locator("body").innerText(), EXPIRED, "no expired notice after a reload");
});

test("on the expired login, the page's refused requests leave the password field and Log in button enabled", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await signIn(page, "/app/mail");
  await changePasswordElsewhere();
  await page.locator(LOGIN).waitFor({ timeout: 15_000 });
  assert.match(await page.locator("body").innerText(), EXPIRED, "the expired login is shown");
  await page.waitForFunction((selector) => !document.querySelector(selector)?.disabled, LOGIN, { timeout: 15_000 });
  // From now on hold every Host restart-state check: reopening the login would leave it on "Checking..." (disabled).
  const held = [];
  let holding = true;
  await page.route(`${baseUrl}/auth/restart-status`, (route) => (holding ? held.push(route) : route.continue()));
  // P793: a signed-out page no longer polls the Sessions list (it was refused every few seconds); over the time two of
  // those polls used to take, nothing is asked and the login is not reopened.
  const sessionListRequests = [];
  page.on("request", (request) => { if (request.url().includes("/sessions/collection")) sessionListRequests.push(request.url()); });
  await page.waitForTimeout(6_000);
  assert.deepEqual(sessionListRequests, [], "no Sessions list request while signed out");
  assert.equal(held.length, 0, "the login was not reopened (no new Host restart-state check)");
  assert.equal(await page.locator(LOGIN).isEnabled(), true, "the password field stays enabled");
  assert.equal(await page.locator('button[type="submit"]').isEnabled(), true, "the Log in button stays enabled");
  holding = false;
  await Promise.all(held.splice(0).map((route) => route.continue()));
  await page.locator(LOGIN).fill(password);
  await page.locator(LOGIN).press("Enter");
  await page.waitForURL((url) => url.pathname === "/app/mail", { timeout: 20_000 });
  await page.locator(LOGIN).waitFor({ state: "detached", timeout: 15_000 });
});
