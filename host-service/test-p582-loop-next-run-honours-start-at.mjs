// P582 Loop next run before its start time (Verifier 2, PART 2 walk VM, 2026-11-15): an enabled Loop whose start time is in
// the future must keep its first run at that start time when the Host loads the Session's Loop state again (a Host
// restart: a new Loop service on the same stored state). The fresh-cadence reconstruction re-anchored it at "now", so
// next_run_at became now + interval, before the start time, and the Loop would run early.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  SessionLoopDefinitionService,
  SessionLoopDefinitionStore,
  SessionLoopLifecycleStore,
} from "./session-loop-definitions.mjs";

function host(configDir, clock) {
  return new SessionLoopDefinitionService({
    store: new SessionLoopDefinitionStore({ clock }),
    lifecycleStore: new SessionLoopLifecycleStore({ configDir, clock }),
    clock,
  });
}

test("a Loop with a future start time keeps next run = start time after the Host loads its state again", () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-loop-start-at-"));
  try {
    const agentFolder = join(root, "agent");
    const configDir = join(root, "host");
    mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
    mkdirSync(configDir, { recursive: true });
    // The walk VM case: created 01:27:12Z, start 2026-11-16T01:00:00Z, interval 1h; read again at 02:17:13Z.
    let now = Date.parse("2026-11-15T01:27:12.000Z");
    const clock = () => new Date(now);
    const identity = { hostSessionId: "loop-start-at", agentId: "agent-loop-start-at", agentFolder };
    const startAt = "2026-11-16T01:00:00.000Z";

    const first = host(configDir, clock);
    first.createDefinitionForGui({ ...identity, interval: "1h", prompt: "start-at check", startAt, enabled: true });
    const nextRun = (service) => {
      const rows = service.listDefinitionsForGui(identity);
      assert.equal(rows.length, 1);
      return rows[0].next_run_at;
    };
    assert.equal(nextRun(first), startAt, "right after creation the first run is the start time");

    // 50 minutes later the Host has restarted: a new service reads the same stored state.
    now = Date.parse("2026-11-15T02:17:13.000Z");
    const restarted = host(configDir, clock);
    assert.equal(nextRun(restarted), startAt, "after the Host loads the Loop state again the first run is still the start time");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Loop whose start time has passed keeps the fresh cadence from the time the Host loads its state again", () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-loop-start-past-"));
  try {
    const agentFolder = join(root, "agent");
    const configDir = join(root, "host");
    mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
    mkdirSync(configDir, { recursive: true });
    let now = Date.parse("2026-11-15T01:27:12.000Z");
    const clock = () => new Date(now);
    const identity = { hostSessionId: "loop-start-past", agentId: "agent-loop-start-past", agentFolder };
    // Starts 30 minutes after creation; the Host loads the Loop state again 50 minutes after creation.
    const startAt = "2026-11-15T01:57:12.000Z";
    host(configDir, clock).createDefinitionForGui({ ...identity, interval: "1h", prompt: "start-past check", startAt, enabled: true });
    now = Date.parse("2026-11-15T02:17:13.000Z");
    const rows = host(configDir, clock).listDefinitionsForGui(identity);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].next_run_at, "2026-11-15T03:17:13.000Z", "a started Loop gets its next run one interval after the load, as before");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
