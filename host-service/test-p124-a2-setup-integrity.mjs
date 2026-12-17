// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import * as sessionIdentity from "../dev/client/web-chat/src/oysterun/sessionIdentity.js";
import * as refreshIcon from "../dev/client/icons/refresh-icon.mjs";
import { resolveAgentRuntimeConfig, summarizeAgentConfig } from "./agent-config.mjs";
import { hashDashboardPassword } from "./dashboard-password.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const sha256Bytes = (value) => createHash("sha256").update(value).digest("hex");
const webChatRequire = createRequire(join(root, "dev/client/web-chat/package.json"));
const React = webChatRequire("react");
const TestRenderer = webChatRequire("react-test-renderer");
const { act } = TestRenderer;
const ts = webChatRequire("typescript");
// P541 moved the runtime picker rule into its own module; the real module is loaded, not a stub.
const providerPickerModule = { exports: {} };
new Function("module", "exports", ts.transpileModule(
  readFileSync(join(root, "dev/client/web-chat/src/oysterun/surfaces/sessions/sessionSetupProviderPicker.ts"), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }
).outputText)(providerPickerModule, providerPickerModule.exports);
const controlsModule = { exports: {} };
const controlsPath = join(root, "dev/client/web-chat/src/oysterun/OysterunControls.tsx");
vm.runInNewContext(ts.transpileModule(readFileSync(controlsPath, "utf8"), {
  fileName: controlsPath,
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText, {
  module: controlsModule, exports: controlsModule.exports,
  require(id) {
    if (id === "react") return React;
    if (id === "./OysterunControls.css") return {};
    if (id === "../../../icons/refresh-icon.mjs") return refreshIcon;
    throw new Error(`Unexpected controls dependency ${id}`);
  },
});
const setupSourcePath = join(root, "dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx");
const compiledSetup = ts.transpileModule(readFileSync(setupSourcePath, "utf8"), {
  fileName: setupSourcePath,
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText;
const flushSetup = async () => {
  for (let index = 0; index < 10; index += 1) await new Promise((resolve) => setImmediate(resolve));
};

function loadSetup({ query = "", storage }) {
  const navigations = [];
  const module = { exports: {} };
  const request = async (requestPath) => {
    if (requestPath === "/providers") return { providers: [{ id: "codex", label: "Codex", command_available: true, default_model: "gpt-test", models: [{ id: "gpt-test" }], approval_policy_options: ["on-request"] }] };
    if (requestPath === "/dev/preferences") return { resolved_default_browse_path: "/tmp/default", provider_permission: { debug_mode_dropdown_enable: false }, session_defaults: { default_provider: "codex", codex: {} } };
    if (requestPath === "/sessions/tags/recent") return { tags: [] };
    if (requestPath === "/sessions/collection?view=all") return { rows: [] };
    if (requestPath.startsWith("/dev/folder-config?")) return { agent_folder: "/tmp/returned", hasConfig: false, websiteEligible: false };
    if (requestPath.startsWith("/agent/provider-skill-status?")) return { disabled: true, can_install: false, default_checked: false };
    throw new Error(`Unexpected Host request: ${requestPath}`);
  };
  const windowObject = {
    addEventListener() {}, removeEventListener() {}, requestAnimationFrame: (callback) => callback(),
    setTimeout, clearTimeout, location: { pathname: "/app/session-setup", search: query ? `?${query}` : "" },
  };
  vm.runInNewContext(compiledSetup, {
    AbortController, Error, FormData, JSON, Map, Math, Object, Promise, React, Set, String, URLSearchParams,
    console, crypto: { randomUUID: () => "p124-draft" },
    document: { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" },
    exports: module.exports, globalThis: { crypto: { randomUUID: () => "p124-draft" } }, module,
    require(id) {
      if (id === "react") return React;
      if (id === "../../sessionIdentity") return sessionIdentity;
      if (id === "../../OysterunControls") return controlsModule.exports;
      if (id === "react-router-dom") return {
        useLocation: () => ({ pathname: "/app/session-setup", search: query, state: null }),
        useNavigate: () => (target, options) => navigations.push({ target, options }),
        useSearchParams: () => [new URLSearchParams(query)],
      };
      if (id === "../../../../../connectivity/managed-host-browser.mjs") return { subscribeManagedHostConnectionStatus: () => () => undefined };
      if (id === "../../OysterunHostClient") return { oysterunHostPageErrorText: (reason) => reason?.message || String(reason), recordOysterunHostTelemetryFeature: () => {}, requestOysterunSessionSurface: request };
      if (id === "../../OysterunSessionSetupDiagnostics") return { createSessionSetupProviderCheckDiagnostics: () => null };
      if (id === "../../OysterunShellNotice") return { showOysterunShellNotice() {} };
      if (id === "../profile/SessionTagPicker") return { SessionTagPicker: ({ tags, commitRef }) => { commitRef.current = () => tags; return React.createElement("div"); } };
      if (id === "../shared/SharedHostFrame") return { SharedHostFrame: ({ children }) => React.createElement("div", null, children) };
      if (id === "./sessionSetupProviderPicker") return providerPickerModule.exports;
      if (id === "../../OysterunInAppNavigation") return { reopenOysterunSessionChat() {}, openOysterunAppPath() {} };
      if (id === "../../oysterunUserError") return { oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || "")), oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || "")}` };
      if (id === "../../oysterunTrafficLimit") return { isOysterunTrafficLimitError: () => false, OYSTERUN_TRAFFIC_LIMIT_MESSAGE: "Oysterun traffic limit reached." };
      if (id.endsWith(".css")) return {};
      throw new Error(`Unexpected dependency ${id}`);
    },
    sessionStorage: storage, setTimeout, clearTimeout, window: windowObject,
  });
  return { Component: module.exports.SessionSetupSurface, navigations };
}

async function mountSetup(harness) {
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(harness.Component)); await flushSetup(); });
  return renderer;
}

const setupById = (renderer, id) => renderer.root.find((node) => node.props.id === id);

test("P124 R04 GET folder-config leaves Agent config state byte-identical", async () => {
  const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p124-r04-http-"));
  const configDir = join(testRoot, "host");
  const absentFolder = join(testRoot, "agents", "absent");
  const existingFolder = join(testRoot, "agents", "existing");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(absentFolder, { recursive: true });
  mkdirSync(join(existingFolder, ".oysterun"), { recursive: true });
  const existingConfigPath = join(existingFolder, ".oysterun", "config.json");
  const originalBytes = '{\n    "interface": {\n        "type": "coding",\n        "provider": "claude"\n    }\n}';
  writeFileSync(existingConfigPath, originalBytes);
  const originalHash = sha256Bytes(readFileSync(existingConfigPath));
  const password = "p124-route-test";
  const port = await new Promise((resolve) => {
    const listener = createServer();
    listener.listen(0, "127.0.0.1", () => {
      const address = listener.address();
      listener.close(() => resolve(address.port));
    });
  });
  writeFileSync(join(configDir, "config.json"), JSON.stringify({
    port,
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword(password),
    default_browse_path: join(testRoot, "agents"),
    managed_tunnel_enabled: false,
  }));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_"))
  );
  Object.assign(env, {
    HOME: testRoot,
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_REPO_ROOT: root,
  });
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: __dirname,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (chunk) => { logs += chunk; });
  child.stderr.on("data", (chunk) => { logs += chunk; });
  const origin = `http://127.0.0.1:${port}`;
  let token = null;
  const request = async (requestPath, options = {}) => {
    const response = await fetch(origin + requestPath, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers,
      },
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    const deadline = Date.now() + 15000;
    while (true) {
      try {
        if ((await fetch(`${origin}/health`)).ok) break;
      } catch {}
      assert(Date.now() < deadline, `test Host cold start timed out\n${logs}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const login = await request("/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "admin", password }),
    });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    token = login.body.token;

    const absent = await request(
      `/dev/folder-config?path=${encodeURIComponent(absentFolder)}`
    );
    assert.equal(absent.status, 200, JSON.stringify(absent.body));
    assert.equal(existsSync(join(absentFolder, ".oysterun")), false);

    const existing = await request(
      `/dev/folder-config?path=${encodeURIComponent(existingFolder)}`
    );
    assert.equal(existing.status, 200, JSON.stringify(existing.body));
    assert.equal(sha256Bytes(readFileSync(existingConfigPath)), originalHash);
    assert.equal(readFileSync(existingConfigPath, "utf8"), originalBytes);
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", resolve);
      setTimeout(() => child.kill("SIGKILL"), 2000).unref();
    });
    rmSync(testRoot, { recursive: true, force: true });
  }
});

test("P124 R04 runtime read path leaves absent config absent", () => {
  const folderPath = mkdtempSync(join(tmpdir(), "oysterun-p124-r04-absent-"));
  try {
    const configDir = join(folderPath, ".oysterun");
    const configPath = join(configDir, "config.json");
    assert.equal(existsSync(configPath), false);
    assert.equal(existsSync(configDir), false);
    summarizeAgentConfig(folderPath);
    resolveAgentRuntimeConfig(folderPath);
    assert.equal(existsSync(configPath), false);
    assert.equal(existsSync(configDir), false);
  } finally {
    rmSync(folderPath, { recursive: true, force: true });
  }
});

test("P124 R04 runtime read path keeps existing config byte-identical", () => {
  const folderPath = mkdtempSync(join(tmpdir(), "oysterun-p124-r04-existing-"));
  try {
    const configDir = join(folderPath, ".oysterun");
    const configPath = join(configDir, "config.json");
    mkdirSync(configDir, { recursive: true });
    const originalBytes = '{\n    "interface": {\n        "type": "coding",\n        "provider": "claude"\n    }\n}';
    writeFileSync(configPath, originalBytes);
    const beforeHash = sha256Bytes(readFileSync(configPath));
    summarizeAgentConfig(folderPath);
    resolveAgentRuntimeConfig(folderPath);
    assert.equal(sha256Bytes(readFileSync(configPath)), beforeHash);
    assert.equal(readFileSync(configPath, "utf8"), originalBytes);
  } finally {
    rmSync(folderPath, { recursive: true, force: true });
  }
});

test("P124 R07 React Session Setup preserves its draft through Folder Picker", async (t) => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: (key) => values.delete(key) };
  const initial = loadSetup({ query: "return_path=%2Fapp%2Fsessions", storage });
  const first = await mountSetup(initial); t.after(() => first.unmount());
  await act(async () => {
    setupById(first, "create-session-name").props.onChange({ target: { value: "P124 saved draft" } });
    setupById(first, "create-agent-folder").props.onChange({ target: { value: "/tmp/original" } });
    await flushSetup();
  });
  await act(async () => setupById(first, "create-agent-folder-picker").props.onClick());
  assert.equal(values.has("oysterun_session_setup_react_draft:p124-draft"), true);
  const pickerTarget = new URL(initial.navigations.at(-1).target, "https://host.test");
  assert.equal(pickerTarget.pathname, "/app/folder-picker");
  assert.equal(pickerTarget.searchParams.get("target"), "create-agent-folder");
  assert.equal(pickerTarget.searchParams.get("path"), "/tmp/original");
  const returnPath = pickerTarget.searchParams.get("return_path");
  assert.match(returnPath, /folder_picker_draft=p124-draft/);

  const returnedQuery = `${new URL(returnPath, "https://host.test").searchParams}&folder=%2Ftmp%2Freturned`;
  const returned = loadSetup({ query: returnedQuery, storage });
  const second = await mountSetup(returned); t.after(() => second.unmount());
  assert.equal(setupById(second, "create-session-name").props.value, "P124 saved draft");
  assert.equal(setupById(second, "create-agent-folder").props.value, "/tmp/returned");
  assert.equal(values.has("oysterun_session_setup_react_draft:p124-draft"), false);
  assert.equal(returned.navigations.some(({ options }) => options?.replace === true), true);
});
