// P398 part A: full-text search across every Session (proposal 20261025_0,
// final draft section 4). Real SQLite store in a temporary config folder.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p398-search-"));
const configDir = join(tempRoot, "config");
mkdirSync(configDir, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;

const store = await import("./routec-matrix-sqlite-store.mjs");
const search = await import("./cross-session-search.mjs");
const adapter = await import("./routec-matrix-storage-adapter.mjs");
const SEMANTIC = "org.oysterun.semantic.v1";
const TYPES = adapter.ROUTEC_CROSS_SESSION_SEARCHABLE_SEMANTIC_TYPES;

const db = store.openRouteCMatrixSQLiteStore({ jsonStoragePath: join(tempRoot, "matrix.json") });
const human = (sid) => `@oysterun-agent-${sid}:oysterun.local`;
const roomOf = (sid) => `!oysterun-routec-${sid}:oysterun.local`;
const room = (sid) => ({ room_id: roomOf(sid), matrix_user_id: human(sid) });
for (const sid of ["a", "b", "c"]) {
  store.upsertRouteCMatrixSQLiteRoom(db, {
    room_id: roomOf(sid),
    host_session_id: sid,
    host_agent_id: "agent",
    matrix_user_id: human(sid),
    created_at: new Date(0).toISOString(),
    created_at_ms: 0,
  });
}

let ts = Date.UTC(2026, 10, 1, 0, 0, 0);
const ids = {};
function write(sid, key, { sender = "agent", semanticType = null, msgtype = "m.text", body, extra = {} }) {
  const seq = store.readRouteCMatrixSQLiteNextStreamSeq(db);
  ts += 60_000;
  const content = { msgtype, body };
  if (semanticType) content[SEMANTIC] = { semantic_type: semanticType, semantic_category: semanticType, body, ...extra };
  const event = {
    type: "m.room.message",
    room_id: roomOf(sid),
    sender: sender === "human" ? human(sid) : `@oysterun-agent-${sid}-assistant:oysterun.local`,
    content,
    event_id: `$${key}`,
    origin_server_ts: ts,
    unsigned: {},
    routec_stream_seq: seq,
  };
  db.exec("BEGIN IMMEDIATE");
  store.writeRouteCMatrixSQLiteEvent(db, { event, nextStreamSeq: seq + 1 });
  db.exec("COMMIT");
  ids[key] = { seq, ts };
}

// Session a: user text, agent reply, tool call, attachment, reasoning (never searchable).
write("a", "a-user", { sender: "human", body: "Deploy the TUNNEL relay" });
write("a", "a-reply", { semanticType: "message.assistant", body: "The tunnel relay is up" });
write("a", "a-tool", { semanticType: "tool.call", body: "bash: check tunnel status" });
write("a", "a-file", { sender: "human", msgtype: "m.file", body: "tunnel-notes.pdf" });
write("a", "a-think", { semanticType: "thinking.reasoning", body: "thinking about the tunnel" });
// Session b: five agent replies, the newest hit overall; LIKE wildcards in text.
for (let i = 1; i <= 5; i += 1) write("b", `b-${i}`, { semanticType: "message.assistant", body: `tunnel step ${i}` });
write("b", "b-percent", { sender: "human", body: "100% done_ok" });
// Session c: stopped with a Stop record as its latest event; two-letter Chinese.
write("c", "c-zh", { semanticType: "message.assistant", body: "隧道已經建立" });
write("c", "c-note", { semanticType: "message.assistant", body: "relay archived" });
write("c", "c-stop", {
  semanticType: "control.outcome",
  body: "Stop accepted for session.",
  extra: { control_kind: "stop", control_outcome: "accepted" },
});

const groupsFor = (input) =>
  store.searchRouteCMatrixSQLiteSessionGroups(db, {
    rooms: [room("a"), room("b"), room("c")],
    searchableSemanticTypes: TYPES,
    ...input,
  });
const hitsFor = (sid, input) =>
  store
    .listRouteCMatrixSQLiteSessionHits(db, {
      room: room(sid),
      searchableSemanticTypes: TYPES,
      limit: 20,
      ...input,
    })
    .map((event) => event.event_id);

test("all Sessions are searched together; groups ordered by their newest hit", async () => {
  const groups = groupsFor({ searchTermLower: "tunnel" });
  assert.deepEqual(
    groups.map((group) => [group.room_id, group.hit_count]),
    [
      [roomOf("b"), 5],
      [roomOf("a"), 4],
    ]
  );
});

test("user text, agent replies, tool calls and attachment names match; reasoning does not", async () => {
  assert.deepEqual(hitsFor("a", { searchTermLower: "tunnel" }), ["$a-file", "$a-tool", "$a-reply", "$a-user"]);
});

test("case-insensitive, two Chinese characters, and % _ are plain text", async () => {
  assert.deepEqual(hitsFor("a", { searchTermLower: "TUNNEL".toLowerCase() }).length, 4);
  assert.deepEqual(hitsFor("c", { searchTermLower: "隧道" }), ["$c-zh"]);
  assert.deepEqual(hitsFor("b", { searchTermLower: "100%" }), ["$b-percent"]);
  assert.deepEqual(hitsFor("b", { searchTermLower: "e_o" }), ["$b-percent"]);
  assert.deepEqual(hitsFor("b", { searchTermLower: "100_" }), [], "an unescaped _ would match 100%");
});

test("sender filters: only my messages (text and attachments), only agent replies", async () => {
  assert.deepEqual(hitsFor("a", { searchTermLower: "tunnel", sender: "me" }), ["$a-file", "$a-user"]);
  assert.deepEqual(hitsFor("a", { searchTermLower: "tunnel", sender: "agent" }), ["$a-reply"]);
});

test("date filter and paging after filtering use the filtered rows", async () => {
  const since = ids["b-3"].ts;
  assert.deepEqual(hitsFor("b", { searchTermLower: "tunnel", sinceMs: since }), ["$b-5", "$b-4", "$b-3"]);
  assert.deepEqual(groupsFor({ searchTermLower: "tunnel", sinceMs: since }).map((g) => g.hit_count), [3]);
  // Reasoning is newer than the other hits in Session a; a 2-row page after
  // the attachment still reaches the older matches.
  assert.deepEqual(
    hitsFor("a", { searchTermLower: "tunnel", beforeSeq: ids["a-file"].seq, limit: 2 }),
    ["$a-tool", "$a-reply"]
  );
});

test("the latest Stop record gives the stopped time", async () => {
  const activity = store.readRouteCMatrixSQLiteLatestRoomActivity(db, { roomId: roomOf("c") });
  assert.deepEqual({ ...activity }, { origin_server_ts: ids["c-stop"].ts, stopped_by_stop: true });
  assert.equal(store.readRouteCMatrixSQLiteLatestRoomActivity(db, { roomId: roomOf("b") }).stopped_by_stop, false);
});

const binding = (sid, agent, name, provider) => ({
  host_session_id: sid,
  host_agent_id: agent,
  host_session_name: name,
  provider_id: provider,
  matrix_room_id: roomOf(sid),
  matrix_user_id: human(sid),
});

test("hits carry the sender's display name from the room's actors", async () => {
  const named = await search.searchOneSession({
    target: TARGETS[0],
    query: query({ q: "tunnel" }),
    cursor: null,
    ...realStore(),
    senderDisplayName: (target, sender) => (sender === target.matrix_user_id ? "Host Owner" : "Codex"),
  });
  assert.deepEqual(named.hits.map((h) => h.sender_display_name), ["Host Owner", "Codex", "Codex", "Host Owner"]);
  assert.ok(!("binding" in named), "the binding never reaches the response");
});

test("targets: running, History and older-than-History Sessions; folder permission", async () => {
  const targets = search.buildCrossSessionSearchTargets({
    bindings: [binding("a", "agent", "old name a", "claude"), binding("b", "agent", "B", "codex"), binding("c", "other", "Old C", "xai"), binding("x", "secret", "X", "claude")],
    liveSessions: [{ session_id: "a", agent_id: "agent", session_name: "Alpha", agent_folder: "/w/agent", provider: "claude" }],
    historyRecords: [{ session_id: "b", agent_id: "agent", session_name: "Bravo", agent_folder: "/w/agent", runtime: "codex", last_active_at: "2026-11-01T00:00:00Z" }],
    resolveAgentFolder: (agentId) => `/w/${agentId}`,
    canReadAgent: (agentId) => agentId !== "secret",
  });
  assert.deepEqual(
    targets.map((t) => [t.session_id, t.session_name, t.agent_folder, t.provider, t.running, t.in_history]),
    [
      ["a", "Alpha", "/w/agent", "claude", true, false],
      ["b", "Bravo", "/w/agent", "codex", false, true],
      ["c", "Old C", "/w/other", "xai", false, false],
    ]
  );
});

function realStore(sliceSize = null) {
  return {
    searchGroups: ({ rooms, searchTerm, sinceMs, sender, floorSeq, beforeSeq }) =>
      store.searchRouteCMatrixSQLiteSessionGroups(db, { rooms, searchTermLower: searchTerm.toLowerCase(), searchableSemanticTypes: TYPES, sinceMs, sender, floorSeq, beforeSeq }),
    listHits: ({ room: r, searchTerm, sinceMs, sender, floorSeq, beforeSeq, limit }) =>
      store
        .listRouteCMatrixSQLiteSessionHits(db, { room: r, searchTermLower: searchTerm.toLowerCase(), searchableSemanticTypes: TYPES, sinceMs, sender, floorSeq, beforeSeq, limit })
        .map((event) => ({ stream_seq: event.routec_stream_seq, category: null, event })),
    sliceFloor: ({ roomId, beforeSeq, size }) =>
      store.readRouteCMatrixSQLiteRoomSearchSliceFloor(db, { roomId, beforeSeq, size: sliceSize ?? size }),
    readActivity: (roomId) => store.readRouteCMatrixSQLiteLatestRoomActivity(db, { roomId }),
  };
}
const TARGETS = [
  { session_id: "a", agent_id: "agent", matrix_room_id: roomOf("a"), matrix_user_id: human("a"), session_name: "Alpha", agent_folder: "/w/agent", provider: "claude", running: true, in_history: false },
  { session_id: "b", agent_id: "agent", matrix_room_id: roomOf("b"), matrix_user_id: human("b"), session_name: "Bravo", agent_folder: "/w/agent", provider: "codex", running: false, in_history: true },
  { session_id: "c", agent_id: "other", matrix_room_id: roomOf("c"), matrix_user_id: human("c"), session_name: "Old C", agent_folder: "/w/other", provider: "xai", running: false, in_history: false },
];
const plain = (value) => JSON.parse(JSON.stringify(value));
const query = (input) => search.normalizeCrossSessionSearchQuery(input);

test("All Sessions: 3 per group, remaining count, folders with hits, stop label", async () => {
  const result = await search.searchAllSessions({ targets: TARGETS, query: query({ q: "tunnel" }), ...realStore() });
  assert.deepEqual(result.groups.map((g) => [g.session_id, g.hit_count, g.hits.length, g.remaining]), [["b", 5, 3, 2], ["a", 4, 3, 1]]);
  assert.deepEqual(result.folders, [{ folder: "/w/agent", session_count: 2 }]);
  assert.equal(result.groups[0].state, "stopped");
  assert.equal(result.groups[0].resumable_history, true);
  assert.equal(result.groups[1].state, "running");
  const zh = await search.searchAllSessions({ targets: TARGETS, query: query({ q: "隧道" }), ...realStore() });
  assert.equal(zh.groups[0].stopped_at_ms, ids["c-stop"].ts);
  assert.equal(zh.groups[0].resumable_history, false, "older than History: read only");
});

test("provider and folder filters; the folder menu keeps the other folders", async () => {
  const codex = await search.searchAllSessions({ targets: TARGETS, query: query({ q: "tunnel", provider: "codex" }), ...realStore() });
  assert.deepEqual(codex.groups.map((g) => g.session_id), ["b"]);
  const folder = await search.searchAllSessions({ targets: TARGETS, query: query({ q: "e", folder: "/w/other" }), ...realStore() });
  assert.deepEqual(folder.groups.map((g) => g.session_id), ["c"]);
  assert.deepEqual(folder.folders.map((f) => f.folder), ["/w/agent", "/w/other"]);
  const none = await search.searchAllSessions({ targets: TARGETS, query: query({ q: "tunnel", folder: "/w/other" }), ...realStore() });
  assert.deepEqual([none.groups.length, none.total_groups], [0, 0]);
});

test("one Session: 20 per page with a cursor; 'remaining' continues after the preview", async () => {
  const first = (await search.searchAllSessions({ targets: TARGETS, query: query({ q: "tunnel" }), ...realStore() })).groups[0];
  const rest = await search.searchOneSession({
    target: TARGETS[1],
    query: query({ q: "tunnel" }),
    cursor: search.parseCrossSessionSearchCursor(first.next_cursor),
    ...realStore(),
  });
  assert.deepEqual(rest.hits.map((h) => h.event.event_id), ["$b-2", "$b-1"]);
  assert.equal(rest.next_cursor, null);
  assert.throws(() => search.parseCrossSessionSearchCursor("12"), RangeError);
});

test("invalid queries are refused", async () => {
  assert.throws(() => query({ q: " " }), RangeError);
  assert.throws(() => query({ q: "x", sender: "bot" }), RangeError);
  assert.throws(() => query({ q: "x", provider: "gemini" }), RangeError);
  assert.throws(() => query({ q: "x", since_ms: "-1" }), RangeError);
  assert.equal(query({ q: "x", provider: "Grok" }).provider, "xai");
});

test("the Host route uses this module with the caller's folder permission", async () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const route = server.slice(server.indexOf('req.method === "GET" && path === "/sessions/messages/search"'), server.indexOf('req.method === "GET" && path === "/session/messages/search"'));
  assert.match(route, /canReadAgent = \(agentId\) => hasAgentCapability\(claims, agentId, "can_chat"\)/);
  assert.match(route, /grant_kind !== "live_session"/);
  assert.match(route, /bindings: listRouteCMatrixRoomBindings\(\)/);
});

// Later tool calls of a run live in the tool-events store; a match shows the
// call's text and opens the run's first tool event in the Chat.
const toolRows = [
  { room_id: roomOf("a"), run_ref: "run1", tool_event_index: 3, tool_name: "bash", body: "curl tunnel/health", created_at_ms: ts + 1, first_retained_matrix_event_id: "$a-tool" },
  { room_id: roomOf("a"), run_ref: "run1", tool_event_index: 2, tool_name: "bash", body: "ping tunnel", created_at_ms: ts + 2, first_retained_matrix_event_id: "$a-tool" },
];
function storeWithTools() {
  return {
    ...realStore(),
    searchToolCalls: ({ roomId }) => ({ rows: toolRows.filter((row) => row.room_id === roomId), next: null }),
    readEventPositions: (eventIds) => store.readRouteCMatrixSQLiteEventPositions(db, { eventIds }),
  };
}

test("later tool calls of a run count, sort right after the run's first tool event, and open it", async () => {
  const all = await search.searchAllSessions({ targets: TARGETS, query: query({ q: "tunnel" }), ...storeWithTools() });
  const groupA = all.groups.find((g) => g.session_id === "a");
  assert.equal(groupA.hit_count, 6);
  assert.deepEqual(all.groups.map((g) => g.session_id), ["a", "b"], "the tool calls are the newest hits");
  const one = await search.searchOneSession({ target: TARGETS[0], query: query({ q: "tunnel" }), cursor: null, ...storeWithTools() });
  assert.deepEqual(
    one.hits.map((h) => [h.event.event_id, h.sub, h.event.content.body]),
    [
      ["$a-file", 0, "tunnel-notes.pdf"],
      ["$a-tool", 3, "curl tunnel/health"],
      ["$a-tool", 2, "ping tunnel"],
      ["$a-tool", 0, "bash: check tunnel status"],
      ["$a-reply", 0, "The tunnel relay is up"],
      ["$a-user", 0, "Deploy the TUNNEL relay"],
    ]
  );
  // Paging across the run keeps every hit exactly once.
  const firstThree = groupA.hits.map((h) => `${h.event.event_id}.${h.sub}`);
  const rest = await search.searchOneSession({
    target: TARGETS[0],
    query: query({ q: "tunnel" }),
    cursor: search.parseCrossSessionSearchCursor(groupA.next_cursor),
    ...storeWithTools(),
  });
  assert.deepEqual(
    [...firstThree, ...rest.hits.map((h) => `${h.event.event_id}.${h.sub}`)],
    ["$a-file.0", "$a-tool.3", "$a-tool.2", "$a-tool.0", "$a-reply.0", "$a-user.0"]
  );
  const card = one.hits[1].event.content["org.oysterun.semantic.v1"];
  // The Chat card renderer requires semantic_id, semantic_type and semantic_category.
  assert.deepEqual(
    { id: card.semantic_id, type: card.semantic_type, category: card.semantic_category, tool: card.tool_name },
    { id: "run1:3", type: "tool.call", category: "tool.call", tool: "bash" },
    "rendered as the same Tool Call card"
  );
  const agentOnly = await search.searchOneSession({ target: TARGETS[0], query: query({ q: "tunnel", sender: "agent" }), cursor: null, ...storeWithTools() });
  assert.equal(agentOnly.hit_count, 1, "tool calls are not agent text replies");
});

test("the tool-events store finds later tool calls by text, tool name or call input; not outputs", async () => {
  const { createLargeToolCallStore, ROUTEC_TOOL_STORAGE_GENERATION_SQLITE } = await import("./large-tool-call-store.mjs");
  const toolDir = mkdtempSync(join(tmpdir(), "oysterun-p398-tools-"));
  const tools = createLargeToolCallStore({ configDir: toolDir });
  const identity = {
    source_host_session_id: "a",
    source_matrix_room_id: roomOf("a"),
    provider_turn_id: "turn-1",
    target_turn_id: "turn-1",
    grouping_key: "turn-1",
    grouping_key_kind: "provider_turn_id",
    consecutive_run_index: 1,
    storage_generation: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
  };
  tools.registerToolRun({ identity, firstRetainedMatrixEventId: "$a-tool", provider: "codex" });
  const append = (index, semanticType, event) =>
    tools.appendToolEvent({ identity, firstRetainedMatrixEventId: "$a-tool", event: { provider: "codex", ...event }, semanticType, toolEventIndex: index });
  append(2, "tool.call", { type: "tool.call", tool_call_id: "c2", name: "bash", input: { command: "curl TUNNEL/health" } });
  append(3, "tool.result", { type: "tool.result", tool_call_id: "c2", content: { stdout: "tunnel ok" } });
  append(4, "tool.call", { type: "tool.call", tool_call_id: "c4", name: "read_file", body: "read 50%_notes" });
  // One Session, read slice by slice (`size` stored tool events per slice, index order).
  const all = (term, { sessionId = "a", roomId = roomOf("a"), size = 1000, sinceMs = null } = {}) => {
    const rows = [];
    let from = null;
    let slices = 0;
    for (;;) {
      const slice = tools.searchToolCallContinuations({ sessionId, roomId, searchTermLower: term, sinceMs, from, size });
      rows.push(...slice.rows);
      slices += 1;
      if (!slice.next) return { rows, slices };
      from = slice.next;
    }
  };
  const found = (term, options) => all(term, options).rows.map((row) => row.tool_event_index);
  assert.deepEqual(found("tunnel"), [2], "the call input matches; the output does not");
  assert.deepEqual(found("read_file"), [4]);
  assert.deepEqual(found("50%_n"), [4]);
  assert.deepEqual(found("5_%"), [], "wildcards are literal");
  assert.deepEqual(found("tunnel", { sessionId: "b", roomId: roomOf("b") }), []);
  // Slices of one stored event: three slices, the same matches.
  const sliced = all("e", { size: 1 });
  assert.equal(sliced.slices, 3);
  assert.deepEqual(sliced.rows.map((row) => row.tool_event_index), [2, 4]);
  assert.deepEqual(found("e", { size: 2 }), [2, 4]);
  // The date filter runs in SQL on the stored time.
  assert.deepEqual(found("tunnel", { sinceMs: Date.now() + 60_000 }), []);
  assert.deepEqual(found("tunnel", { sinceMs: Date.now() - 60_000 }), [2]);
  const row = all("tunnel").rows[0];
  assert.equal(row.first_retained_matrix_event_id, "$a-tool");
  assert.equal(row.tool_call_id, "c2");
  assert.throws(() => tools.searchToolCallContinuations({ sessionId: "a", roomId: roomOf("a"), searchTermLower: "x", size: 0 }));
  tools.close();
});

test("All Sessions counts one Session at a time, yielding to the Host between them", async () => {
  const seen = [];
  const result = await search.searchAllSessions({
    targets: TARGETS,
    query: query({ q: "tunnel" }),
    ...realStore(),
    searchGroups: (input) => {
      seen.push(input.rooms.map((room) => room.room_id));
      return realStore().searchGroups(input);
    },
    yieldBetweenSessions: async () => seen.push("yield"),
  });
  assert.deepEqual(seen, [[roomOf("a")], "yield", [roomOf("b")], "yield", [roomOf("c")], "yield"]);
  assert.deepEqual(result.groups.map((g) => g.session_id), ["b", "a"]);
});

test("a large Session is read in slices of its events with a yield between them; results are unchanged", async () => {
  assert.equal(search.CROSS_SESSION_SEARCH_ROOM_SLICE_EVENTS, 2_000);
  const whole = await search.searchAllSessions({ targets: TARGETS, query: query({ q: "tunnel" }), ...realStore() });
  let yields = 0;
  const slicedQueries = [];
  const sliced = await search.searchAllSessions({
    targets: TARGETS,
    query: query({ q: "tunnel" }),
    ...realStore(2),
    searchGroups: (input) => {
      slicedQueries.push([input.floorSeq, input.beforeSeq]);
      return realStore(2).searchGroups(input);
    },
    yieldBetweenSessions: async () => {
      yields += 1;
    },
  });
  assert.deepEqual(plain(sliced), plain(whole));
  assert.ok(slicedQueries.length > TARGETS.length, "several slices per Session");
  assert.ok(yields >= slicedQueries.length, "a yield after every slice");
  assert.ok(slicedQueries.every(([floor, before]) => floor === null || before === null || floor < before));
  // One Session's pages: the same hits and cursors through slices of two events.
  for (const target of TARGETS) {
    let cursorWhole = null;
    let cursorSliced = null;
    do {
      const a = await search.searchOneSession({ target, query: query({ q: "e" }), cursor: cursorWhole, ...realStore() });
      const b = await search.searchOneSession({ target, query: query({ q: "e" }), cursor: cursorSliced, ...realStore(2), yieldBetweenSlices: async () => {} });
      assert.deepEqual(plain(b), plain(a));
      cursorWhole = a.next_cursor && search.parseCrossSessionSearchCursor(a.next_cursor);
      cursorSliced = b.next_cursor && search.parseCrossSessionSearchCursor(b.next_cursor);
    } while (cursorWhole);
  }
});

test("the slice floor is the bound below the next N searchable events of the room", () => {
  const seqs = db
    .prepare("SELECT stream_seq FROM matrix_event_search WHERE room_id = ? ORDER BY stream_seq DESC")
    .all(roomOf("a"))
    .map((row) => row.stream_seq);
  assert.ok(seqs.length >= 3);
  assert.equal(store.readRouteCMatrixSQLiteRoomSearchSliceFloor(db, { roomId: roomOf("a"), size: 2 }), seqs[2] + 1);
  assert.equal(store.readRouteCMatrixSQLiteRoomSearchSliceFloor(db, { roomId: roomOf("a"), beforeSeq: seqs[0], size: 1 }), seqs[2] + 1);
  assert.equal(store.readRouteCMatrixSQLiteRoomSearchSliceFloor(db, { roomId: roomOf("a"), size: seqs.length }), null);
  assert.throws(() => store.readRouteCMatrixSQLiteRoomSearchSliceFloor(db, { roomId: roomOf("a"), size: 0 }));
});

test("Owner Q1 A: tool output, status and control events never match; messages and tool calls do", () => {
  assert.deepEqual([...TYPES], ["message.user", "message.assistant", "tool.call"]);
  store.upsertRouteCMatrixSQLiteRoom(db, {
    room_id: roomOf("d"),
    host_session_id: "d",
    host_agent_id: "agent",
    matrix_user_id: human("d"),
    created_at: new Date(0).toISOString(),
    created_at_ms: 0,
  });
  const excluded = [
    "tool.result", "tool.output", "tool.update", "tool.failure",
    "status", "session_lifecycle", "runtime.error", "outbox.delivery", "ambiguous.stalled",
    "control.request", "control.outcome", "control.cancel.request", "control.cancel.outcome",
  ];
  for (const type of excluded) write("d", `d-${type}`, { semanticType: type, body: `zebra ${type}` });
  write("d", "d-reply", { semanticType: "message.assistant", body: "zebra reply" });
  write("d", "d-call", { semanticType: "tool.call", body: "bash: zebra" });
  write("d", "d-user", { sender: "human", body: "zebra question" });
  assert.deepEqual(hitsFor("d", { searchTermLower: "zebra" }), ["$d-user", "$d-call", "$d-reply"]);
  const [group] = store.searchRouteCMatrixSQLiteSessionGroups(db, { rooms: [room("d")], searchableSemanticTypes: TYPES, searchTermLower: "zebra" });
  assert.equal(group.hit_count, 3);
});

test("event positions are read in chunks under SQLite's parameter limit", () => {
  const ids = Array.from({ length: 1200 }, (_, i) => `$missing-${i}`).concat(["$a-tool", "$b-1"]);
  assert.equal(store.ROUTEC_EVENT_POSITION_CHUNK, 500);
  const positions = store.readRouteCMatrixSQLiteEventPositions(db, { eventIds: ids });
  assert.deepEqual([...positions.keys()].sort(), ["$a-tool", "$b-1"]);
  assert.equal(positions.get("$a-tool").room_id, roomOf("a"));
});
