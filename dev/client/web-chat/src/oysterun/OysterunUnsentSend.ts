// P544 (P390 contract): a chat message whose send failed never disappears silently. Its row says it may not have
// been sent, its text goes back into the message box for the user's own Send, and once the Host's event with the
// same client request ID arrives (the Host did receive it), the restored text is removed again if unchanged. Nothing
// is ever resent automatically.
import { OYSTERUN_HOST_CORRELATION_NAMESPACE } from './OysterunSendAdapter';

export const OYSTERUN_UNSENT_MESSAGE_TEXT = 'Message may not have been sent.';
// matrix-js-sdk EventStatus.NOT_SENT: the send request failed and the event stays a local copy.
export const isOysterunUnsentLocalEcho = (status: unknown): boolean => status === 'not_sent';

export type OysterunUnsentMessage = { clientRequestId: string; text: string };
type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const storageKey = (roomId: string) => `oysterun.unsent_message:${roomId}`;

// Kept per room in this tab's session storage, so a Chat reconnect after the Host returns cannot lose the check.
export function rememberOysterunUnsentMessage(
  storage: KeyValueStorage,
  roomId: string,
  message: OysterunUnsentMessage
): void {
  storage.setItem(storageKey(roomId), JSON.stringify(message));
}

export function readOysterunUnsentMessage(
  storage: KeyValueStorage,
  roomId: string
): OysterunUnsentMessage | null {
  const raw = storage.getItem(storageKey(roomId));
  if (!raw) return null;
  const parsed = JSON.parse(raw) as Partial<OysterunUnsentMessage>;
  if (typeof parsed.clientRequestId !== 'string' || typeof parsed.text !== 'string') {
    throw new Error(`Malformed unsent message record for ${roomId}`);
  }
  return { clientRequestId: parsed.clientRequestId, text: parsed.text };
}

export function forgetOysterunUnsentMessage(storage: KeyValueStorage, roomId: string): void {
  storage.removeItem(storageKey(roomId));
}

type TimelineEventLike = { getId(): string | undefined | null; getContent(): Record<string, unknown> };

// P390 delivery check: the Host committed the message when an event with the send's client request ID is in the
// timeline (committed events have server IDs starting with "$").
export function isOysterunUnsentMessageDelivered(
  message: OysterunUnsentMessage,
  events: readonly TimelineEventLike[]
): boolean {
  return events.some((event) => {
    const id = event.getId();
    const correlation = event.getContent()?.[OYSTERUN_HOST_CORRELATION_NAMESPACE] as
      | { client_request_id?: unknown }
      | undefined;
    return (
      typeof id === 'string' &&
      id.startsWith('$') &&
      correlation?.client_request_id === message.clientRequestId
    );
  });
}

// The text goes back only into an empty message box; a newer draft the user typed meanwhile is kept.
export const shouldRestoreOysterunUnsentText = (composerText: string, sentText: string): boolean =>
  !composerText.trim() && Boolean(sentText.trim());

// After delivery is confirmed the restored text is removed only if the user has not changed it.
export const shouldClearRestoredOysterunText = (composerText: string, message: OysterunUnsentMessage): boolean =>
  composerText.trim() === message.text.trim();
