// P875 Stage 2 Real-Chromium Cold-Start Interactive E2E Verification:
// Real isolated Host process (server.mjs), real built dev/client/web-chat/dist, real Chromium.
// Covers Desktop (1280x800), Tablet (820x1180), Mobile portrait (390x844) & landscape (844x390),
// keyboard, mouse, and touch: Profile rename -> immediate Back (0 warning) -> reopen readback,
// mixed unsaved fields (1 dialog, Stay vs Leave), Desktop <-> Mobile resize preserving unsaved
// draft with 0 React Router dual-blocker warnings, Host Preferences independent Voice Token
// (0 sessionStorage secret), Folder Picker round-trip & consume-once handoff, and persistence.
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

const EVIDENCE_DIR = process.env.P875_EVIDENCE_DIR || "";
if (EVIDENCE_DIR) mkdirSync(EVIDENCE_DIR, { recursive: true });

const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p875-browser-e2e-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const pickedFolder = join(browseRoot, "picked-project");
mkdirSync(pickedFolder, { recursive: true });
const password = "p875-browser-e2e-password";

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p875=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p875=${Date.now()}`);
writeConfig({
  display_name: "P875 Test Host",
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  device_id: "p875-e2e-host",
  device_token: ["p875", "e2e", "test", "credential"].join("-"),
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
const host = spawn(process.execPath, ["server.mjs"], {
  cwd: __dirname,
  env: childEnv,
  stdio: ["ignore", "pipe", "pipe"],
});
host.stdout.on("data", (chunk) => logs.push(chunk.toString()));
host.stderr.on("data", (chunk) => logs.push(chunk.toString()));

async function waitFor(label, fn, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}\n${logs.slice(-20).join("")}`);
}

const api = async (reqPath, { method = "GET", body, token } = {}) => {
  const response = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
};

const LOGIN = "#oysterun-host-login-password";

async function signIn(page, targetPath) {
  await page.goto(`${baseUrl}${targetPath}`);
  const loginField = page.locator(LOGIN);
  try {
    await loginField.waitFor({ timeout: 5_000 });
    await loginField.fill(password);
    await loginField.press("Enter");
  } catch {
    // Already signed in on this browser context.
  }
  await page.waitForURL((url) => url.pathname === targetPath, { timeout: 25_000 });
}

async function capture(page, name) {
  if (!EVIDENCE_DIR) return;
  await page.screenshot({ path: join(EVIDENCE_DIR, `${name}.png`), fullPage: false });
}

let token = "";
let sessionId1 = "";
let sessionId2 = "";
const consoleWarnings = [];
const evidenceLog = [];

test.before(async () => {
  await waitFor("Host health", async () => (await api("/health")).status === 200);
  const login = await api("/auth/login", {
    method: "POST",
    body: { username: "admin", password },
  });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  token = login.body.token;

  const s1 = await api("/session/start", {
    method: "POST",
    token,
    body: {
      agent_id: "p875-agent-1",
      agent_folder: browseRoot,
      session_name: "P875 Alpha Session",
      provider: "debug-fixture",
      model: "fast-text",
      permission_mode: "default",
    },
  });
  assert.equal(s1.status, 200, JSON.stringify(s1.body));
  sessionId1 = s1.body.session_id;

  const s2 = await api("/session/start", {
    method: "POST",
    token,
    body: {
      agent_id: "p875-agent-2",
      agent_folder: pickedFolder,
      session_name: "P875 Beta Session",
      provider: "debug-fixture",
      model: "fast-text",
      permission_mode: "default",
    },
  });
  assert.equal(s2.status, 200, JSON.stringify(s2.body));
  sessionId2 = s2.body.session_id;
});

test.after(async () => {
  if (EVIDENCE_DIR) {
    writeFileSync(
      join(EVIDENCE_DIR, "browser_e2e_summary.json"),
      JSON.stringify({ evidenceLog, consoleWarnings }, null, 2) + "\n"
    );
  }
  host.kill("SIGTERM");
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      host.kill("SIGKILL");
      resolve();
    }, 5_000);
    host.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  rmSync(testRoot, { recursive: true, force: true });
});

test("1. Desktop (1280x800): Cold-start Profile rename -> immediate Back (0 warning) -> reopen readback + mixed unsaved fields (1 dialog, Stay keeps draft, Leave discards)", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.on("console", (msg) => {
      if (msg.type() === "warning" || msg.type() === "error") consoleWarnings.push(msg.text());
    });

    // Warm Chat first so ClientRoot + OysterunNavigationBlockerHost are BOTH mounted (dual-blocker stress test!).
    await signIn(page, `/app/sessions/${sessionId1}/chat`);
    await page.waitForTimeout(800);
    await page.goto(`${baseUrl}/app/sessions/${sessionId1}/profile`);
    const nameInput = page.locator("#oysterun-profile-session-name");
    await nameInput.waitFor({ timeout: 20_000 });
    assert.equal(await nameInput.inputValue(), "P875 Alpha Session");
    await capture(page, "01-desktop-profile-initial");

    // Rename using keyboard -> Save -> wait for Save button disabled -> click Return to Chat immediately!
    await nameInput.click();
    await nameInput.fill("P875 Alpha Renamed");
    const saveIdentityBtn = page.locator(".oysterun-profile-identity-form button[type='submit']");
    await saveIdentityBtn.click();
    await page.waitForFunction(
      () => document.querySelector(".oysterun-profile-identity-form button[type='submit']")?.disabled === true,
      undefined,
      { timeout: 15_000 }
    );
    await capture(page, "02-desktop-profile-renamed-saved");

    await page.locator('button[aria-label="Return to Chat"]').click();
    await page.waitForURL((url) => url.pathname === `/app/sessions/${sessionId1}/chat`, { timeout: 10_000 });
    assert.equal(await page.locator('[role="dialog"]').count(), 0, "Saved rename must leave with ZERO Unsaved changes dialog");

    // Reopen Profile -> verify Host persisted new name!
    await page.goto(`${baseUrl}/app/sessions/${sessionId1}/profile`);
    await nameInput.waitFor({ timeout: 20_000 });
    assert.equal(await nameInput.inputValue(), "P875 Alpha Renamed");

    // Mixed unsaved fields: edit Name + toggle Notifications -> Save Name ONLY -> Back prompts ONCE -> Stay keeps Notifications draft!
    await nameInput.fill("P875 Alpha Third");
    const notifToggle = page.locator("#oysterun-profile-notifications");
    const notifBefore = await notifToggle.isChecked();
    await notifToggle.click();
    assert.equal(await notifToggle.isChecked(), !notifBefore);
    await saveIdentityBtn.click();
    await page.waitForFunction(
      () => document.querySelector(".oysterun-profile-identity-form button[type='submit']")?.disabled === true,
      undefined,
      { timeout: 15_000 }
    );

    await page.locator('button[aria-label="Return to Chat"]').click();
    const dialog = page.locator('[role="dialog"]');
    await dialog.waitFor({ timeout: 10_000 });
    assert.equal(await dialog.count(), 1, "Must show at most ONE Unsaved changes dialog");
    await capture(page, "03-desktop-profile-unsaved-dialog");

    await dialog.getByRole("button", { name: "Stay on Page" }).click();
    await dialog.waitFor({ state: "detached", timeout: 10_000 });
    assert.equal(await notifToggle.isChecked(), !notifBefore, "Stay on Page must keep unsaved Notifications draft");

    // Back again -> Leave without Saving -> navigates to Chat and discards draft!
    await page.locator('button[aria-label="Return to Chat"]').click();
    await dialog.waitFor({ timeout: 10_000 });
    await dialog.getByRole("button", { name: "Leave without Saving" }).click();
    await page.waitForURL((url) => url.pathname === `/app/sessions/${sessionId1}/chat`, { timeout: 10_000 });

    evidenceLog.push({ case: "desktop-profile-rename-and-mixed-guard", ok: true });
    await context.close();
  } finally {
    await browser.close();
  }
});

test("2. Responsive Resize (Desktop 1280x800 <-> Mobile 390x844 portrait & 844x390 landscape <-> Tablet 820x1180): preserves unsaved Profile draft, guards Back, ZERO dual-blocker warnings", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const resizeWarnings = [];
    page.on("console", (msg) => {
      const txt = msg.text();
      if (msg.type() === "warning" || msg.type() === "error") {
        resizeWarnings.push(txt);
        consoleWarnings.push(txt);
      }
    });

    await signIn(page, `/app/sessions/${sessionId1}/chat`);
    await page.waitForTimeout(800);
    await page.goto(`${baseUrl}/app/sessions/${sessionId1}/profile`);
    const nameInput = page.locator("#oysterun-profile-session-name");
    await nameInput.waitFor({ timeout: 20_000 });

    await nameInput.fill("Unsaved Across Viewport Resize");
    assert.equal(await nameInput.inputValue(), "Unsaved Across Viewport Resize");

    // Desktop -> Mobile portrait (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    assert.equal(await nameInput.inputValue(), "Unsaved Across Viewport Resize", "Desktop -> Mobile portrait must preserve draft");
    await capture(page, "04-mobile-portrait-draft-preserved");

    // Mobile portrait -> Mobile landscape (844x390)
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(300);
    assert.equal(await nameInput.inputValue(), "Unsaved Across Viewport Resize", "Mobile portrait -> landscape must preserve draft");

    // Mobile landscape -> Tablet (820x1180)
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.waitForTimeout(300);
    assert.equal(await nameInput.inputValue(), "Unsaved Across Viewport Resize", "Tablet resize must preserve draft");
    await capture(page, "05-tablet-draft-preserved");

    // Click Return to Chat at Tablet/Mobile -> MUST STILL trigger Unsaved changes dialog!
    await page.locator('button[aria-label="Return to Chat"]').click();
    const dialog = page.locator('[role="dialog"]');
    await dialog.waitFor({ timeout: 10_000 });
    await dialog.getByRole("button", { name: "Stay on Page" }).click();
    await dialog.waitFor({ state: "detached", timeout: 10_000 });

    // Resize back to Desktop (1280x800) -> draft STILL intact and guarded!
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(300);
    assert.equal(await nameInput.inputValue(), "Unsaved Across Viewport Resize", "Tablet -> Desktop resize must preserve draft");

    assert.equal(
      resizeWarnings.some((w) => /only supports one blocker at a time/i.test(w)),
      false,
      `React Router dual-blocker warning must NEVER appear: ${JSON.stringify(resizeWarnings)}`
    );

    evidenceLog.push({ case: "responsive-resize-draft-and-single-blocker", ok: true, secondSession: sessionId2 });
    await context.close();
  } finally {
    await browser.close();
  }
});

test("3. Touch Mobile (390x844): Host Preferences independent Voice Token (0 sessionStorage secret), Folder Picker round-trip & consume-once handoff, Save & reopen readback", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    page.on("console", (msg) => {
      if (msg.type() === "warning" || msg.type() === "error") consoleWarnings.push(msg.text());
    });

    await signIn(page, "/app/settings");
    const displayName = page.locator("#host-display-name");
    await displayName.waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      () => document.querySelector("#host-display-name")?.disabled === false,
      undefined,
      { timeout: 15_000 }
    );
    assert.equal(await displayName.inputValue(), "P875 Test Host");

    // Trailing whitespace only -> Save stays disabled!
    await displayName.fill("  P875 Test Host  ");
    assert.equal(await page.locator("#host-preferences-save-btn").isDisabled(), true, "Trailing whitespace must keep Save disabled");

    // Enter Voice Token ONLY (fake test string, never persisted to sessionStorage/localStorage!) -> General Save stays disabled!
    const voiceInput = page.locator("#host-voice-input-token");
    await voiceInput.fill("sk-fake-p875-test-token-do-not-store");
    assert.equal(await page.locator("#host-preferences-save-btn").isDisabled(), true, "Voice Token must not enable General Save");

    // Fix 1 (Voice Token ONLY): Choose folder -> return arrow preserves Voice Token in memory with ZERO Web Storage leaks!
    await page.locator("#host-default-browse-path-picker").tap();
    await page.waitForURL((url) => url.pathname === "/app/folder-picker", { timeout: 15_000 });
    const storageCheck = await page.evaluate(() => ({
      legacyKey: sessionStorage.getItem("oysterun_host_preferences_react_draft_v1"),
      sessionDump: JSON.stringify(Object.entries(sessionStorage)),
      localDump: JSON.stringify(Object.entries(localStorage)),
    }));
    assert.equal(storageCheck.legacyKey, null, "Handoff must stay purely in memory (zero sessionStorage key)");
    assert.equal(storageCheck.sessionDump.includes("sk-fake-p875"), false, "Voice Token MUST NEVER enter sessionStorage");
    assert.equal(storageCheck.localDump.includes("sk-fake-p875"), false, "Voice Token MUST NEVER enter localStorage");

    await page.locator('button[aria-label="Return to previous page"]').tap();
    await page.waitForURL((url) => url.pathname === "/app/settings", { timeout: 15_000 });
    await displayName.waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      () => document.querySelector("#host-display-name")?.disabled === false,
      undefined,
      { timeout: 15_000 }
    );
    assert.equal(await voiceInput.inputValue(), "sk-fake-p875-test-token-do-not-store", "Voice Token ONLY must survive picker return arrow");

    // Browser Back from folder picker also preserves Voice Token ONLY!
    await page.locator("#host-default-browse-path-picker").tap();
    await page.waitForURL((url) => url.pathname === "/app/folder-picker", { timeout: 15_000 });
    await page.goBack();
    await page.waitForURL((url) => url.pathname === "/app/settings", { timeout: 15_000 });
    await displayName.waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      () => document.querySelector("#host-display-name")?.disabled === false,
      undefined,
      { timeout: 15_000 }
    );
    assert.equal(await voiceInput.inputValue(), "sk-fake-p875-test-token-do-not-store", "Voice Token ONLY must survive picker browser Back");

    // Edit Display Name + tap Folder Picker -> click real Use this folder -> restores Display Name + Voice Token + picked folder!
    await displayName.fill("P875 Mobile Host");
    await page.locator("#host-default-browse-path-picker").tap();
    await page.waitForURL((url) => url.pathname === "/app/folder-picker", { timeout: 15_000 });
    const usePickedFolderBtn = page.locator('[data-testid="oysterun-folder-picker-row-use-this-folder"]').first();
    await usePickedFolderBtn.waitFor({ timeout: 15_000 });
    await usePickedFolderBtn.tap();
    await page.waitForURL((url) => url.pathname === "/app/settings", { timeout: 15_000 });
    await displayName.waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      () => document.querySelector("#host-display-name")?.disabled === false,
      undefined,
      { timeout: 15_000 }
    );
    assert.equal(await displayName.inputValue(), "P875 Mobile Host");
    assert.equal(await page.locator("#host-default-browse-path").inputValue(), pickedFolder);
    assert.equal(await voiceInput.inputValue(), "sk-fake-p875-test-token-do-not-store", "Voice Token must survive real Use this folder");
    assert.equal(
      await page.evaluate(() => sessionStorage.getItem("oysterun_host_preferences_react_draft_v1")),
      null,
      "Zero sessionStorage draft key left behind"
    );
    await capture(page, "06-mobile-host-preferences-after-picker");

    // Save Host Preferences -> clear Voice Token draft -> reopen -> verify Host persisted Display Name & Default Browse Root!
    await page.locator("#host-preferences-save-btn").tap();
    await page.waitForFunction(
      () => document.querySelector("#host-preferences-save-btn")?.disabled === true,
      undefined,
      { timeout: 15_000 }
    );
    assert.equal(await voiceInput.inputValue(), "sk-fake-p875-test-token-do-not-store", "General Save must keep Voice Token draft");
    await voiceInput.fill("");
    await page.goto(`${baseUrl}/app/sessions`);
    await page.waitForURL((url) => url.pathname === "/app/sessions", { timeout: 10_000 });
    assert.equal(await page.locator('[role="dialog"]').count(), 0, "Saved Host Preferences must leave with ZERO warning");

    await page.goto(`${baseUrl}/app/settings`);
    await displayName.waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      () => document.querySelector("#host-display-name")?.disabled === false,
      undefined,
      { timeout: 15_000 }
    );
    assert.equal(await displayName.inputValue(), "P875 Mobile Host");
    assert.equal(await page.locator("#host-default-browse-path").inputValue(), pickedFolder);
    await capture(page, "07-mobile-host-preferences-reopened");

    evidenceLog.push({ case: "mobile-touch-host-preferences-picker-and-readback", ok: true });
    await context.close();
  } finally {
    await browser.close();
  }
});

test("4. Desktop (1280x800): Fix 2 Folder Picker departure guard (Stay vs Leave -> Mail -> clean Host Preferences reopen) + Fix 3 malformed /session/rename HTTP 200 rejection", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.on("console", (msg) => {
      if (msg.type() === "warning" || msg.type() === "error") consoleWarnings.push(msg.text());
    });

    await signIn(page, "/app/settings");
    const displayName = page.locator("#host-display-name");
    await displayName.waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      () => document.querySelector("#host-display-name")?.disabled === false,
      undefined,
      { timeout: 15_000 }
    );
    const baselineHostName = await displayName.inputValue();

    // Edit Display Name + Voice Token -> Choose folder -> click sidebar Mail -> Stay keeps picker & draft; Leave goes to Mail and clears handoff!
    await displayName.fill("Abandoned Picker Host");
    await page.locator("#host-voice-input-token").fill("sk-fake-p875-abandoned-secret");
    await page.locator("#host-default-browse-path-picker").click();
    await page.waitForURL((url) => url.pathname === "/app/folder-picker", { timeout: 15_000 });

    const mailNavBtn = page.getByRole("button", { name: /^Mail\b/ }).or(page.locator('a[href="/app/mail"]')).first();
    await mailNavBtn.waitFor({ timeout: 15_000 });
    await mailNavBtn.click();
    const dialog = page.locator('[role="dialog"]');
    await dialog.waitFor({ timeout: 10_000 });
    assert.equal(await dialog.count(), 1, "Folder picker departure must show ONE Unsaved changes dialog");
    await capture(page, "08-desktop-picker-departure-dialog");

    // Stay on Page keeps user in folder picker!
    await dialog.getByRole("button", { name: "Stay on Page" }).click();
    await dialog.waitFor({ state: "detached", timeout: 10_000 });
    assert.equal(new URL(page.url()).pathname, "/app/folder-picker", "Stay on Page must keep user inside folder picker");

    // Click Mail again -> Leave without Saving goes to Mail and discards handoff!
    await mailNavBtn.click();
    await dialog.waitFor({ timeout: 10_000 });
    await dialog.getByRole("button", { name: "Leave without Saving" }).click();
    await page.waitForURL((url) => url.pathname === "/app/mail", { timeout: 15_000 });

    // Independently reopen Host Preferences via sidebar -> clean server baseline, ZERO resurrected abandoned edits!
    const settingsNavBtn = page.getByRole("button", { name: /^Host Preferences\b/ }).or(page.locator('a[href="/app/settings"]')).first();
    await settingsNavBtn.waitFor({ timeout: 15_000 });
    await settingsNavBtn.click();
    await page.waitForURL((url) => url.pathname === "/app/settings", { timeout: 15_000 });
    await displayName.waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      () => document.querySelector("#host-display-name")?.disabled === false,
      undefined,
      { timeout: 15_000 }
    );
    assert.equal(await displayName.inputValue(), baselineHostName, "Abandoned Display Name must NEVER resurrect");
    assert.equal(await page.locator("#host-voice-input-token").inputValue(), "", "Abandoned Voice Token must NEVER resurrect");
    await capture(page, "09-desktop-settings-clean-reopen-after-abandoned-picker");

    // Fix 3: Malformed /session/rename HTTP 200 {} + 503 status readback MUST be rejected while keeping draft & guard!
    await page.goto(`${baseUrl}/app/sessions/${sessionId1}/profile`);
    const nameInput = page.locator("#oysterun-profile-session-name");
    await nameInput.waitFor({ timeout: 20_000 });
    const originalSessionName = await nameInput.inputValue();

    await page.route("**/session/rename", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({}),
      })
    );
    await page.route("**/session/status*", (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "status unavailable" }),
      })
    );

    await nameInput.fill("Unconfirmed Malformed Rename");
    const saveBtn = page.locator(".oysterun-profile-identity-form button[type='submit']");
    await saveBtn.click();
    await page.waitForTimeout(500);

    assert.equal(await nameInput.inputValue(), "Unconfirmed Malformed Rename", "Draft must be preserved after malformed HTTP 200 ack");
    assert.equal(await saveBtn.isDisabled(), false, "Save must remain enabled after malformed HTTP 200 ack");
    const headerTitle = await page.locator("header strong").first().textContent();
    assert.equal(headerTitle, originalSessionName, "Header title must NOT falsely commit unconfirmed rename");
    await capture(page, "10-desktop-profile-malformed-rename-rejected");

    await page.locator('button[aria-label="Return to Chat"]').click();
    await dialog.waitFor({ timeout: 10_000 });
    assert.equal(await dialog.count(), 1, "Unsaved-changes guard must remain active after malformed rename ack");
    await dialog.getByRole("button", { name: "Stay on Page" }).click();
    await dialog.waitFor({ state: "detached", timeout: 10_000 });

    await page.unroute("**/session/rename");
    await page.unroute("**/session/status*");

    evidenceLog.push({ case: "desktop-picker-departure-guard-and-malformed-rename-reject", ok: true });
    await context.close();
  } finally {
    await browser.close();
  }
});
