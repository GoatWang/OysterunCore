// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  SessionLoopDefinitionService,
  SessionLoopDefinitionStore,
  SessionLoopLifecycleStore,
} from "./session-loop-definitions.mjs";

const AGENT_ID = "p723-agent";
const LIVE_SESSIONS = ["p723-live-a", "p723-live-b"];

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "oysterun-p723-")));
  const agentFolder = join(root, "agent");
  const configDir = join(root, "host");
  mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
  mkdirSync(configDir, { recursive: true });
  let now = Date.parse("2026-12-04T00:00:00.000Z");
  const clock = () => new Date(now);
  const lifecycleStore = new SessionLoopLifecycleStore({ configDir, clock });
  let writes = 0;
  const writeSessions = lifecycleStore.writeSessions.bind(lifecycleStore);
  lifecycleStore.writeSessions = (sessions) => {
    writes += 1;
    return writeSessions(sessions);
  };
  const service = new SessionLoopDefinitionService({
    store: new SessionLoopDefinitionStore({ clock }),
    lifecycleStore,
    clock,
    logger: { info() {}, warn() {}, error() {} },
  });
  const loopIds = [];
  for (const [prompt, enabled] of [
    ["P723 enabled kept", true],
    ["P723 enabled removed", true],
    ["P723 disabled removed", false],
  ]) {
    const created = service.createDefinitionForGui({
      hostSessionId: LIVE_SESSIONS[0],
      agentId: AGENT_ID,
      agentFolder,
      interval: "1h",
      prompt,
      enabled,
    });
    loopIds.push(created.schedule_id || created.definition?.id || created.feedback_schedule?.id);
  }
  assert.ok(loopIds.every(Boolean), "every created Loop must report its id");
  service.ensureRuntimeSession({
    hostSessionId: LIVE_SESSIONS[1],
    agentId: AGENT_ID,
    agentFolder,
  });
  const loopsPath = join(agentFolder, ".oysterun", "loops.json");
  return {
    service,
    lifecycleStore,
    loopIds,
    loopsPath,
    writes: () => writes,
    tick(count) {
      for (let index = 0; index < count; index += 1) {
        now += 1000;
        service.listDueLoops();
      }
    },
    readLoopsFile: () => readFileSync(loopsPath, "utf-8"),
    writeLoopsFile: (text) => writeFileSync(loopsPath, text),
    close() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function staleStates(f, loopId) {
  return f.lifecycleStore
    .read()
    .sessions.filter((session) => LIVE_SESSIONS.includes(session.host_session_id))
    .map((session) => session.loops.find((state) => state.id === loopId));
}

test("P723 a Loop removed from loops.json outside the GUI stops lifecycle rewrites once confirmed unavailable", () => {
  const f = fixture();
  try {
    const original = f.readLoopsFile();
    const removedIds = f.loopIds.slice(1);
    const payload = JSON.parse(original);
    payload.loops = payload.loops.filter((loop) => !removedIds.includes(loop.id));
    f.writeLoopsFile(`${JSON.stringify(payload, null, 2)}\n`);

    // Grace period (10 s default) plus margin: the states become confirmed unavailable.
    f.tick(15);
    for (const loopId of removedIds) {
      for (const state of staleStates(f, loopId)) {
        assert.equal(state.availability_state, "unavailable");
      }
    }
    const [enabledRemoved, disabledRemoved] = removedIds;
    // The second Session discovered the shared Loops default-off.
    assert.deepEqual(
      staleStates(f, enabledRemoved).map((state) => state.status),
      ["suspended", "disabled"]
    );
    assert.deepEqual(
      staleStates(f, disabledRemoved).map((state) => state.status),
      ["disabled", "disabled"]
    );
    const observations = removedIds.map((loopId) =>
      staleStates(f, loopId).map((state) => state.unavailable_observations)
    );

    const writesBefore = f.writes();
    f.tick(120);
    assert.equal(f.writes() - writesBefore, 0, "confirmed-unavailable states must not rewrite the lifecycle file");
    assert.deepEqual(
      removedIds.map((loopId) =>
        staleStates(f, loopId).map((state) => state.unavailable_observations)
      ),
      observations,
      "the unavailable observation counter stops once the state is confirmed"
    );

    // The definition returns unchanged: existing restore behaviour is kept.
    f.writeLoopsFile(original);
    f.tick(1);
    const [ownerState, sharedState] = staleStates(f, enabledRemoved);
    assert.equal(ownerState.availability_state, "available");
    assert.equal(ownerState.status, "active");
    assert.equal(ownerState.unavailable_observations, 0);
    assert.equal(sharedState.availability_state, "available");
    assert.equal(sharedState.enabled, false);
    for (const state of staleStates(f, disabledRemoved)) {
      assert.equal(state.availability_state, "available");
      assert.equal(state.enabled, false);
    }
  } finally {
    f.close();
  }
});
