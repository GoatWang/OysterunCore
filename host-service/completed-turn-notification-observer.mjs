import { readCompletedTurnFromSQLite } from "./completed-turn-service.mjs";

export function createCompleteMessageNotificationBroadcaster({
  subscribers,
  isEnabled,
  journal = null,
}) {
  return function broadcastCompleteMessageNotificationCandidate(candidate) {
    if (!candidate || candidate.source !== "matrix_committed_event") return false;
    if (!isEnabled(candidate)) return false;
    const message = {
      type: "complete_message_notification",
      source: "matrix_committed_event",
      candidate,
    };
    // R1027-OW5: journaled so a page that reconnects receives it.
    const payload = journal ? journal.record(message) : JSON.stringify(message);
    let delivered = false;
    for (const ws of [...subscribers]) {
      if (ws.readyState !== 1) {
        subscribers.delete(ws);
        continue;
      }
      try {
        ws.send(payload);
        delivered = true;
      } catch {
        subscribers.delete(ws);
      }
    }
    return delivered;
  };
}

export function observeCommittedCompletedTurn({
  matrixEvent,
  matrixStore,
  getSession,
  broadcastCandidate,
  dispatchCandidate,
  callbackHostIntegration = null,
  recordProjectionDiagnostic = () => {},
  schedule = (operation) => setImmediate(operation),
  logger = console,
}) {
  const targetSessionId =
    matrixEvent?.content?.["org.oysterun.semantic.v1"]?.host_session_id ||
    matrixEvent?.host_session_id ||
    null;
  const semantic = matrixEvent?.content?.["org.oysterun.semantic.v1"] || {};
  const terminalCompletion =
    (semantic.provider_completion_marker ===
      "oysterun_provider_complete_message_notification_v1" &&
      semantic.provider_completion_state !== "pending_turn_completion") ||
    (semantic.semantic_type === "session_lifecycle" &&
      semantic.provider_completion_state === "turn_failed");
  const providerTurnId =
    semantic.provider_completion_turn_id || semantic.provider_turn_id || null;
  if (!terminalCompletion || !targetSessionId || !providerTurnId) {
    return { observed: false, candidate: null, completion: null };
  }

  const effects = [];
  const starts = [];
  const scheduleEffect = (operation) => {
    let started;
    starts.push(new Promise(resolve => { started = resolve; }));
    effects.push(new Promise((resolve) => schedule(async () => {
      try {
        const pending = operation();
        started();
        await pending;
      } finally { started(); resolve(); }
    })));
  };
  let completion = null;
  let candidate = null;
  try {
    completion = readCompletedTurnFromSQLite(matrixStore, {
      roomId: matrixEvent.room_id,
      hostSessionId: targetSessionId,
      providerTurnId,
      observation: "live",
      getSession,
    });
    candidate =
      completion.status === "terminal" &&
      completion.diagnostics.side_effect_eligible
        ? completion.projections.notification_candidate
        : null;
    if (candidate) {
      // Local consumers observe committed truth before Cloud I/O begins.
      broadcastCandidate(candidate);
      scheduleEffect(async () => {
        try {
          await dispatchCandidate(candidate, {
            semanticType: candidate.semanticType,
            releaseReason: "shared_completed_turn_service",
          });
        } catch (err) {
          logger.warn(`[apns] isolated Cloud fan-out failed: ${err.message || err}`);
        }
      });
    } else if (
      completion.status === "terminal" &&
      completion.terminal.successful &&
      completion.diagnostics.side_effect_eligible &&
      [
        "session_display_name_missing",
        "session_display_name_unresolvable",
      ].includes(completion.diagnostics.notification_projection_reason)
    ) {
      recordProjectionDiagnostic(completion);
    }
  } catch (err) {
    logger.warn(`[p238-completion] live reconstruction failed: ${err.message || err}`);
  }

  if (callbackHostIntegration) {
    scheduleEffect(async () => {
      try {
        await callbackHostIntegration.observePendingForTarget(targetSessionId, {
          finalizeSuccessfulWithoutMessage: terminalCompletion,
        });
      } catch (err) {
        logger.warn(`[p203-callback] committed truth observation failed: ${err.message || err}`);
      }
    });
  }

  return { observed: true, candidate, completion, started: Promise.all(starts), settled: Promise.all(effects) };
}
