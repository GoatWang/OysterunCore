// P539 (Release HP B1, A1-027; P506 G4): after the Host password changes on another device, every open page, Chat
// and function pages alike, returns to the login at once (P481: only when the Host confirms the sign-in ended), and
// signing in again returns to that page. Before P539 only an open Chat and pages that checked it themselves (Host
// Preferences, Terminal) did; Mail, Scheduler, Explorer, Web, Session Setup stayed usable or on "Authentication
// required". Real Host process, real built pages, real Chromium (independent browser contexts = devices).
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
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p539-auth-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
mkdirSync(browseRoot, { recursive: true });
let password = "p539-first-password";

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p539=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p539=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  device_id: "p539-auth-host",
  device_token: ["p539", "auth", "credential"].join("-"),
  cloud_registration_state: "registered",
  debug_fixture_provider_enabled: true,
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

const PAGES = [
  { tile: "block:mail", path: "/app/mail" },
  { tile: "block:scheduler", path: "/app/scheduler" },
  { tile: "block:explorer", path: "/app/explorer" },
  { tile: "block:web", path: "/app/web" },
  { tile: "block:preferences", path: "/app/settings" },
];
const LOGIN = "#oysterun-host-login-password";

async function signIn(page, path) {
  await page.goto(`${baseUrl}${path}`);
  const field = page.locator(LOGIN);
  await field.fill(password);
  await field.press("Enter");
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

// Addendum 2 (RHP A1): this browser signs in straight onto a function page and never opens a Chat, so no Chat sync
// can carry the sign-out; the page's own refused request and the Sessions list stream must do it, with the same
// expired notice as the Chat path.
test("each function page, signed in directly and never opening a Chat, returns to the login with the expired notice when the password changes elsewhere; signing in returns to it", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const { path } of PAGES) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await signIn(page, path);
    await changePasswordElsewhere();
    await page.locator(LOGIN).waitFor({ timeout: 15_000 }).catch(() => {
      throw new Error(`${path}: the login did not open after the password changed elsewhere`);
    });
    assert.match(await page.locator("body").innerText(), /Your dashboard session expired\. Please log in again\./, `${path}: expired notice`);
    await page.locator(LOGIN).fill(password);
    await page.locator(LOGIN).press("Enter");
    await page.waitForURL((url) => url.pathname === path, { timeout: 20_000 }).catch(async () => {
      throw new Error(`${path}: after signing in again the page is ${new URL(page.url()).pathname} (login shown: ${await page.locator(LOGIN).count()})`);
    });
    // The address changes before the login unmounts on the next render; wait for it to go, then check.
    await page.locator(LOGIN).waitFor({ state: "detached", timeout: 15_000 }).catch(() => {
      throw new Error(`${path}: signed in again on the same page, but the login stayed`);
    });
    assert.equal(await page.locator(LOGIN).count(), 0, `${path}: signed in again on the same page`);
    await context.close();
  }
});

test("second device: a password change in one browser sends both an open Chat and an open Mail page of another browser to the login", async (t) => {
  const login = await post("/auth/login", { username: "admin", password });
  const start = await post("/session/start", {
    agent_id: "p539-chat", agent_folder: browseRoot, session_name: "P539 Chat", provider: "debug-fixture",
    model: "1s", permission_mode: "default",
  }, login.body.token);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const deviceA = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const deviceB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const chat = await deviceB.newPage();
  await signIn(chat, `/app/sessions/${start.body.session_id}/chat`);
  const mail = await deviceB.newPage();
  await mail.goto(`${baseUrl}/app/mail`);
  await mail.locator('[data-oysterun-sidebar-item="block:mail"]').waitFor({ timeout: 20_000 });
  assert.equal(await mail.locator(LOGIN).count(), 0, "device B's Mail tab shares the sign-in");
  // Device A changes the password on its Change Password page.
  const a = await deviceA.newPage();
  await signIn(a, "/app/change-password");
  const next = `${password}-a`;
  await a.locator("#change-password-old").fill(password);
  await a.locator("#change-password-new").fill(next);
  await a.locator("#change-password-confirm").fill(next);
  await a.locator("#change-password-save-btn").click();
  await a.locator(LOGIN).waitFor({ timeout: 20_000 });
  password = next;
  for (const [name, page] of [["Chat", chat], ["Mail", mail]]) {
    await page.locator(LOGIN).waitFor({ timeout: 15_000 }).catch(() => {
      throw new Error(`device B ${name}: the login did not open after the password changed on device A`);
    });
  }
});
