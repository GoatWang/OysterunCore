export const SESSION_CHAT_NAVIGATION_OUTCOMES = Object.freeze({
  NOOP_EQUIVALENT: "noop_equivalent",
  SAME_SESSION_CONTEXT_NAVIGATION: "same_session_context_navigation",
  CROSS_SESSION_TRANSITION: "cross_session_transition",
  DOCUMENT_HANDOFF: "document_handoff",
  INVALID_OR_STALE: "invalid_or_stale",
});

const SESSION_APP_PREFIX = "/app/sessions";
const DEFAULT_PAGE = "chat";
const SUPPORTED_SESSION_PAGES = new Set([
  "chat",
  "profile",
  "loop",
  "explorer",
  "file-preview",
]);
const SEMANTIC_QUERY_KEYS = new Set(["focus_event_id"]);

function normalizedText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function decodePathPart(value) {
  try {
    return normalizedText(decodeURIComponent(value));
  } catch {
    return "";
  }
}

export function normalizeSessionChatNavigationIntent(input = {}) {
  const sessionId = normalizedText(input.sessionId);
  const page = normalizedText(input.page) || DEFAULT_PAGE;
  const source = normalizedText(input.source) || "unknown";
  const historyPolicy = normalizedText(input.historyPolicy) || "push";
  const documentHandoff = input.documentHandoff === true;
  if (documentHandoff) {
    return {
      valid: true,
      documentHandoff: true,
      sessionId,
      page,
      semantic: {},
      explicitSemanticKeys: [],
      source,
      historyPolicy,
    };
  }
  if (!sessionId || !SUPPORTED_SESSION_PAGES.has(page)) {
    return {
      valid: false,
      documentHandoff: false,
      sessionId,
      page,
      semantic: {},
      explicitSemanticKeys: [],
      source,
      historyPolicy,
    };
  }

  const semantic = {};
  const explicitSemanticKeys = [];
  const semanticInput =
    input.semantic && typeof input.semantic === "object" ? input.semantic : {};
  for (const key of SEMANTIC_QUERY_KEYS) {
    const value = normalizedText(semanticInput[key]);
    if (!value) continue;
    semantic[key] = value;
    explicitSemanticKeys.push(key);
  }
  return {
    valid: true,
    documentHandoff: false,
    sessionId,
    page,
    semantic,
    explicitSemanticKeys,
    source,
    historyPolicy,
  };
}

export function parseSessionChatNavigationIntent(
  urlValue,
  { source = "route", historyPolicy = "push", documentHandoff = false } = {}
) {
  let url;
  try {
    url = new URL(urlValue, "http://oysterun.invalid");
  } catch {
    return normalizeSessionChatNavigationIntent({ source, historyPolicy });
  }
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length !== 4 || parts[0] !== "app" || parts[1] !== "sessions") {
    return normalizeSessionChatNavigationIntent({
      source,
      historyPolicy,
      documentHandoff,
    });
  }
  const sessionId = decodePathPart(parts[2]);
  const page = normalizedText(parts[3]);
  const semantic = {};
  for (const key of SEMANTIC_QUERY_KEYS) {
    const value = normalizedText(url.searchParams.get(key));
    if (value) semantic[key] = value;
  }
  return normalizeSessionChatNavigationIntent({
    sessionId,
    page,
    semantic,
    source,
    historyPolicy,
    documentHandoff,
  });
}

export function classifySessionChatNavigation({ committed, target } = {}) {
  if (!committed?.valid || !target?.valid) {
    return SESSION_CHAT_NAVIGATION_OUTCOMES.INVALID_OR_STALE;
  }
  if (committed.documentHandoff || target.documentHandoff) {
    return SESSION_CHAT_NAVIGATION_OUTCOMES.DOCUMENT_HANDOFF;
  }
  if (committed.sessionId !== target.sessionId) {
    return SESSION_CHAT_NAVIGATION_OUTCOMES.CROSS_SESSION_TRANSITION;
  }
  if (committed.page !== target.page) {
    return SESSION_CHAT_NAVIGATION_OUTCOMES.SAME_SESSION_CONTEXT_NAVIGATION;
  }
  for (const key of target.explicitSemanticKeys) {
    if (target.semantic[key] !== committed.semantic[key]) {
      return SESSION_CHAT_NAVIGATION_OUTCOMES.SAME_SESSION_CONTEXT_NAVIGATION;
    }
  }
  return SESSION_CHAT_NAVIGATION_OUTCOMES.NOOP_EQUIVALENT;
}

export function classifySessionChatNavigationFromUrls({
  committedSessionId,
  currentUrl,
  targetUrl,
  source = "route",
  historyPolicy = "push",
  documentHandoff = false,
} = {}) {
  const committedFromUrl = parseSessionChatNavigationIntent(currentUrl, {
    source: "committed_binding",
    historyPolicy: "preserve",
  });
  const committed = normalizeSessionChatNavigationIntent({
    ...committedFromUrl,
    sessionId: normalizedText(committedSessionId),
  });
  const target = parseSessionChatNavigationIntent(targetUrl, {
    source,
    historyPolicy,
    documentHandoff,
  });
  return classifySessionChatNavigation({ committed, target });
}

export function buildNormalizedSessionChatPath(
  sessionId,
  { focusEventId } = {}
) {
  const intent = normalizeSessionChatNavigationIntent({
    sessionId,
    page: DEFAULT_PAGE,
    semantic: { focus_event_id: focusEventId },
    source: "route_builder",
    historyPolicy: "push",
  });
  if (!intent.valid) {
    throw new Error("Session Chat path requires a valid Session id.");
  }
  const url = new URL(
    `${SESSION_APP_PREFIX}/${encodeURIComponent(intent.sessionId)}/${
      intent.page
    }`,
    "http://oysterun.invalid"
  );
  if (intent.semantic.focus_event_id) {
    url.searchParams.set("focus_event_id", intent.semantic.focus_event_id);
  }
  return `${url.pathname}${url.search}`;
}
