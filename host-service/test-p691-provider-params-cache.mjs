// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// P691 (Owner 2026-11-27: the P691 fix first): every getProvider/requireProvider
// re-read, validated and deep-copied the 146 KB provider-params.json (44 % of the
// 8802 stall time). The normalized result is now reused while the file identity is
// unchanged; a changed file is read at once and the shared result cannot be changed.

const root = mkdtempSync(join(tmpdir(), "p691-params-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "host");
process.env.OYSTERUN_STACK = "p691";
mkdirSync(process.env.OYSTERUN_CONFIG_DIR, { recursive: true });
const params = await import("./provider-model-params.mjs");
const { requireProvider } = await import("./provider-registry.mjs");
test.after(() => rmSync(root, { recursive: true, force: true }));

const effort = ["minimal", "low", "medium", "high", "xhigh", "max"];
const models = (p, n, tag = "") => Array.from({ length: n }, (_, i) => ({
  id: `${p}/vendor-${i % 40}/model-${i}${tag}`, label: `Vendor ${i % 40} Model ${i}${tag}`,
  reasoningEffortOptions: effort, defaultReasoningEffort: "medium", hidden: false, isDefault: i === 0,
}));
const block = (p, n, tag) => ({ source: `${p}_acp_session_new_model_option`,
  refreshed_at: "2026-11-27T01:00:00.476Z", models: models(p, n, tag) });
const shape = (tag = "") => ({ version: 1, provider_models: { claude: block("claude", 14, tag),
  codex: block("codex", 10, tag), xai: block("xai", 4, tag), agy: block("agy", 11, tag),
  opencode: block("opencode", 394, tag) }, provider_runtime: {}, refresh: {} });
const paramsPath = params.getProviderModelParamsPath();
mkdirSync(join(paramsPath, ".."), { recursive: true });


test("P691 an unchanged params file is parsed once and reused", () => {
  writeFileSync(paramsPath, JSON.stringify(shape(), null, 2));
  const first = params.readProviderModelParams();
  const second = params.readProviderModelParams();
  assert.equal(second, first, "same normalized object while the file is unchanged");
  assert.equal(first.exists, true);
  assert.equal(first.params.provider_models.opencode.models.length, 394);
});

test("P691 a rewrite by the product's atomic writer is read at once", () => {
  writeFileSync(paramsPath, JSON.stringify(shape(), null, 2));
  const before = params.readProviderModelParams();
  params.writeProviderModelParams({ provider_models: shape("-new").provider_models });
  const after = params.readProviderModelParams();
  assert.notEqual(after, before);
  assert.equal(after.params.provider_models.claude.models[0].id, "claude/vendor-0/model-0-new");
});

test("P691 an in-place same-size edit and a removal are read at once", async () => {
  writeFileSync(paramsPath, JSON.stringify(shape("-a"), null, 2));
  const a = params.readProviderModelParams();
  assert.equal(a.params.provider_models.xai.models[0].id, "xai/vendor-0/model-0-a");
  await new Promise((r) => setTimeout(r, 5));
  writeFileSync(paramsPath, JSON.stringify(shape("-b"), null, 2)); // same size, same inode
  const b = params.readProviderModelParams();
  assert.equal(b.params.provider_models.xai.models[0].id, "xai/vendor-0/model-0-b");
  rmSync(paramsPath);
  const missing = params.readProviderModelParams();
  assert.equal(missing.exists, false);
  assert.equal(missing.params.provider_models.xai.models.length, 0);
  writeFileSync(paramsPath, JSON.stringify(shape(), null, 2));
  assert.equal(params.readProviderModelParams().exists, true);
});

test("P691 forbidden fields and invalid JSON still fail every read", () => {
  writeFileSync(paramsPath, JSON.stringify({ ...shape(), auth_token: "x" }));
  assert.throws(() => params.readProviderModelParams(), /Forbidden provider model params fields: auth_token/);
  assert.throws(() => params.readProviderModelParams(), /Forbidden provider model params fields: auth_token/);
  writeFileSync(paramsPath, "{not json");
  assert.throws(() => params.readProviderModelParams(), /Invalid provider model params JSON/);
  writeFileSync(paramsPath, JSON.stringify(shape(), null, 2));
  assert.equal(params.readProviderModelParams().exists, true);
});

test("P691 callers cannot change the shared result", () => {
  writeFileSync(paramsPath, JSON.stringify(shape(), null, 2));
  const shared = params.readProviderModelParams();
  assert.throws(() => { shared.params.provider_models.claude.models.push({ id: "x" }); }, TypeError);
  assert.throws(() => { shared.params.provider_models.claude.models[0].label = "x"; }, TypeError);
  assert.throws(() => { shared.params.refresh.next_refresh_at = "x"; }, TypeError);
  const state = params.loadProviderModelCatalogState("claude");
  assert.throws(() => { state.models[0].id = "x"; }, TypeError);
  assert.equal(params.readProviderModelParams().params.provider_models.claude.models[0].id, "claude/vendor-0/model-0");
  // A write after reading still works and is not affected by the frozen copy.
  params.writeProviderModelParams({ refresh: { next_refresh_at: "2026-11-28T01:00:00.000Z" } });
  assert.equal(params.readProviderModelParams().params.refresh.next_refresh_at, "2026-11-28T01:00:00.000Z");
});

test("P691 requireProvider with a 394-model OpenCode list: 100 calls under 30 ms", () => {
  writeFileSync(paramsPath, JSON.stringify(shape(), null, 2));
  for (let i = 0; i < 20; i += 1) requireProvider("claude", { config: {} });
  const started = process.hrtime.bigint();
  let provider;
  for (let i = 0; i < 100; i += 1) provider = requireProvider("claude", { config: {} });
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  console.log(`P691 100 x requireProvider: ${ms.toFixed(2)} ms`);
  assert.equal(provider.models.length, 14);
  assert.ok(ms < 30, `100 requireProvider calls took ${ms.toFixed(2)} ms`);
});
