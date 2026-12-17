#!/usr/bin/env node

// P569 (P565 finding, Engineer C): a Codex high-risk command was accepted and acknowledged; a root completion with
// another turn id arrived (P098: diagnostic only, the active turn and the accepted control stay pending); then the
// active turn itself failed with a plain failed lifecycle and no stuck-control reminder. That is the required
// behaviour, not a missing reminder:
// - P115 Owner four-branch contract (prompts/20260505_0_routeC_plan_capacitor/_requirement_proposals/
//   05_phase_115_provider_basic_functionality_overall_verification.md, TL reconciliation 2026-06-17): an explicit
//   provider failure after Accept is Branch 2, "normal provider/tool failure UI", and "must not be converted into a
//   stop/resume reminder merely because the prior control.outcome was accepted"; only Branch 3 (timeout / stuck /
//   no-follow-through) carries the reminder.
// - P098 (docs/routec/dev/codex_thread_ownership_and_outbox_recovery.md): a mismatched root completion is diagnostic
//   evidence only, so it does not change which branch the later failure of the active turn belongs to.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import { CodexAppServerSession } from "./adapters/codex-app-server-adapter.mjs";

const COMMAND = "/bin/zsh -lc 'rm -rf -- /tmp/oysterun-p115-marker/.git'";
const ACTIVE_TURN = "turn-p569-active";

function acceptedAndAcknowledgedHighRiskCommand() {
  const emitted = [];
  const session = {
    alive: true,
    id: "codex-p569-session",
    provider: "codex",
    threadId: "thr-p569",
    activeTurnId: ACTIVE_TURN,
    _awaitingTurnStart: false,
    _steerWaitTurnId: null,
    _pendingControls: new Map(),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _acceptedControlResolutionTrackers: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    _controlToolItems: new Map(),
    writeJson() {},
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {},
  };
  const call = (name, ...args) => CodexAppServerSession.prototype[name].call(session, ...args);
  call("handleNotification", "item/started", {
    item: { type: "commandExecution", id: "call-p569", command: COMMAND, cwd: "/tmp/oysterun-p115-marker" },
  });
  call("handleServerRequest", { id: "cmd-p569", method: "item/commandExecution/requestApproval", params: { itemId: "call-p569" } });
  call("respondToControl", { requestId: "cmd-p569", allow: true });
  // The app-server acknowledges the answer: the command was accepted and handed to the provider.
  call("handleNotification", "serverRequest/resolved", { requestId: "cmd-p569" });
  const failTurn = (id) =>
    call("handleNotification", "turn/completed", { threadId: session.threadId, turn: { id, status: "failed" } });
  return { session, emitted, failTurn };
}

const reminders = (emitted) =>
  emitted.filter(
    (event) =>
      event.subtype === "control.response_failure" ||
      event.control_response_failure === true ||
      event.context?.stuck_trap_reminder === true
  );
const lifecycles = (emitted) => emitted.filter((event) => event.type === "turn.completed");

function assertPlainProviderFailure(emitted, session, label) {
  assert.deepEqual(reminders(emitted), [], `${label}: no stuck-control reminder (P115 Branch 2)`);
  const ended = lifecycles(emitted);
  assert.equal(ended.length, 1, `${label}: one failed turn lifecycle`);
  assert.equal(ended[0].status, "failed");
  assert.equal(ended[0].provider_turn_id, ACTIVE_TURN);
  assert.equal(session.activeTurnId, null, `${label}: the turn has ended`);
}

test("P115 Branch 2: the active turn fails after the accepted command was acknowledged -> a plain provider failure", () => {
  const { session, emitted, failTurn } = acceptedAndAcknowledgedHighRiskCommand();
  failTurn(ACTIVE_TURN);
  assertPlainProviderFailure(emitted, session, "Branch 2");
});

test("P569: a mismatched root completion first (P098 diagnostic), then the active turn fails -> the same plain failure", () => {
  const { session, emitted, failTurn } = acceptedAndAcknowledgedHighRiskCommand();
  failTurn("turn-p569-other");
  assert.ok(
    emitted.some((event) => event.subtype === "codex_thread_ownership_protocol_error" && event.context?.reason === "active_root_turn_mismatch"),
    "P098: the mismatch is a diagnostic"
  );
  assert.equal(session.activeTurnId, ACTIVE_TURN, "P098: the active turn is unchanged");
  assert.equal(lifecycles(emitted).length, 0, "P098: no lifecycle for the mismatched completion");
  failTurn(ACTIVE_TURN);
  assertPlainProviderFailure(emitted, session, "after the mismatch");
});

test("P569: the accepted command does not resurface as a reminder on the next turn's failure", () => {
  const { session, emitted, failTurn } = acceptedAndAcknowledgedHighRiskCommand();
  failTurn("turn-p569-other");
  failTurn(ACTIVE_TURN);
  session.activeTurnId = "turn-p569-next";
  failTurn("turn-p569-next");
  assert.deepEqual(reminders(emitted), [], "no reminder for the earlier command");
  assert.equal(lifecycles(emitted).length, 2);
});
