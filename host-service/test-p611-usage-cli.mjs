// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { FETCH_ROUTE } from "./cli-test-route.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProductCli } from "./cli/product-cli.mjs";
import { HOST_PRODUCT_CAPABILITY_SCOPES, PROHIBITED_RUNTIME_CAPABILITY_NAMES } from "./runtime-capability-catalog.mjs";
import { UsageStore } from "./usage-store.mjs";
import { readUsageStatistics } from "./usage-statistics.mjs";

const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");

async function cli(argv, responder) {
  const calls = [];
  let out = "";
  const fetchFn = async (url, init = {}) => {
    const parsed = new URL(url);
    calls.push({ path: parsed.pathname + parsed.search, method: init.method || "GET", auth: new Headers(init.headers).get("authorization") });
    const body = responder(parsed);
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  const env = { OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:9", OYSTERUN_CAPABILITY_TOKEN: "session-token", OYSTERUN_SESSION_ID: "s-current" };
  const code = await runProductCli({ transport: FETCH_ROUTE, argv: [...argv, "--json"], env, fetchFn, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { out += s; } } });
  return { code, calls, result: JSON.parse(out) };
}

test("usage:read is a default Session capability and not a prohibited one", () => {
  assert.ok(HOST_PRODUCT_CAPABILITY_SCOPES.includes("usage:read"));
  assert.ok(!PROHIBITED_RUNTIME_CAPABILITY_NAMES.includes("usage:read"));
});

test("the three usage routes accept the usage:read Session capability, nothing broader", () => {
  for (const route of ["/usage/statistics", "/usage/tunnel-traffic", "/usage/plan-limits"]) {
    const start = serverSource.indexOf(`path === "${route}"`);
    assert.ok(start > 0, route);
    const head = serverSource.slice(start, start + 200);
    assert.match(head, /requireDashboardOrRuntimeCapability\(claims, res, \{ scope: "usage:read" \}\)/, route);
  }
  // Host settings stay dashboard-only.
  assert.equal((serverSource.match(/scope: "usage:read"/g) || []).length, 3);
});

test("usage tokens sends range, group and session filter and filters one provider", async () => {
  const stats = {
    range: "week", totals: { total: 30 },
    providers: [{ provider: "claude", total: 10 }, { provider: "codex", total: 20 }],
    buckets: [{ key: "d1", providers: { claude: { total: 10 }, codex: { total: 20 } } }],
  };
  const { code, calls, result } = await cli(["usage", "tokens", "--range", "week", "--provider", "claude", "--session-id", "s-1"], () => stats);
  assert.equal(code, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].path, "/usage/statistics?range=week&group=work&session_id=s-1");
  assert.deepEqual(result.result.providers.map((p) => p.provider), ["claude"]);
  assert.deepEqual(Object.keys(result.result.buckets[0].providers), ["claude"]);
  assert.equal(result.result.totals, undefined, "Host totals are dropped when one provider is selected");
});

test("usage tokens without filters returns the Host result unchanged", async () => {
  const stats = { range: "today", totals: { total: 1 }, providers: [{ provider: "xai", total: 1 }], buckets: [] };
  const { calls, result } = await cli(["usage", "tokens"], () => stats);
  assert.equal(calls[0].path, "/usage/statistics?range=today&group=work");
  assert.deepEqual(result.result, stats);
});

test("usage limits and tunnel read their routes; tunnel keeps the last N days", async () => {
  const limits = { providers: [{ provider: "claude", windows: [] }, { provider: "agy", status: "no_data", reason: "x", windows: [] }] };
  const l = await cli(["usage", "limits", "--provider", "agy"], () => limits);
  assert.equal(l.calls[0].path, "/usage/plan-limits");
  assert.deepEqual(l.result.result.providers.map((p) => p.provider), ["agy"]);
  const days = Array.from({ length: 30 }, (_, i) => ({ date: `d${i}` }));
  const t = await cli(["usage", "tunnel", "--days", "7"], () => ({ status: "ok", month: { percent: 1 }, days }));
  assert.equal(t.calls[0].path, "/usage/tunnel-traffic");
  assert.deepEqual(t.result.result.days.map((d) => d.date), days.slice(-7).map((d) => d.date));
  const n = await cli(["usage", "tunnel"], () => ({ status: "not_managed" }));
  assert.deepEqual(n.result.result, { status: "not_managed" });
});

test("invalid usage options fail before any request", async () => {
  for (const argv of [["usage", "tokens", "--range", "7d"], ["usage", "tokens", "--provider", "grok"], ["usage", "tunnel", "--days", "31"], ["usage", "edit"]]) {
    const { code, calls, result } = await cli(argv, () => ({}));
    assert.notEqual(code, 0, argv.join(" "));
    assert.equal(calls.length, 0, argv.join(" "));
    assert.equal(result.ok, false);
  }
});

test("readUsageStatistics --session-id counts only that Session", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "p611-"));
  const store = new UsageStore({ dbPath: join(dir, "oysterun.sqlite"), timezone: "UTC", clock: () => new Date("2026-11-19T04:00:00Z") });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const event = (key, inputTokens) => ({ provider: "claude", key, finalized: true, usage: { inputTokens, outputTokens: 0 } });
  store.record(event("a", 10), { session_id: "s-a", session_title: "A", model: "m", agent_folder: "/f", source: "chat" });
  store.record(event("b", 5), { session_id: "s-b", session_title: "B", model: "m", agent_folder: "/f", source: "chat" });
  const all = readUsageStatistics(store, { range: "today" });
  const one = readUsageStatistics(store, { range: "today", sessionId: "s-a" });
  assert.equal(all.totals.total, 15);
  assert.equal(one.totals.total, 10);
  assert.equal(one.session_id, "s-a");
  assert.equal(all.session_id, undefined);
});

test("rollback: saved Session records carry no enabled capability names, and the display read ignores unknown names", () => {
  const sessionManagerSource = readFileSync(new URL("./session-manager.mjs", import.meta.url), "utf8");
  assert.match(
    sessionManagerSource,
    /runtime_capabilities: Object\.fromEntries\(\s*Object\.entries\(cloneJsonObject\(session\.runtimeCapabilities\) \|\| \{\}\)\.filter\(\(\[, enabled\]\) => enabled !== true\)/
  );
  const start = serverSource.indexOf("function serializeRuntimeCapabilities(");
  assert.match(serverSource.slice(start, start + 400), /normalizeRuntimeCapabilityState\(capabilities, \{ ignoreUnknown: true \}\)/);
  // Request validation still rejects unknown names.
  const normalize = serverSource.slice(serverSource.indexOf("function normalizeRuntimeCapabilityState("), serverSource.indexOf("function resolveConfiguredRuntimeCapabilities("));
  assert.equal((normalize.match(/if \(ignoreUnknown\) continue;\n\s*throw new Error\(`Unsupported runtime capability/g) || []).length, 2);
});

test("rollback: a Session record written by this Host passes the beta.43 Host's capability validator", async () => {
  const { SessionManager } = await import("./session-manager.mjs");
  const { DEFAULT_HOST_PRODUCT_CAPABILITIES } = await import("./runtime-capability-catalog.mjs");
  // beta.43 knew every current name except the ones this round added; its
  // normalizeRuntimeCapabilityState threw on any other key.
  const beta43Names = HOST_PRODUCT_CAPABILITY_SCOPES.filter((name) => !["usage:read", "skills:read"].includes(name));
  const beta43Validate = (value) => {
    for (const [key, enabled] of Object.entries(value || {})) {
      if (!beta43Names.includes(key)) throw new Error(`Unsupported runtime capability: ${key}`);
      if (typeof enabled !== "boolean") throw new Error(`runtime_capabilities.${key} must be boolean`);
    }
  };
  const build = (runtimeCapabilities) =>
    SessionManager.prototype.buildDesiredOpenSessionRecord.call(
      { getEffectiveProviderResumeId: () => null },
      "s-1",
      { agentId: "a", cwd: "/a", provider: "claude", runtimeCapabilities }
    );
  const normal = build({ ...DEFAULT_HOST_PRODUCT_CAPABILITIES });
  assert.ok(Object.keys(DEFAULT_HOST_PRODUCT_CAPABILITIES).includes("usage:read"));
  assert.deepEqual(normal.runtime_capabilities, {});
  assert.doesNotThrow(() => beta43Validate(normal.runtime_capabilities));
  const withOff = build({ ...DEFAULT_HOST_PRODUCT_CAPABILITIES, "mail:delete": false });
  assert.deepEqual(withOff.runtime_capabilities, { "mail:delete": false });
  assert.doesNotThrow(() => beta43Validate(withOff.runtime_capabilities));
  // The unfiltered shape is what beta.43 rejected.
  assert.throws(() => beta43Validate(DEFAULT_HOST_PRODUCT_CAPABILITIES), /usage:read/);
});
