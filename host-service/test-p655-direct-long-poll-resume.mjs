// P655 (Owner 2026-11-23 "全部這一輪"): on a Direct Host address a silent network loss left the shown Session's
// /sync long-poll on a dead connection until its own deadline (desktop relay: the reply waited 22-24 s after return).
// Coming back to the page or online ends a long-poll that started before then with "nothing new since <its own since
// token>"; the next /sync is a catch-up that works its way past dropped keep-alive connections. Long-polls started
// afterwards and background long-polls are untouched. P784 F1: the Managed transport (no slot limit) is covered too.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { createBackgroundSyncGate } = await import(
  pathToFileURL(join(root, "dev/client/connectivity/background-sync-gate.mjs")).href
);
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

// A long-poll that never answers (its connection was dropped silently) unless aborted.
function deadConnectionServer() {
  const open = [];
  const fetchFn = (url, init) => new Promise((resolve, reject) => {
    const entry = { url, aborted: false, finish: () => resolve(new Response("{}")) };
    init?.signal?.addEventListener("abort", () => { entry.aborted = true; reject(new Error("aborted")); }, { once: true });
    open.push(entry);
  });
  return { fetchFn, open };
}

test("a shown long-poll that started before the page left ends at once on return, with nothing new since its token", async () => {
  const gate = createBackgroundSyncGate();
  const server = deadConnectionServer();
  const shown = gate.client().wrapFetch(server.fetchFn);
  const poll = shown("https://h/_matrix/client/v3/sync?since=s7&timeout=30000");
  await tick();
  const leftAt = Date.now() + 1;
  await new Promise((resolve) => setTimeout(resolve, 10));
  gate.endForegroundLongPollsStartedBefore(leftAt);
  const response = await poll;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { next_batch: "s7", rooms: { join: {}, invite: {}, leave: {} } });
  assert.equal(server.open[0].aborted, true, "the request on the dead connection is aborted, freeing its connection");
});

test("after ending it, the next /sync is a catch-up; dead keep-alive connections are tried in a burst, then one by one, until a fresh one answers", async () => {
  const gate = createBackgroundSyncGate();
  const calls = [];
  let deadLeft = 9; // more dropped keep-alive connections than one burst
  const fetchFn = (url, init) => new Promise((resolve, reject) => {
    const call = { url: String(url), aborted: false };
    calls.push(call);
    init?.signal?.addEventListener("abort", () => { call.aborted = true; reject(new Error("aborted")); }, { once: true });
    if (!/[?&]timeout=0(&|$)/.test(call.url)) return; // the long-poll on the dropped connection never answers
    if (deadLeft > 0) { deadLeft -= 1; return; } // a catch-up on another dropped keep-alive connection
    resolve(new Response(JSON.stringify({ next_batch: "s10" })));
  });
  const shown = gate.client().wrapFetch(fetchFn);
  const stuck = shown("https://h/_matrix/client/v3/sync?since=s9&timeout=30000");
  await tick();
  gate.endForegroundLongPollsStartedBefore(Date.now() + 1);
  await stuck;
  const startedAt = Date.now();
  const recovered = await shown("https://h/_matrix/client/v3/sync?since=s9&timeout=30000");
  assert.equal(recovered.status, 200);
  const recovery = calls.slice(1);
  assert.ok(recovery.every((call) => /[?&]timeout=0(&|$)/.test(call.url)), "catch-ups do not long-poll");
  assert.equal(recovery.length, 10, "1 + a burst of 5 + follow-ups until the fresh connection");
  assert.equal(recovery.filter((call) => call.aborted).length, 9, "every dropped connection was ended");
  assert.ok(Date.now() - startedAt < 7_000, "recovered within seconds (five 1 s deadlines here)");
  // The recovery is used once: the following /sync long-polls again.
  void shown("https://h/_matrix/client/v3/sync?since=s10&timeout=30000");
  await tick();
  assert.match(calls.at(-1).url, /timeout=30000/);
});

test("a healthy return sends one catch-up request", async () => {
  const gate = createBackgroundSyncGate();
  const calls = [];
  const fetchFn = (url, init) => new Promise((resolve, reject) => {
    calls.push(String(url));
    init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    if (!String(url).includes("timeout=30000")) resolve(new Response("{}"));
  });
  const shown = gate.client().wrapFetch(fetchFn);
  const open = shown("https://h/_matrix/client/v3/sync?since=h1&timeout=30000");
  await tick();
  gate.endForegroundLongPollsStartedBefore(Date.now() + 1);
  await open;
  await shown("https://h/_matrix/client/v3/sync?since=h1&timeout=30000");
  assert.equal(calls.length, 2, "the ended long-poll and one catch-up");
});

test("a long-poll started after the page came back is kept", async () => {
  const gate = createBackgroundSyncGate();
  const server = deadConnectionServer();
  const shown = gate.client().wrapFetch(server.fetchFn);
  const before = Date.now() - 1000;
  let settled = false;
  void shown("https://h/_matrix/client/v3/sync?since=s8&timeout=30000").then(() => { settled = true; });
  await tick();
  gate.endForegroundLongPollsStartedBefore(before);
  await tick();
  assert.equal(settled, false);
  assert.equal(server.open[0].aborted, false);
  server.open[0].finish();
});

test("background long-polls are not ended; on the Managed transport (P784 F1) the shown one is", async () => {
  const direct = createBackgroundSyncGate();
  const server = deadConnectionServer();
  const warm = direct.client();
  warm.setBackground(true);
  let warmSettled = false;
  void warm.wrapFetch(server.fetchFn)("https://h/_matrix/client/v3/sync?since=w1&timeout=30000").then(() => { warmSettled = true; });
  const managed = createBackgroundSyncGate({ maxConcurrent: Infinity });
  let managedSettled = false;
  void managed.client().wrapFetch(server.fetchFn)("https://h/_matrix/client/v3/sync?since=m1&timeout=30000").then(() => { managedSettled = true; });
  await tick();
  direct.endForegroundLongPollsStartedBefore(Date.now() + 1000);
  managed.endForegroundLongPollsStartedBefore(Date.now() + 1000);
  await tick();
  assert.equal(warmSettled, false, "a background long-poll keeps its slot turn");
  assert.equal(managedSettled, true, "P784 F1: the Managed shown long-poll is ended on return too");
  server.open.forEach((entry) => entry.finish());
});

test("the page wires return and online to it", () => {
  const source = readFileSync(join(root, "dev/client/web-chat/src/client/initMatrix.ts"), "utf8");
  assert.match(source, /document\.addEventListener\('visibilitychange', \(\) => \(document\.visibilityState === 'hidden' \? left\(\) : back\(\)\)\);/);
  assert.match(source, /window\.addEventListener\('pageshow', back\);/);
  assert.match(source, /window\.addEventListener\('online', \(\) => routeCBackgroundSyncGate\.endForegroundLongPollsStartedBefore\(Date\.now\(\)\)\);/);
});
