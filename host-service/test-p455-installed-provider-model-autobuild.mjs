// P455 (Owner 2026-11-08, option B): an installed provider whose model list is empty gets it
// built when the Host answers /providers, with a bounded retry after a failed build.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import {
  INSTALLED_EMPTY_CATALOG_RETRY_MS,
  PROVIDERS_EMPTY_CATALOG_WAIT_MS,
  ProviderModelRefreshRunner,
} from "./provider-model-refresh-runner.mjs";
import { readProviderModelParams } from "./provider-model-params.mjs";

const models = [{ id: "npm-later-model", reasoningEffortOptions: ["medium"], defaultReasoningEffort: "medium", isDefault: true }];
function harness({ fail = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "p455-autobuild-"));
  const clock = { now: 1_000_000 };
  const calls = { codex: 0 };
  let release;
  const gate = { held: false, wait: () => new Promise((resolve) => { release = resolve; }) };
  const runner = new ProviderModelRefreshRunner({
    configDir: dir,
    readConfigFn: () => ({ codex_command: "codex" }),
    backgroundRefreshEnabled: false,
    getConfiguredProviderCommandFn: () => "/task/.local/npm/bin/codex",
    isProviderCommandAvailableFn: (_, id) => id === "codex",
    discoverCodexProviderModelsFn: async () => {
      calls.codex += 1;
      if (gate.held) await gate.wait();
      if (fail) throw new Error("synthetic discovery failure");
      return { command_available: true, models };
    },
    appendOperationLogFn: () => {},
    nowFn: () => clock.now,
  });
  const listed = () => readProviderModelParams({ configDir: dir }).params.provider_models?.codex?.models?.map((m) => m.id) ?? [];
  return { dir, runner, clock, calls, gate, release: () => release?.(), listed };
}

test("an installed provider with an empty list gets it built once; a filled list is left alone", async () => {
  const h = harness();
  try {
    assert.deepEqual(h.listed(), []);
    await h.runner.buildEmptyCatalogsForInstalledProviders(["codex"]);
    assert.deepEqual(h.listed(), ["npm-later-model"]);
    await h.runner.buildEmptyCatalogsForInstalledProviders(["codex"]);
    assert.equal(h.calls.codex, 1, "a filled list is not rebuilt");
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test("concurrent /providers requests share one build", async () => {
  const h = harness();
  try {
    h.gate.held = true;
    const first = h.runner.buildEmptyCatalogsForInstalledProviders(["codex"]);
    const second = h.runner.buildEmptyCatalogsForInstalledProviders(["codex"]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    h.release();
    await Promise.all([first, second]);
    assert.equal(h.calls.codex, 1);
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test("a failing build is not retried on every request: 1, 5, 15, then 60 minutes", async () => {
  const h = harness({ fail: true });
  try {
    const step = async () => h.runner.buildEmptyCatalogsForInstalledProviders(["codex"]);
    await step();
    assert.equal(h.calls.codex, 1);
    for (let i = 0; i < 20; i += 1) await step();
    assert.equal(h.calls.codex, 1, "no retry before the first retry time");
    const expected = [...INSTALLED_EMPTY_CATALOG_RETRY_MS, 3_600_000];
    assert.deepEqual(INSTALLED_EMPTY_CATALOG_RETRY_MS, [60_000, 300_000, 900_000, 3_600_000]);
    for (const [index, delay] of expected.entries()) {
      h.clock.now += delay - 1;
      await step();
      assert.equal(h.calls.codex, index + 1, `still waiting before retry ${index + 1}`);
      h.clock.now += 1;
      await step();
      assert.equal(h.calls.codex, index + 2, `retry ${index + 1} after ${delay} ms`);
    }
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test("providers that are not installed are not built", async () => {
  const h = harness();
  try {
    await h.runner.buildEmptyCatalogsForInstalledProviders([]);
    assert.equal(h.calls.codex, 0);
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

// The real GET /providers route body, run with a stub runner whose build the test controls and
// a timer the test fires (the p318 harness pattern), not a source-text check.
const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
const routeBlock = (() => {
  const marker = 'if (req.method === "GET" && path === "/providers") {';
  const start = serverSource.indexOf(marker);
  assert.ok(start >= 0, "GET /providers route");
  let depth = 0;
  for (let i = serverSource.indexOf("{", start + marker.length - 1); i < serverSource.length; i += 1) {
    if (serverSource[i] === "{") depth += 1;
    if (serverSource[i] === "}" && --depth === 0) return serverSource.slice(start, i + 1);
  }
  throw new Error("unterminated GET /providers route");
})();
function providersRoute() {
  const runnerCalls = [];
  const timers = [];
  let finishBuild;
  const ctx = vm.createContext({
    rejectUnverifiedRuntimeCapability: () => false,
    readConfig: () => ({}),
    detectProviderInstallations: async () => ({
      codex: { state: "installed" },
      claude: { state: "not_installed" },
      xai: { state: "installed" },
    }),
    providerModelRefreshRunner: {
      buildEmptyCatalogsForInstalledProviders: (ids) => {
        runnerCalls.push(ids);
        return new Promise((resolve) => { finishBuild = resolve; });
      },
    },
    PROVIDERS_EMPTY_CATALOG_WAIT_MS,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    listProviders: () => [{ id: "codex" }],
    serializeProvider: (provider) => ({ id: provider.id }),
    respond: (res, status, body) => { res.status = status; res.body = body; },
    Promise,
    Object,
    Date,
  });
  const route = vm.runInContext(`(async function(req, path, url, claims, res) { ${routeBlock} })`, ctx);
  const res = {};
  const done = route({ method: "GET" }, "/providers", new URL("http://fixture.invalid/providers"), {}, res);
  const settle = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };
  return { res, done, settle, runnerCalls, timers, finishBuild: () => finishBuild() };
}

test("the /providers wait is pinned at 20 seconds", () => {
  assert.equal(PROVIDERS_EMPTY_CATALOG_WAIT_MS, 20_000);
});

test("GET /providers answers only after the empty-list build finishes", async () => {
  const r = providersRoute();
  await r.settle();
  assert.equal(r.res.status, undefined, "no answer while the build runs");
  r.finishBuild();
  await r.done;
  assert.equal(r.res.status, 200);
});

test("GET /providers stops waiting at PROVIDERS_EMPTY_CATALOG_WAIT_MS", async () => {
  const r = providersRoute();
  await r.settle();
  assert.deepEqual(r.timers.map((timer) => timer.ms), [PROVIDERS_EMPTY_CATALOG_WAIT_MS]);
  assert.equal(r.res.status, undefined);
  r.timers[0].fn();
  await r.done;
  assert.equal(r.res.status, 200, "answers when the wait ends, the build still running");
});

test("only installed providers reach the build", async () => {
  const r = providersRoute();
  await r.settle();
  r.finishBuild();
  await r.done;
  assert.deepEqual(r.runnerCalls, [["codex", "xai"]]);
});
