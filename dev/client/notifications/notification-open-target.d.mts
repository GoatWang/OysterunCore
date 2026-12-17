export const NOTIFICATION_OPEN_MESSAGE_TYPE: string;

export function getSessionChatUrlSessionId(url: string, origin?: string): string;

export function resolveInPageNotificationPath(input: {
  currentSessionId: string;
  sessionId: string;
  focusEventId?: string;
}): string;

export type NotificationOpenMessage = {
  type: string;
  session_id: string;
  focus_event_id: string;
  url: string;
};

export function buildNotificationOpenMessage(input: {
  clientUrl: string;
  targetUrl: string;
  data?: Record<string, unknown>;
}): NotificationOpenMessage | null;

export type HostWebNotification = {
  kind: "reply" | "mail" | "agent";
  id: string;
  sessionId: string;
  matrixEventId?: string;
  title: string;
  body: string;
  url: string;
};

export function normalizeHostReplyNotificationCandidate(
  candidate: unknown
): HostWebNotification | null;

export function normalizeHostAgentNotificationCandidate(
  candidate: unknown
): HostWebNotification | null;

export function normalizeHostMailNotificationCandidate(
  candidate: unknown
): HostWebNotification | null;
