export const SESSION_REFERENCE_EVENT: string;
export const SESSION_REFERENCE_CHANNEL: string;
export type SessionReferenceDetail = { sessionId: string; sessionName: string };
export function normalizeSessionReferenceDetail(
  detail: unknown
): SessionReferenceDetail | null;
export function dispatchSessionReference(
  detail: SessionReferenceDetail,
  targetWindow?: Window
): boolean;
export function subscribeSessionReferences(
  listener: (detail: SessionReferenceDetail) => boolean,
  targetWindow?: Window
): () => void;
