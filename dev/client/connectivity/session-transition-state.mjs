import {
  buildNormalizedSessionChatPath,
  classifySessionChatNavigationFromUrls,
  SESSION_CHAT_NAVIGATION_OUTCOMES,
} from "./session-navigation-intent.mjs";

export const OYSTERUN_SESSION_TRANSITION_SCHEMA =
  "routec.p217_session_transition.v1";
export const OYSTERUN_SESSION_TRANSITION_VERIFICATION_DELAY_PARAM =
  "oysterun_session_transition_verification_delay_ms";
export const OYSTERUN_SESSION_TRANSITION_VERIFICATION_DELAY_MAX_MS = 2000;

export function createSessionTransitionState(committedSessionId = "") {
  return {
    schema: OYSTERUN_SESSION_TRANSITION_SCHEMA,
    committedSessionId,
    intentId: 0,
    targetSessionId: null,
    phase: "idle",
    source: null,
    error: null,
  };
}

export function sessionTransitionReducer(state, action) {
  if (!action || typeof action !== "object") return state;
  if (action.type === "begin") {
    if (
      !action.targetSessionId ||
      action.targetSessionId === state.committedSessionId
    )
      return state;
    return {
      ...state,
      intentId: action.intentId,
      targetSessionId: action.targetSessionId,
      phase: "acquiring",
      source: action.source,
      error: null,
    };
  }
  if (action.intentId !== state.intentId) return state;
  if (action.type === "prepared") return { ...state, phase: "prepared" };
  if (action.type === "commit") {
    return {
      ...state,
      committedSessionId: state.targetSessionId,
      targetSessionId: null,
      phase: "idle",
      source: null,
      error: null,
    };
  }
  if (action.type === "fail") {
    return {
      ...state,
      targetSessionId: null,
      phase: "failed",
      source: null,
      error: action.error || "Could not switch Session.",
    };
  }
  if (action.type === "cancel") {
    return {
      ...state,
      targetSessionId: null,
      phase: "idle",
      source: null,
      error: null,
    };
  }
  return state;
}

export function isCurrentSessionTransitionIntent(state, intentId) {
  return state.intentId === intentId;
}

export function sessionIdFromCleanChatPath(pathname) {
  if (typeof pathname !== "string") return null;
  const parts = pathname.split("/").filter(Boolean);
  if (
    parts.length !== 4 ||
    parts[0] !== "app" ||
    parts[1] !== "sessions" ||
    parts[3] !== "chat"
  ) {
    return null;
  }
  try {
    return decodeURIComponent(parts[2] || "").trim() || null;
  } catch {
    return null;
  }
}

export function cleanSessionChatPath(sessionId) {
  return buildNormalizedSessionChatPath(sessionId);
}

export function shouldBlockSessionHistoryTransition({
  committedSessionId,
  nextPathname,
  currentPathname = cleanSessionChatPath(committedSessionId),
  currentSearch = "",
  nextSearch = "",
}) {
  const outcome = classifySessionChatNavigationFromUrls({
    committedSessionId,
    currentUrl: `${currentPathname}${currentSearch}`,
    targetUrl: `${nextPathname}${nextSearch}`,
    source: "browser_history",
    historyPolicy: "pop",
  });
  return outcome === SESSION_CHAT_NAVIGATION_OUTCOMES.CROSS_SESSION_TRANSITION;
}

export function sessionTransitionVerificationDelayMs({ hostname, search }) {
  if (hostname !== "127.0.0.1" && hostname !== "localhost") return 0;
  const raw = new URLSearchParams(search).get(
    OYSTERUN_SESSION_TRANSITION_VERIFICATION_DELAY_PARAM
  );
  if (!raw || !/^\d+$/.test(raw)) return 0;
  return Math.min(
    Number(raw),
    OYSTERUN_SESSION_TRANSITION_VERIFICATION_DELAY_MAX_MS
  );
}
