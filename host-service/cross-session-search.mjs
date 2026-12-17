// P398: full-text search across every Session on this Host (proposal
// 20261025_0, final draft section 4). Every running and stopped Session the
// caller may read is searched, including Sessions older than the 100-entry
// History (their Chat room binding keeps the name). Results are grouped by
// Session, newest hit first; each group first shows its newest 3 hits.
// Filters run on the Host so counts are the counts after filtering.

export const CROSS_SESSION_SEARCH_GROUP_PREVIEW = 3;
export const CROSS_SESSION_SEARCH_PAGE_LIMIT = 20;
export const CROSS_SESSION_SEARCH_GROUP_PAGE = 10;
export const CROSS_SESSION_SEARCH_SENDERS = Object.freeze(["anyone", "me", "agent"]);
export const CROSS_SESSION_SEARCH_PROVIDERS = Object.freeze(["claude", "codex", "xai", "agy", "opencode"]);

const text = (value) => (typeof value === "string" ? value.trim() : "");

function providerId(value) {
  const normalized = text(value).toLowerCase();
  if (normalized === "grok") return "xai";
  return normalized || null;
}

/**
 * The Sessions the caller may search, one per Chat room binding. Running
 * Sessions and History records supply the current name, folder and provider;
 * older Sessions keep the name and provider their binding recorded and the
 * folder of their Agent.
 */
export function buildCrossSessionSearchTargets({
  bindings,
  liveSessions,
  historyRecords,
  resolveAgentFolder,
  canReadAgent,
}) {
  if (!Array.isArray(bindings)) throw new TypeError("Chat room bindings are required");
  const live = new Map((liveSessions || []).map((session) => [session.session_id, session]));
  const history = new Map((historyRecords || []).map((record) => [record.session_id, record]));
  const targets = [];
  for (const binding of bindings) {
    const sessionId = text(binding?.host_session_id);
    const roomId = text(binding?.matrix_room_id);
    const matrixUserId = text(binding?.matrix_user_id);
    if (!sessionId || !roomId || !matrixUserId) continue;
    const running = live.get(sessionId);
    const record = history.get(sessionId);
    const agentId = text(running?.agent_id) || text(record?.agent_id) || text(binding.host_agent_id);
    if (!agentId || !canReadAgent(agentId)) continue;
    targets.push({
      session_id: sessionId,
      agent_id: agentId,
      matrix_room_id: roomId,
      matrix_user_id: matrixUserId,
      session_name:
        text(running?.session_name) ||
        text(record?.session_name) ||
        text(binding.host_session_name) ||
        sessionId,
      agent_folder:
        text(running?.agent_folder) || text(record?.agent_folder) || resolveAgentFolder(agentId) || null,
      provider: providerId(running?.provider) || providerId(record?.runtime) || providerId(binding.provider_id),
      running: Boolean(running),
      in_history: Boolean(record),
      // Kept for sender names; never part of the response.
      binding,
      last_active_at: text(running?.last_active_at) || text(record?.last_active_at) || null,
    });
  }
  return targets;
}

export function normalizeCrossSessionSearchQuery(query) {
  const term = text(query?.q);
  if (!term) throw new RangeError("A search text is required");
  const sender = text(query?.sender) || "anyone";
  if (!CROSS_SESSION_SEARCH_SENDERS.includes(sender)) {
    throw new RangeError(`Unsupported sender filter: ${sender}`);
  }
  const provider = query?.provider ? providerId(query.provider) : null;
  if (provider && !CROSS_SESSION_SEARCH_PROVIDERS.includes(provider)) {
    throw new RangeError(`Unsupported provider filter: ${query.provider}`);
  }
  const sinceMs = query?.since_ms === undefined || query?.since_ms === null || query?.since_ms === ""
    ? null
    : Number(query.since_ms);
  if (sinceMs !== null && (!Number.isSafeInteger(sinceMs) || sinceMs < 0)) {
    throw new RangeError(`Invalid date filter: ${query.since_ms}`);
  }
  const groupOffset = query?.group_offset ? Number(query.group_offset) : 0;
  if (!Number.isSafeInteger(groupOffset) || groupOffset < 0) {
    throw new RangeError(`Invalid group offset: ${query.group_offset}`);
  }
  return {
    term,
    sender,
    provider,
    folder: text(query?.folder) || null,
    sinceMs,
    groupOffset,
  };
}

function sessionLabel(target, activity) {
  if (target.running) return { state: "running" };
  if (activity?.stopped_by_stop) {
    return { state: "stopped", stopped_at_ms: activity.origin_server_ts };
  }
  const lastActiveMs = activity?.origin_server_ts ?? (Date.parse(target.last_active_at || "") || null);
  return { state: "stopped", last_active_at_ms: lastActiveMs };
}

function withSenderNames(hits, target, senderDisplayName) {
  if (!senderDisplayName) return hits;
  return hits.map((hit) => ({
    ...hit,
    sender_display_name: senderDisplayName(target, hit.event?.sender) || null,
  }));
}

function publicGroup(target, activity) {
  return {
    session_id: target.session_id,
    agent_id: target.agent_id,
    session_name: target.session_name,
    agent_folder: target.agent_folder,
    provider: target.provider,
    running: target.running,
    // Sessions older than History cannot be resumed (POST /session/resume
    // refuses same_session_resume_source_history_missing).
    resumable_history: !target.running && target.in_history,
    ...sessionLabel(target, activity),
  };
}

// A hit's position: its Chat event's stream_seq, and for a later tool call of
// a run the run's first tool event plus the call's index in the run (>= 2), so
// the call sorts right after that event. Cursor text: "<seq>.<sub>".
function compareHitsDesc(a, b) {
  return b.stream_seq - a.stream_seq || b.sub - a.sub;
}

export function parseCrossSessionSearchCursor(value) {
  if (value === null || value === undefined || value === "") return null;
  const match = /^(\d+)\.(\d+)$/.exec(String(value));
  const seq = match ? Number(match[1]) : NaN;
  const sub = match ? Number(match[2]) : NaN;
  if (!Number.isSafeInteger(seq) || seq < 1 || !Number.isSafeInteger(sub) || sub < 0) {
    throw new RangeError(`Invalid search cursor: ${value}`);
  }
  return { seq, sub };
}

const cursorOf = (hit) => (hit ? `${hit.stream_seq}.${hit.sub}` : null);

function toolCallHits({ rows, positions }) {
  return rows
    .map((row) => {
      const anchor = positions.get(row.first_retained_matrix_event_id);
      if (!anchor) return null;
      const body =
        text(row.body) ||
        [text(row.tool_name), text(row.payload_json)].filter(Boolean).join(" ").slice(0, 2000);
      let toolInput = null;
      try {
        toolInput = row.payload_json ? JSON.parse(row.payload_json) : null;
      } catch {
        toolInput = null;
      }
      return {
        stream_seq: anchor.stream_seq,
        sub: row.tool_event_index,
        category: "tool.call",
        event: {
          event_id: row.first_retained_matrix_event_id,
          room_id: row.room_id,
          type: "m.room.message",
          sender: anchor.sender,
          origin_server_ts: row.created_at_ms,
          // The same Tool Call card as the run's first tool event in the Chat.
          content: {
            msgtype: "m.text",
            body,
            "org.oysterun.semantic.v1": {
              // Stored outside the timeline: the run and its position name it.
              semantic_id: `${row.run_ref}:${row.tool_event_index}`,
              semantic_type: "tool.call",
              semantic_category: "tool.call",
              tool_name: row.tool_name || null,
              tool_call_id: row.tool_call_id || null,
              tool_input: toolInput,
            },
          },
          oysterun_search_tool_call: {
            run_ref: row.run_ref,
            tool_event_index: row.tool_event_index,
            tool_name: row.tool_name || null,
          },
        },
      };
    })
    .filter(Boolean);
}

// Later tool calls of one Session are read in slices of this many stored
// tool events, yielding between slices (as the Matrix slices above).
export const CROSS_SESSION_SEARCH_TOOL_SLICE_ROWS = 2_000;

/** One Session's later tool calls matching the query, slice by slice. */
function throwIfAborted(signal) {
  if (signal?.aborted) throw Object.assign(new Error("Search stopped"), { name: "AbortError", code: "SEARCH_ABORTED" });
}

async function readSessionToolCallRows({ target, query, searchToolCalls, yieldBetween, signal, runRefs = null }) {
  const rows = [];
  let from = null;
  for (;;) {
    throwIfAborted(signal);
    const slice = searchToolCalls({
      sessionId: target.session_id,
      roomId: target.matrix_room_id,
      searchTerm: query.term,
      sinceMs: query.sinceMs,
      from,
      size: CROSS_SESSION_SEARCH_TOOL_SLICE_ROWS,
      runRefs,
    });
    throwIfAborted(signal);
    rows.push(...slice.rows);
    // eslint-disable-next-line no-await-in-loop
    await yieldBetween();
    if (!slice.next) return rows;
    from = slice.next;
  }
}

async function readIndexedToolCallHits({ targets, query, runRefsByRoom, searchToolCalls, readEventPositions, yieldBetween, signal }) {
  if (!searchToolCalls || query.sender !== "anyone" || !runRefsByRoom?.size) return new Map();
  const targetByRoom = new Map(targets.map((target) => [target.matrix_room_id, target]));
  const rows = [];
  for (const [roomId, runRefs] of runRefsByRoom) {
    throwIfAborted(signal);
    const target = targetByRoom.get(roomId);
    if (!target || !runRefs.length) continue;
    // eslint-disable-next-line no-await-in-loop
    rows.push(...(await readSessionToolCallRows({ target, query, searchToolCalls, yieldBetween, signal, runRefs })));
  }
  const positions = readEventPositions(rows.map((row) => row.first_retained_matrix_event_id));
  throwIfAborted(signal);
  const byRoom = new Map();
  for (const hit of toolCallHits({ rows, positions })) {
    if (!byRoom.has(hit.event.room_id)) byRoom.set(hit.event.room_id, []);
    byRoom.get(hit.event.room_id).push(hit);
  }
  for (const hits of byRoom.values()) hits.sort(compareHitsDesc);
  return byRoom;
}

/** Later tool calls of runs, by room; none for the sender filters. */
async function readToolCallHits({ targets, query, searchToolCalls, readEventPositions, yieldBetween, signal }) {
  if (!searchToolCalls || query.sender !== "anyone" || targets.length === 0) return new Map();
  const rows = [];
  for (const target of targets) {
    throwIfAborted(signal);
    // eslint-disable-next-line no-await-in-loop
    rows.push(...(await readSessionToolCallRows({ target, query, searchToolCalls, yieldBetween, signal })));
  }
  const positions = readEventPositions(rows.map((row) => row.first_retained_matrix_event_id));
  throwIfAborted(signal);
  const byRoom = new Map();
  for (const hit of toolCallHits({ rows, positions })) {
    if (!byRoom.has(hit.event.room_id)) byRoom.set(hit.event.room_id, []);
    byRoom.get(hit.event.room_id).push(hit);
  }
  for (const hits of byRoom.values()) hits.sort(compareHitsDesc);
  return byRoom;
}

const yieldToHost = () => new Promise((resolve) => setImmediate(resolve));

// One Session is read in slices of this many of its events, newest first,
// yielding between slices: a single very large Session never holds the Host
// (and the rollback-journal store) for one long query.
export const CROSS_SESSION_SEARCH_ROOM_SLICE_EVENTS = 2_000;

/** One room's matching count and newest time, counted slice by slice. */
async function countRoomHits({ room, query, searchGroups, sliceFloor, yieldBetween, signal }) {
  let hitCount = 0;
  let newestTs = 0;
  let beforeSeq = null;
  for (;;) {
    throwIfAborted(signal);
    const floorSeq = sliceFloor({
      roomId: room.room_id,
      beforeSeq,
      size: CROSS_SESSION_SEARCH_ROOM_SLICE_EVENTS,
    });
    throwIfAborted(signal);
    const [group] = searchGroups({
      rooms: [room],
      searchTerm: query.term,
      sinceMs: query.sinceMs,
      sender: query.sender,
      floorSeq,
      beforeSeq,
    });
    throwIfAborted(signal);
    if (group) {
      hitCount += group.hit_count;
      newestTs = Math.max(newestTs, group.newest_ts);
    }
    // eslint-disable-next-line no-await-in-loop
    await yieldBetween();
    if (floorSeq === null) break;
    beforeSeq = floorSeq;
  }
  return hitCount ? { hit_count: hitCount, newest_ts: newestTs } : null;
}

/** Up to `limit` hits of one room before `cursor`, newest first, from both sources. */
async function pageRoomHits({ room, query, cursor, limit, listHits, sliceFloor, toolHits, yieldBetween, signal }) {
  const matrix = [];
  let beforeSeq = cursor ? (cursor.sub > 0 ? cursor.seq + 1 : cursor.seq) : null;
  while (matrix.length < limit) {
    throwIfAborted(signal);
    const floorSeq = sliceFloor({
      roomId: room.room_id,
      beforeSeq,
      size: CROSS_SESSION_SEARCH_ROOM_SLICE_EVENTS,
    });
    throwIfAborted(signal);
    const slice = listHits({
      room,
      searchTerm: query.term,
      sinceMs: query.sinceMs,
      sender: query.sender,
      floorSeq,
      beforeSeq,
      limit: limit - matrix.length,
    });
    throwIfAborted(signal);
    for (const hit of slice) {
      matrix.push({ ...hit, sub: 0 });
    }
    if (floorSeq === null) break;
    beforeSeq = floorSeq;
    // eslint-disable-next-line no-await-in-loop
    await yieldBetween();
  }
  const tools = (toolHits || []).filter(
    (hit) => !cursor || compareHitsDesc(hit, { stream_seq: cursor.seq, sub: cursor.sub }) > 0
  );
  return [...matrix, ...tools].sort(compareHitsDesc).slice(0, limit);
}

/**
 * All Sessions: groups ordered by their newest hit; one page of groups, each
 * with its newest hits (3), its hit count and a cursor for the rest. The
 * folder menu lists every folder with hits for the other filters.
 *
 * Counting reads every Session's matches. It runs one Session at a time, in
 * slices of a large Session's events, and yields between them, so each SQLite
 * read (and its lock on the rollback-journal store) stays short and the Host
 * keeps serving other requests (P236 bounded reads; phase_execution 3b).
 */
export async function searchAllSessions({
  targets,
  query,
  searchGroups,
  listHits,
  sliceFloor,
  readActivity,
  searchToolCalls = null,
  readEventPositions = null,
  senderDisplayName = null,
  yieldBetweenSessions = yieldToHost,
  signal = null,
}) {
  const byRoom = new Map(targets.map((target) => [target.matrix_room_id, target]));
  const providerTargets = targets.filter(
    (target) => !query.provider || target.provider === query.provider
  );
  if (providerTargets.length === 0) {
    return { groups: [], folders: [], total_groups: 0, next_group_offset: null };
  }
  const rooms = providerTargets.map((target) => ({
    room_id: target.matrix_room_id,
    matrix_user_id: target.matrix_user_id,
  }));
  const counts = new Map();
  for (const room of rooms) {
    throwIfAborted(signal);
    // eslint-disable-next-line no-await-in-loop
    const count = await countRoomHits({
      room,
      query,
      searchGroups,
      sliceFloor,
      yieldBetween: yieldBetweenSessions,
      signal,
    });
    if (count) counts.set(room.room_id, count);
  }
  const toolHitsByRoom = await readToolCallHits({
    targets: providerTargets,
    query,
    searchToolCalls,
    readEventPositions,
    yieldBetween: yieldBetweenSessions,
    signal,
  });
  for (const [roomId, hits] of toolHitsByRoom) {
    const count = counts.get(roomId) || { hit_count: 0, newest_ts: 0 };
    counts.set(roomId, {
      hit_count: count.hit_count + hits.length,
      newest_ts: Math.max(count.newest_ts, ...hits.map((hit) => hit.event.origin_server_ts)),
    });
  }
  const rawGroups = [...counts.entries()]
    .map(([roomId, count]) => ({ room_id: roomId, ...count }))
    .sort((a, b) => b.newest_ts - a.newest_ts || a.room_id.localeCompare(b.room_id));
  const folderCounts = new Map();
  for (const group of rawGroups) {
    const folder = byRoom.get(group.room_id)?.agent_folder || null;
    folderCounts.set(folder, (folderCounts.get(folder) || 0) + 1);
  }
  const matching = rawGroups.filter(
    (group) => !query.folder || byRoom.get(group.room_id)?.agent_folder === query.folder
  );
  const page = matching.slice(query.groupOffset, query.groupOffset + CROSS_SESSION_SEARCH_GROUP_PAGE);
  const groups = [];
  for (const group of page) {
    const target = byRoom.get(group.room_id);
    // eslint-disable-next-line no-await-in-loop
    const hits = await pageRoomHits({
      room: { room_id: target.matrix_room_id, matrix_user_id: target.matrix_user_id },
      query,
      cursor: null,
      limit: CROSS_SESSION_SEARCH_GROUP_PREVIEW,
      listHits,
      sliceFloor,
      toolHits: toolHitsByRoom.get(group.room_id),
      yieldBetween: yieldBetweenSessions,
      signal,
    });
    groups.push({
      ...publicGroup(target, target.running ? null : readActivity(target.matrix_room_id)),
      hit_count: group.hit_count,
      hits: withSenderNames(hits, target, senderDisplayName),
      remaining: Math.max(0, group.hit_count - hits.length),
      next_cursor: group.hit_count > hits.length ? cursorOf(hits[hits.length - 1]) : null,
    });
  }
  const nextOffset = query.groupOffset + page.length;
  return {
    groups,
    folders: [...folderCounts.entries()]
      .map(([folder, sessionCount]) => ({ folder, session_count: sessionCount }))
      .sort((a, b) => String(a.folder).localeCompare(String(b.folder))),
    total_groups: matching.length,
    next_group_offset: nextOffset < matching.length ? nextOffset : null,
  };
}

/**
 * P447 ready-index path. The index has already made one FTS rowid pass across
 * the authorized/filtered rooms. This function combines its counts/previews
 * with indexed tool runs without re-running FTS once per Session.
 */
export async function searchAllSessionsIndexed({
  targets,
  query,
  indexedGroups,
  hydrateDocIds,
  toolRunRefsByRoom = new Map(),
  searchToolCalls = null,
  readEventPositions = null,
  readActivity,
  senderDisplayName = null,
  yieldBetweenSessions = yieldToHost,
  signal = null,
}) {
  const byRoom = new Map(targets.map((target) => [target.matrix_room_id, target]));
  const counts = new Map((indexedGroups || []).map((group) => [group.room_id, { ...group }]));
  const toolHitsByRoom = await readIndexedToolCallHits({
    targets,
    query,
    runRefsByRoom: toolRunRefsByRoom,
    searchToolCalls,
    readEventPositions,
    yieldBetween: yieldBetweenSessions,
    signal,
  });
  for (const [roomId, hits] of toolHitsByRoom) {
    const count = counts.get(roomId) || {
      room_id: roomId,
      hit_count: 0,
      newest_ts: 0,
      preview_doc_ids: [],
    };
    count.hit_count += hits.length;
    count.newest_ts = Math.max(count.newest_ts, ...hits.map((hit) => hit.event.origin_server_ts));
    counts.set(roomId, count);
  }
  const rawGroups = [...counts.values()]
    .filter((group) => byRoom.has(group.room_id))
    .sort((a, b) => b.newest_ts - a.newest_ts || a.room_id.localeCompare(b.room_id));
  const folderCounts = new Map();
  for (const group of rawGroups) {
    const folder = byRoom.get(group.room_id)?.agent_folder || null;
    folderCounts.set(folder, (folderCounts.get(folder) || 0) + 1);
  }
  const page = rawGroups.slice(query.groupOffset, query.groupOffset + CROSS_SESSION_SEARCH_GROUP_PAGE);
  const requestedDocIds = page.flatMap((group) => group.preview_doc_ids || []);
  const hydrated = hydrateDocIds(requestedDocIds, signal);
  const groups = page.map((group) => {
    throwIfAborted(signal);
    const target = byRoom.get(group.room_id);
    const matrixHits = (group.preview_doc_ids || [])
      .map((docId) => hydrated.get(docId))
      .filter(Boolean)
      .map((event) => ({ stream_seq: event.routec_stream_seq, sub: 0, category: null, event }));
    const hits = [...matrixHits, ...(toolHitsByRoom.get(group.room_id) || [])]
      .sort(compareHitsDesc)
      .slice(0, CROSS_SESSION_SEARCH_GROUP_PREVIEW);
    return {
      ...publicGroup(target, target.running ? null : readActivity(target.matrix_room_id)),
      hit_count: group.hit_count,
      hits: withSenderNames(hits, target, senderDisplayName),
      remaining: Math.max(0, group.hit_count - hits.length),
      next_cursor: group.hit_count > hits.length ? cursorOf(hits[hits.length - 1]) : null,
    };
  });
  const nextOffset = query.groupOffset + page.length;
  return {
    groups,
    folders: [...folderCounts.entries()]
      .map(([folder, sessionCount]) => ({ folder, session_count: sessionCount }))
      .sort((a, b) => String(a.folder).localeCompare(String(b.folder))),
    total_groups: rawGroups.length,
    next_group_offset: nextOffset < rawGroups.length ? nextOffset : null,
  };
}

/**
 * One Session: the next page of its hits (20), newest first, after `cursor`.
 * Used for the current-Session scope and "Show the remaining N".
 */
export async function searchOneSession({
  target,
  query,
  cursor,
  searchGroups,
  listHits,
  sliceFloor,
  readActivity,
  searchToolCalls = null,
  readEventPositions = null,
  senderDisplayName = null,
  yieldBetweenSlices = yieldToHost,
  signal = null,
}) {
  const room = { room_id: target.matrix_room_id, matrix_user_id: target.matrix_user_id };
  const group = await countRoomHits({
    room,
    query,
    searchGroups,
    sliceFloor,
    yieldBetween: yieldBetweenSlices,
    signal,
  });
  const toolHits =
    (
      await readToolCallHits({
        targets: [target],
        query,
        searchToolCalls,
        readEventPositions,
        yieldBetween: yieldBetweenSlices,
        signal,
      })
    ).get(room.room_id) || [];
  const hitCount = (group?.hit_count || 0) + toolHits.length;
  const page = hitCount
    ? await pageRoomHits({
        room,
        query,
        cursor,
        limit: CROSS_SESSION_SEARCH_PAGE_LIMIT + 1,
        listHits,
        sliceFloor,
        toolHits,
        yieldBetween: yieldBetweenSlices,
        signal,
      })
    : [];
  const hits = page.slice(0, CROSS_SESSION_SEARCH_PAGE_LIMIT);
  return {
    ...publicGroup(target, target.running ? null : readActivity(target.matrix_room_id)),
    hit_count: hitCount,
    hits: withSenderNames(hits, target, senderDisplayName),
    next_cursor: page.length > CROSS_SESSION_SEARCH_PAGE_LIMIT ? cursorOf(hits[hits.length - 1]) : null,
  };
}
