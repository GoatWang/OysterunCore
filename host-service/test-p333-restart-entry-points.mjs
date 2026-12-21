// P333: execute every current JavaScript Restart entry point and observe its
// real request body (the retired SwiftUI dev/client/phone-app target was removed in P801/P840 T7).
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { FETCH_ROUTE } from "./cli-test-route.mjs";
import test from "node:test";
import { sha256Hex } from "../dev/client/connectivity/sha256.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { runProductCli } from "./cli/product-cli.mjs";
// P781: the Relay traffic-limit helpers (oysterunTrafficLimit.ts); a refused request is not part of this test.
const P781_TRAFFIC_LIMIT_STUB = { OYSTERUN_TRAFFIC_LIMIT_EVENT: 'oysterun-traffic-limit-reached', OYSTERUN_TRAFFIC_LIMIT_MESSAGE: 'Oysterun traffic limit reached.', OYSTERUN_TRAFFIC_LIMIT_TITLE: 'Oysterun traffic limit reached', OYSTERUN_TRAFFIC_LIMIT_TEXT: '', getOysterunTrafficLimitHostUrl: () => '', isOysterunTrafficLimitError: () => false, throwIfOysterunTrafficLimit: () => undefined };

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(hostServiceDir, "..");
const webChatRequire = createRequire(join(repoRoot, "dev/client/web-chat/package.json"));
const ts = webChatRequire("typescript");
// P493: OysterunHostClient imports the stopped-session token rules; the loader passes the real module.
const stoppedSessionToken = await import(
  pathToFileURL(join(repoRoot, "dev/client/connectivity/stopped-session-token.mjs")).href
);

const compileCommonJs = (relativePath, jsx = false) => {
  const sourcePath = join(repoRoot, relativePath);
  return ts.transpileModule(readFileSync(sourcePath, "utf8"), {
    fileName: sourcePath,
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
      jsx: jsx ? ts.JsxEmit.React : undefined,
      esModuleInterop: true,
    },
  }).outputText;
};

const plain = (value) => JSON.parse(JSON.stringify(value));

function loadSettingsSync() {
  const loaded = { exports: {} };
  vm.runInNewContext(compileCommonJs("dev/client/web-chat/src/oysterun/OysterunSettingsSync.ts"), {
    module: loaded,
    exports: loaded.exports,
  });
  return loaded.exports;
}

// P682: the website-target store is pure and runs as it is.
function loadWebsiteTargetStore() {
  const loaded = { exports: {} };
  vm.runInNewContext(compileCommonJs("dev/client/web-chat/src/oysterun/oysterunWebsiteTargetStore.ts"), {
    module: loaded,
    exports: loaded.exports,
  });
  return loaded.exports;
}

function loadSessionRowActions() {
  const calls = [];
  const module = { exports: {} };
  vm.runInNewContext(compileCommonJs("dev/client/web-chat/src/oysterun/sessionRowActions.tsx", true), {
    module, exports: module.exports, JSON, Object, Promise, encodeURIComponent,
    require(id) {
      if (id === "react") return webChatRequire("react");
      if (id === "./OysterunHostClient") return {
        markOysterunSessionUnread: async () => ({ changed: true }),
        requestOysterunSessionSurface: async (path, init) => {
          calls.push({ path, method: init.method, body: JSON.parse(init.body) });
          return { session_id: "p333-session" };
        },
      };
      if (id === './oysterunTrafficLimit' || id === '../../oysterunTrafficLimit') return P781_TRAFFIC_LIMIT_STUB;
      throw new Error(`Unexpected dependency ${id}`);
    },
  });
  return { actions: module.exports, calls };
}

function loadWebChatHostClient() {
  const calls = [];
  const module = { exports: {} };
  const storage = new Map();
  const controller = {
    getSnapshot: () => ({}), subscribe: () => () => undefined,
    reconcileCollection: async () => undefined, reconcileDecoration: async () => undefined,
    reset: () => undefined,
  };
  const feed = { connect() {}, disconnect() {}, handleManagedHostStatus() {} };
  const windowObject = {
    location: { origin: "https://host.test", pathname: "/app/sessions/p333-session/chat", search: "", hash: "" },
    localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: (key) => storage.delete(key) },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    addEventListener() {}, removeEventListener() {},
  };
  const moduleStubs = {
    "../../../../../host-service/user-error-translation.mjs": { translateHostErrorToUserMessage: (err) => (err instanceof Error ? err.message : String(err)) },
    "./oysterunUserError": { oysterunHostActionErrorText: (prefix) => `${prefix}. Try again.` },
    "./OysterunSiteTarget": { normalizeOysterunRouteCSiteBrowserTarget: (value) => value },
    "@capacitor/app": { App: { getInfo: async () => ({ id: "test", version: "1" }) } },
    "@capacitor/core": { Capacitor: { isNativePlatform: () => false, getPlatform: () => "web", isPluginAvailable: () => false } },
    "./device/OysterunDevice": { isOysterunIOSApp: () => false },
    "../../../connectivity/managed-host-browser.mjs": {
      classifyManagedHostBrowserOrigin: () => ({ kind: "direct_host", managed_transport_enabled: false }),
      closeManagedHostBrowserConnection: async () => undefined,
      configureManagedHostTicketProvider() {},
      ensureManagedHostBrowserConnectionActive: () => null,
      getManagedHostCloudIdentity: () => null,
      getManagedHostConnectionStatus: () => ({ managed_transport_enabled: false }),
      getManagedHostPresenceConfiguration: () => null,
      invalidateManagedHostAvailabilityProbes() {},
      isTrustedManagedCloudApiOrigin: () => false,
      managedBlobDownload: async () => undefined,
      managedBlobUpload: async () => undefined,
      managedHostFetch: async (path, init) => {
        calls.push({ path, method: init.method, body: JSON.parse(init.body) });
        return { ok: true, status: 200, json: async () => ({ session_id: "p333-session", agent_id: "p333-agent", resumed: true }) };
      },
      normalizeTrustedManagedCloudStage: (value) => {
        const s = String(value || "").trim().toLowerCase();
        return ["prod", "beta", "dev"].includes(s) ? s : null;
      },
      subscribeManagedHostConnectionStatus: () => () => undefined,
      waitForManagedHostAvailability: async () => undefined,
    },
    "../../../connectivity/managed-host-unavailable-response.mjs": {
      isManagedHostUnavailableResponse: async () => false,
      isManagedHostSuspendedHtmlResponse: async () => false,
    },
    "../../../web/src/host-notification-feed.mjs": { createHostNotificationFeedController: () => feed },
    "../../../connectivity/stopped-session-token.mjs": stoppedSessionToken,
    "../../../connectivity/session-navigation-intent.mjs": {
      buildNormalizedSessionChatPath: () => "/app/sessions/p333-session/chat",
      classifySessionChatNavigationFromUrls: () => "same_session",
      SESSION_CHAT_NAVIGATION_OUTCOMES: {},
    },
    "../../../session-data/session-data-controller.mjs": { createSessionDataController: () => controller },
    "./OysterunCompletedMessageNeighborContract": { assertOysterunCompletedMessageNeighborsResponse: (value) => value },
    "./OysterunToolDetailResponseContract": { assertOysterunToolEventDetailResponseContract: (value) => value },
    "./OysterunInAppNavigation": { openOysterunAppPath() {} },
    // P654: the Session list feed also resumes on the App's native window focus event (P635).
    "./OysterunNativeWindowFocus": { OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT: "oysterun-native-window-focus" },
    // P506: the pure settings sync rules run as they are.
    "./OysterunSettingsSync": loadSettingsSync(),
    "./oysterunWebsiteTargetStore": loadWebsiteTargetStore(),
    "./oysterunHostDraftSync": { getOysterunTabClientId: () => "p333-tab", nextOysterunDraftClientSeq: () => 1 },
    "../../../connectivity/sha256.mjs": { sha256Hex },
  };
  vm.runInNewContext(compileCommonJs("dev/client/web-chat/src/oysterun/OysterunHostClient.ts"), {
    module, exports: module.exports,
    require(id) {
      if (id in moduleStubs) return moduleStubs[id];
      if (id === './oysterunTrafficLimit' || id === '../../oysterunTrafficLimit') return P781_TRAFFIC_LIMIT_STUB;
      throw new Error(`Unexpected dependency ${id}`);
    },
    console, window: windowObject,
    document: { cookie: "", addEventListener() {}, removeEventListener() {} },
    navigator: {}, URL, URLSearchParams, Headers, Request, Response, Blob, FormData,
    AbortController, TextEncoder, TextDecoder, JSON, Object, Promise, Date, Math,
    Set, Map, Error, setTimeout, clearTimeout, setInterval, clearInterval,
  });
  return { client: module.exports, calls };
}

async function runCliRestart(targetArgs, env = {}) {
  const calls = [];
  let stderr = "";
  const origin = "https://host.test";
  const code = await runProductCli({
    transport: FETCH_ROUTE,
    argv: ["sessions", "restart", "--host", origin, "--token", "fixture-token", ...targetArgs, "--confirm", "--json"],
    env: { OYSTERUN_HOST_ORIGIN: origin, ...env }, stdout: { write() {} }, stderr: { write(value) { stderr += value; } },
    fetchFn: async (address, init) => {
      calls.push({ path: new URL(address).pathname, method: init.method, body: JSON.parse(init.body) });
      return { ok: true, status: 200, text: async () => JSON.stringify({ session_id: "p333-session", agent_id: "p333-agent", resumed: true }) };
    },
  });
  assert.equal(code, 0, stderr);
  return calls;
}

test("P333 Sessions Restart executes with only session_id", async () => {
  const { actions, calls } = loadSessionRowActions();
  await actions.runSessionLifecycleAction("restart", { session_id: "p333-session" });
  assert.deepEqual(plain(calls), [{ path: "/session/restart", method: "POST", body: { session_id: "p333-session" } }]);
});

// P421: the Session sidebar row menu is the list's Restart (the Sessions page is gone).
test("P333 the Session sidebar delegates Restart to the shared lifecycle action", () => {
  const source = readFileSync(join(repoRoot, "dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx"), "utf8");
  assert.match(source, /await runSessionLifecycleAction\(action, row\)/);
});

test("P333 web-chat Restart executes with only session_id", async () => {
  const { client, calls } = loadWebChatHostClient();
  await client.restartOysterunHostSession();
  assert.deepEqual(plain(calls), [{ path: "/session/restart", method: "POST", body: { session_id: "p333-session" } }]);
});

test("P333 CLI sessions restart executes with only an explicit session_id", async () => {
  const calls = await runCliRestart(["--session-id", "p333-session"]);
  assert.deepEqual(calls, [{ path: "/session/restart", method: "POST", body: { session_id: "p333-session" } }]);
});

test("P333 CLI sessions restart executes with only an explicit session_ref", async () => {
  const calls = await runCliRestart(["--session-ref", "P333 named Session"]);
  assert.deepEqual(calls, [{ path: "/session/restart", method: "POST", body: { session_ref: "P333 named Session" } }]);
});

test("P333 CLI sessions restart executes with only OYSTERUN_SESSION_ID", async () => {
  const calls = await runCliRestart([], { OYSTERUN_SESSION_ID: "p333-env-session" });
  assert.deepEqual(calls, [{ path: "/session/restart", method: "POST", body: { session_id: "p333-env-session" } }]);
});
