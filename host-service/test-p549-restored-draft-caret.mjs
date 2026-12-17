// P549 (Release HP B21): after a reload, Ctrl+` puts the caret at the end of the restored draft, so the next typed
// text follows it; with a Refer-shaped draft it follows the reference and the user's earlier text (P417 order).
// Before P549 the caret was at the start and the text landed before the draft / above the reference. A caret the user
// left in the composer is still kept (P510 desktop rule). Real Host process, real built pages, real Chromium.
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
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p549-caret-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
mkdirSync(browseRoot, { recursive: true });
const password = "p549-caret-password";

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p549=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p549=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  device_id: "p549-caret-host",
  device_token: ["p549", "caret", "credential"].join("-"),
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
const LOGIN = "#oysterun-host-login-password";
const COMPOSER = '[data-testid="oysterun-routec-floating-composer"] [contenteditable="true"]';

test.after(async () => {
  const exited = new Promise((resolve) => host.once("exit", resolve));
  host.kill("SIGTERM");
  await exited;
  rmSync(testRoot, { recursive: true, force: true });
});

let sessionId = "";
test.before(async () => {
  await waitFor("Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
  const login = await post("/auth/login", { username: "admin", password });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const start = await post("/session/start", {
    agent_id: "p549-chat", agent_folder: browseRoot, session_name: "P549 Chat", provider: "debug-fixture",
    model: "1s", permission_mode: "default",
  }, login.body.token);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  sessionId = start.body.session_id;
});

const composerText = (page) => page.locator(COMPOSER).evaluate((element) => element.innerText.replace(/﻿/g, "").trim());
async function reloadAndTypeAfterShortcut(page, savedText, typed) {
  // The composer saves its draft on pagehide, which the reload fires.
  await page.reload();
  await page.locator(COMPOSER).waitFor({ timeout: 20_000 });
  await page.waitForFunction(({ selector, needle }) => document.querySelector(selector)?.innerText.includes(needle), { selector: COMPOSER, needle: savedText }, { timeout: 20_000 });
  // Focus is elsewhere after the reload; the keyboard shortcut focuses the composer.
  assert.notEqual(await page.evaluate((selector) => document.activeElement === document.querySelector(selector), COMPOSER), true);
  await page.keyboard.press("Control+Backquote");
  await page.waitForFunction((selector) => document.activeElement === document.querySelector(selector), COMPOSER, { timeout: 10_000 });
  await page.keyboard.type(typed);
  return composerText(page);
}

async function clearComposer(page) {
  await page.locator(COMPOSER).click();
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");
  // Empty: only Slate's placeholder ("Send a message...") is left.
  await page.waitForFunction((selector) => document.querySelector(selector)?.querySelector('[data-slate-placeholder="true"]'), COMPOSER, { timeout: 10_000 });
}

test("a restored draft and a restored Refer-shaped draft: Ctrl+` puts the caret at the end", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await page.goto(`${baseUrl}/app/sessions/${sessionId}/chat`);
  await page.locator(LOGIN).fill(password);
  await page.locator(LOGIN).press("Enter");
  await page.locator(COMPOSER).waitFor({ timeout: 20_000 });
  // A reply to refer to later.
  await page.locator(COMPOSER).click();
  await page.keyboard.type("Reply with a short line");
  await page.keyboard.press("Enter");
  await page.locator('button[aria-label="Message actions"]').nth(1).waitFor({ timeout: 30_000 });

  // 1. Ordinary draft.
  await clearComposer(page);
  await page.keyboard.type("plain draft alpha");
  const plain = await reloadAndTypeAfterShortcut(page, "plain draft alpha", "Z9");
  assert.equal(plain, "plain draft alphaZ9", `typed text follows the restored draft (${JSON.stringify(plain)})`);

  // 2. A Refer Message draft: the reference first, then the user's text (P417). Refer Message needs the Oysterun product
  // Skills in the Session folder, which this test Host does not install, so the same shape is typed: a reference line,
  // a blank line, then the user's text.
  await clearComposer(page);
  await page.keyboard.type("Referenced message: codex skills Oysterun session chat reference line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("my note beta");
  const referred = await reloadAndTypeAfterShortcut(page, "my note beta", "Q7");
  assert.ok(referred.endsWith("my note betaQ7"), `typed text follows the user's text (${JSON.stringify(referred)})`);
  assert.ok(referred.startsWith("Referenced message: "), `the reference stays first (${JSON.stringify(referred)})`);
});
