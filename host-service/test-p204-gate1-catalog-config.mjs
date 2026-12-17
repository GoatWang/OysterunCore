#!/usr/bin/env node

// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  getDefaultSessionDefaults,
  getProviderApprovalPolicyOptions,
  normalizeSessionDefaults,
} from "./config.mjs";
import { resolveAgentRuntimeConfig } from "./agent-config.mjs";
import {
  buildProviderCommandConfigUpdates,
  resolveProviderCommand,
} from "./provider-command-detection.mjs";
import {
  GrokAcpModelDiscoveryError,
  normalizeGrokAcpModelState,
} from "./grok-acp-model-discovery.mjs";
import {
  inspectGrokCommandVersion,
  parseGrokVersionOutput,
} from "./grok-version.mjs";
import {
  loadProviderModelCatalogState,
  writeProviderModelParams,
} from "./provider-model-params.mjs";
import { ProviderModelRefreshRunner } from "./provider-model-refresh-runner.mjs";
import { ProviderAuthManager } from "./provider-auth.mjs";
import {
  getProvider,
  listProviders,
  resolveProviderModelCatalogSelection,
} from "./provider-registry.mjs";

const hostDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(hostDir);

function executable(path) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "#!/bin/sh\nexit 0\n", "utf8");
  chmodSync(path, 0o755);
  return path;
}

function xaiCatalog() {
  return [
    {
      id: "grok-live-a",
      label: "Grok Live A",
      reasoningEffortOptions: ["low", "high"],
      defaultReasoningEffort: "high",
      hidden: false,
      isDefault: true,
    },
    {
      id: "grok-live-no-effort",
      label: "Grok Live No Effort",
      reasoningEffortOptions: [],
      defaultReasoningEffort: null,
      hidden: false,
      isDefault: false,
    },
  ];
}

test("official Grok command discovery is bounded and first class", () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p204-command-"));
  try {
    const bin = join(root, "bin");
    const grok = executable(join(bin, "grok"));
    const resolved = resolveProviderCommand("xai", {
      env: { HOME: root, PATH: bin },
      configuredIntent: "auto",
      fallbackDirectories: [],
    });
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.command, grok);
    assert.equal(resolved.source, "path");
    assert.equal(resolved.provider, "xai");
    assert.equal(
      resolveProviderCommand("xai", {
        config: { grok_command: "grok" },
        env: { HOME: root, PATH: bin },
        fallbackDirectories: [],
      }).intent,
      "auto"
    );

    assert.equal(
      resolveProviderCommand("xai", {
        env: { HOME: root, PATH: "" },
        configuredCommand: join(root, "missing-grok"),
        configuredIntent: "manual",
        fallbackDirectories: [],
      }).status,
      "invalid_configured_path"
    );
    assert.equal(
      resolveProviderCommand("xai", {
        env: { HOME: root, PATH: "" },
        configuredIntent: "disabled",
      }).status,
      "explicitly_disabled"
    );
    const updates = buildProviderCommandConfigUpdates(
      { provider_command_intent: {} },
      {
        claude: {
          provider: "claude",
          status: "not_found",
          command: null,
        },
        codex: {
          provider: "codex",
          status: "not_found",
          command: null,
        },
        xai: resolved,
        agy: {
          provider: "agy",
          status: "not_found",
          command: null,
        },
        opencode: {
          provider: "opencode",
          status: "not_found",
          command: null,
        },
      }
    );
    assert.equal(updates.grok_command, grok);
    assert.equal(updates.provider_command_intent.xai, "auto");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Grok auth status remains provider owned and does not start login", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p204-auth-"));
  try {
    const grok = executable(join(root, "grok"));
    const manager = new ProviderAuthManager({
      getCurrentConfig: () => ({
        grok_command: grok,
        provider_command_intent: { xai: "manual" },
      }),
      execFileFn: async () => {
        throw new Error("xAI auth status must not invoke a managed probe");
      },
      spawnFn: () => {
        throw new Error("xAI auth status must not start a login job");
      },
    });
    const status = await manager.getStatus("xai");
    assert.equal(status.supported, true);
    assert.equal(status.commandAvailable, true);
    assert.equal(status.state, "unknown");
    assert.equal(status.canStartLogin, false);
    assert.equal(status.configurationPath, "grok login");
    assert.match(status.message, /owned by the official CLI/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Grok normalization consumes structured ACP modelState only", () => {
  const normalized = normalizeGrokAcpModelState({
    modelState: {
      currentModelId: "GROK-LIVE-A",
      availableModels: [
        {
          modelId: "GROK-LIVE-A",
          name: "Grok Live A",
          reasoningEffort: {
            availableValues: [{ value: "LOW" }, { value: "HIGH" }],
            currentValue: "HIGH",
          },
        },
        { modelId: "grok-live-no-effort", name: "Grok Live No Effort" },
      ],
    },
  });
  assert.equal(normalized.current_model_id, "grok-live-a");
  assert.equal(normalized.available_models_count, 2);
  assert.equal(normalized.model_state_location, "modelState");
  assert.deepEqual(normalized.models, xaiCatalog());

  const metadataNormalized = normalizeGrokAcpModelState({
    _meta: {
      modelState: {
        currentModelId: "GROK-LIVE-A",
        availableModels: [
          {
            modelId: "GROK-LIVE-A",
            name: "Grok Live A",
            _meta: {
              reasoningEfforts: ["LOW", "HIGH"],
              reasoningEffort: "HIGH",
            },
          },
          { modelId: "grok-live-no-effort", name: "Grok Live No Effort" },
        ],
      },
      unknownAdditive: { remainsForwardCompatible: true },
    },
  });
  assert.equal(metadataNormalized.model_state_location, "_meta.modelState");
  assert.deepEqual(metadataNormalized.models, xaiCatalog());

  assert.throws(
    () => normalizeGrokAcpModelState({ output: "grok-live-a" }),
    (error) =>
      error instanceof GrokAcpModelDiscoveryError &&
      error.code === "grok_acp_model_state_missing"
  );
  assert.throws(
    () => normalizeGrokAcpModelState({ modelState: { availableModels: "text" } }),
    (error) =>
      error instanceof GrokAcpModelDiscoveryError &&
      error.code === "grok_acp_available_models_missing"
  );
});

test("Grok 1.0.25+ is accepted and older Grok requires a visible update", () => {
  assert.equal(
    parseGrokVersionOutput("grok 1.0.25 (fixture) [stable]").version,
    "1.0.25"
  );
  const supported = inspectGrokCommandVersion("/fixture/grok", {
    execFileSyncFn: (_command, args) => {
      assert.deepEqual(args, ["--no-auto-update", "--version"]);
      return "grok 1.0.26 (fixture) [stable]";
    },
  });
  assert.equal(supported.supported, true);
  assert.equal(supported.update_required, false);
  const old = inspectGrokCommandVersion("/fixture/grok", {
    execFileSyncFn: () => "grok 1.0.24 (fixture) [stable]",
  });
  assert.equal(old.supported, false);
  assert.equal(old.update_required, true);
  assert.match(old.notice, /unsupported/);
  assert.match(old.notice, /1\.0\.25 or newer/);

  const root = mkdtempSync(join(tmpdir(), "oysterun-p204-version-registry-"));
  try {
    const grok = executable(join(root, "grok"));
    const xai = listProviders({
      config: {
        grok_command: grok,
        provider_command_intent: { xai: "manual" },
      },
      configDir: root,
      grokVersionProbe: () => old,
    }).find((entry) => entry.id === "xai");
    assert.equal(xai.commandResolution.update_required, true);
    assert.equal(xai.commandResolution.supported_version, false);
    assert.match(xai.commandResolution.notice, /1\.0\.25 or newer/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("params retain last-success catalog and expose stale/error truth", () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p204-params-"));
  try {
    writeProviderModelParams(
      {
        provider_models: {
          xai: {
            source: "grok_acp_model_state_available_models",
            refreshed_at: "2026-09-10T01:00:00.000Z",
            models: xaiCatalog(),
          },
        },
        provider_runtime: {
          xai: {
            probe_status: "error",
            last_success_at: "2026-09-10T01:00:00.000Z",
            last_attempt_at: "2026-09-10T02:00:00.000Z",
            last_error: "structured ACP refresh failed",
          },
        },
      },
      { configDir: root }
    );
    const state = loadProviderModelCatalogState("xai", { configDir: root });
    assert.equal(state.status.source, "grok_acp_model_state_available_models");
    assert.equal(state.status.available, true);
    assert.equal(state.status.stale, true);
    assert.equal(state.status.error, "structured ACP refresh failed");
    assert.equal(state.status.refreshed_at, "2026-09-10T01:00:00.000Z");
    assert.deepEqual(state.models, xaiCatalog());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("xAI refresh writes structured success and preserves catalog on error", async () => {
  const now = Date.parse("2026-09-10T03:00:00.000Z");
  const initialParams = {
    version: 1,
    provider_models: { xai: { source: "previous", models: xaiCatalog() } },
    provider_runtime: {},
    refresh: {},
  };
  let lastPatch = null;
  const common = {
    readConfigFn: () => ({ grok_command: "/fixture/grok" }),
    readParamsFn: () => ({ params: initialParams }),
    writeParamsFn: (patch) => {
      lastPatch = patch;
      return {
        path: "/fixture/params.json",
        params: {
          ...initialParams,
          provider_models: {
            ...initialParams.provider_models,
            ...(patch.provider_models || {}),
          },
          provider_runtime: patch.provider_runtime || {},
          refresh: patch.refresh || {},
        },
      };
    },
    appendOperationLogFn: () => {},
    getConfiguredProviderCommandFn: () => "/fixture/grok",
    isProviderCommandAvailableFn: () => true,
    nowFn: () => now,
    logger: { warn() {} },
  };
  const success = new ProviderModelRefreshRunner({
    ...common,
    discoverGrokProviderModelsFn: async () => ({
      models: xaiCatalog(),
      command_available: true,
      acp_model_state_supported: true,
      leader_socket_scope: "host_config_runtime",
    }),
  });
  const successResult = await success.refreshProvider("xai");
  assert.equal(successResult.status, "refreshed");
  assert.equal(
    lastPatch.provider_models.xai.source,
    "grok_acp_model_state_available_models"
  );
  assert.equal(lastPatch.provider_runtime.xai.probe_status, "success");

  const failure = new ProviderModelRefreshRunner({
    ...common,
    discoverGrokProviderModelsFn: async () => {
      throw new Error("fixture structured discovery failure");
    },
  });
  const failureResult = await failure.refreshProvider("xai");
  assert.equal(failureResult.status, "error");
  assert.deepEqual(lastPatch.provider_models, {});
  assert.equal(lastPatch.provider_runtime.xai.probe_status, "error");
  assert.match(lastPatch.provider_runtime.xai.last_error, /structured discovery/);
});

test("registry and defaults expose accepted provider capability truth", () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p204-registry-"));
  try {
    writeProviderModelParams(
      {
        provider_models: {
          xai: {
            source: "fixture",
            models: xaiCatalog(),
          },
        },
      },
      { configDir: root }
    );
    const config = {
      session_defaults: {
        xai: {
          model: "retired-saved-model",
          reasoning_effort: "high",
          approval_policy: "always-approve",
        },
      },
    };
    const providers = listProviders({ config, configDir: root });
    const xai = providers.find((provider) => provider.id === "xai");
    const claude = providers.find((provider) => provider.id === "claude");
    const codex = providers.find((provider) => provider.id === "codex");
    assert.equal(xai.label, "Grok");
    assert.equal(xai.capabilities.resume, true);
    assert.equal(claude.capabilities.resume, true);
    assert.equal(codex.capabilities.resume, true);
    assert.equal(xai.savedDefaultModel, "retired-saved-model");
    assert.equal(xai.savedDefaultModelAvailable, false);
    assert.equal(xai.defaultModel, "grok-live-a");
    assert.equal(
      xai.modelCatalogStatus.saved_default_model,
      "retired-saved-model"
    );
    assert.equal(
      resolveProviderModelCatalogSelection("xai", {}, { config, configDir: root })
        .model,
      "grok-live-a"
    );
    assert.equal(
      config.session_defaults.xai.model,
      "retired-saved-model",
      "effective fallback must not rewrite the saved preference"
    );
    assert.deepEqual(getProviderApprovalPolicyOptions("xai"), [
      "always-approve",
      "default",
    ]);

    assert.deepEqual(
      resolveProviderModelCatalogSelection(
        "xai",
        { model: "grok-live-a", reasoningEffort: "low" },
        { config, configDir: root }
      ),
      {
        provider: "xai",
        model: "grok-live-a",
        reasoningEffort: "low",
        modelEntry: xaiCatalog()[0],
      }
    );
    assert.equal(
      resolveProviderModelCatalogSelection(
        "xai",
        { model: "grok-live-no-effort" },
        { config, configDir: root }
      ).reasoningEffort,
      null
    );
    assert.throws(
      () =>
        resolveProviderModelCatalogSelection(
          "xai",
          { model: "grok-live-no-effort", reasoningEffort: "high" },
          { config, configDir: root }
        ),
      /Reasoning effort is unavailable/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("xAI config defaults are low interruption and provider owned", () => {
  const defaults = getDefaultSessionDefaults();
  assert.deepEqual(defaults.xai, {
    model: null,
    reasoning_effort: null,
    approval_policy: "always-approve",
    dangerous_mode: false,
    image_input_enabled: false,
  });
  const normalized = normalizeSessionDefaults({
    default_provider: "xai",
    xai: {
      model: "GROK-LIVE-A",
      reasoning_effort: "HIGH",
      approval_policy: "default",
      dangerous_mode: true,
      image_input_enabled: true,
    },
  });
  assert.equal(normalized.default_provider, "xai");
  assert.deepEqual(normalized.xai, {
    model: "grok-live-a",
    model_selection_source: "user",
    reasoning_effort: "high",
    approval_policy: "default",
    dangerous_mode: false,
    image_input_enabled: false,
  });
});

test("xAI runtime config uses P208 precedence and rejects non-catalog models", () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p204-precedence-"));
  const configDir = join(root, "host");
  const folder = join(root, "agent");
  const folderConfigDir = join(folder, ".oysterun");
  const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  try {
    mkdirSync(configDir, { recursive: true });
    mkdirSync(folderConfigDir, { recursive: true });
    writeFileSync(
      join(configDir, "config.json"),
      `${JSON.stringify({
        port: 49204,
        default_browse_path: folder,
        session_defaults: {
          default_provider: "xai",
          xai: {
            model: "grok-live-a",
            reasoning_effort: "low",
            approval_policy: "always-approve",
          },
        },
      })}\n`
    );
    writeFileSync(
      join(folderConfigDir, "config.json"),
      `${JSON.stringify({
        interface: {
          provider: "xai",
          model: "grok-live-a",
          reasoning_effort: "high",
        },
        permissions: { allowed_paths: ["."] },
      })}\n`
    );
    writeProviderModelParams(
      {
        provider_models: { xai: { source: "fixture", models: xaiCatalog() } },
      },
      { configDir }
    );
    process.env.OYSTERUN_CONFIG_DIR = configDir;
    const inherited = resolveAgentRuntimeConfig(folder, { provider: "xai" });
    assert.equal(inherited.runtime.model, "grok-live-a");
    assert.equal(inherited.runtime.reasoningEffort, "high");
    assert.equal(inherited.runtime.reasoningEffortSource, "config");
    const overridden = resolveAgentRuntimeConfig(folder, {
      provider: "xai",
      reasoningEffort: "low",
    });
    assert.equal(overridden.runtime.reasoningEffort, "low");
    assert.equal(overridden.runtime.reasoningEffortSource, "override");
    assert.throws(
      () =>
        resolveAgentRuntimeConfig(folder, {
          provider: "xai",
          model: "guessed-not-live",
        }),
      /not in the current Grok provider catalog/
    );
  } finally {
    if (previousConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test("Setup and Preferences expose command-gated Grok without guessed models", async () => {
  const setup = readFileSync(
    join(repoRoot, "dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx"),
    "utf8"
  );
  const server = readFileSync(join(hostDir, "server.mjs"), "utf8");
  assert.doesNotMatch(setup, /(?:spawn|execFile)\s*\([^\n]*grok[^\n]*models/i);
  assert.doesNotMatch(setup, /grok-[0-9]+(?:\.[0-9]+){0,2}/i);
  assert.match(
    server,
    /path === "\/providers\/model-refresh"[\s\S]*refreshSelectedProvider\([\s\S]*providerId/
  );
  assert.match(server, /serializeProviderModelRefreshResult\(refresh\)/);

  const require = createRequire(
    new URL("../dev/client/web-chat/package.json", import.meta.url)
  );
  const { JSDOM } = require("jsdom");
  const entry = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { BrowserRouter } from 'react-router-dom';
    import { SessionSetupSurface } from '${repoRoot}/dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx';
    createRoot(document.getElementById('root')).render(
      React.createElement(BrowserRouter, null, React.createElement(SessionSetupSurface))
    );
  `;
  const hostClient = `
    const requests = window.__p204Requests;
    export const oysterunHostPageErrorText = (reason) => reason?.data?.error || (reason instanceof Error ? reason.message : String(reason));
    export const recordOysterunHostTelemetryFeature = () => {};
    export const forgetOysterunMatrixBootstrapForSession = () => {}; export const forgetOysterunSessionStopJump = () => {}; export const getOysterunBootstrappedHostSessionId = () => undefined; export const isOysterunCurrentChatReadOnly = () => false; // P398 resume
    export const requestOysterunSessionSurface = async (path) => {
      requests.push(path);
      if (path === '/providers') return { providers: [
        {
          id: 'xai', label: 'Grok (xAI)', command_available: false,
          command_status: { status: 'not_found' }, default_model: 'grok-should-not-select',
          models: [{ id: 'grok-should-not-select' }], approval_policy_options: ['always-approve'],
        },
        {
          id: 'codex', label: 'Codex', command_available: true,
          command_status: { status: 'available', command: '/fixture/codex' },
          models: [{ id: 'codex-catalog-model', reasoningEffortOptions: ['medium'] }],
          approval_policy_options: ['never'], reasoning_effort_options: ['medium'],
        },
      ] };
      if (path === '/dev/preferences') return {
        resolved_default_browse_path: '/fixture/agent',
        session_defaults: { default_provider: 'xai' },
      };
      if (path === '/sessions/tags/recent') return { tags: [] };
      if (path.startsWith('/dev/folder-config?')) return {
        agent_folder: '/fixture/agent', hasConfig: false,
      };
      throw new Error('Unexpected P204 request: ' + path);
    };
  `;
  const bundle = await require("esbuild").build({
    stdin: {
      contents: entry,
      resolveDir: join(repoRoot, "dev/client/web-chat"),
    },
    bundle: true,
    platform: "browser",
    format: "iife",
    write: false,
    loader: { ".css": "empty" },
    plugins: [
      {
        name: "p204-react-setup-seams",
        setup(build) {
          build.onResolve({ filter: /OysterunHostClient$/ }, () => ({
            path: "host-client",
            namespace: "p204",
          }));
          build.onResolve({ filter: /SharedHostFrame$/ }, () => ({
            path: "shared-frame",
            namespace: "p204",
          }));
          build.onResolve({ filter: /SessionTagPicker$/ }, () => ({
            path: "tag-picker",
            namespace: "p204",
          }));
          build.onLoad({ filter: /host-client/, namespace: "p204" }, () => ({
            contents: hostClient,
            loader: "js",
          }));
          build.onLoad({ filter: /shared-frame/, namespace: "p204" }, () => ({
            contents: "export const SharedHostFrame = ({ children }) => children;",
            loader: "js",
          }));
          build.onLoad({ filter: /tag-picker/, namespace: "p204" }, () => ({
            contents: "export const SessionTagPicker = () => null;",
            loader: "js",
          }));
        },
      },
    ],
  });
  const dom = new JSDOM('<div id="root"></div>', {
    url: "https://synthetic.invalid/app/session-setup",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  dom.window.TextEncoder = TextEncoder;
  dom.window.TextDecoder = TextDecoder;
  dom.window.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  dom.window.__p204Requests = [];
  dom.window.eval(bundle.outputFiles[0].text);
  const deadline = Date.now() + 2_000;
  while (
    (!dom.window.document.querySelector("#create-runtime") ||
      !dom.window.document.querySelector("#create-model")) &&
    Date.now() < deadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  const providerSelect = dom.window.document.querySelector("#create-runtime");
  const modelSelect = dom.window.document.querySelector("#create-model");
  assert(providerSelect, "React Setup provider catalog settled");
  assert(modelSelect, "React Setup model catalog settled");
  assert.equal(providerSelect.value, "codex", "unavailable saved Grok default is not selected");
  assert.equal(
    providerSelect.querySelector('option[value="xai"]'),
    null,
    "command-unavailable Grok is not a fresh Session Setup option"
  );
  assert.equal(modelSelect.value, "codex-catalog-model");
  assert.equal(
    [...modelSelect.options].some((option) => option.value === "grok-should-not-select"),
    false,
    "Setup does not guess or leak an unavailable provider model into the active catalog"
  );
  assert.equal(
    dom.window.__p204Requests.filter((path) => path === "/providers").length,
    1,
    "Setup loads the Host provider catalog once per mount"
  );
  assert.equal(
    dom.window.__p204Requests.filter((path) => path.startsWith("/dev/folder-config?")).length,
    0,
    "P706: a plain Session Setup open leaves Start Folder empty, so no folder configuration is read"
  );
  dom.window.close();
});
