// P754 (Owner recording 2026-12-05): on the phone App a Terminal Result card whose working folder is a long path made the
// whole chat timeline scroll sideways into empty space while the Owner drag-selected text. The folder line now wraps
// inside its card and the timeline content clips sideways overflow, so the timeline is never wider than the screen.
// Wide output still scrolls inside its own code block and the card text stays selectable. Real Host process, real
// built pages, real Chromium.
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
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p754-hscroll-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
mkdirSync(browseRoot, { recursive: true });
const password = "p754-hscroll-password";

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p754=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p754=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  device_id: "p754-hscroll-host",
  device_token: ["p754", "hscroll", "credential"].join("-"),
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

const host = spawn(process.execPath, ["server.mjs"], { cwd: __dirname, env: childEnv, stdio: "ignore" });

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
// One long path segment with no break opportunity is wider than a 390px and a 1280px chat column.
const longFolderName = `p754-${"long_working_folder_name_".repeat(5)}end`;
const agentFolder = join(browseRoot, longFolderName);
mkdirSync(agentFolder, { recursive: true });
const OUTPUT_MARK = "P754OUT_";

test.after(async () => {
  if (host.exitCode === null && host.signalCode === null) {
    const exited = new Promise((resolve) => host.once("exit", resolve));
    host.kill("SIGTERM");
    await exited;
  }
  rmSync(testRoot, { recursive: true, force: true });
});

let sessionId = "";
test.before(async () => {
  await waitFor("Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
  const login = await post("/auth/login", { username: "admin", password });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const start = await post("/session/start", {
    agent_id: "p754-chat", agent_folder: agentFolder, session_name: "P754 sideways scroll", provider: "debug-fixture",
    model: "fast-text", permission_mode: "default",
  }, login.body.token);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  sessionId = start.body.session_id;
});

const measure = (page) => page.evaluate(({ mark, folder }) => {
  const scroller = document.querySelector('[data-testid="oysterun-routec-timeline-scroll"]');
  const card = document.querySelector('[data-testid="oysterun-routec-terminal-semantic-message-box"]');
  const cwd = [...card.querySelectorAll("span")].find((node) => node.textContent === folder);
  const stdout = [...card.querySelectorAll('[data-oysterun-terminal-stream="stdout"]')].find((node) => node.textContent.includes(mark));
  const before = scroller.scrollLeft;
  scroller.scrollLeft = 10_000;
  const maxScrollLeft = scroller.scrollLeft;
  scroller.scrollLeft = before;
  const range = document.createRange();
  range.selectNodeContents(cwd);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  const selected = selection.toString();
  selection.removeAllRanges();
  const rect = (node) => node.getBoundingClientRect();
  return {
    scrollerClient: scroller.clientWidth,
    scrollerScroll: scroller.scrollWidth,
    maxScrollLeft,
    cardRight: rect(card).right,
    scrollerRight: rect(scroller).right,
    cwdText: cwd.textContent,
    cwdClient: cwd.clientWidth,
    cwdScroll: cwd.scrollWidth,
    cwdLines: range.getClientRects().length,
    stdoutClient: stdout.clientWidth,
    stdoutScroll: stdout.scrollWidth,
    selected,
  };
}, { mark: OUTPUT_MARK, folder: agentFolder });

test("a Terminal Result with a long working folder and a long output line never scrolls the timeline sideways", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  // Enter sends from a desktop composer; the phone width is measured after the card is in the timeline.
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 844 } })).newPage();
  const path = `/app/sessions/${sessionId}/chat`;
  await page.goto(`${baseUrl}${path}`);
  await page.locator(LOGIN).fill(password);
  await page.locator(LOGIN).press("Enter");
  const composer = page.locator('[data-slate-editor="true"]').first();
  await composer.waitFor({ timeout: 30_000 });
  await composer.click();
  await page.keyboard.type(`!printf '${OUTPUT_MARK}%0300d' 0`);
  await page.keyboard.press("Enter");
  await page.waitForFunction((mark) => [...document.querySelectorAll('[data-oysterun-terminal-stream="stdout"]')]
    .some((node) => node.textContent.includes(mark)), OUTPUT_MARK, { timeout: 30_000 });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForTimeout(300);
    const m = await measure(page);
    const shown = JSON.stringify(m);
    assert.equal(m.scrollerScroll, m.scrollerClient, `${width}: the timeline is not wider than its view (${shown})`);
    assert.equal(m.maxScrollLeft, 0, `${width}: the timeline cannot be scrolled sideways (${shown})`);
    assert.ok(m.cardRight <= m.scrollerRight, `${width}: the card stays inside the timeline (${shown})`);
    assert.ok(m.cwdLines > 1, `${width}: the folder spans multiple lines (${shown})`);
    assert.ok(m.cwdScroll <= m.cwdClient, `${width}: the working folder wraps inside the card (${shown})`);
    assert.ok(m.stdoutScroll > m.stdoutClient, `${width}: the long output line still scrolls inside its own block (${shown})`);
    assert.equal(m.selected, m.cwdText, `${width}: the working folder text can still be selected (${shown})`);
  }
});
