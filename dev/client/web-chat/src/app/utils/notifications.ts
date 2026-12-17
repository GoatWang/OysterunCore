import { MatrixClient, ReceiptType } from 'matrix-js-sdk';
import { getLatestOysterunCompletedFinalMessageEvent } from '../../oysterun/OysterunCompleteMessageNotification';
import {
  getOysterunBootstrappedRoomId,
  isOysterunCurrentChatReadOnly,
} from '../../oysterun/OysterunHostClient';

export async function markAsRead(mx: MatrixClient, roomId: string, privateReceipt: boolean) {
  // P398: a stopped Session's read-only Chat sends no read receipts.
  if (isOysterunCurrentChatReadOnly() && getOysterunBootstrappedRoomId() === roomId) return;
  const room = mx.getRoom(roomId);
  if (!room) return;

  const timeline = room.getLiveTimeline().getEvents();
  const readEventId = room.getEventReadUpTo(mx.getUserId()!);

  const getLatestValidEvent = () => {
    for (let i = timeline.length - 1; i >= 0; i -= 1) {
      const latestEvent = timeline[i];
      if (latestEvent.getId() === readEventId) return null;
      if (!latestEvent.isSending()) return latestEvent;
    }
    return null;
  };
  if (timeline.length === 0) return;
  const latestEvent =
    getLatestOysterunCompletedFinalMessageEvent(timeline, room) ?? getLatestValidEvent();
  if (latestEvent === null) return;

  await mx.sendReadReceipt(
    latestEvent,
    privateReceipt ? ReceiptType.ReadPrivate : ReceiptType.Read
  );
}
