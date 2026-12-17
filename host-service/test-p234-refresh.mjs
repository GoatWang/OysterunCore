// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderModelRefreshRunner } from "./provider-model-refresh-runner.mjs";
import { nextProviderModelRefreshTime } from "./provider-model-refresh-schedule.mjs";
import { writeProviderModelParams, loadProviderModelCatalogState } from "./provider-model-params.mjs";

test("local calendar schedules the next 09:00 across DST and missed startup", () => {
  const old = process.env.TZ;
  try {
    process.env.TZ = "America/New_York";
    for (const [input, expected, hours] of [
      ["2026-03-07T09:00:00-05:00", "2026-03-08T09:00:00-04:00", 23],
      ["2026-10-31T09:00:00-04:00", "2026-11-01T09:00:00-05:00", 25],
      ["2026-10-03T12:00:00-04:00", "2026-10-04T09:00:00-04:00", 21],
    ]) {
      const start = Date.parse(input), next = nextProviderModelRefreshTime(start);
      assert.equal(next, Date.parse(expected));
      assert.equal((next - start) / 3600000, hours);
    }
  } finally { if (old === undefined) delete process.env.TZ; else process.env.TZ = old; }
});

test("failed daily attempts retain catalogs, never immediately retry, and persist the actual timer", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "p234-refresh-"));
  let now = new Date(2026, 9, 3, 8, 59).getTime();
  const timers = [];
  const runner = new ProviderModelRefreshRunner({
    configDir, nowFn: () => now,
    readConfigFn: () => ({ claude_command: "/bin/true", codex_command: "/bin/true", grok_command: "/bin/true" }),
    // P423 agy and P486 OpenCode are unavailable here like xai.
    isProviderCommandAvailableFn: (_config, provider) => provider !== "xai" && provider !== "agy" && provider !== "opencode",
    discoverClaudeAcpProviderModelsFn: async () => { throw new Error("fixture timeout"); },
    discoverCodexProviderModelsFn: async () => ({ models: [{ id: "codex-new" }], command_available: true }),
    setTimeoutFn: (fn, delay) => { const timer = { fn, delay, unref() {} }; timers.push(timer); return timer; },
    clearTimeoutFn: (timer) => { timer.cleared = true; }, logger: { warn() {} },
  });
  try {
    writeProviderModelParams({ provider_models: { claude: { refreshed_at: "2020-01-01T00:00:00.000Z", models: [{ id: "previous" }] } } }, { configDir });
    // P370 adds startup refill only for empty catalogs; these cases exercise daily scheduling.
    for (const id of ["claude", "codex", "xai", "agy", "opencode"]) {
      if (!loadProviderModelCatalogState(id, { configDir }).models.length)
        writeProviderModelParams({ provider_models: { [id]: { models: [{ id: "retained" }] } } }, { configDir });
    }
    runner.start();
    const first = runner.timer;
    assert.equal(first.delay, 60_000);
    now += first.delay;
    await first.fn();
    const scheduled = runner.nextRefreshAt;
    assert.equal(runner.timer.delay, 24 * 3600000);
    const status = loadProviderModelCatalogState("claude", { configDir });
    assert.ok(status.models.some((model) => model.id === "previous"));
    assert.equal(status.status.last_success_at, "2020-01-01T00:00:00.000Z");
    assert.equal(status.status.last_attempt_source, "background");
    assert.equal(status.status.last_attempt_status, "error");
    assert.equal(status.status.using_previous_catalog, true);
    assert.equal(status.status.next_refresh_at, scheduled);
    assert.equal(loadProviderModelCatalogState("codex", { configDir }).models[0].id, "codex-new");
    assert.equal(loadProviderModelCatalogState("xai", { configDir }).status.last_attempt_status, "skipped");
    assert.equal(loadProviderModelCatalogState("agy", { configDir }).status.last_attempt_status, "skipped");
    assert.equal(loadProviderModelCatalogState("opencode", { configDir }).status.last_attempt_status, "skipped");
    const log = () => readFileSync(join(configDir, "operation_logs/provider_model_refresh.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(log().length, 5);
    assert.ok(log().every((row) => row.next_refresh_at === scheduled));
    now += 500;
    await runner.refreshProvider("claude", { source: "manual" });
    assert.equal(runner.nextRefreshAt, scheduled);
    assert.equal(log().length, 6);
    assert.equal(log().at(-1).source, "manual");
    now = Date.parse(scheduled);
    await runner.timer.fn();
    assert.equal(log().length, 11);
    assert.ok(runner.timer.delay > 0);
  } finally { runner.stop(); rmSync(configDir, { recursive: true, force: true }); }
});

test("zone changes replace the daily timer without discovering or logging; restart never catches up", () => {
  const old = process.env.TZ;
  const configDir = mkdtempSync(join(tmpdir(), "p234-zone-"));
  const now = Date.parse("2026-10-03T12:00:00Z");
  const runner = new ProviderModelRefreshRunner({ configDir, nowFn: () => now,
    setTimeoutFn: (fn, delay) => ({ fn, delay, unref() {} }), clearTimeoutFn: (timer) => { timer.cleared = true; } });
  try {
    process.env.TZ = "Asia/Taipei";
    // P370 adds startup refill only for empty catalogs; these cases exercise daily scheduling.
    for (const id of ["claude", "codex", "xai", "agy", "opencode"]) {
      if (!loadProviderModelCatalogState(id, { configDir }).models.length)
        writeProviderModelParams({ provider_models: { [id]: { models: [{ id: "retained" }] } } }, { configDir });
    }
    runner.start();
    const original = runner.timer;
    assert.equal(runner.nextRefreshAt, "2026-10-04T01:00:00.000Z");
    process.env.TZ = "America/New_York";
    runner.clockTimer.fn();
    assert.equal(original.cleared, true);
    assert.equal(runner.nextRefreshAt, "2026-10-03T13:00:00.000Z");
    assert.equal(loadProviderModelCatalogState("codex", { configDir }).status.next_refresh_at, runner.nextRefreshAt);
    runner.stop();
    runner.nowFn = () => Date.parse("2026-10-06T18:00:00Z");
    // P370 adds startup refill only for empty catalogs; these cases exercise daily scheduling.
    for (const id of ["claude", "codex", "xai", "agy", "opencode"]) {
      if (!loadProviderModelCatalogState(id, { configDir }).models.length)
        writeProviderModelParams({ provider_models: { [id]: { models: [{ id: "retained" }] } } }, { configDir });
    }
    runner.start();
    assert.equal(runner.nextRefreshAt, "2026-10-07T13:00:00.000Z");
  } finally { runner.stop(); rmSync(configDir, { recursive: true, force: true }); if (old === undefined) delete process.env.TZ; else process.env.TZ = old; }
});

test('sleep-delayed daily callback skips day without attempts; manual still works', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'p234-sleep-'));
  let now = new Date(2026, 9, 3, 8, 59).getTime();
  let calls = 0;
  const rows = [];
  const runner = new ProviderModelRefreshRunner({ configDir, nowFn: () => now,
    readConfigFn: () => ({codex_command:'/bin/true'}), isProviderCommandAvailableFn: () => true,
    discoverCodexProviderModelsFn: async () => { calls++; return {models:[{id:'retained'}]}; },
    appendOperationLogFn: row => rows.push(row),
    setTimeoutFn: (fn, delay) => ({fn,delay,unref(){}}), clearTimeoutFn() {} });
  try {
    // P370 adds startup refill only for empty catalogs; these cases exercise daily scheduling.
    for (const id of ["claude", "codex", "xai", "agy", "opencode"]) {
      if (!loadProviderModelCatalogState(id, { configDir }).models.length)
        writeProviderModelParams({ provider_models: { [id]: { models: [{ id: "retained" }] } } }, { configDir });
    }
    runner.start(); const expired = runner.timer;
    now = new Date(2026, 9, 3, 9, 15).getTime();
    await expired.fn();
    assert.equal(calls,0); assert.equal(rows.length,0);
    assert.equal(runner.nextRefreshAt,new Date(2026,9,4,9).toISOString());
    const next=runner.nextRefreshAt;
    await runner.refreshProvider('codex',{source:'manual'});
    assert.equal(calls,1); assert.equal(rows.length,1); assert.equal(runner.nextRefreshAt,next);
    // A multi-day suspend also advances directly to the next future day.
    now=new Date(2026,9,8,12).getTime(); await runner.timer.fn();
    assert.equal(calls,1); assert.equal(rows.length,1);
    assert.equal(runner.nextRefreshAt,new Date(2026,9,9,9).toISOString());
  } finally {runner.stop();rmSync(configDir,{recursive:true,force:true});}
});

test('manual overlap skips only busy provider for this day, without a queued discovery', async () => {
  const configDir=mkdtempSync(join(tmpdir(),'p234-overlap-'));
  let now=new Date(2026,9,3,8,59).getTime(),release;
  const calls={claude:0,codex:0,xai:0,agy:0,opencode:0},rows=[];
  const gate=new Promise(resolve=>{release=resolve;});
  const runner=new ProviderModelRefreshRunner({configDir,nowFn:()=>now,
    readConfigFn:()=>({claude_command:'/bin/true',codex_command:'/bin/true',grok_command:'/bin/true'}),
    isProviderCommandAvailableFn:()=>true,
    discoverClaudeAcpProviderModelsFn:async()=>{calls.claude++;await gate;return {models:[{id:'manual-model'}],runner_available:true,claude_cli_available:true,acp_config_discovery_supported:true};},
    discoverCodexProviderModelsFn:async()=>{calls.codex++;return {models:[{id:'codex-model'}]};},
    discoverGrokProviderModelsFn:async()=>{calls.xai++;return {models:[{id:'grok-model'}]};},
    discoverAgyProviderModelsFn:async()=>{calls.agy++;return {models:[{id:'agy-model'}]};},
    discoverOpencodeProviderModelsFn:async()=>{calls.opencode++;return {models:[{id:'openai/opencode-model'}]};},
    appendOperationLogFn:row=>rows.push(row),setTimeoutFn:(fn,delay)=>({fn,delay,unref(){}}),clearTimeoutFn(){} });
  try {
    // P370 adds startup refill only for empty catalogs; these cases exercise daily scheduling.
    for (const id of ["claude", "codex", "xai", "agy", "opencode"]) {
      if (!loadProviderModelCatalogState(id, { configDir }).models.length)
        writeProviderModelParams({ provider_models: { [id]: { models: [{ id: "retained" }] } } }, { configDir });
    }
    runner.start();const manual=runner.refreshProvider('claude',{source:'manual'});
    now+=60_000;await runner.timer.fn();
    assert.deepEqual(calls,{claude:1,codex:1,xai:1,agy:1,opencode:1});
    assert.equal(rows.length,5);
    const skip=rows.find(r=>r.provider==='claude');assert.equal(skip.source,'background');assert.equal(skip.reason,'refresh_already_running');assert.equal(skip.error,null);
    assert.equal(loadProviderModelCatalogState('claude',{configDir}).status.last_attempt_status,'skipped');
    assert.equal(runner.getStatus().refresh_running,true);
    const next=runner.nextRefreshAt;release();await manual;
    assert.equal(rows.length,6);assert.equal(rows.at(-1).source,'manual');
    assert.deepEqual(calls,{claude:1,codex:1,xai:1,agy:1,opencode:1});
    assert.equal(runner.nextRefreshAt,next);assert.equal(runner.getStatus().refresh_running,false);
    assert.ok(loadProviderModelCatalogState('claude',{configDir}).models.some(model=>model.id==='manual-model'));
    now=Date.parse(next);await runner.timer.fn();assert.deepEqual(calls,{claude:2,codex:2,xai:2,agy:2,opencode:2});
  } finally {release();runner.stop();rmSync(configDir,{recursive:true,force:true});}
});

test('cancelled daily callbacks cannot dispatch after stop or zone replacement', async () => {
  const configDir=mkdtempSync(join(tmpdir(),'p234-stale-timer-'));let calls=0;
  const runner=new ProviderModelRefreshRunner({configDir,isProviderCommandAvailableFn:()=>false,
    nowFn:()=>new Date(2026,9,3,8,59).getTime(),setTimeoutFn:(fn,delay)=>({fn,delay,unref(){}}),clearTimeoutFn(){}});
  runner.runOnce=async()=>{calls++;};
  try {runner.start();const obsolete=runner.timer;runner.stop();await obsolete.fn();assert.equal(calls,0);assert.equal(runner.timer,null);runner.start();await obsolete.fn();assert.equal(calls,0);} finally {runner.stop();rmSync(configDir,{recursive:true,force:true});}
});
