// P516 (Owner 2026-11-12, Q1-Q3 A): switch a live Session's model and reasoning
// effort without stopping it. The switch applies only at a turn boundary: a
// running turn finishes on the old model, queued messages wait, and the next turn
// starts only after the provider confirmed the new values. Same provider only.
// The adapter Session implements applyLiveModelSwitch({ model, reasoningEffort })
// and resolves with the values the provider confirmed.
import { randomUUID } from "crypto";
import { resolveProviderModelCatalogSelection } from "./provider-registry.mjs";

function statusError(statusCode, code, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

const text = (value) =>
  typeof value === "string" && value.trim() ? value.trim() : null;

export function supportsLiveModelSwitch(session) {
  return typeof session?.applyLiveModelSwitch === "function";
}

// Grok takes its reasoning effort only at launch; the picker hides it.
export function supportsLiveReasoningEffortSwitch(session) {
  return (
    supportsLiveModelSwitch(session) &&
    session.liveReasoningEffortSwitchSupported !== false
  );
}

// While a switch is applying, an adapter may already hold the requested
// values; the confirmed selection stays the previous one until it succeeds.
export function currentModelSelection(session) {
  if (session?.modelSwitch?.state === "applying") {
    return { ...session.modelSwitch.previous };
  }
  return {
    model: text(session?.model),
    reasoning_effort: text(session?.reasoningEffort),
  };
}

export function serializeModelSwitch(session) {
  const pending = session?.modelSwitch || null;
  return {
    supported: supportsLiveModelSwitch(session),
    reasoning_effort_supported: supportsLiveReasoningEffortSwitch(session),
    state: pending?.state || "stable",
    current: currentModelSelection(session),
    requested: pending ? { ...pending.requested } : null,
    request_id: pending?.request_id || null,
    persist_config: pending?.persist_config === true,
    error: pending?.error ? { ...pending.error } : null,
    last_result: session?.lastModelSwitchResult
      ? JSON.parse(JSON.stringify(session.lastModelSwitchResult))
      : null,
  };
}

export function isModelSwitchBoundary(session) {
  return (
    session.alive === true &&
    session._stopping !== true &&
    session._deliveryState === "ready" &&
    !session._activeOutboxMessageId &&
    !session._claudeHandoffPending &&
    !(
      typeof session.blocksNextMessage === "function" &&
      session.blocksNextMessage() === true
    )
  );
}

export function modelSwitchHoldsNextMessage(session) {
  const state = session?.modelSwitch?.state;
  return state === "pending" || state === "applying";
}

export function validateModelSwitchRequest(
  session,
  { model, reasoningEffort } = {},
  { config } = {}
) {
  if (!supportsLiveModelSwitch(session)) {
    throw statusError(
      409,
      "model_switch_unsupported",
      `This ${session?.provider || "provider"} Session cannot switch model while running`
    );
  }
  if (!text(model)) {
    throw statusError(400, "model_required", "model is required");
  }
  const effortRequested = text(reasoningEffort);
  const effortSwitchable = supportsLiveReasoningEffortSwitch(session);
  const current = currentModelSelection(session);
  if (
    !effortSwitchable &&
    effortRequested &&
    effortRequested !== current.reasoning_effort
  ) {
    throw statusError(
      400,
      "reasoning_effort_switch_unsupported",
      `This ${session.provider} Session cannot change its reasoning effort while running`
    );
  }
  let selection;
  try {
    selection = resolveProviderModelCatalogSelection(
      session.provider,
      { model, reasoningEffort: effortSwitchable ? effortRequested : null },
      { config }
    );
  } catch (error) {
    if (effortSwitchable || !/Reasoning effort/.test(error.message)) {
      throw statusError(400, "model_switch_invalid", error.message);
    }
    selection = { model: text(model), reasoningEffort: null };
  }
  return {
    model: selection.model,
    reasoning_effort: effortSwitchable
      ? selection.reasoningEffort ?? null
      : current.reasoning_effort,
  };
}

export function requestModelSwitch(manager, session, request, options = {}) {
  if (session.modelSwitch?.state === "applying") {
    throw statusError(
      409,
      "model_switch_applying",
      "A model switch is being applied; try again when it finishes"
    );
  }
  const requested = validateModelSwitchRequest(session, request, options);
  const current = currentModelSelection(session);
  if (
    requested.model === current.model &&
    requested.reasoning_effort === current.reasoning_effort
  ) {
    const hadPending = Boolean(session.modelSwitch);
    session.modelSwitch = null;
    if (hadPending) manager.emitModelSwitchNotice(session, "model_switch.canceled");
    return { changed: false, ...serializeModelSwitch(session) };
  }
  session.modelSwitch = {
    state: "pending",
    request_id: randomUUID(),
    requested,
    previous: current,
    persist_config: request.persistConfig === true,
    requested_at: new Date().toISOString(),
    error: null,
  };
  manager.emitModelSwitchNotice(session, "model_switch.pending");
  manager.applyModelSwitchAtBoundary(session);
  return { changed: true, ...serializeModelSwitch(session) };
}

export function cancelModelSwitch(manager, session) {
  const state = session.modelSwitch?.state || "stable";
  if (state === "applying") {
    throw statusError(
      409,
      "model_switch_applying",
      "The model switch is already being applied and cannot be canceled"
    );
  }
  if (state === "stable") {
    return { canceled: false, ...serializeModelSwitch(session) };
  }
  session.modelSwitch = null;
  manager.emitModelSwitchNotice(session, "model_switch.canceled");
  manager.drainOutbox(session);
  return { canceled: true, ...serializeModelSwitch(session) };
}

// Starts the provider switch when the Session is at a turn boundary. Returns
// true while the switch holds the next message.
export function applyModelSwitchAtBoundary(manager, session) {
  const pending = session.modelSwitch;
  if (!pending) return false;
  if (pending.state === "applying") return true;
  if (pending.state !== "pending") return false;
  if (!isModelSwitchBoundary(session)) return false;
  pending.state = "applying";
  pending.applying_at = new Date().toISOString();
  manager.emitModelSwitchNotice(session, "model_switch.applying");
  const requested = { ...pending.requested };
  Promise.resolve()
    .then(() =>
      session.applyLiveModelSwitch({
        model: requested.model,
        reasoningEffort: requested.reasoning_effort,
      })
    )
    .then(
      (applied) => {
        if (session.modelSwitch !== pending) return;
        const confirmed = {
          model: text(applied?.model),
          reasoning_effort: text(applied?.reasoningEffort),
        };
        if (
          confirmed.model !== requested.model ||
          confirmed.reasoning_effort !== requested.reasoning_effort
        ) {
          throw statusError(
            502,
            "model_switch_readback_mismatch",
            `The provider reported ${confirmed.model || "no model"} / ${
              confirmed.reasoning_effort || "no effort"
            } instead of ${requested.model} / ${requested.reasoning_effort || "no effort"}`
          );
        }
        session.model = confirmed.model;
        session.reasoningEffort = confirmed.reasoning_effort;
        if (confirmed.reasoning_effort) session.reasoningEffortSource = "override";
        if (applied?.providerAppliedConfig) {
          session.providerAppliedConfig = JSON.parse(
            JSON.stringify(applied.providerAppliedConfig)
          );
        }
        session.lastModelSwitchResult = {
          outcome: "applied",
          request_id: pending.request_id,
          from: { ...pending.previous },
          to: confirmed,
          at: new Date().toISOString(),
        };
        session.modelSwitch = null;
        manager.emit("modelSwitchApplied", session, {
          request_id: pending.request_id,
          from: { ...pending.previous },
          to: confirmed,
          persist_config: pending.persist_config === true,
        });
        manager.emitModelSwitchNotice(session, "model_switch.applied");
      }
    )
    .catch((error) => {
      if (session.modelSwitch !== pending) return;
      const failure = {
        code: error?.code || "model_switch_failed",
        message: error?.message || String(error),
      };
      session.modelSwitch = { ...pending, state: "failed", error: failure };
      session.lastModelSwitchResult = {
        outcome: "failed",
        request_id: pending.request_id,
        from: { ...pending.previous },
        requested,
        error: failure,
        at: new Date().toISOString(),
      };
      manager.emitModelSwitchNotice(session, "model_switch.failed");
    })
    .finally(() => manager.drainOutbox(session));
  return true;
}
