// P594: the Token Usage "Tunnel Traffic" tab in the real built page and real Chromium, every design state at 1280 and
// 390 (FINAL design posts/tunnel-usage-tab-design-20261116). The Host's /usage/tunnel-traffic answer is supplied per
// state at the network layer (the Cloud daily data is not deployed yet); with P594_SHOT_DIR set the test also saves a
// screenshot of each state for review.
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
const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p594-tunnel-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
mkdirSync(browseRoot, { recursive: true });
const password = "p594-tunnel-password";

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p594=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p594=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  device_id: "p594-tunnel-host",
  device_token: ["p594", "tunnel", "credential"].join("-"),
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

const GB = 1024 ** 3;
const MB = 1024 ** 2;
// 30 UTC days ending 2026-11-16, values like the design mock.
function days({ reportedFrom = "2026-10-18", reportedThrough = "2026-11-16", scale = 1, zero = false } = {}) {
  const out = [];
  for (let i = 29; i >= 0; i -= 1) {
    const date = new Date(Date.UTC(2026, 10, 16) - i * 864e5).toISOString().slice(0, 10);
    const reported = date >= reportedFrom && date <= reportedThrough;
    const r = Math.abs(Math.sin((i + 3) * 12.9898) * 43758.5453) % 1;
    const boot = zero ? 0 : Math.round((60 + r * 260) * MB * scale);
    const turn = zero ? 0 : Math.round((r > 0.55 ? r * 180 : r * 15) * MB * scale);
    out.push({
      date, in_current_month: date >= "2026-11-01", relay_reported: reported,
      bootstrap_bytes: reported ? boot : null, turn_bytes: reported ? turn : null, counted_bytes: reported ? boot + turn : null,
      // P746: part of the web bytes is site traffic; the rest and TURN are Oysterun traffic.
      site_bytes: reported ? Math.round(boot * r) : null, oysterun_bytes: reported ? boot - Math.round(boot * r) + turn : null,
      direct_bytes: zero ? 0 : Math.round((150 + ((i * 7) % 11) * 60) * MB),
    });
  }
  return out;
}
const bucket = (counted, state) => ({
  counted_bytes: Math.round(counted), limit_bytes: 10 * GB, percent: Math.round((counted / (10 * GB)) * 1000) / 10, state,
});
const answer = ({ state = "normal", counted = 3.7 * GB, siteState = "normal", siteCounted = 1.2 * GB, list = days(), reportedThrough = "2026-11-16T13:40:00Z" } = {}) => ({
  status: "ok", generated_at: "2026-11-16T13:45:00Z", timezone: "UTC", today: "2026-11-16",
  range: { from: "2026-10-18", to: "2026-11-16" },
  month: {
    period_start: "2026-11-01", counted_bytes: Math.round(counted), limit_bytes: 10 * GB,
    percent: Math.round((counted / (10 * GB)) * 1000) / 10, state, resets_at: "2026-12-01T00:00:00Z", direct_bytes: Math.round(6.7 * GB),
    oysterun: bucket(counted, state), site: bucket(siteCounted, siteState),
  },
  reported_through: reportedThrough, daily_available_from: "2026-10-18", days: list,
});
// The Host's /usage/tunnel-traffic answer for each design state; the page, its styles and the browser are real.
const STATES = {
  normal: answer(),
  warning: answer({ state: "warning", counted: 8.6 * GB, list: days({ scale: 2.2 }) }),
  exhausted: answer({ state: "exhausted", counted: 10.1 * GB, list: days({ scale: 4 }) }),
  site_warning: answer({ siteState: "warning", siteCounted: 8.2 * GB }),
  site_exhausted: answer({ siteState: "exhausted", siteCounted: 10.2 * GB }),
  gap: answer({ list: days({ reportedThrough: "2026-11-04" }), reportedThrough: "2026-11-04T22:10:00Z", counted: 0.8 * GB }),
  not_reported_yet: { ...answer({ list: days({ reportedFrom: "2026-11-10" }), counted: 1.9 * GB }), daily_available_from: "2026-11-10" },
  empty: answer({ counted: 0, list: days({ zero: true }) }),
  not_managed: { status: "not_managed" },
  daily_unsupported: { status: "daily_unsupported", month: answer().month },
};
const shotDir = process.env.P594_SHOT_DIR || "";

async function openTunnelTraffic(page, state, { list = false, pick = "" } = {}) {
  await page.unroute(/\/usage\/tunnel-traffic/).catch(() => undefined);
  await page.route(/\/usage\/tunnel-traffic/, (route) =>
    state === "cloud_unreachable"
      ? route.fulfill({ status: 503, json: { error: "cloud_unreachable" } })
      : route.fulfill({ status: 200, json: STATES[state] })
  );
  await page.goto(`${baseUrl}/app/usage`);
  await page.getByRole("tab", { name: "Tunnel Traffic" }).click();
  await page.waitForSelector("[data-oysterun-tunnel-traffic]", { timeout: 20_000 });
  if (pick) await page.locator(`[data-tt-hit="${pick}"]`).click();
  if (list) await page.getByRole("button", { name: "Daily list" }).click();
}

test("Tunnel Traffic tab in the built page: every design state at 1280 and 390", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await signIn(page, "/app/usage");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const shot = async (name) => {
      if (shotDir) await page.screenshot({ path: join(shotDir, `${width}-${name}.png`), fullPage: true });
    };
    await openTunnelTraffic(page, "normal");
    const month = await page.locator("[data-oysterun-tunnel-month]").first().boundingBox();
    const chart = await page.locator("[data-oysterun-tunnel-days]").boundingBox();
    if (width === 1280) assert.ok(chart.x > month.x + month.width - 1 && Math.abs(chart.y - month.y) < 2, "1280: card left, chart right");
    else assert.ok(chart.y >= month.y + month.height - 1, "390: cards above the chart");
    assert.match(await page.locator('[data-oysterun-tunnel-month="site"]').innerText(), /Site traffic[\s\S]*1\.2 GB of 10 GB/);
    assert.match(await page.locator('[data-oysterun-tunnel-month="oysterun"]').innerText(), /Oysterun traffic[\s\S]*3\.7 GB of 10 GB/);
    assert.match(await page.locator("[data-oysterun-tunnel-days]").innerText(), /Direct – not counted/);
    const svg = await page.locator("[data-oysterun-tunnel-chart]").boundingBox();
    assert.ok(svg.width > 200 && svg.x + svg.width <= width, `${width}: chart fits (${JSON.stringify(svg)})`);
    await shot("normal");
    await openTunnelTraffic(page, "normal", { pick: "2026-10-28" });
    assert.match(await page.locator("[data-oysterun-tunnel-day-detail]").innerText(), /Oct 28 · Oct, not in this month's limits/);
    await shot("previous-month-day");
    await openTunnelTraffic(page, "normal", { list: true });
    assert.match(await page.locator("[data-oysterun-tunnel-daily-list]").innerText(), /November · counts toward this month/);
    await shot("daily-list");
    await openTunnelTraffic(page, "warning");
    assert.match(await page.locator(".tt-notice.warn").innerText(), /86% of this month's Oysterun traffic is used/);
    await shot("warning-80");
    await openTunnelTraffic(page, "exhausted");
    assert.match(await page.locator(".tt-notice.over").innerText(), /This month's Oysterun traffic is used up/);
    await shot("exhausted");
    await openTunnelTraffic(page, "site_warning");
    assert.match(await page.locator(".tt-notice.warn").innerText(), /82% of this month's site traffic is used/);
    await shot("site-warning-80");
    await openTunnelTraffic(page, "site_exhausted");
    assert.match(await page.locator(".tt-notice.over").innerText(), /This month's site traffic is used up[\s\S]*The Dashboard keeps working/);
    await shot("site-exhausted");
    await openTunnelTraffic(page, "gap", { pick: "2026-11-12" });
    assert.match(await page.locator(".tt-notice.gap").innerText(), /after Nov 4, 22:10 UTC has not been reported yet/);
    assert.match(await page.locator("[data-oysterun-tunnel-day-detail]").innerText(), /Relayed: not reported yet/);
    await shot("relay-not-reported");
    await openTunnelTraffic(page, "not_reported_yet", { pick: "2026-11-02" });
    assert.match(await page.locator("[data-oysterun-tunnel-days]").innerText(), /Not reported yet/);
    await shot("before-daily-data-hatched");
    await openTunnelTraffic(page, "empty");
    assert.match(await page.locator("[data-oysterun-tunnel-days]").innerText(), /No tunnel traffic in the last 30 days/);
    await shot("empty");
    await openTunnelTraffic(page, "not_managed");
    assert.match(await page.locator("[data-oysterun-tunnel-traffic]").innerText(), /does not use Oysterun Managed Connectivity/);
    await shot("not-managed");
    await openTunnelTraffic(page, "daily_unsupported");
    assert.equal((await page.locator("[data-oysterun-tunnel-traffic]").innerText()).trim(), "Tunnel traffic is not available on this Oysterun service yet.");
    await shot("daily-unsupported");
    await openTunnelTraffic(page, "cloud_unreachable");
    assert.equal((await page.locator("[data-oysterun-tunnel-traffic]").innerText()).trim(), "Can't reach Oysterun Cloud right now. Try again in a moment.");
    await shot("cloud-unreachable");
  }
});
