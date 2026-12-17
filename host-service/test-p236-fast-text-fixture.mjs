// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import {
  DebugFixtureProviderAdapter,
} from "./adapters/debug-fixture-provider-adapter.mjs";
import { getProviderModelOptions } from "./config.mjs";

function runTurn(session, text) {
  return new Promise((resolve, reject) => {
    const events = [];
    const timeout = setTimeout(() => {
      reject(new Error("fast-text fixture turn timed out"));
    }, 2_000);
    const onEvent = (event) => {
      events.push(event);
      if (event?.type !== "turn.completed") return;
      clearTimeout(timeout);
      session.off("event", onEvent);
      resolve(events);
    };
    session.on("event", onEvent);
    session.send(text);
  });
}

test("P236 fast-text model is exposed through the existing debug fixture catalog", () => {
  assert.ok(
    getProviderModelOptions("debug-fixture").includes("fast-text")
  );
});

test("P236 fast-text emits ten independent 512-character texts then completes", async () => {
  const adapter = new DebugFixtureProviderAdapter();
  const session = adapter.startSession({
    sessionId: "p236-fast-text-default-session",
    cwd: "/tmp/p236-fast-text-default",
    agentId: "p236-fast-text-default-agent",
    model: "fast-text",
  });
  const events = await runTurn(session, "ordinary user input");
  const assistant = events.filter((event) => event.type === "message.assistant");
  assert.equal(assistant.length, 10);
  assert.ok(assistant.every((event) => event.delta === false));
  assert.ok(assistant.every((event) => event.text.length === 512));
  assert.deepEqual(
    assistant.map((event) => event.p236_fast_text_item_index),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  );
  assert.equal(events.at(-1)?.type, "turn.completed");
  assert.equal(events.at(-1)?.status, "completed");
  session.stop();
});

test("P236 recipe parameters stay bounded and deterministic", async () => {
  const adapter = new DebugFixtureProviderAdapter();
  const session = adapter.startSession({
    sessionId: "p236-fast-text-parameter-session",
    cwd: "/tmp/p236-fast-text-parameter",
    agentId: "p236-fast-text-parameter-agent",
    model: "fast-text",
  });
  const events = await runTurn(
    session,
    "P236_FAST_TEXT job=small-qualification replies=3 chars=128"
  );
  const assistant = events.filter((event) => event.type === "message.assistant");
  assert.equal(assistant.length, 3);
  assert.ok(assistant.every((event) => event.text.length === 128));
  assert.ok(
    assistant.every(
      (event) => event.p236_fast_text_job === "small-qualification"
    )
  );
  assert.equal(new Set(assistant.map((event) => event.text)).size, 3);
  session.stop();
});
