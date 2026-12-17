// P554 (Release HP B28, A1-012): a Logout pressed while the Host is unreachable must not be undone when the Host
// is back: the Host's cookie would sign the browser in again on the next load. The logout request is made to fail in
// Chromium (the Host stays up; no Host restart on this Mac, phase_execution.md 3a), then the page reloads.
// Real Host process, real built pages, real Chromium.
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
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p554-logout-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
mkdirSync(browseRoot, { recursive: true });
let password = "p554-password";

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p554=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p554=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  device_id: "p554-logout-host",
  device_token: ["p554", "logout", "credential"].join("-"),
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

const LOGIN = "#oysterun-host-login-password";

async function signIn(page) {
  await page.goto(`${baseUrl}/app/usage`);
  await page.locator(LOGIN).fill(password);
  await page.locator(LOGIN).press("Enter");
  await page.waitForURL((url) => url.pathname === "/app/usage", { timeout: 20_000 });
  await page.locator('[data-oysterun-sidebar-item="block:mail"]').waitFor({ timeout: 20_000 });
}
async function logOut(page) {
  await page.locator('button[aria-haspopup="menu"]').first().click();
  await page.getByRole("menuitem", { name: "Logout" }).click();
  await page.locator(LOGIN).waitFor({ timeout: 15_000 });
}
async function reloadShowsLogin(page) {
  await page.reload();
  await Promise.race([
    page.locator(LOGIN).waitFor({ timeout: 20_000 }),
    page.locator('[data-oysterun-sidebar-item="block:mail"]').waitFor({ timeout: 20_000 }),
  ]);
  return (await page.locator(LOGIN).count()) === 1;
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

test("Logout while the Host is unreachable stays logged out when the Host is reachable again", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await signIn(page);
  // The Host cannot be reached for the logout request.
  await page.route(`${baseUrl}/auth/logout`, (route) => route.abort("connectionrefused"));
  await logOut(page);
  await page.unroute(`${baseUrl}/auth/logout`);
  // The Host is reachable again: reloading must not sign in with the old cookie.
  assert.equal(await reloadShowsLogin(page), true, "after the Host is back the page shows the login");
  assert.equal(await reloadShowsLogin(page), true, "and stays logged out on the next load");
  // The earlier sign-in was ended on the Host too.
  const cookies = await page.context().cookies(baseUrl);
  const status = await page.evaluate(async () => (await fetch("/auth/status", { credentials: "same-origin" })).status);
  assert.notEqual(status, 200, `the Host no longer accepts the old sign-in (cookies: ${cookies.length})`);
  // Signing in again works and is not ended by the finished logout.
  await page.locator(LOGIN).fill(password);
  await page.locator(LOGIN).press("Enter");
  await page.locator('[data-oysterun-sidebar-item="block:mail"]').waitFor({ timeout: 20_000 });
  assert.equal(await reloadShowsLogin(page), false, "a new sign-in survives a reload");
});

test("an ordinary Logout is unchanged", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await signIn(page);
  await logOut(page);
  assert.equal(await reloadShowsLogin(page), true);
  await page.locator(LOGIN).fill(password);
  await page.locator(LOGIN).press("Enter");
  await page.locator('[data-oysterun-sidebar-item="block:mail"]').waitFor({ timeout: 20_000 });
  assert.equal(await reloadShowsLogin(page), false, "signing in again after a normal logout works");
});
