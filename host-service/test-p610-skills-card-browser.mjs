// P610 (Owner walk 2026-11-19): the Host Preferences "Oysterun Skills" card in the real built page and real Chromium at
// 1280 and 390: the folder list sits inside the card, collapsed behind one summary row. The Host's /skills/status
// answer is supplied at the network layer; with P610_SHOT_DIR set the test saves screenshots for review.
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
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p610-skills-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
mkdirSync(browseRoot, { recursive: true });
const password = "p610-skills-password";

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p610=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p610=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  device_id: "p610-skills-host",
  device_token: ["p610", "skills", "credential"].join("-"),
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


test.before(async () => {
  await waitFor("Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
});

const row = (root, providers, state, extra = {}) => ({ root, providers, target: `/r/x/${root}/Oysterun`, state, ...extra });
const folder = (name, skills) => ({ path: `/Users/you/OysterunAgents/${name}`, name, source: "browser_root", skills });
const none = (name) => folder(name, [row(".claude/skills", ["claude"], "not_installed"), row(".codex/skills", ["codex"], "not_installed"), row(".grok/skills", ["xai"], "not_installed"), row(".agents/skills", ["agy", "opencode"], "not_installed")]);
const folders = [
  folder("DailyPost", [row(".claude/skills", ["claude"], "outdated", { files_differ: 12 }), row(".codex/skills", ["codex"], "outdated", { files_differ: 12 }), row(".grok/skills", ["xai"], "not_installed"), row(".agents/skills", ["agy", "opencode"], "outdated", { files_differ: 9 })]),
  folder("LegacyTools", [row(".claude/skills", ["claude"], "not_owned", { reason: "missing_oysterun_ownership_marker" }), row(".codex/skills", ["codex"], "not_installed"), row(".grok/skills", ["xai"], "not_installed"), row(".agents/skills", ["agy", "opencode"], "not_installed")]),
  folder("OysterunTeam", [row(".claude/skills", ["claude"], "up_to_date"), row(".codex/skills", ["codex"], "up_to_date"), row(".grok/skills", ["xai"], "not_installed"), row(".agents/skills", ["agy", "opencode"], "not_installed")]),
  ...Array.from({ length: 9 }, (_, index) => none(`Project${index + 1}`)),
];
const STATUS = {
  status: "oysterun_skills_status", browse_root: "/Users/you/OysterunAgents", folders, updatable: 3,
  totals: { up_to_date: 2, outdated: 3, not_installed: 43, not_owned: 1, modified: 0, unreadable: 0 },
  checked_at: "2026-11-19T06:20:00Z", host_version: "1.6.0-beta.44", job: null, reminder: { visible: false, version: "1.6.0-beta.44" },
};
const shotDir = process.env.P610_SHOT_DIR || "";
const boxesInOneFrame = (page, ...selectors) => page.evaluate((list) => list.map((selector) => {
  const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
  return { x, y, width, height };
}), selectors);

test("Oysterun Skills card: folder list inside the card, collapsed by default, at 1280 and 390", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await page.route(/\/skills\/status/, (route) => route.fulfill({ status: 200, json: STATUS }));
  await signIn(page, "/app/settings");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto(`${baseUrl}/app/settings`);
    const card = page.locator("#host-oysterun-skills-section");
    try {
      await card.waitFor({ timeout: 20_000 });
    } catch (error) {
      if (shotDir) await page.screenshot({ path: join(shotDir, `${width}-debug.png`), fullPage: true });
      throw new Error(`${error.message}\nURL ${page.url()}\n${(await page.locator("body").innerText()).slice(0, 600)}`);
    }
    const toggle = page.locator("#host-oysterun-skills-list-toggle");
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    assert.match(await toggle.innerText(), /12 folders · 3 older · 1 skipped/);
    assert.equal(await page.locator(".oysterun-skills-folder").count(), 0, `${width}: no folder rows by default`);
    assert.match(await card.innerText(), /3 project Skills are older than this Host version[\s\S]*Update all \(3\)/);
    // Both boxes from one layout frame: a page-top notice arriving between two separate reads moves the page.
    const [cardBox, toggleBox] = await boxesInOneFrame(page, "#host-oysterun-skills-section", "#host-oysterun-skills-list-toggle");
    assert.ok(toggleBox.y > cardBox.y && toggleBox.y + toggleBox.height <= cardBox.y + cardBox.height + 1, `${width}: summary row inside the card`);
    assert.ok(toggleBox.x + toggleBox.width <= width, `${width}: summary row fits the width`);
    if (shotDir) await card.screenshot({ path: join(shotDir, `${width}-collapsed.png`) });
    await toggle.click();
    assert.equal(await page.locator(".oysterun-skills-folder").count(), 8, "expanded: 8 folder rows, each collapsed");
    assert.equal(await page.locator(".oysterun-skills-ai-row").count(), 0);
    const [listBox, expandedCard] = await boxesInOneFrame(page, "#host-oysterun-skills-folders", "#host-oysterun-skills-section");
    assert.ok(listBox.y + listBox.height <= expandedCard.y + expandedCard.height + 1, `${width}: expanded list stays inside the card`);
    // Owner walk 2026-11-19: folder rows name the AI tools; only tools with a copy are listed.
    assert.equal(await page.locator('[data-skills-folder$="/DailyPost"] .oysterun-skills-folder-summary').innerText(), "Claude, Codex, agy / OpenCode · older");
    assert.equal(await page.locator('[data-skills-folder$="/LegacyTools"] .oysterun-skills-folder-summary').innerText(), "Claude · skipped");
    await page.locator('[data-skills-folder$="/DailyPost"] .oysterun-skills-folder-row').click();
    assert.deepEqual(await page.locator('[data-skills-folder$="/DailyPost"] .oysterun-skills-ai-row > span:first-child > strong').allInnerTexts(), ["Claude", "Codex", "agy / OpenCode"]);
    assert.doesNotMatch(await card.innerText(), /Not installed/);
    // The folder name keeps its width next to a long summary (390: summary below the name).
    const name = await page.locator('[data-skills-folder$="/DailyPost"] .oysterun-skills-folder-name strong').boundingBox();
    assert.ok(name.width > 60 && name.height < 30, `${width}: folder name on one line (${JSON.stringify(name)})`);
    // Same block: the expanded list has no border or background of its own (Owner 2026-11-19).
    const listStyle = await page.locator("#host-oysterun-skills-folders").evaluate((node) => {
      const style = getComputedStyle(node);
      return { left: style.borderLeftWidth, right: style.borderRightWidth, background: style.backgroundColor, radius: style.borderTopLeftRadius };
    });
    assert.deepEqual(listStyle, { left: "0px", right: "0px", background: "rgba(0, 0, 0, 0)", radius: "0px" }, `${width}: rows sit in the card, not in a separate box`);
    if (shotDir) await card.screenshot({ path: join(shotDir, `${width}-expanded.png`) });
  }
});
