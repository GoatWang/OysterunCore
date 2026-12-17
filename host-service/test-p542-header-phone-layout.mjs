// P542 (Release HP B4, B5): the Session File Preview bar is a page title bar (P526: 54px, no subtitle) at 1280 and 390,
// and on a 390px phone the Chat header shows a recognizable Session name (then an ellipsis) beside a model chip that is
// shortened but still readable; before P542 the name kept about 5 characters or the chip collapsed to its arrow. No
// header control is removed. Real Host process, real built pages, real Chromium.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p542-header-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
mkdirSync(browseRoot, { recursive: true });
const password = "p542-header-password";

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p542=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p542=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  device_id: "p542-header-host",
  device_token: ["p542", "header", "credential"].join("-"),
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
const SESSION_NAME = "Oysterun phone header layout check";
const SUBTITLE = "Preview file contents in a dedicated full-page view.";

async function signIn(page, path) {
  await page.goto(`${baseUrl}${path}`);
  await page.locator(LOGIN).fill(password);
  await page.locator(LOGIN).press("Enter");
  await page.waitForURL((url) => url.pathname === path, { timeout: 20_000 });
}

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
  // "Fast Text (P236)" is as long as a real model label such as "gpt-6.1-sol · low".
  const start = await post("/session/start", {
    agent_id: "p542-chat", agent_folder: browseRoot, session_name: SESSION_NAME, provider: "debug-fixture",
    model: "fast-text", permission_mode: "default",
  }, login.body.token);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  sessionId = start.body.session_id;
  writeFileSync(join(browseRoot, "note.md"), "# Note\n\nP542 preview.\n");
});

async function chatHeader(page) {
  const chip = page.locator("header [data-oysterun-model-switch-chip]");
  await chip.waitFor({ timeout: 20_000 });
  await page.waitForFunction(() => /Fast Text/.test(document.querySelector("header [data-oysterun-model-switch-chip]")?.textContent || ""));
  // After a viewport change the header is laid out again; measure once the title row and its name have a width.
  await page.waitForFunction((sessionName) => {
    const chip = document.querySelector("header [data-oysterun-model-switch-chip]");
    const row = chip?.parentElement;
    const name = row && [...row.children].find((child) => child !== chip && child.textContent === sessionName);
    return Boolean(row && name && [row, name, chip].every((node) => node.getBoundingClientRect().width > 0));
  }, SESSION_NAME, { timeout: 10_000 });
  return chip.evaluate((element, name) => {
    const row = element.parentElement;
    const title = [...row.children].find((child) => child !== element && child.textContent === name);
    const label = element.firstElementChild;
    const width = (node) => node.getBoundingClientRect().width;
    const header = element.closest("header");
    return {
      row: width(row),
      name: width(title),
      nameFull: title.scrollWidth,
      chip: width(element),
      label: width(label),
      labelFull: label.scrollWidth,
      controls: [...header.querySelectorAll("button")].filter((button) => button.getBoundingClientRect().width > 0).length,
    };
  }, SESSION_NAME);
}

test("phone Chat header: the Session name keeps half of the title row and the model chip stays readable; 1280 shows both in full", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await signIn(page, `/app/sessions/${sessionId}/chat`);
  const wide = await chatHeader(page);
  assert.ok(wide.nameFull <= Math.ceil(wide.name), `1280: the whole name shows (${JSON.stringify(wide)})`);
  assert.ok(wide.labelFull <= Math.ceil(wide.label), `1280: the whole model label shows (${JSON.stringify(wide)})`);
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    const phone = await chatHeader(page);
    assert.ok(phone.name >= phone.row * 0.5 - 1, `${width}: the name keeps half of the title row (${JSON.stringify(phone)})`);
    assert.ok(phone.name < phone.nameFull, `${width}: the long name is shortened with an ellipsis (${JSON.stringify(phone)})`);
    assert.ok(phone.label >= 24, `${width}: the model chip still shows part of its label (${JSON.stringify(phone)})`);
    assert.equal(phone.controls, wide.controls, `${width}: no header control is removed`);
  }
});

test("File Preview: the title bar is 54px with no subtitle at 1280 and 390", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  const params = new URLSearchParams({ path: join(browseRoot, "note.md"), mode: "raw" });
  const path = `/app/sessions/${sessionId}/file-preview`;
  await page.goto(`${baseUrl}${path}?${params}`);
  await page.locator(LOGIN).fill(password);
  await page.locator(LOGIN).press("Enter");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const bar = page.locator("[data-oysterun-preview-top-bar] header");
    await bar.waitFor({ timeout: 20_000 });
    // P587: the one-row Preview toolbar names the file (and its path) instead of the old "File Preview" title.
    await bar.getByText("note.md", { exact: true }).first().waitFor();
    const height = await bar.evaluate((header) => header.getBoundingClientRect().height);
    assert.equal(Math.round(height), 54, `${width}: the File Preview bar is 54px`);
    assert.equal(await page.getByText(SUBTITLE).count(), 0, `${width}: no subtitle`);
  }
});
