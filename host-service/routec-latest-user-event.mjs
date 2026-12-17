// P348 R2.5 / P423: the anchor of a provider's own turn (a Claude own turn, an agy background answer) is the
// Session room's latest user message. A message typed in the browser Chat is stored as a plain m.room.message
// from the room's human actor, not as semantic message.user (that comes from /session/send and the CLI), so
// both count, as in the lifecycle continuity evidence (lifecycle-continuity-runner.mjs).
export const LATEST_ROUTEC_USER_EVENT_SQL = `SELECT e.event_id FROM matrix_events e
   WHERE e.room_id = ? AND e.is_state = 0 AND e.type = 'm.room.message' AND (
     e.semantic_type = 'message.user' OR EXISTS (SELECT 1 FROM matrix_room_actors a
       WHERE a.room_id = e.room_id AND a.matrix_user_id = e.sender AND a.actor_kind = 'human'))
   ORDER BY e.stream_seq DESC LIMIT 1`;
