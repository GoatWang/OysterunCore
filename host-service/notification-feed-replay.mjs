import { randomUUID } from "node:crypto";

// R1027-OW5: a page whose notification feed socket was down while a reply,
// Mail or Agent notification was committed (background tab, network or relay
// blip) asks for it when the socket reconnects. Only a reconnect replays: a
// first connection never replays the backlog (P403 A). The journal is held in
// memory for a short window; a Host restart starts a new instance, so a cursor
// from an earlier instance replays nothing.
export const NOTIFICATION_FEED_REPLAY_LIMIT = 200;
export const NOTIFICATION_FEED_REPLAY_MAX_AGE_MS = 10 * 60 * 1000;

export function createNotificationFeedJournal({
  instance = randomUUID(),
  limit = NOTIFICATION_FEED_REPLAY_LIMIT,
  maxAgeMs = NOTIFICATION_FEED_REPLAY_MAX_AGE_MS,
  now = Date.now,
} = {}) {
  let seq = 0;
  const entries = [];

  function prune() {
    const oldest = now() - maxAgeMs;
    while (entries.length > limit || (entries.length && entries[0].at < oldest)) {
      entries.shift();
    }
  }

  return {
    instance,
    get seq() {
      return seq;
    },
    // Returns the serialized frame to send to the open sockets.
    record(message) {
      seq += 1;
      const payload = JSON.stringify({
        ...message,
        feed_instance: instance,
        feed_seq: seq,
      });
      entries.push({ seq, at: now(), payload });
      prune();
      return payload;
    },
    status(message) {
      return JSON.stringify({ ...message, feed_instance: instance, feed_seq: seq });
    },
    // `searchParams` of the feed request: `instance` and `after` name the last
    // frame the page received before it reconnected.
    replayAfter(searchParams) {
      if (searchParams.get("instance") !== instance) return [];
      const rawAfter = searchParams.get("after");
      if (rawAfter === null || rawAfter === "") return [];
      const after = Number(rawAfter);
      if (!Number.isSafeInteger(after) || after < 0) return [];
      prune();
      return entries.filter((entry) => entry.seq > after).map((entry) => entry.payload);
    },
  };
}
