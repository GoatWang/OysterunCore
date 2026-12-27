// P878: Chat Current model & Session Profile model switch when current model is missing/hidden/empty.
// Real isolated Host process, real built dev/client/web-chat/dist, real Chromium across desktop/tablet/mobile viewports.
// P452: production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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

const EVIDENCE_DIR = process.env.P878_EVIDENCE_DIR || "";
if (EVIDENCE_DIR) mkdirSync(EVIDENCE_DIR, { recursive: true });

const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p878-model-switch-"));
const configDir = join(testRoot, "config");
const browseRoot = join(testRoot, "agents");
const realFolder = join(browseRoot, "p878-folder");
mkdirSync(realFolder, { recursive: true });
const password = "p878-test-password";

const originalConfigDir = process.env.OYSTERUN_CONFIG_DIR;
process.env.OYSTERUN_CONFIG_DIR = configDir;
const { writeConfig } = await import(`./config.mjs?p878=${Date.now()}`);
const { hashDashboardPassword } = await import(`./dashboard-password.mjs?p878=${Date.now()}`);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword(password),
  default_browse_path: browseRoot,
  device_id: "p878-model-switch-host",
  device_token: ["p878", "model", "switch", "credential"].join("-"),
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

const api = async (path, { method = "GET", body, token } = {}) => {
  const response = await fetch(`${baseUrl}${path}`, {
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

async function signIn(page, path) {
  await page.goto(`${baseUrl}${path}`);
  const loginField = page.locator(LOGIN);
  try {
    await loginField.waitFor({ timeout: 5_000 });
    await loginField.fill(password);
    await loginField.press("Enter");
  } catch {
    // Already signed in on this context.
  }
  await page.waitForURL((url) => url.pathname === path, { timeout: 20_000 });
}

async function maybeShot(page, name) {
  if (!EVIDENCE_DIR) return;
  await page.screenshot({ path: join(EVIDENCE_DIR, `${name}.png`), fullPage: true });
}

test.after(async () => {
  const exited = new Promise((resolve) => host.once("exit", resolve));
  host.kill("SIGTERM");
  await exited;
  rmSync(testRoot, { recursive: true, force: true });
});

let token = "";
let realSessionId = "";
let syntheticSessionId = "";
let fixtureModels = [];

test.before(async () => {
  await waitFor("Host health", async () => (await fetch(`${baseUrl}/health`)).ok);
  const login = await api("/auth/login", {
    method: "POST",
    body: { username: "admin", password },
  });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  token = login.body.token;

  // Start Session 1 on debug-fixture with model "5s" (not the first model in catalog) in realFolder.
  const startReal = await api("/session/start", {
    method: "POST",
    token,
    body: {
      agent_id: "p878-real",
      agent_folder: realFolder,
      session_name: "P878 Real Folder Session",
      provider: "debug-fixture",
      model: "5s",
      permission_mode: "default",
    },
  });
  assert.equal(startReal.status, 200, JSON.stringify(startReal.body));
  realSessionId = startReal.body.session_id;
  await waitFor("real session status", async () => {
    const st = await api(`/session/status?session_id=${realSessionId}`, { token });
    if (st.status === 200 && Array.isArray(st.body?.provider_info?.models) && st.body.provider_info.models.length >= 2) {
      fixtureModels = st.body.provider_info.models;
      return true;
    }
    return false;
  });

  // Start a second session used as backing session for Codex/effort multi-viewport browser scenarios.
  const startSynth = await api("/session/start", {
    method: "POST",
    token,
    body: {
      agent_id: "p878-synth",
      agent_folder: browseRoot,
      session_name: "P878 Codex Missing Model",
      provider: "debug-fixture",
      model: "1s",
      permission_mode: "default",
    },
  });
  assert.equal(startSynth.status, 200, JSON.stringify(startSynth.body));
  syntheticSessionId = startSynth.body.session_id;
});

test("1. Real Host end-to-end: Profile blocks tick-only on removed model, direct first pick persists .oysterun/config.json and seeds new Session in same folder", async () => {
  const firstAvailable = fixtureModels.find((m) => m.id !== "5s" && m.hidden !== true);
  assert.ok(firstAvailable, "expected at least one fixture model besides 5s");

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    const modelPosts = [];
    // Simulate "5s" removed from provider catalog on GET /session/status while letting POST /session/model hit the REAL Host!
    await page.route(/\/session\/status\?/, async (route) => {
      try {
        const response = await route.fetch();
        const body = await response.json();
        if (body?.session_id === realSessionId && Array.isArray(body?.provider_info?.models)) {
          body.provider_info.models = body.provider_info.models.filter((entry) => entry.id !== "5s");
        }
        await route.fulfill({ response, json: body });
      } catch {
        // Ignore in-flight request aborted during page/context teardown.
      }
    });
    page.on("request", (req) => {
      if (req.method() === "POST" && new URL(req.url()).pathname === "/session/model") {
        modelPosts.push(JSON.parse(req.postData() || "{}"));
      }
    });

    await signIn(page, `/app/sessions/${realSessionId}/profile`);
    const modelSel = page.locator('[data-oysterun-model-switch-model="true"]');
    const persistToggle = page.locator('[data-oysterun-model-switch-persist-config="true"]');
    const saveBtn = page.locator('[data-oysterun-model-switch-apply="true"]');
    await modelSel.waitFor({ timeout: 20_000 });

    const initialInfo = await modelSel.evaluate((el) => ({
      value: el.value,
      idx: el.selectedIndex,
      opt0Text: el.options[0]?.textContent,
      opt0Disabled: el.options[0]?.disabled,
      opt1Value: el.options[1]?.value,
    }));
    assert.equal(initialInfo.value, "5s");
    assert.equal(initialInfo.idx, 0);
    assert.equal(initialInfo.opt0Disabled, true);
    assert.match(initialInfo.opt0Text || "", /5s \(unavailable\)/);
    assert.equal(initialInfo.opt1Value, firstAvailable.id);
    assert.equal(await saveBtn.isDisabled(), true);

    // Tick ONLY "Update .oysterun/config.json" -> Save MUST stay disabled, 0 requests, no config.json write!
    await persistToggle.click();
    assert.equal(await persistToggle.isChecked(), true);
    assert.equal(await saveBtn.isDisabled(), true, "tick-only on removed model must keep Save disabled");
    assert.equal(modelPosts.length, 0);
    assert.equal(existsSync(join(realFolder, ".oysterun", "config.json")), false);

    // Select first available model via trusted keyboard type-ahead (zero synthetic dispatch).
    const trustedChanges = [];
    await page.evaluate(() => {
      window.__p878Changes = [];
      document.addEventListener(
        "change",
        (e) => {
          if (e.target instanceof Element && e.target.hasAttribute("data-oysterun-model-switch-model")) {
            window.__p878Changes.push({ isTrusted: e.isTrusted, value: e.target.value });
          }
        },
        true
      );
    });
    await modelSel.focus();
    await page.keyboard.type(firstAvailable.label.slice(0, 6), { delay: 15 });
    await page.waitForFunction(
      (expected) => document.querySelector('[data-oysterun-model-switch-model="true"]')?.value === expected,
      firstAvailable.id,
      { timeout: 10_000 }
    );
    const changes = await page.evaluate(() => window.__p878Changes);
    assert.ok(changes.length >= 1 && changes.every((c) => c.isTrusted === true), JSON.stringify(changes));
    assert.equal(await saveBtn.isDisabled(), false);

    // Click Save ONCE -> exactly 1 real POST /session/model -> Host writes real .oysterun/config.json!
    await saveBtn.click();
    await waitFor("real Host model updated", async () => {
      const st = await api(`/session/status?session_id=${realSessionId}`, { token });
      return st.body?.model === firstAvailable.id;
    });
    assert.equal(modelPosts.length, 1, `expected exactly 1 POST /session/model, got ${modelPosts.length}`);
    assert.equal(modelPosts[0].model, firstAvailable.id);
    assert.equal(modelPosts[0].persist_config, true);

    // Read back real .oysterun/config.json from disk AND via Host's /dev/folder-config Session Setup reader!
    const folderConfigPath = join(realFolder, ".oysterun", "config.json");
    assert.equal(existsSync(folderConfigPath), true, ".oysterun/config.json must exist on disk");
    const folderConfig = JSON.parse(readFileSync(folderConfigPath, "utf8"));
    assert.equal(folderConfig.interface?.provider, "debug-fixture");
    assert.equal(folderConfig.interface?.model, firstAvailable.id);

    const folderRead = await api(`/dev/folder-config?path=${encodeURIComponent(realFolder)}`, { token });
    assert.equal(folderRead.status, 200, JSON.stringify(folderRead.body));
    const readModel = folderRead.body?.config?.interface?.model ?? folderRead.body?.interface?.model ?? folderRead.body?.model;
    assert.equal(readModel, firstAvailable.id, `Host /dev/folder-config must return persisted default: ${JSON.stringify(folderRead.body)}`);

    // Start a NEW Session in the SAME folder using the Host-read folder default!
    const startSecond = await api("/session/start", {
      method: "POST",
      token,
      body: {
        agent_id: "p878-real-follow-up",
        agent_folder: realFolder,
        session_name: "P878 New Session Inherits Default",
        provider: folderConfig.interface.provider,
        model: readModel,
        permission_mode: "default",
      },
    });
    assert.equal(startSecond.status, 200, JSON.stringify(startSecond.body));
    const secondStatus = await api(`/session/status?session_id=${startSecond.body.session_id}`, { token });
    assert.equal(secondStatus.status, 200);
    assert.equal(
      secondStatus.body.model,
      firstAvailable.id,
      `new Session in same folder must start with persisted model ${firstAvailable.id}, got ${secondStatus.body.model}`
    );

    await page.unrouteAll({ behavior: "ignoreErrors" });
    await context.close();
  } finally {
    await browser.close();
  }
});

const CODEX_VISIBLE_MODELS = [
  { id: "gpt-6.3-astra", label: "gpt-6.3-astra", hidden: false, default_reasoning_effort: "low", reasoning_effort_options: ["low", "medium", "high", "max"] },
  { id: "gpt-6.2-astra", label: "gpt-6.2-astra", hidden: false, default_reasoning_effort: "low", reasoning_effort_options: ["low", "medium", "high", "max"] },
  { id: "gpt-no-medium-default-high", label: "gpt-no-medium-default-high", hidden: false, default_reasoning_effort: "high", reasoning_effort_options: ["low", "high"] },
  { id: "gpt-no-medium-no-default", label: "gpt-no-medium-no-default", hidden: false, reasoning_effort_options: ["low", "high"] },
  { id: "gpt-no-effort", label: "gpt-no-effort", hidden: false, reasoning_effort_options: [] },
];

async function installCodexScenarioRoutes(page, initialScenario) {
  const state = {
    current: { ...initialScenario.current },
    requested: initialScenario.requested ? { ...initialScenario.requested } : null,
    switchState: initialScenario.switchState || "stable",
    requestId: initialScenario.requestId || null,
    error: initialScenario.error || null,
    lastResult: initialScenario.lastResult || null,
    models: initialScenario.models.map((m) => ({ ...m })),
    modelPosts: [],
  };

  await page.route(/\/session\/status\?/, async (route) => {
    try {
      const response = await route.fetch();
      const body = await response.json();
      if (body?.session_id === syntheticSessionId) {
        body.provider = "codex";
        body.model = state.current.model;
        body.reasoning_effort = state.current.reasoning_effort;
        body.model_switch = {
          supported: true,
          reasoning_effort_supported: true,
          state: state.switchState,
          current: { ...state.current },
          requested: state.requested ? { ...state.requested } : null,
          request_id: state.requestId,
          persist_config: false,
          error: state.error,
          last_result: state.lastResult,
        };
        body.provider_info = { id: "codex", label: "Codex", models: state.models };
      }
      await route.fulfill({ response, json: body });
    } catch {
      // Ignore in-flight request aborted during page/context teardown.
    }
  });

  await page.route(/\/sessions\/collection\?/, async (route) => {
    try {
      const response = await route.fetch();
      const body = await response.json().catch(() => null);
      const rewrite = (value) => {
        if (Array.isArray(value)) value.forEach(rewrite);
        else if (value && typeof value === "object") {
          if (value.session_id === syntheticSessionId && value.model_switch) {
            value.model_switch = {
              ...value.model_switch,
              supported: true,
              reasoning_effort_supported: true,
              state: state.switchState,
              current: { ...state.current },
              requested: state.requested ? { ...state.requested } : null,
              request_id: state.requestId,
              error: state.error,
              last_result: state.lastResult,
            };
          }
          Object.values(value).forEach(rewrite);
        }
      };
      rewrite(body);
      await route.fulfill({ response, json: body });
    } catch {
      // Ignore in-flight request aborted during page/context teardown.
    }
  });

  await page.route(/\/session\/model$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = JSON.parse(route.request().postData() || "{}");
    state.modelPosts.push(body);
    const nextModel = body.model;
    const nextEffort = body.reasoning_effort ?? null;
    const persistConfig = body.persist_config === true;
    const changed =
      nextModel !== state.current.model ||
      (nextEffort ?? null) !== (state.current.reasoning_effort ?? null);
    const from = { ...state.current };
    if (changed) state.current = { model: nextModel, reasoning_effort: nextEffort };
    const persistResult = persistConfig
      ? { status: "saved", folder_provider: "codex" }
      : undefined;
    if (changed) {
      state.lastResult = {
        request_id: `req-${state.modelPosts.length}`,
        outcome: "applied",
        from,
        to: { ...state.current },
        at: new Date().toISOString(),
        ...(persistResult ? { persist_config: persistResult } : {}),
      };
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        session_id: syntheticSessionId,
        model_switch: {
          supported: true,
          reasoning_effort_supported: true,
          state: "stable",
          current: { ...state.current },
          requested: null,
          request_id: null,
          persist_config: false,
          error: null,
          last_result: state.lastResult,
          changed,
          ...(persistResult ? { persist_config_result: persistResult } : {}),
        },
      }),
    });
  });

  return state;
}

test("2. Desktop (1280x800) Chat: removed model -> Escape cancel/reopen -> trusted keyboard pick of 1st available preserves medium -> single Save", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const state = await installCodexScenarioRoutes(page, {
      current: { model: "gpt-5.6-sol", reasoning_effort: "medium" },
      models: CODEX_VISIBLE_MODELS,
    });

    await signIn(page, `/app/sessions/${syntheticSessionId}/chat`);
    const chip = page.locator("header [data-oysterun-model-switch-chip='true']");
    await chip.waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      () => /gpt-5\.6-sol · medium/.test(document.querySelector("header [data-oysterun-model-switch-chip]")?.textContent || ""),
      undefined,
      { timeout: 10_000 }
    );

    // Open card via mouse click -> shows disabled unavailable option, Save disabled, 0 requests.
    await chip.click();
    await page.locator('[data-oysterun-model-switch-card="true"]').waitFor({ timeout: 10_000 });
    await maybeShot(page, "desktop-chat-removed-open");
    const modelSel = page.locator('[data-oysterun-model-switch-model="true"]');
    const saveBtn = page.locator('[data-oysterun-model-switch-apply="true"]');
    assert.equal(await modelSel.evaluate((el) => el.options[0]?.textContent), "gpt-5.6-sol (unavailable)");
    assert.equal(await modelSel.evaluate((el) => el.options[0]?.disabled), true);
    assert.equal(await saveBtn.isDisabled(), true);

    // Cancel without saving (Escape) & reopen -> still unchanged, 0 requests.
    await page.keyboard.press("Escape");
    await page.locator('[data-oysterun-model-switch-card="true"]').waitFor({ state: "detached", timeout: 10_000 });
    assert.equal(state.modelPosts.length, 0);
    await chip.click();
    await page.locator('[data-oysterun-model-switch-card="true"]').waitFor({ timeout: 10_000 });

    // Record genuine isTrusted events during trusted keyboard selection of 1st available (gpt-6.3-astra).
    await page.evaluate(() => {
      window.__p878ChatChanges = [];
      document.addEventListener(
        "change",
        (e) => {
          if (e.target instanceof Element && e.target.hasAttribute("data-oysterun-model-switch-model")) {
            window.__p878ChatChanges.push({ isTrusted: e.isTrusted, value: e.target.value, idx: e.target.selectedIndex });
          }
        },
        true
      );
    });
    await modelSel.focus();
    await page.keyboard.type("gpt-6.3", { delay: 15 });
    await page.waitForFunction(
      () => document.querySelector('[data-oysterun-model-switch-model="true"]')?.value === "gpt-6.3-astra",
      undefined,
      { timeout: 10_000 }
    );
    const changes = await page.evaluate(() => window.__p878ChatChanges);
    assert.equal(changes.length, 1);
    assert.equal(changes[0].isTrusted, true);
    assert.equal(changes[0].value, "gpt-6.3-astra");
    assert.equal(changes[0].idx, 1);
    assert.equal(await page.locator('[data-oysterun-model-switch-effort="true"]').inputValue(), "medium");
    assert.equal(await saveBtn.isDisabled(), false);
    await maybeShot(page, "desktop-chat-removed-selected-first");

    // Click Save ONCE -> single valid POST, card closes, chip updates to gpt-6.3-astra · medium.
    await saveBtn.click();
    await page.locator('[data-oysterun-model-switch-card="true"]').waitFor({ state: "detached", timeout: 10_000 });
    assert.equal(state.modelPosts.length, 1);
    assert.deepEqual(state.modelPosts[0], {
      session_id: syntheticSessionId,
      model: "gpt-6.3-astra",
      reasoning_effort: "medium",
    });
    await page.waitForFunction(
      () => /gpt-6\.3-astra · medium/.test(document.querySelector("header [data-oysterun-model-switch-chip]")?.textContent || ""),
      undefined,
      { timeout: 10_000 }
    );
    await maybeShot(page, "desktop-chat-removed-saved");
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await context.close();
  } finally {
    await browser.close();
  }
});

test("3. Tablet (820x1180) Chat: hidden current model, mouse click + effort fallbacks + no-effort + explicit user effort + indirect other->first", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 820, height: 1180 } });
    const page = await context.newPage();
    const state = await installCodexScenarioRoutes(page, {
      current: { model: "gpt-5.6-sol", reasoning_effort: "medium" },
      models: [
        ...CODEX_VISIBLE_MODELS,
        { id: "gpt-5.6-sol", label: "GPT-5.6 Sol", hidden: true, default_reasoning_effort: "low", reasoning_effort_options: ["low", "medium"] },
      ],
    });

    await signIn(page, `/app/sessions/${syntheticSessionId}/chat`);
    const chip = page.locator("header [data-oysterun-model-switch-chip='true']");
    await chip.waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      () => /GPT-5\.6 Sol · medium/.test(document.querySelector("header [data-oysterun-model-switch-chip]")?.textContent || ""),
      undefined,
      { timeout: 10_000 }
    );
    await chip.click();
    const card = page.locator('[data-oysterun-model-switch-card="true"]');
    await card.waitFor({ timeout: 10_000 });
    await maybeShot(page, "tablet-chat-hidden-open");

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    assert.equal(overflow, false, "tablet layout must not overflow horizontally");

    const modelSel = page.locator('[data-oysterun-model-switch-model="true"]');
    const effortSel = page.locator('[data-oysterun-model-switch-effort="true"]');
    const saveBtn = page.locator('[data-oysterun-model-switch-apply="true"]');
    assert.equal(await modelSel.evaluate((el) => el.options[0]?.textContent), "GPT-5.6 Sol (unavailable)");
    assert.equal(await modelSel.evaluate((el) => el.options[0]?.disabled), true);

    // Real mouse click on select + select unsupported-medium model -> falls back to valid default_reasoning_effort ('high').
    await modelSel.click();
    await modelSel.selectOption("gpt-no-medium-default-high");
    assert.equal(await effortSel.inputValue(), "high");

    // Select model with no default and no medium -> falls back to first option ('low').
    await modelSel.selectOption("gpt-no-medium-no-default");
    assert.equal(await effortSel.inputValue(), "low");

    // Select model with no effort options -> effort select hidden.
    await modelSel.selectOption("gpt-no-effort");
    assert.equal(await effortSel.count(), 0);

    // Indirect other (gpt-6.2-astra) -> back to first available (gpt-6.3-astra): STILL preserves baseline medium!
    await modelSel.selectOption("gpt-6.2-astra");
    assert.equal(await effortSel.inputValue(), "medium");
    await modelSel.selectOption("gpt-6.3-astra");
    assert.equal(await effortSel.inputValue(), "medium");

    // Explicit user effort selection ('high') takes precedence on subsequent switch.
    await effortSel.selectOption("high");
    await modelSel.selectOption("gpt-6.2-astra");
    assert.equal(await effortSel.inputValue(), "high");
    await modelSel.selectOption("gpt-6.3-astra");
    assert.equal(await effortSel.inputValue(), "high");

    await saveBtn.click();
    await card.waitFor({ state: "detached", timeout: 10_000 });
    assert.equal(state.modelPosts.length, 1);
    assert.deepEqual(state.modelPosts[0], {
      session_id: syntheticSessionId,
      model: "gpt-6.3-astra",
      reasoning_effort: "high",
    });

    await page.unrouteAll({ behavior: "ignoreErrors" });
    await context.close();
  } finally {
    await browser.close();
  }
});

test("4. Mobile (390x844) Profile: removed model preserves unrelated Session Name draft & leave-page guard, blocks tick-only, saves 1st available with persist_config", async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const state = await installCodexScenarioRoutes(page, {
      current: { model: "gpt-5.6-sol", reasoning_effort: "medium" },
      models: CODEX_VISIBLE_MODELS,
    });

    await signIn(page, `/app/sessions/${syntheticSessionId}/profile`);
    const modelSel = page.locator('[data-oysterun-model-switch-model="true"]');
    const persistToggle = page.locator('[data-oysterun-model-switch-persist-config="true"]');
    const saveBtn = page.locator('[data-oysterun-model-switch-apply="true"]');
    const nameInput = page.locator("#oysterun-profile-session-name");
    await modelSel.waitFor({ timeout: 20_000 });

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    assert.equal(overflow, false, "mobile 390px profile layout must not overflow horizontally");

    // Edit unrelated Profile draft (Session Name) without saving it.
    await nameInput.fill("Keep My Unsaved Name Draft");

    // Tick ONLY Update .oysterun/config.json while current model is removed -> Save MUST stay disabled!
    await persistToggle.click();
    assert.equal(await saveBtn.isDisabled(), true);
    assert.equal(state.modelPosts.length, 0);
    await maybeShot(page, "mobile-profile-removed-tick-only-blocked");

    // Pick 1st available (gpt-6.3-astra) -> medium preserved -> click Save ONCE.
    await modelSel.selectOption("gpt-6.3-astra");
    assert.equal(await page.locator('[data-oysterun-model-switch-effort="true"]').inputValue(), "medium");
    assert.equal(await saveBtn.isDisabled(), false);
    await saveBtn.click();
    await waitFor("profile notice", async () =>
      (await page.locator('[data-oysterun-shell-notice-dedupe-key]').textContent())?.includes("gpt-6.3-astra · medium")
    );
    await maybeShot(page, "mobile-profile-removed-saved");

    assert.equal(state.modelPosts.length, 1);
    assert.deepEqual(state.modelPosts[0], {
      session_id: syntheticSessionId,
      model: "gpt-6.3-astra",
      reasoning_effort: "medium",
      persist_config: true,
    });

    // Unrelated Session Name draft MUST still be preserved and Return to Chat MUST trigger Unsaved changes guard!
    assert.equal(await nameInput.inputValue(), "Keep My Unsaved Name Draft");
    await page.locator('button[aria-label="Return to Chat"]').click();
    const dialog = page.locator('[role="dialog"]');
    await dialog.waitFor({ timeout: 10_000 });
    assert.match((await dialog.textContent()) || "", /Unsaved changes/);
    await dialog.getByRole("button", { name: "Stay on Page" }).click();
    assert.equal(await nameInput.inputValue(), "Keep My Unsaved Name Draft");

    await page.unrouteAll({ behavior: "ignoreErrors" });
    await context.close();
  } finally {
    await browser.close();
  }
});

test("5. Empty model list & present non-first Profile folder-default-only save", async () => {
  const browser = await chromium.launch();
  try {
    // 5a: Empty model list in Profile -> select disabled, tick-only Save stays disabled, 0 requests.
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const state = await installCodexScenarioRoutes(page, {
        current: { model: "gpt-5.6-sol", reasoning_effort: "medium" },
        models: [],
      });
      await signIn(page, `/app/sessions/${syntheticSessionId}/profile`);
      const modelSel = page.locator('[data-oysterun-model-switch-model="true"]');
      const persistToggle = page.locator('[data-oysterun-model-switch-persist-config="true"]');
      const saveBtn = page.locator('[data-oysterun-model-switch-apply="true"]');
      await modelSel.waitFor({ timeout: 20_000 });
      assert.equal(await modelSel.isDisabled(), true);
      assert.equal(await modelSel.evaluate((el) => el.options[0]?.textContent), "gpt-5.6-sol (unavailable)");
      await persistToggle.click();
      assert.equal(await saveBtn.isDisabled(), true);
      assert.equal(state.modelPosts.length, 0);
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await context.close();
    }

    // 5b: Present non-first model (case-a) in Profile -> tick-only Save enabled & saves folder default without switching.
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const state = await installCodexScenarioRoutes(page, {
        current: { model: "gpt-5.6-sol", reasoning_effort: "medium" },
        models: [
          CODEX_VISIBLE_MODELS[0],
          CODEX_VISIBLE_MODELS[1],
          { id: "gpt-5.6-sol", label: "gpt-5.6-sol", hidden: false, default_reasoning_effort: "low", reasoning_effort_options: ["low", "medium", "high"] },
        ],
      });
      await signIn(page, `/app/sessions/${syntheticSessionId}/profile`);
      const modelSel = page.locator('[data-oysterun-model-switch-model="true"]');
      const persistToggle = page.locator('[data-oysterun-model-switch-persist-config="true"]');
      const saveBtn = page.locator('[data-oysterun-model-switch-apply="true"]');
      await modelSel.waitFor({ timeout: 20_000 });
      assert.equal(await modelSel.inputValue(), "gpt-5.6-sol");
      assert.equal(await saveBtn.isDisabled(), true);
      await persistToggle.click();
      assert.equal(await saveBtn.isDisabled(), false);
      await saveBtn.click();
      await waitFor("valid folder default notice", async () =>
        (await page.locator('[data-oysterun-shell-notice-dedupe-key]').textContent())?.includes("gpt-5.6-sol · medium")
      );
      assert.equal(state.modelPosts.length, 1);
      assert.deepEqual(state.modelPosts[0], {
        session_id: syntheticSessionId,
        model: "gpt-5.6-sol",
        reasoning_effort: "medium",
        persist_config: true,
      });
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await context.close();
    }
  } finally {
    await browser.close();
  }
});
