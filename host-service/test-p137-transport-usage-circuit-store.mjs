// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { TransportUsageCircuitStore } from "./connectivity/transport-usage-circuit-store.mjs";

test("terminal accounting disposition survives a process-store recreation", () => {
  const directory = mkdtempSync(join(tmpdir(), "p137-circuit-"));
  try {
    const path = join(directory, "circuits.json");
    new TransportUsageCircuitStore({ path }).set({
      identity: "a".repeat(64),
      state: "terminal",
      terminal_disposition: "dead_lettered",
      error_code: "connectivity_transport_usage_counter_regressed",
      sample_digest: "b".repeat(64),
      accounting_sample_count: 1,
      reconciliation: {
        connection_id_hash: "c".repeat(64),
        path_kind: "stun_direct",
        ingress_bytes: 10,
        egress_bytes: 20,
      },
    });
    const afterRestart = new TransportUsageCircuitStore({ path });
    assert.equal(afterRestart.get("a".repeat(64)).state, "terminal");
    assert.equal(
      afterRestart.get("a".repeat(64)).terminal_disposition,
      "dead_lettered"
    );
    assert.equal(afterRestart.get("a".repeat(64)).sample_digest, "b".repeat(64));
    const durable = readFileSync(path, "utf8");
    assert.match(durable, /"ingress_bytes":10/);
    assert.doesNotMatch(durable, /authorization|token|observed_at|request_body/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const COUNTER = "connectivity_transport_usage_counter_regressed";
const sampleEntry = (identity, extra = {}) => ({
  identity,
  state: "reserved",
  terminal_disposition: "pending",
  sample_digest: `${identity}-digest`,
  accounting_sample_count: 1,
  reconciliation: { connection_id_hash: `${identity}-hash`, path_kind: "stun_direct", ingress_bytes: 1, egress_bytes: 2 },
  ...extra,
});
const permanentEntry = (identity, at) => sampleEntry(identity, {
  state: "terminal",
  terminal_disposition: "dead_lettered",
  error_code: COUNTER,
  status_code: 409,
  last_failure_at: at,
});

test("P616: a store full of retryable reports keeps them and waits; a freed slot sends the waiting one again", () => {
  const evidence = [];
  let now = Date.parse("2026-11-22T12:00:00Z");
  const store = new TransportUsageCircuitStore({ maxEntries: 1, onEvidence: (entry) => evidence.push(entry), now: () => now });
  assert.equal(store.reserve(sampleEntry("a")), true);
  assert.equal(store.markRetryable("a", { error_code: "connectivity_cloud_request_failed", status_code: 502 }), true);
  assert.equal(store.reserve(sampleEntry("b", { reconciliation: { connection_id_hash: "hash-b", path_kind: "stun_direct", ingress_bytes: 30, egress_bytes: 40 } })), false);
  assert.equal(store.get("a").state, "retryable", "a retryable report is never evicted");
  assert.equal(store.get("b").state, "pending_capacity");
  assert.deepEqual(evidence.map((entry) => entry.event), ["transport_usage_circuit_capacity_refused"]);
  store.delete("a");
  assert.equal(store.get("b").state, "retryable");
  const claimed = store.claimReconciliation("b");
  assert.equal(claimed.state, "reserved");
  assert.equal(claimed.reconciliation.egress_bytes, 40);
  assert.equal(store.claimReconciliation("b"), null);
});

test("P616: a transient failure is retried with a growing delay and dropped after 7 days", () => {
  const evidence = [];
  let now = Date.parse("2026-11-22T12:00:00Z");
  const store = new TransportUsageCircuitStore({ onEvidence: (entry) => evidence.push(entry), now: () => now });
  store.reserve(sampleEntry("transient"));
  store.markRetryable("transient", { error_code: "connectivity_cloud_request_failed", status_code: 502 });
  assert.equal(store.get("transient").next_permitted_attempt_at, "2026-11-22T12:01:00.000Z");
  assert.equal(store.claimReconciliation("transient"), null, "not before its retry time");
  assert.deepEqual(store.dueRetries(5), []);
  now += 60_000;
  assert.deepEqual(store.dueRetries(5).map((entry) => entry.identity), ["transient"]);
  store.claimReconciliation("transient");
  store.markRetryable("transient", { error_code: "connectivity_route_not_healthy", status_code: 409 });
  assert.equal(store.get("transient").attempt_count, 2);
  assert.equal(store.get("transient").next_permitted_attempt_at, "2026-11-22T12:03:00.000Z");
  assert.equal(store.get("transient").first_failure_at, "2026-11-22T12:00:00.000Z");
  now = Date.parse("2026-11-29T12:00:01Z");
  assert.equal(store.expireRetries(), 1);
  assert.equal(store.get("transient"), null);
  assert.deepEqual(evidence.at(-1), {
    event: "transport_usage_store_dropped",
    error_code: "transport_usage_store_dropped",
    store_event: true,
    reason: "retry_expired",
    count: 1,
    by_error_code: { connectivity_route_not_healthy: 1 },
    oldest_failure_at: "2026-11-22T12:01:00.000Z",
    newest_failure_at: "2026-11-22T12:01:00.000Z",
  });
});

test("P616: a store full of permanent refusals no longer blocks new reports; the oldest go in one batch", () => {
  const evidence = [];
  const store = new TransportUsageCircuitStore({ maxEntries: 120, maxPending: 5, onEvidence: (entry) => evidence.push(entry) });
  for (let index = 0; index < 120; index += 1) {
    store.set(permanentEntry(`p${index}`, new Date(Date.parse("2026-10-11T00:00:00Z") + index * 3600_000).toISOString()));
  }
  store.set(sampleEntry("live"));
  store.entries.delete("p119");
  assert.equal(store.entries.size, 120);
  assert.equal(store.reserve(sampleEntry("new")), true);
  assert.equal(store.get("new").state, "reserved");
  assert.equal(store.get("live").state, "reserved", "a live report is never evicted");
  assert.equal(store.entries.size, 71, "one batch of 50 oldest permanent refusals went, the new report took a slot");
  assert.equal(store.get("p0"), null);
  assert.equal(store.get("p49"), null);
  assert.ok(store.get("p50"));
  const drops = evidence.filter((entry) => entry.event === "transport_usage_store_dropped");
  assert.equal(drops.length, 1, "one summary per batch");
  assert.deepEqual(drops[0], {
    event: "transport_usage_store_dropped",
    error_code: "transport_usage_store_dropped",
    store_event: true,
    reason: "evicted_permanent_refusal",
    count: 50,
    by_error_code: { [COUNTER]: 50 },
    oldest_failure_at: "2026-10-11T00:00:00.000Z",
    newest_failure_at: "2026-10-13T01:00:00.000Z",
  });
  for (let index = 0; index < 49; index += 1) assert.equal(store.reserve(sampleEntry(`more${index}`)), true);
  assert.equal(evidence.filter((entry) => entry.event === "transport_usage_store_dropped").length, 1, "no summary per report");
});

test("P616: a full store and full waiting list refuse with one line when full and one when there is room again", () => {
  const evidence = [];
  const store = new TransportUsageCircuitStore({ maxEntries: 1, maxPending: 1, onEvidence: (entry) => evidence.push(entry) });
  store.reserve(sampleEntry("active"));
  store.reserve(sampleEntry("waiting"));
  for (let index = 0; index < 5; index += 1) assert.equal(store.reserve(sampleEntry(`refused${index}`)), false);
  assert.equal(evidence.filter((entry) => entry.event === "transport_usage_store_full").length, 1);
  assert.equal(evidence.filter((entry) => entry.event === "transport_usage_store_full_refused").length, 5, "each refusal goes to the hourly summary");
  store.delete("active");
  assert.equal(evidence.filter((entry) => entry.event === "transport_usage_store_available").length, 1);
  assert.equal(store.get("waiting").state, "retryable");
});

test("P616: the store before P616 is migrated on load: counter-regressed kept, old others dropped in one summary, repair receipt gone", () => {
  const directory = mkdtempSync(join(tmpdir(), "p616-legacy-store-"));
  try {
    const path = join(directory, "circuits.json");
    const entries = [];
    for (let index = 0; index < 488; index += 1) entries.push({ ...permanentEntry(`c${index}`, `2026-10-${String(11 + (index % 20)).padStart(2, "0")}T00:00:00.000Z`), first_failure_at: "2026-10-11T00:00:00.000Z" });
    for (let index = 0; index < 11; index += 1) entries.push({ ...permanentEntry(`r${index}`, "2026-11-05T00:00:00.000Z"), error_code: "connectivity_route_not_healthy", first_failure_at: "2026-11-05T00:00:00.000Z" });
    entries.push({ ...sampleEntry("x"), state: "exhausted", terminal_disposition: "dead_lettered", error_code: "connectivity_cloud_request_failed", status_code: 502, first_failure_at: "2026-11-06T01:39:55.698Z", last_failure_at: "2026-11-06T01:39:55.698Z" });
    const pending = Array.from({ length: 500 }, (_, index) => ({ ...sampleEntry(`w${index}`), state: "pending_capacity", terminal_disposition: "pending_reconciliation" }));
    writeFileSync(path, JSON.stringify({ entries, pending, overflow: { state: "repair_required", terminal_disposition: "pending_repair_binding", overflow_count: 55444, accounting_sample_count: 55444 } }));
    const evidence = [];
    const store = new TransportUsageCircuitStore({ path, onEvidence: (entry) => evidence.push(entry), now: () => Date.parse("2026-11-23T00:00:00Z") });
    assert.equal([...store.entries.values()].filter((entry) => entry.state === "terminal").length, 488);
    assert.equal([...store.entries.values()].filter((entry) => entry.state === "retryable").length, 12, "12 waiting reports moved into the freed slots");
    assert.equal(store.pending.size, 488);
    assert.deepEqual(evidence.map((entry) => [entry.event, entry.reason, entry.count]), [
      ["transport_usage_store_dropped", "earlier_overflow_not_sent", 55444],
      ["transport_usage_store_dropped", "retry_expired", 12],
    ]);
    assert.deepEqual(evidence[1].by_error_code, { connectivity_route_not_healthy: 11, connectivity_cloud_request_failed: 1 });
    const saved = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(saved.overflow, undefined, "no repair receipt is kept");
    assert.equal(saved.entries.length, 500);
    // New reports flow again: the oldest permanent refusals make room.
    assert.equal(store.reserve(sampleEntry("fresh")), true);
    assert.equal(evidence.at(-1).reason, "evicted_permanent_refusal");
    assert.equal(evidence.at(-1).count, 50);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("primary persistence failure uses restart-readable fail-safe journal", () => {
  const directory = mkdtempSync(join(tmpdir(), "p137-circuit-failure-"));
  try {
    const evidence = [];
    const store = new TransportUsageCircuitStore({
      path: join(directory, "circuits.json"),
      onEvidence: (entry) => evidence.push(entry),
      primaryWrite: () => { throw new Error("injected primary failure"); },
    });
    assert.equal(store.set({ identity: "terminal", terminal_disposition: "dead_lettered", sample_digest: "digest", accounting_sample_count: 1 }), true);
    assert.equal(store.get("terminal").terminal_disposition, "dead_lettered");
    const restarted = new TransportUsageCircuitStore({ path: join(directory, "circuits.json") });
    assert.equal(restarted.get("terminal").terminal_disposition, "dead_lettered");
    assert.equal(evidence[0].event, "transport_usage_circuit_primary_persist_failed");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("total persistence failure refuses reservation before any request can send", () => {
  const evidence = [];
  const fail = () => { throw new Error("injected disk failure"); };
  const store = new TransportUsageCircuitStore({
    path: "/unused/injected.json",
    primaryWrite: fail,
    fallbackWrite: fail,
    onEvidence: (entry) => evidence.push(entry),
  });
  assert.equal(store.reserve({ identity: "new", terminal_disposition: "pending", sample_digest: "safe", accounting_sample_count: 1 }), false);
  assert.equal(store.get("new"), null);
  assert.equal(evidence[0].event, "transport_usage_circuit_persist_failed");
});

test("post-send terminal write failure leaves restart-safe reserved suppression", () => {
  const directory = mkdtempSync(join(tmpdir(), "p137-terminal-failure-"));
  try {
    const path = join(directory, "circuits.json");
    const writeUnlessTerminal = (target, payload) => {
      if (payload.includes('"state":"terminal"')) throw new Error("terminal write failed");
      const temporary = `${target}.testtmp`;
      writeFileSync(temporary, payload, "utf8");
      renameSync(temporary, target);
    };
    const store = new TransportUsageCircuitStore({
      path,
      primaryWrite: writeUnlessTerminal,
      fallbackWrite: writeUnlessTerminal,
    });
    assert.equal(store.reserve({
      identity: "circuit",
      state: "reserved",
      terminal_disposition: "pending",
      sample_digest: "digest",
      accounting_sample_count: 1,
      reconciliation: { connection_id_hash: "hash", path_kind: "stun_direct", ingress_bytes: 1, egress_bytes: 2 },
    }), true);
    assert.equal(store.set({
      ...store.get("circuit"),
      state: "terminal",
      terminal_disposition: "dead_lettered",
    }), false);
    assert.equal(store.get("circuit").state, "reserved");
    // P616: after a restart nobody is sending it any more, so it is retried from the store.
    const restarted = new TransportUsageCircuitStore({ path });
    assert.equal(restarted.get("circuit").state, "retryable");
    assert.equal(restarted.get("circuit").reconciliation.egress_bytes, 2);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
