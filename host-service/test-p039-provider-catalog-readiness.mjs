// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { ProviderAuthManager } from "./provider-auth.mjs";
import { npmDocsToInclude } from "../tool_scripts/oysterun_npm_package_manifest.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const readRoot = (path) => readFileSync(join(root, path), "utf8");

function functionBody(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0, `missing ${startMarker}`);
  assert.ok(end > start, `missing boundary ${endMarker}`);
  return source.slice(start, end);
}

function createCatalogHarness(loadProviderCatalogSource, readCatalog) {
  return vm.runInNewContext(
    `(() => {
      const PROVIDER_CATALOG_STATUS_PENDING = "pending";
      const PROVIDER_CATALOG_STATUS_READY = "ready";
      const PROVIDER_CATALOG_STATUS_REQUEST_FAILED = "request_failed";
      let providerCatalogState = {
        status: "unknown",
        loaded: false,
        loading: false,
        error: "",
        providers: [],
      };
      let providerCatalogLoadPromise = null;
      const renderCreateRuntimeAvailability = () => {};
      const showBanner = () => {};
      const handleDashboardAuthFailure = async () => false;
      const readDashboardProviderCatalog = readCatalog;
      const applyProviderCatalogData = (data) => {
        providerCatalogState = {
          status: PROVIDER_CATALOG_STATUS_READY,
          loaded: true,
          loading: false,
          error: "",
          providers: data.providers || [],
        };
      };
      ${loadProviderCatalogSource}
      return {
        loadProviderCatalog,
        getState: () => ({ ...providerCatalogState }),
      };
    })()`,
    { readCatalog }
  );
}

const server = readRoot("host-service/server.mjs");
const providerAuth = readRoot("host-service/provider-auth.mjs");
const packageSource = readRoot("tool_scripts/package_oysterun_npm.mjs");

const serializer = functionBody(
  server,
  "function serializeProviderCatalogEntry",
  "function buildNativePayload"
);
assert.doesNotMatch(serializer, /providerAuthManager|getStatus|auth_status/);

const providersRoute = functionBody(
  server,
  'if (req.method === "GET" && path === "/providers")',
  'if (req.method === "POST" && path === "/providers/model-refresh")'
);
assert.doesNotMatch(providersRoute, /Promise\.all|providerAuthManager|getStatus/);
const modelRefreshRoute = functionBody(
  server,
  'if (req.method === "POST" && path === "/providers/model-refresh")',
  'if (req.method === "GET" && path === "/telegram/status")'
);
assert.match(modelRefreshRoute, /providerModelRefreshRunner/);
assert.doesNotMatch(
  modelRefreshRoute,
  /providerAuthManager|auth_status|serializeProviderAuthStatus/
);
assert.ok(
  server.includes('path === "/provider-auth/status"'),
  "dedicated provider auth status endpoint must remain available"
);

assert.match(providerAuth, /PROVIDER_AUTH_STATUS_TIMEOUT_MS = 5_000/);
assert.match(providerAuth, /timeout:\s*PROVIDER_AUTH_STATUS_TIMEOUT_MS/);
assert.match(providerAuth, /killSignal:\s*"SIGTERM"/);

let capturedAuthStatusInvocation = null;
const authManager = new ProviderAuthManager({
  getCurrentConfig: () => ({
    claude_command: "claude",
    codex_command: "codex",
  }),
  execFileFn: async (command, args, options) => {
    capturedAuthStatusInvocation = { command, args, options };
    return {
      stdout: JSON.stringify({
        loggedIn: false,
        authMethod: "test",
        apiProvider: "test",
      }),
      stderr: "",
    };
  },
});
const loggedOutStatus = await authManager.getStatus("claude");
assert.equal(loggedOutStatus.state, "required");
assert.equal(loggedOutStatus.canStartLogin, false);
assert.match(loggedOutStatus.message, /claude \/login in Host Terminal/);
assert.match(capturedAuthStatusInvocation.command, /\/claude$/);
assert.deepEqual(capturedAuthStatusInvocation.args, ["auth", "status"]);
assert.equal(capturedAuthStatusInvocation.options.timeout, 5_000);
assert.equal(capturedAuthStatusInvocation.options.killSignal, "SIGTERM");

const contract = readRoot("docs/routec/dev/provider_catalog_readiness.md");
assert.match(contract, /Availability Authority/);
assert.match(contract, /Authentication Authority/);
assert.match(contract, /request_failed/);
assert.match(contract, /P022/);
assert.match(contract, /P037/);
assert.ok(
  npmDocsToInclude.includes("docs/routec/dev/provider_catalog_readiness.md"),
  "canonical npm manifest must include provider catalog readiness docs"
);

console.log("P039 provider catalog readiness contracts passed.");
