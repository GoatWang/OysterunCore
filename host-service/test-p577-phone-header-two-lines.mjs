// P577 (Owner 2026-11-15, design posts/phone-chat-header-design-20261115 A): on a phone (< 600px) the Chat header stays
// 54px with the Session name alone on line 1 (15/20px semibold) and the model chip (20px, 12px text, about 32px tap
// area that does not reach |<), "Stopped" or the opening status on line 2; a long model name is shortened and
// " · effort" stays; the chip still opens the switch card; 1280 keeps one row. Real Host process, real built pages,
// real Chromium.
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
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p577-header-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
mkdirSync(browseRoot, { recursive: true });
const password = "p577-header-password";

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p577=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p577=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  device_id: "p577-header-host",
  device_token: ["p577", "header", "credential"].join("-"),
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
const SESSION_NAME = "Oysterun phone header two lines check";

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
let token = "";
test.before(async () => {
  await waitFor("Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
  const login = await post("/auth/login", { username: "admin", password });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  token = login.body.token;
  const start = await post("/session/start", {
    agent_id: "p577-chat", agent_folder: browseRoot, session_name: SESSION_NAME, provider: "debug-fixture",
    model: "fast-text", permission_mode: "default",
  }, token);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  sessionId = start.body.session_id;
});


const LONG_MODEL = "claude-opus-5-5-20261101-extended-preview";
// The chip reads the Session's model from /session/status and the pushed Sessions collection rows; the fixture provider
// has no reasoning effort or long model names, so the test presents one in both answers (the header layout is what is
// checked, not the Host's model state).
async function presentModel(page, current) {
  await page.route(/\/session\/status\?/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (body?.model_switch) {
      body.model_switch = { ...body.model_switch, current };
      body.provider_info = { ...(body.provider_info || {}), models: [...(body.provider_info?.models || []), { id: current.model, label: current.model }] };
    }
    await route.fulfill({ response, json: body });
  });
  await page.route(/\/sessions\/collection\?/, async (route) => {
    const response = await route.fetch();
    const body = await response.json().catch(() => null);
    const rewrite = (value) => {
      if (Array.isArray(value)) value.forEach(rewrite);
      else if (value && typeof value === "object") {
        if (value.session_id === sessionId && value.model_switch) value.model_switch = { ...value.model_switch, current };
        Object.values(value).forEach(rewrite);
      }
    };
    rewrite(body);
    await route.fulfill({ response, json: body });
  });
}

async function measure(page, { chip = true } = {}) {
  if (chip) await page.locator("header [data-oysterun-model-switch-chip]").waitFor({ timeout: 20_000 });
  await page.waitForFunction((sessionName) => {
    const header = document.querySelector("header[data-oysterun-routec-chat-shell='true']") || document.querySelector("header");
    const name = header && [...header.querySelectorAll("*")].find((node) => node.children.length === 0 && node.textContent === sessionName);
    return Boolean(name && name.getBoundingClientRect().width > 0);
  }, SESSION_NAME, { timeout: 20_000 });
  return page.evaluate((sessionName) => {
    const rect = (node) => {
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    };
    const header = [...document.querySelectorAll("header")].find((node) => node.textContent.includes(sessionName));
    const name = [...header.querySelectorAll("*")].find((node) => node.children.length === 0 && node.textContent === sessionName);
    const chip = header.querySelector("[data-oysterun-model-switch-chip]");
    const stopped = header.querySelector("[data-oysterun-read-only-chat-label]");
    const toggle = header.querySelector("button[aria-label='Open sidebar'], button[aria-label='Collapse sidebar']");
    const hits = {};
    if (chip) {
      const c = chip.getBoundingClientRect();
      const owner = (x, y) => document.elementFromPoint(x, y)?.closest("[data-oysterun-model-switch-chip]") === chip;
      const cx = c.left + c.width / 2;
      hits.above = owner(cx, c.top - 5);
      hits.below = owner(cx, c.bottom + 5);
      hits.left = owner(c.left - 7, c.top + c.height / 2);
      hits.farAbove = owner(cx, c.top - 9);
    }
    const t = toggle?.getBoundingClientRect();
    const modelPart = chip?.querySelector("[data-oysterun-model-switch-label] > :first-child");
    const effortPart = chip?.querySelector("[data-oysterun-model-switch-label] > :nth-child(2)");
    return {
      header: rect(header),
      name: rect(name),
      nameFont: name && getComputedStyle(name).fontSize,
      nameLine: name && getComputedStyle(name).lineHeight,
      nameWeight: name && getComputedStyle(name).fontWeight,
      chip: rect(chip),
      chipFont: chip && getComputedStyle(chip.firstElementChild).fontSize,
      stopped: rect(stopped),
      stoppedText: stopped?.textContent ?? null,
      toggleHit: t ? document.elementFromPoint(t.left + t.width / 2, t.top + t.height / 2)?.closest("button") === toggle : null,
      hits,
      model: modelPart && { width: modelPart.clientWidth, full: modelPart.scrollWidth, text: modelPart.textContent },
      effort: effortPart && { width: effortPart.clientWidth, full: effortPart.scrollWidth, text: effortPart.textContent },
      buttons: [...header.querySelectorAll("button, a[href]")].filter((node) => node.getBoundingClientRect().width > 0).length,
    };
  }, SESSION_NAME);
}

const near = (value, expected, slack = 1) => Math.abs(value - expected) <= slack;

test("phone (390, 375): 54px header, the name alone on line 1, the model chip on line 2 with a 32px tap area; 1280 keeps one row", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await presentModel(page, { model: "gpt-6.1-sol", reasoning_effort: "low" });
  await signIn(page, `/app/sessions/${sessionId}/chat`);
  await page.waitForFunction(() => /gpt-6\.1-sol/.test(document.querySelector("header [data-oysterun-model-switch-chip]")?.textContent || ""));
  const wide = await measure(page);
  assert.equal(Math.round(wide.header.height), 54, `1280: header 54px (${JSON.stringify(wide)})`);
  assert.ok(wide.chip.top < wide.name.bottom && wide.chip.bottom > wide.name.top, `1280: name and chip share one row (${JSON.stringify(wide)})`);
  for (const width of [390, 375]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForTimeout(200);
    const phone = await measure(page);
    const info = JSON.stringify(phone);
    assert.equal(Math.round(phone.header.height), 54, `${width}: header stays 54px (${info})`);
    assert.ok(phone.chip.top >= phone.name.bottom, `${width}: the chip is on the second line (${info})`);
    assert.equal(phone.nameFont, "15px", `${width}: name 15px (${info})`);
    assert.equal(phone.nameLine, "20px", `${width}: name line 20px (${info})`);
    assert.ok(Number(phone.nameWeight) >= 600, `${width}: name semibold (${info})`);
    assert.ok(near(phone.chip.height, 20), `${width}: the chip looks 20px high (${info})`);
    assert.equal(phone.chipFont, "12px", `${width}: chip text 12px (${info})`);
    assert.ok(phone.chip.top >= phone.header.top && phone.chip.bottom <= phone.header.bottom, `${width}: chip inside the header (${info})`);
    assert.deepEqual(
      { above: phone.hits.above, below: phone.hits.below, left: phone.hits.left },
      { above: true, below: true, left: true },
      `${width}: the tap area reaches about 6px above and below and 8px left (${info})`
    );
    assert.equal(phone.hits.farAbove, false, `${width}: the tap area stops there (${info})`);
    assert.equal(phone.toggleHit, true, `${width}: |< keeps its own tap area (${info})`);
    assert.equal(phone.buttons, wide.buttons, `${width}: no header control added or removed (${info})`);
    assert.equal(phone.effort?.text, " · low", `${width}: effort shown (${info})`);
    assert.ok(phone.model.full <= phone.model.width, `${width}: a normal model name is not shortened (${info})`);
  }
  await page.locator("header [data-oysterun-model-switch-chip]").click();
  await page.locator("[data-oysterun-model-switch-card]").waitFor({ timeout: 10_000 });
});

test("phone: a long model name is shortened and ' · high' stays", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await presentModel(page, { model: LONG_MODEL, reasoning_effort: "high" });
  await signIn(page, `/app/sessions/${sessionId}/chat`);
  await page.waitForFunction((model) => document.querySelector("header [data-oysterun-model-switch-chip]")?.textContent.includes(model.slice(0, 12)), LONG_MODEL);
  for (const width of [390, 375]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForTimeout(200);
    const phone = await measure(page);
    const info = JSON.stringify(phone);
    assert.ok(phone.model.full > phone.model.width, `${width}: the model name is shortened (${info})`);
    assert.equal(phone.effort.text, " · high", `${width}: effort kept (${info})`);
    assert.ok(phone.effort.full <= phone.effort.width + 0.5, `${width}: effort fully visible (${info})`);
    assert.ok(phone.chip.right <= phone.header.right, `${width}: the chip stays in the header (${info})`);
    assert.equal(Math.round(phone.header.height), 54, `${width}: header 54px (${info})`);
  }
});

test("phone: a stopped Session shows Stopped on line 2 and no model chip", async (t) => {
  // A Session with a message stays in History, so its Chat opens read-only after Stop.
  const sent = await post("/session/send", { session_id: sessionId, text: "P577 before stop" }, token);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const stop = await post("/session/stop", { session_id: sessionId }, token);
  assert.equal(stop.status, 200, JSON.stringify(stop.body));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  // Signing in on a stopped Session's address goes to Sessions (stale-address recovery); open its Chat after sign-in.
  await signIn(page, "/app/sessions");
  await page.goto(`${baseUrl}/app/sessions/${sessionId}/chat`);
  await page.locator("header [data-oysterun-read-only-chat-label]").waitFor({ timeout: 20_000 }).catch(async (error) => {
    throw new Error(`${error.message}\nurl=${page.url()}\nbody=${(await page.locator("body").innerText()).slice(0, 600)}`);
  });
  const phone = await measure(page, { chip: false });
  const info = JSON.stringify(phone);
  assert.equal(phone.stoppedText, "Stopped", info);
  assert.equal(phone.chip, null, `no model chip (${info})`);
  assert.ok(phone.stopped.top >= phone.name.bottom, `Stopped is on the second line (${info})`);
  assert.equal(Math.round(phone.header.height), 54, `header 54px (${info})`);
});

test("phone: while 'Opening' shows (switching to a stopped Session) line 2 stays one row and the name is not clipped", async (t) => {
  // Runs after the stopped-Session case: SESSION_NAME is stopped (in History); a second Session is running.
  const RUNNING_NAME = "Oysterun phone header opening check";
  const start = await post("/session/start", {
    agent_id: "p577-opening", agent_folder: browseRoot, session_name: RUNNING_NAME, provider: "debug-fixture",
    model: "fast-text", permission_mode: "default",
  }, token);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const runningId = start.body.session_id;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await signIn(page, `/app/sessions/${runningId}/chat`);
  await page.locator("header [data-oysterun-model-switch-chip]").waitFor({ timeout: 20_000 });
  // Record the header at the moment the opening status appears (it shows for a fraction of a second).
  await page.evaluate(() => {
    window.__p577Opening = null;
    const rect = (node) => {
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, height: r.height, display: getComputedStyle(node).display };
    };
    new MutationObserver(() => {
      const status = document.querySelector("header [role=status][aria-label=\"Opening Session\"]");
      if (!status || window.__p577Opening) return;
      const header = status.closest("header");
      const row = status.parentElement;
      const name = [...row.children].find((child) => child !== status && !child.matches("[data-oysterun-model-switch-chip]"));
      window.__p577Opening = {
        header: rect(header), name: rect(name), status: rect(status),
        chip: rect(row.querySelector(":scope > [data-oysterun-model-switch-chip]")),
      };
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.getByRole("button", { name: "Open sidebar" }).click();
  const expand = page.getByRole("button", { name: /Expand Stopped Sessions/ });
  if (await expand.count()) await expand.first().click();
  await page.locator("button", { hasText: SESSION_NAME }).first().click();
  await page.waitForFunction(() => window.__p577Opening, null, { timeout: 15_000 });
  const seen = await page.evaluate(() => window.__p577Opening);
  const info = JSON.stringify(seen);
  assert.equal(Math.round(seen.header.height), 54, `header 54px (${info})`);
  assert.ok(seen.name.top >= seen.header.top - 0.5, `the name is not pushed above the header (${info})`);
  assert.ok(seen.status.top >= seen.name.bottom - 0.5, `'Opening' is on line 2 (${info})`);
  assert.ok(seen.status.bottom <= seen.header.bottom + 0.5, `'Opening' stays inside the header (${info})`);
  assert.ok(!seen.chip || seen.chip.display === "none" || Math.abs(seen.chip.top - seen.status.top) < 4,
    `the chip is not on a third row (${info})`);
});
