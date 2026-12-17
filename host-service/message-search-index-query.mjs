const STREAM_BITS = 34n;
const CATEGORY_BITS = 2n;
const MAX_STREAM_SEQ = (1n << STREAM_BITS) - 1n;
const CJK_TWO = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2}$/u;
const indexedTerm = (term) => [...String(term)].length >= 3 || CJK_TWO.test(String(term));

function decodeDocId(docId) {
  const value = BigInt(docId);
  return {
    roomRef: Number(value >> (STREAM_BITS + CATEGORY_BITS)),
    category: Number(value & ((1n << CATEGORY_BITS) - 1n)),
  };
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw Object.assign(new Error("Search stopped"), {
      name: "AbortError",
      code: "SEARCH_ABORTED",
    });
  }
}

const yieldToHost = () => new Promise((resolve) => setImmediate(resolve));

export async function searchAllMessageGroupsInIndex({ db, rooms, searchTerm, sinceMs = null, sender = "anyone", previewLimit = 3, signal = null, observeFtsQuery = null, yieldBetweenBatches = yieldToHost }) {
  const term = String(searchTerm).toLowerCase();
  if (!indexedTerm(term)) return null;
  const allowedRoomIds = new Set((rooms || []).map((room) => room.room_id));
  if (!allowedRoomIds.size) return [];
  const roomByRef = new Map(
    db.prepare("SELECT room_ref,room_id FROM rooms").all()
      .filter((room) => allowedRoomIds.has(room.room_id))
      .map((room) => [room.room_ref, room.room_id])
  );
  if (!roomByRef.size) return [];
  const table = CJK_TWO.test(term) ? "docs_cjk" : "docs_fts";
  const match = `"${term.replace(/"/g, '""')}"`;
  const readMeta = db.prepare("SELECT origin_server_ts FROM docs WHERE doc_id=?");
  const groups = new Map();
  observeFtsQuery?.("messages");
  let seen = 0;
  for (const row of db.prepare(`SELECT rowid FROM ${table} WHERE ${table} MATCH ? ORDER BY rowid DESC`).iterate(match)) {
    if (seen > 0 && (seen & 4095) === 0) {
      // Keep the one FTS iterator, but yield so request abort/new-search events
      // can stop a large result pass without starting another FTS query.
      // eslint-disable-next-line no-await-in-loop
      await yieldBetweenBatches();
      throwIfAborted(signal);
    }
    seen += 1;
    const decoded = decodeDocId(row.rowid);
    const roomId = roomByRef.get(decoded.roomRef);
    if (!roomId) continue;
    if (sender === "me" && decoded.category !== 0) continue;
    if (sender === "agent" && decoded.category !== 1) continue;
    let timestamp = null;
    if (sinceMs !== null) {
      timestamp = Number(readMeta.get(row.rowid)?.origin_server_ts || 0);
      if (timestamp < sinceMs) continue;
    }
    let group = groups.get(roomId);
    if (!group) {
      group = { room_id: roomId, hit_count: 0, newest_ts: timestamp, preview_doc_ids: [] };
      groups.set(roomId, group);
    }
    group.hit_count += 1;
    if (group.preview_doc_ids.length < previewLimit) group.preview_doc_ids.push(row.rowid);
  }
  throwIfAborted(signal);
  for (const group of groups.values()) {
    if (group.newest_ts === null) {
      group.newest_ts = Number(readMeta.get(group.preview_doc_ids[0])?.origin_server_ts || 0);
    }
  }
  return [...groups.values()];
}

export async function matchingToolRunsAcrossRoomsInIndex({ db, rooms, searchTerm, sinceMs = null, signal = null, observeFtsQuery = null, yieldBetweenBatches = yieldToHost }) {
  const term = String(searchTerm).toLowerCase();
  if (!indexedTerm(term)) return null;
  const allowed = new Set((rooms || []).map((room) => room.room_id));
  if (!allowed.size) return new Map();
  const table = CJK_TWO.test(term) ? "tool_cjk" : "tool_fts";
  const params = { match: `"${term.replace(/"/g, '""')}"` };
  const since = sinceMs === null ? "" : "AND t.created_at_ms>=@sinceMs";
  if (sinceMs !== null) params.sinceMs = sinceMs;
  observeFtsQuery?.("tool");
  const rows = db.prepare(`SELECT r.room_id,t.run_ref FROM ${table} f
    JOIN tool_docs t ON t.doc_id=f.rowid JOIN rooms r ON r.room_ref=t.room_ref
    WHERE ${table} MATCH @match ${since}`).iterate(params);
  const byRoom = new Map();
  let seen = 0;
  for (const row of rows) {
    if (seen > 0 && (seen & 4095) === 0) {
      // eslint-disable-next-line no-await-in-loop
      await yieldBetweenBatches();
      throwIfAborted(signal);
    }
    seen += 1;
    if (!allowed.has(row.room_id)) continue;
    if (!byRoom.has(row.room_id)) byRoom.set(row.room_id, []);
    byRoom.get(row.room_id).push(row.run_ref);
  }
  throwIfAborted(signal);
  return byRoom;
}
