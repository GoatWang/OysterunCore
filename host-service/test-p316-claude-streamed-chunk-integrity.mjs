// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import {
  ClaudeAcpAssistantMessageAssembler,
  ClaudeCodeSession,
} from "./adapters/claude-code-adapter.mjs";
import { replayClaudeAcpRawRecords } from "./replay-claude-acp-raw-events.mjs";

const PROVIDER_SESSION = "p316-provider-session";

function newSession() {
  const session = Object.create(ClaudeCodeSession.prototype);
  EventEmitter.call(session);
  Object.assign(session, { provider: "claude", providerSessionId: PROVIDER_SESSION });
  return session;
}

function chunkMessage(text, messageId, sessionUpdate = "agent_message_chunk") {
  return {
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: PROVIDER_SESSION, update: { sessionUpdate, content: { type: "text", text }, messageId } },
  };
}

// The adapter path between the ACP stdout reader and the committed text:
// normalizeMessage (the former loss point) followed by the real assembler.
function assemble(session, chunks, messageId) {
  const assembler = new ClaudeAcpAssistantMessageAssembler();
  for (const text of chunks) {
    for (const event of session.normalizeMessage(chunkMessage(text, messageId))) assembler.consume(event);
  }
  return assembler.flush()?.text ?? "";
}

// The pre-P316 rule, kept only to prove each fixture really exercises the loss.
function legacyAssemble(chunks, messageId) {
  const seen = new Set();
  return chunks.filter((text) => {
    const key = JSON.stringify(chunkMessage(text, messageId).params);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).join("");
}

for (const run of ["run1", "run2"]) {
  test(`P316 RCA ${run} fixture reassembles byte-exact to Claude's own record`, () => {
    const fixture = JSON.parse(readFileSync(new URL(`./test-fixtures/p316/rca-${run}-chunks.json`, import.meta.url), "utf8"));
    assert.equal(legacyAssemble(fixture.chunks, fixture.provider_message_id).length, fixture.committed_length_before_fix);
    const text = assemble(newSession(), fixture.chunks, fixture.provider_message_id);
    assert.equal(text.length, fixture.claude_jsonl_length);
    assert.equal(createHash("sha256").update(text).digest("hex"), fixture.claude_jsonl_text_sha256);
  });
}

const cases = {
  "repeated pieces in one reply": ["Link A: https://h-", "aaaaaaaa", "aaaaaaaa", "\nLink B: https://h-", "aaaaaaaa", "aaaaaaaa"],
  "double letters and repeated substrings": ["t", "a", "a", " t", "a", "a", " ysterun", " O", "ysterun", " O", "ysterun", "aa", "aa"],
  "long paths and URLs": [
    "/Users/example/Proj", "ects/OysterunBeta/host-service/adapters/", "claude-code-adapter.mjs\n",
    "/Users/example/Proj", "ects/OysterunBeta/host-service/adapters/", "claude-code-adapter.mjs\n",
    "https://h-aaaaaaaaaaaaaaaa.tunnel.o", "ysterun.com/sites/a", "ab\n",
    "https://h-aaaaaaaaaaaaaaaa.tunnel.o", "ysterun.com/sites/a", "ab\n",
  ],
};
for (const [name, chunks] of Object.entries(cases)) {
  test(`P316 keeps every identical streamed piece: ${name}`, () => {
    assert.notEqual(legacyAssemble(chunks, "msg_p316case"), chunks.join(""));
    assert.equal(assemble(newSession(), chunks, "msg_p316case"), chunks.join(""));
  });
}

test("P316 keeps identical pieces across replies in the same Session runtime", () => {
  const session = newSession();
  const reply = ["Path: /Users/example/Proj", "ects/Oysterun\n", "Name: O", "ysterun"];
  assert.equal(assemble(session, reply, "msg_p316first"), reply.join(""));
  // Same text, same API message id shape as a resumed provider would reuse.
  assert.equal(assemble(session, reply, "msg_p316second"), reply.join(""));
  assert.equal(assemble(session, reply, "msg_p316second"), reply.join(""));
});

test("P316 user echo chunks are not content-deduplicated either", () => {
  const session = newSession();
  const events = ["same", "same"].flatMap((text) => session.normalizeMessage(chunkMessage(text, "u1", "user_message_chunk")));
  assert.deepEqual(events.map((event) => [event.type, event.text]), [["message.user.echo", "same"], ["message.user.echo", "same"]]);
});

test("P387 identical non-text session updates pass through normally", () => {
  const session = newSession();
  const toolUpdate = {
    jsonrpc: "2.0", method: "session/update",
    params: { sessionId: PROVIDER_SESSION, update: { sessionUpdate: "tool_call_update", toolCallId: "tool-1", status: "in_progress" } },
  };
  assert.equal(session.normalizeMessage(toolUpdate).length, 1);
  assert.deepEqual(session.normalizeMessage(structuredClone(toolUpdate)), session.normalizeMessage(toolUpdate));
  assert.equal(Object.hasOwn(session, "seenUpdates"), false);

});

test("P316 the offline raw-trace replay applies the same rule as the adapter", () => {
  const chunks = cases["long paths and URLs"];
  const records = chunks.map((text, index) => ({ sequence: index + 1, direction: "in", message: chunkMessage(text, "msg_p316replay") }));
  records.push({ sequence: chunks.length + 1, direction: "in", message: { jsonrpc: "2.0", id: 9, result: { stopReason: "end_turn" } } });
  const replay = replayClaudeAcpRawRecords(records, { sessionId: PROVIDER_SESSION });
  const confirmed = replay.deterministic_events.map((entry) => entry.event)
    .filter((event) => event.type === "message.assistant" && event.acp_stream_aggregate === true);
  assert.deepEqual(confirmed.map((event) => event.text), [chunks.join("")]);
});
