import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test, { mock } from "node:test";
import { fileURLToPath } from "node:url";
import {
  createSessionSwitchDeadline,
  readableSessionSwitchError,
  requestWithSwitchRetry,
  SESSION_SWITCH_CONNECTION_MESSAGE,
  SESSION_SWITCH_DEADLINE_MS,
  SESSION_SWITCH_SECOND_REQUEST_MS,
  SESSION_SWITCH_TIMEOUT_MESSAGE,
  SessionSwitchDeadlineError,
  untilAborted,
  watchConnectionPathChange,
} from "./session-switch-deadline.mjs";

// P508: a Session switch (notification tap, switcher) waited without a limit when its chat
// credentials request got no answer. The switch now has one generous deadline; a slow but working
// request is never aborted for being slow (Owner 2026-11-11: residential networks); one more request
// goes out next to it after a while, a lost request uses that retry at once, a connection path
// change sends again at once, and failures read clearly.
const never = () => new Promise(() => {});
const flush = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

function connectionFeed(initial) {
  const listeners = new Set();
  let status = initial;
  return {
    subscribe(listener) {
      listeners.add(listener);
      listener(status);
      return () => listeners.delete(listener);
    },
    push(next) {
      status = { ...status, ...next };
      for (const listener of [...listeners]) listener(status);
    },
    get listenerCount() {
      return listeners.size;
    },
  };
}

// Virtual time: setTimeout runs only when the test advances the clock.
async function withClock(run) {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let now = 0;
    const advanceTo = async (ms) => {
      await flush(); // let requests started in a microtask register their timers at the current time
      while (now < ms) {
        const step = Math.min(250, ms - now);
        mock.timers.tick(step);
        now += step;
        await flush();
      }
    };
    await run(advanceTo);
  } finally {
    mock.timers.reset();
  }
}
const answerAt = (ms, value) => () => new Promise((resolve) => setTimeout(() => resolve(value), ms));

function track(pending) {
  const state = { done: false, value: undefined, error: undefined };
  pending.then(
    (value) => Object.assign(state, { done: true, value }),
    (error) => Object.assign(state, { done: true, error })
  );
  return state;
}

test("limits: a generous switch deadline (45–60 s), the second request inside it", () => {
  assert.ok(SESSION_SWITCH_DEADLINE_MS >= 45_000 && SESSION_SWITCH_DEADLINE_MS <= 60_000);
  assert.equal(SESSION_SWITCH_DEADLINE_MS, 50_000);
  assert.ok(SESSION_SWITCH_SECOND_REQUEST_MS < SESSION_SWITCH_DEADLINE_MS);
});

test("a slow but working request answering at 20 s succeeds, nothing aborted, no second request", async () => {
  await withClock(async (advanceTo) => {
    const deadline = createSessionSwitchDeadline(new AbortController().signal);
    const signals = [];
    const state = track(
      requestWithSwitchRetry({
        request: (signal) => {
          signals.push(signal);
          return answerAt(20_000, "bootstrap")();
        },
        signal: deadline.signal,
      })
    );
    await advanceTo(19_750);
    assert.equal(state.done, false);
    await advanceTo(20_000);
    assert.equal(state.value, "bootstrap");
    assert.equal(signals.length, 1, "no second request before 25 s");
    assert.equal(signals[0].aborted, false, "the slow request was never aborted");
    assert.equal(deadline.expired(), false);
    deadline.dispose();
  });
});

test("a slow but working request answering at 40 s succeeds; the second request at 25 s does not abort it", async () => {
  await withClock(async (advanceTo) => {
    const deadline = createSessionSwitchDeadline(new AbortController().signal);
    const signals = [];
    const state = track(
      requestWithSwitchRetry({
        request: (signal) => {
          signals.push(signal);
          return signals.length === 1 ? answerAt(40_000, "first answer")() : never();
        },
        signal: deadline.signal,
      })
    );
    await advanceTo(24_750);
    assert.equal(signals.length, 1);
    await advanceTo(25_000);
    assert.equal(signals.length, 2, "one more request at 25 s");
    assert.equal(signals[0].aborted, false, "the first keeps running");
    await advanceTo(40_000);
    assert.equal(state.value, "first answer");
    assert.equal(signals[1].aborted, true, "the unanswered second request is cancelled after the win");
    deadline.dispose();
  });
});

test("a request that never settles: one more request at 25 s, the switch fails at the 50 s deadline", async () => {
  await withClock(async (advanceTo) => {
    const deadline = createSessionSwitchDeadline(new AbortController().signal);
    let calls = 0;
    const state = track(
      requestWithSwitchRetry({
        request: () => {
          calls += 1;
          return never();
        },
        signal: deadline.signal,
      })
    );
    await advanceTo(49_750);
    assert.equal(state.done, false, "still waiting (the existing Opening state) at 49.75 s");
    assert.equal(calls, 2, "first request plus one more");
    await advanceTo(50_000);
    assert.ok(state.error instanceof SessionSwitchDeadlineError);
    assert.equal(deadline.expired(), true);
    assert.equal(calls, 2);
    deadline.dispose();
  });
});

test("a lost request (error) uses the retry at once; a second loss is the error", async () => {
  let calls = 0;
  const value = await requestWithSwitchRetry({
    request: () => (++calls === 1 ? Promise.reject(new TypeError("Load failed")) : Promise.resolve("bootstrap")),
    signal: new AbortController().signal,
  });
  assert.equal(value, "bootstrap");
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(
    requestWithSwitchRetry({
      request: () => {
        calls += 1;
        return Promise.reject(new Error("User-Initiated Abort, reason="));
      },
      signal: new AbortController().signal,
    }),
    (error) => error.message === "User-Initiated Abort, reason="
  );
  assert.equal(calls, 2);
});

test("an error while the other request is still running waits for that one", async () => {
  await withClock(async (advanceTo) => {
    let calls = 0;
    const state = track(
      requestWithSwitchRetry({
        request: () => {
          calls += 1;
          if (calls === 1) return answerAt(30_000, "first answer")();
          return Promise.reject(new TypeError("Load failed"));
        },
        signal: new AbortController().signal,
      })
    );
    await advanceTo(25_000);
    assert.equal(calls, 2);
    assert.equal(state.done, false, "the second request's error does not end the switch");
    await advanceTo(30_000);
    assert.equal(state.value, "first answer");
  });
});

test("an answer from the Host (HTTP status) is not retried", async () => {
  let calls = 0;
  const refused = Object.assign(new Error("Session is not permitted"), { httpStatus: 403 });
  await assert.rejects(
    requestWithSwitchRetry({
      request: () => {
        calls += 1;
        return Promise.reject(refused);
      },
      signal: new AbortController().signal,
    }),
    (error) => error === refused
  );
  assert.equal(calls, 1);
});

test("a path change sends the request again at once on the new path", async () => {
  await withClock(async (advanceTo) => {
    const feed = connectionFeed({ active_path_kind: "webrtc", connection_id: "c1", connection_state: "connected" });
    const attempts = [];
    const state = track(
      requestWithSwitchRetry({
        request: (signal) => {
          attempts.push(signal);
          return attempts.length === 1 ? never() : Promise.resolve("bootstrap-on-tunnel");
        },
        signal: new AbortController().signal,
        subscribeConnection: feed.subscribe,
      })
    );
    await advanceTo(8_000);
    assert.equal(attempts.length, 1, "the first status only sets the start, it is not a change");
    feed.push({ active_path_kind: "bootstrap", connection_id: null });
    await flush();
    assert.equal(attempts.length, 2, "re-sent at once, not at 25 s");
    assert.equal(state.value, "bootstrap-on-tunnel");
    assert.equal(attempts[0].aborted, true, "the attempt on the old path is cancelled where the path allows");
    assert.equal(feed.listenerCount, 0, "the switch stops listening when it ends");
  });
});

test("a path change and recovery do not use the retry", async () => {
  const feed = connectionFeed({ active_path_kind: "webrtc", connection_id: "c1", connection_state: "recovering" });
  let calls = 0;
  const pending = requestWithSwitchRetry({
    request: () => {
      calls += 1;
      if (calls === 1) return never(); // re-sent on recovery
      if (calls === 2) return never(); // re-sent on a new WebRTC connection
      if (calls === 3) return Promise.reject(new Error("Request r3 timed out")); // the one retry
      return Promise.resolve("opened");
    },
    signal: new AbortController().signal,
    subscribeConnection: feed.subscribe,
  });
  await flush();
  feed.push({ connection_state: "connected" });
  await flush();
  feed.push({ connection_id: "c2" });
  assert.equal(await pending, "opened");
  assert.equal(calls, 4);
});

test("a newer switch (outer abort) ends the wait at once", async () => {
  const controller = new AbortController();
  const pending = requestWithSwitchRetry({ request: never, signal: controller.signal });
  controller.abort(new DOMException("Session transition replaced.", "AbortError"));
  await assert.rejects(pending, (error) => error.name === "AbortError");
  const deadline = createSessionSwitchDeadline(controller.signal, 5_000);
  assert.equal(deadline.signal.aborted, true);
  assert.equal(deadline.expired(), false, "replaced, not out of time");
  deadline.dispose();
});

test("untilAborted: a client start that never settles is left when the deadline ends", async () => {
  const deadline = createSessionSwitchDeadline(new AbortController().signal, 50);
  await assert.rejects(untilAborted(never(), deadline.signal), (error) => error instanceof SessionSwitchDeadlineError);
  assert.equal(await untilAborted(Promise.resolve(7), new AbortController().signal), 7);
  deadline.dispose();
});

test("watchConnectionPathChange: path, connection and recovery count; the same state does not", () => {
  const feed = connectionFeed({ active_path_kind: "webrtc", connection_id: "c1", connection_state: "connected" });
  const seen = [];
  const stop = watchConnectionPathChange(feed.subscribe, (status) => seen.push(status.active_path_kind));
  feed.push({});
  feed.push({ connection_state: "recovering" });
  feed.push({ connection_state: "connected" });
  feed.push({ active_path_kind: "bootstrap", connection_id: null });
  stop();
  feed.push({ active_path_kind: "webrtc" });
  assert.deepEqual(seen, ["webrtc", "bootstrap"]);
});

test("readable messages replace the raw connection strings; the Host's own answers are kept", () => {
  assert.equal(readableSessionSwitchError(new SessionSwitchDeadlineError()), SESSION_SWITCH_TIMEOUT_MESSAGE);
  assert.equal(readableSessionSwitchError(new Error("Request 6a0c timed out")), SESSION_SWITCH_TIMEOUT_MESSAGE);
  assert.equal(readableSessionSwitchError(new Error("User-Initiated Abort, reason=")), SESSION_SWITCH_CONNECTION_MESSAGE);
  assert.equal(readableSessionSwitchError(new TypeError("Failed to fetch")), SESSION_SWITCH_CONNECTION_MESSAGE);
  assert.equal(readableSessionSwitchError(new TypeError("Load failed")), SESSION_SWITCH_CONNECTION_MESSAGE);
  assert.equal(
    readableSessionSwitchError(Object.assign(new Error("Request timed out"), { status: 504 })),
    null,
    "an HTTP answer keeps its message"
  );
  assert.equal(readableSessionSwitchError(new Error("The destination Session token was rejected.")), null);
  for (const text of [SESSION_SWITCH_TIMEOUT_MESSAGE, SESSION_SWITCH_CONNECTION_MESSAGE]) {
    assert.match(text, /the Session did not open\.$/);
    assert.doesNotMatch(text, /reason=|Request [0-9a-f-]+|Abort/);
  }
});

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const clientRoot = await readFile(join(root, "dev/client/web-chat/src/app/pages/client/ClientRoot.tsx"), "utf8");

test("wiring: the switch uses the deadline for every wait and the retry for the credentials request", () => {
  const start = clientRoot.indexOf("void (async () => {");
  const block = clientRoot.slice(start, clientRoot.indexOf("const blocker = useBlocker", start));
  assert.match(
    block,
    /await waitForSessionTransitionVerificationDelay\(verificationDelayMs, controller\.signal\);\s*deadline = createSessionSwitchDeadline\(controller\.signal\);/,
    "the deadline starts after the local verification delay"
  );
  assert.match(block, /const acquired: OysterunMatrixBootstrapResponse = await requestWithSwitchRetry\(\{\s*request: \(attemptSignal: AbortSignal\) =>\s*acquireOysterunMatrixBootstrap\(targetSessionId, attemptSignal\),\s*signal: switchSignal,\s*subscribeConnection: subscribeManagedHostConnectionStatus,\s*\}\);/);
  assert.match(block, /candidateMx = await untilAborted\(/);
  assert.match(block, /waitForSyncedMatrixBinding\(\s*candidateMx,\s*bootstrap\.binding\.matrix_room_id,\s*switchSignal\s*\)/);
  assert.match(block, /waitForNextSync\(delayedWarm\.mx, switchSignal\)/);
  assert.doesNotMatch(block, /acquireOysterunMatrixBootstrap\(targetSessionId, controller\.signal\)/);
  assert.match(block, /for \(let attempt = 0; attempt < 2; attempt \+= 1\)/, "P408 token replacement kept");
  const catchBlock = block.slice(block.indexOf("} catch (caught) {"));
  assert.ok(
    catchBlock.indexOf("deadline?.expired()") < catchBlock.indexOf("err.name === 'AbortError'"),
    "an expired deadline is a failure with Retry, checked before the replaced-switch branch"
  );
  assert.match(catchBlock, /const message = readableSessionSwitchError\(err\) \?\? rawMessage;/);
  assert.match(catchBlock, /error_message: rawMessage,/, "diagnostics keep the raw error");
  assert.match(catchBlock, /dispatchTransition\(\{ type: 'fail', intentId, error: message \}\);/);
  assert.match(catchBlock, /\} finally \{\s*deadline\?\.dispose\(\);/);
});

test("wiring: after a failure nothing is sent again by itself; the user's Retry is the way forward", () => {
  assert.doesNotMatch(clientRoot, /watchConnectionPathChange|failedSwitchRef|_path_change|RESEND_AFTER_FAILURE/);
  assert.match(clientRoot, /transitionToSession\(retry\.sessionId, `\$\{retry\.source\}_retry`/, "Retry kept");
});
