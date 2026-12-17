#!/usr/bin/env node

// P550 (release HP B22): the Host refuses a Loop whose end time is not after its start time, on create and on edit
// (GUI and CLI both save through this store). A loops.json that already holds such times still loads.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SessionLoopDefinitionStore } from "./session-loop-definitions.mjs";

const START = "2026-11-20T10:00:00.000Z";
const BEFORE = "2026-11-20T09:00:00.000Z";
const AFTER = "2026-11-20T11:00:00.000Z";
const ERROR = /Loop end time must be after its start time/;

async function withFolder(run) {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p550-"));
  try {
    const agentFolder = join(root, "agent");
    mkdirSync(agentFolder, { recursive: true });
    await run(agentFolder, new SessionLoopDefinitionStore({ clock: () => new Date("2026-11-14T00:00:00.000Z") }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const create = (store, agentFolder, endAt) =>
  store.createDefinition({
    agentFolder,
    intervalToken: "1h",
    commandText: "summarize",
    startAt: START,
    endAt,
    source: "session_loop_gui",
  });

test("P550 create: an end before or equal to the start is refused and nothing is saved", () =>
  withFolder((agentFolder, store) => {
    assert.throws(() => create(store, agentFolder, BEFORE), ERROR);
    assert.throws(() => create(store, agentFolder, START), ERROR);
    assert.equal(store.readDefinitions(agentFolder).loops.length, 0);
    assert.equal(create(store, agentFolder, AFTER).status, "created");
    assert.equal(create(store, agentFolder, null).status, "already_exists", "no end time is still allowed");
  }));

test("P550 edit: moving the end before the start (or the start after the end) is refused; the stored Loop is kept", () =>
  withFolder((agentFolder, store) => {
    const { definition } = create(store, agentFolder, AFTER);
    assert.throws(() => store.updateDefinition({ agentFolder, loopId: definition.id, endAt: BEFORE }), ERROR);
    assert.throws(() => store.updateDefinition({ agentFolder, loopId: definition.id, startAt: "2026-11-21T00:00:00.000Z" }), ERROR);
    const stored = store.readDefinitions(agentFolder).loops[0];
    assert.equal(stored.start_at, START);
    assert.equal(stored.end_at, AFTER);
    assert.equal(store.updateDefinition({ agentFolder, loopId: definition.id, endAt: "2026-11-20T12:00:00.000Z" }).status, "updated");
  }));

test("P550 a loops.json saved earlier with such times still loads", () =>
  withFolder((agentFolder, store) => {
    mkdirSync(join(agentFolder, ".oysterun"), { recursive: true });
    writeFileSync(
      join(agentFolder, ".oysterun", "loops.json"),
      JSON.stringify({
        version: 1,
        loops: [
          {
            id: "loop_old",
            interval_token: "1h",
            interval_ms: 3_600_000,
            command_text: "old",
            start_at: START,
            end_at: BEFORE,
            created_at: START,
            updated_at: START,
            source: "session_loop_gui",
          },
        ],
      })
    );
    assert.equal(store.readDefinitions(agentFolder).loops[0].end_at, BEFORE);
  }));
