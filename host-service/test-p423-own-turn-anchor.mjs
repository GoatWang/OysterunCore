#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";

// P423 HP 5 (Verifier 2, Session "P423 V4 agy"): every user message in that Session was typed in the
// browser Chat, stored as m.room.message from the room's human actor, so the own-turn anchor query that
// accepted only semantic message.user found none and agy's background answers were never stored.
const { LATEST_ROUTEC_USER_EVENT_SQL } = await import("./routec-latest-user-event.mjs");

function store() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE matrix_events (event_id TEXT, room_id TEXT, is_state INTEGER, type TEXT,
    semantic_type TEXT, sender TEXT, stream_seq INTEGER);
    CREATE TABLE matrix_room_actors (room_id TEXT, matrix_user_id TEXT, actor_kind TEXT);`);
  const room = "!oysterun-routec-v4:oysterun.local";
  for (const [user, kind] of [["@v4:oysterun.local", "human"], ["@v4-assistant-agy:oysterun.local", "assistant"],
    ["@v4-tool:oysterun.local", "tool"], ["@v4-host:oysterun.local", "host"]]) {
    db.prepare("INSERT INTO matrix_room_actors VALUES (?, ?, ?)").run(room, user, kind);
  }
  const add = (id, seq, sender, semantic) =>
    db.prepare("INSERT INTO matrix_events VALUES (?, ?, 0, 'm.room.message', ?, ?, ?)").run(id, room, semantic, sender, seq);
  return { db, room, add };
}

test("a message typed in the browser Chat anchors the provider's own turn", () => {
  const { db, room, add } = store();
  add("$browser-1", 146, "@v4:oysterun.local", "m.room.message");
  add("$tool", 147, "@v4-tool:oysterun.local", "tool.call");
  add("$reply", 148, "@v4-assistant-agy:oysterun.local", "message.assistant");
  add("$lifecycle", 149, "@v4-host:oysterun.local", "session_lifecycle");
  assert.equal(db.prepare(LATEST_ROUTEC_USER_EVENT_SQL).get(room)?.event_id, "$browser-1");
});

test("the latest of browser and CLI user messages wins; provider rows never count", () => {
  const { db, room, add } = store();
  add("$cli", 10, "@v4:oysterun.local", "message.user");
  add("$browser-2", 11, "@v4:oysterun.local", "m.room.message");
  add("$own-turn", 12, "@v4-assistant-agy:oysterun.local", "message.assistant");
  assert.equal(db.prepare(LATEST_ROUTEC_USER_EVENT_SQL).get(room)?.event_id, "$browser-2");
  add("$cli-later", 13, "@v4:oysterun.local", "message.user");
  assert.equal(db.prepare(LATEST_ROUTEC_USER_EVENT_SQL).get(room)?.event_id, "$cli-later");
});

test("a room with no user message has no anchor", () => {
  const { db, room, add } = store();
  add("$reply", 1, "@v4-assistant-agy:oysterun.local", "message.assistant");
  assert.equal(db.prepare(LATEST_ROUTEC_USER_EVENT_SQL).get(room), undefined);
});
