// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

const managedOrigin = "https://h-abcdefghijklmnop.tunnel.oysterun.com";
const storage = new Map([["oysterun_token", "p064-owner-token"]]);
const sessionStorageValues = new Map();

globalThis.window = {
  location: {
    href: `${managedOrigin}/app/sessions`,
    origin: managedOrigin,
  },
  fetch: globalThis.fetch,
};
globalThis.document = {
  visibilityState: "visible",
  addEventListener() {},
  removeEventListener() {},
};
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    onLine: true,
    connection: {
      addEventListener() {},
      removeEventListener() {},
    },
  },
});
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.localStorage = {
  getItem(key) {
    return storage.get(key) ?? null;
  },
  setItem(key, value) {
    storage.set(key, String(value));
  },
};
globalThis.sessionStorage = {
  getItem(key) {
    return sessionStorageValues.get(key) ?? null;
  },
  setItem(key, value) {
    sessionStorageValues.set(key, String(value));
  },
};

const { ManagedHostBrowserConnection } = await import(
  "../dev/client/connectivity/managed-host-browser.mjs"
);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function webRtcJsonResponse(value) {
  return {
    ok: true,
    response: {
      status: 200,
      status_text: "OK",
      headers: { "content-type": "application/json" },
      body_encoding: "base64",
      body_base64: Buffer.from(JSON.stringify(value)).toString("base64"),
    },
  };
}

const bootstrapStarted = deferred();
let bootstrapAbortObserved = false;
let bootstrapRequestCount = 0;
let webRtcReadCount = 0;
const diagnostics = [];
const connection = new ManagedHostBrowserConnection({
  origin: managedOrigin,
  bootstrapSafeRequestTimeoutMs: 25,
  fetchImpl: async (_input, init = {}) => {
    bootstrapRequestCount += 1;
    bootstrapStarted.resolve();
    return await new Promise((_, reject) => {
      init.signal.addEventListener(
        "abort",
        () => {
          bootstrapAbortObserved = true;
          reject(new DOMException("The operation was aborted.", "AbortError"));
        },
        { once: true }
      );
    });
  },
  diagnostic: (event) => diagnostics.push(event),
});
connection.start = () => null;

const replacementTransport = {
  async request(request) {
    webRtcReadCount += 1;
    assert.equal(request.method, "GET");
    assert.match(request.path, /^\/sessions\/matrix-transcripts\?/);
    return webRtcJsonResponse({
      transcripts: [
        {
          session_id: "p064-resumable-session",
          source_event_count: 10,
        },
      ],
    });
  },
  async close() {},
};

const recoveredRead = connection.fetch(
  "/sessions/matrix-transcripts?agent_id=testfolder4"
);
await bootstrapStarted.promise;
await connection.logicalConnection.activateWebRtc({
  transport: replacementTransport,
  connectionId: "p064-replacement-webrtc",
});
const recoveredResponse = await recoveredRead;
assert.equal(recoveredResponse.status, 200);
assert.deepEqual(await recoveredResponse.json(), {
  transcripts: [
    {
      session_id: "p064-resumable-session",
      source_event_count: 10,
    },
  ],
});
assert.equal(bootstrapRequestCount, 1);
assert.equal(bootstrapAbortObserved, true);
assert.equal(webRtcReadCount, 1);
assert.equal(
  diagnostics.filter(
    (entry) => entry.event_type === "bootstrap_safe_read_replayed"
  ).length,
  1,
  "one failed Bootstrap read must replay exactly once after WebRTC promotion"
);
assert.equal(
  connection.status().transport_accounting.fallback_reasons
    .bootstrap_read_replayed_after_webrtc_promotion,
  1
);
await connection.close();

const mutationStarted = deferred();
const mutationFailure = deferred();
let mutationBootstrapCount = 0;
let mutationWebRtcCount = 0;
const mutationConnection = new ManagedHostBrowserConnection({
  origin: managedOrigin,
  bootstrapSafeRequestTimeoutMs: 25,
  fetchImpl: async () => {
    mutationBootstrapCount += 1;
    mutationStarted.resolve();
    return await mutationFailure.promise;
  },
});
mutationConnection.start = () => null;

const mutationRequest = mutationConnection.fetch("/session/start", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ agent_id: "testfolder4" }),
});
await mutationStarted.promise;
await mutationConnection.logicalConnection.activateWebRtc({
  transport: {
    async request() {
      mutationWebRtcCount += 1;
      return webRtcJsonResponse({ unexpected: true });
    },
    async close() {},
  },
  connectionId: "p064-mutation-webrtc",
});
mutationFailure.reject(new Error("Bootstrap mutation route failed"));
await assert.rejects(mutationRequest, /Bootstrap mutation route failed/);
assert.equal(mutationBootstrapCount, 1);
assert.equal(mutationWebRtcCount, 0, "mutations must never replay across paths");
await mutationConnection.close();

process.stdout.write(
  `${JSON.stringify({
    status: "ok",
    bootstrap_safe_read_deadline_bounded: true,
    bootstrap_to_webrtc_safe_read_replayed_once: true,
    mutation_cross_path_replay: false,
  })}\n`
);
