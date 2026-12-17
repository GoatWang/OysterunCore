// P403 E / P289: opening a Session notification on any already-open Oysterun
// app page uses the React router instead of reloading the document.

export const NOTIFICATION_OPEN_MESSAGE_TYPE = "oysterunNotificationOpen";

function normalizeIdentity(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

/** Returns the Session id when `url` is a Session Chat page (`/app/sessions/<id>/chat`). */
export function getSessionChatUrlSessionId(
  url,
  origin = "http://oysterun.invalid"
) {
  let parsed;
  try {
    parsed = new URL(String(url || ""), origin);
  } catch {
    return "";
  }
  const match = /^\/app\/sessions\/([^/]+)\/chat\/?$/.exec(parsed.pathname);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]).trim();
  } catch {
    return "";
  }
}

/** Whether `url` is one of the unified React app's routes. */
export function isOysterunAppUrl(url, origin = "http://oysterun.invalid") {
  try {
    const parsed = new URL(String(url || ""), origin);
    return parsed.pathname === "/app" || parsed.pathname.startsWith("/app/");
  } catch {
    return false;
  }
}

/**
 * The in-page route for a Session notification opened in the unified app:
 * another Session switches to its Chat; the current Session only scrolls to
 * the message (nothing when the notification names no message).
 */
export function resolveInPageNotificationPath({
  currentSessionId,
  sessionId,
  focusEventId = "",
}) {
  const current = normalizeIdentity(currentSessionId);
  const target = normalizeIdentity(sessionId);
  if (!target) return "";
  const chatPath = `/app/sessions/${encodeURIComponent(target)}/chat`;
  if (target !== current) return chatPath;
  const eventId = normalizeIdentity(focusEventId);
  if (!eventId) return "";
  return `${chatPath}?${new URLSearchParams({
    focus_event_id: eventId,
  }).toString()}`;
}

/**
 * Session-reply notifications always open the owning Session's Chat.  The
 * fallback is only for pre-bootstrap callers which do not yet know a Session;
 * it must not let the page currently being viewed (for example Mail) replace
 * a known reply's Chat target.
 */
export function resolveSessionReplyNotificationUrl({
  sessionId,
  fallbackUrl = "",
}) {
  const target = normalizeIdentity(sessionId);
  return target
    ? `/app/sessions/${encodeURIComponent(target)}/chat`
    : normalizeIdentity(fallbackUrl);
}

/**
 * Service worker click: the message to post to `clientUrl` instead of
 * navigating it, or null when the existing cold navigation applies (the
 * client is outside the React app, or the notification is not Session Chat).
 */
export function buildNotificationOpenMessage({
  clientUrl,
  targetUrl,
  data = {},
}) {
  if (!isOysterunAppUrl(clientUrl)) return null;
  const sessionId =
    normalizeIdentity(data.session_id) || getSessionChatUrlSessionId(targetUrl);
  if (!sessionId || getSessionChatUrlSessionId(targetUrl) !== sessionId)
    return null;
  return {
    type: NOTIFICATION_OPEN_MESSAGE_TYPE,
    session_id: sessionId,
    focus_event_id: normalizeIdentity(data.focus_event_id),
    url: targetUrl,
  };
}

/** One Host feed `complete_message_notification` candidate, or null when unusable. */
export function normalizeHostReplyNotificationCandidate(candidate) {
  if (!candidate || candidate.source !== "matrix_committed_event") return null;
  const matrixEventId = normalizeIdentity(
    candidate.matrixEventId || candidate.matrix_event_id
  );
  const sessionId = normalizeIdentity(
    candidate.sessionId ||
      candidate.session_id ||
      candidate.hostSessionId ||
      candidate.host_session_id
  );
  const title = normalizeIdentity(candidate.title);
  const body = normalizeIdentity(candidate.body);
  if (!matrixEventId || !sessionId || !title || !body) return null;
  return {
    kind: "reply",
    id: matrixEventId,
    sessionId,
    matrixEventId,
    title,
    body,
    url: resolveSessionReplyNotificationUrl({
      sessionId,
      fallbackUrl: candidate.url,
    }),
  };
}

/** One Host feed `agent_notification` candidate, or null when unusable. */
export function normalizeHostAgentNotificationCandidate(candidate) {
  const key = normalizeIdentity(candidate?.key);
  const body = normalizeIdentity(candidate?.body);
  if (!key || !body) return null;
  const url = normalizeIdentity(candidate.url);
  return {
    kind: "agent",
    id: key,
    sessionId: "",
    title: normalizeIdentity(candidate.title) || "Oysterun",
    body,
    url: url.startsWith("/app") ? url : "/app",
  };
}

/** One Host feed `mail_notification` candidate, or null when unusable. */
export function normalizeHostMailNotificationCandidate(candidate) {
  if (!candidate || candidate.source !== "mail_item_committed") return null;
  const mailId = normalizeIdentity(candidate.mailId || candidate.mail_id);
  if (!mailId) return null;
  const url =
    normalizeIdentity(candidate.url) ||
    `/app/mail/${encodeURIComponent(mailId)}`;
  if (!url.startsWith("/app/mail/")) return null;
  return {
    kind: "mail",
    id: mailId,
    sessionId: "",
    title: normalizeIdentity(candidate.title) || "Oysterun Mail",
    body:
      normalizeIdentity(candidate.body) ||
      normalizeIdentity(candidate.summary) ||
      normalizeIdentity(candidate.title) ||
      "New Mail is available.",
    url,
  };
}
