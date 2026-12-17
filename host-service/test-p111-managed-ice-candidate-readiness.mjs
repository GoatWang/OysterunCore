// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";

const documentListeners = new Map();
const windowListeners = new Map();
const connectionListeners = new Map();
const storage = new Map([["oysterun_token", "p111-bounded-test-token"]]);
const sessionValues = new Map();

globalThis.window = {
  location: {
    href: "https://h-abcdefghijklmnop.tunnel.oysterun.com/app/sessions",
    origin: "https://h-abcdefghijklmnop.tunnel.oysterun.com",
  },
  fetch: async () => Response.json({ status: "ok" }),
};
globalThis.document = {
  visibilityState: "visible",
  addEventListener(name, listener) {
    documentListeners.set(name, listener);
  },
  removeEventListener(name, listener) {
    if (documentListeners.get(name) === listener) {
      documentListeners.delete(name);
    }
  },
};
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    onLine: true,
    connection: {
      addEventListener(name, listener) {
        connectionListeners.set(name, listener);
      },
      removeEventListener(name, listener) {
        if (connectionListeners.get(name) === listener) {
          connectionListeners.delete(name);
        }
      },
    },
  },
});
globalThis.addEventListener = (name, listener) => {
  windowListeners.set(name, listener);
};
globalThis.removeEventListener = (name, listener) => {
  if (windowListeners.get(name) === listener) windowListeners.delete(name);
};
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
    return sessionValues.get(key) ?? null;
  },
  setItem(key, value) {
    sessionValues.set(key, String(value));
  },
};

const fingerprint = Array.from({ length: 32 }, () => "11").join(":");
const configuration = {
  status: "managed_webrtc_available",
  transport_contract: "oysterun.managed_webrtc.v1",
  transport_protocol_version: 1,
  ice_transport_policy: "all",
  ice_servers: [],
};

class MockDataChannel {
  constructor(label) {
    this.label = label;
    this.binaryType = "arraybuffer";
    this.readyState = "open";
    this.bufferedAmount = 0;
    this.bufferedAmountLowThreshold = 0;
    this.listeners = new Map();
  }

  addEventListener(name, listener) {
    this.listeners.set(name, listener);
  }

  send() {}

  close() {
    this.readyState = "closed";
  }
}

class MockPeerConnection {
  constructor() {
    this.iceGatheringState = "gathering";
    this.connectionState = "connected";
    this.iceConnectionState = "connected";
    this.localDescription = null;
    this.listeners = new Map();
    this.channels = [];
    this.closed = false;
  }

  createDataChannel(label) {
    const channel = new MockDataChannel(label);
    this.channels.push(channel);
    return channel;
  }

  async createOffer() {
    return {
      type: "offer",
      sdp: `v=0\r\na=fingerprint:sha-256 ${fingerprint}\r\n`,
    };
  }

  async setLocalDescription(description) {
    this.localDescription = description;
  }

  async setRemoteDescription() {}

  async addIceCandidate() {}

  addEventListener(name, listener) {
    const entries = this.listeners.get(name) || new Set();
    entries.add(listener);
    this.listeners.set(name, entries);
  }

  removeEventListener(name, listener) {
    const entries = this.listeners.get(name);
    entries?.delete(listener);
    if (entries?.size === 0) this.listeners.delete(name);
  }

  emit(name, event = {}) {
    for (const listener of [...(this.listeners.get(name) || [])]) {
      listener(event);
    }
  }

  emitCandidate(candidate) {
    this.emit("icecandidate", { candidate });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.connectionState = "closed";
    for (const channel of this.channels) channel.close();
    this.emit("connectionstatechange");
  }

  listenerCount(name) {
    return this.listeners.get(name)?.size || 0;
  }
}

class DeterministicTimers {
  constructor() {
    this.nextId = 1;
    this.entries = new Map();
  }

  setTimeout(callback, delay) {
    const id = this.nextId++;
    this.entries.set(id, { callback, delay });
    return id;
  }

  clearTimeout(id) {
    this.entries.delete(id);
  }

  delays() {
    return [...this.entries.values()].map((entry) => entry.delay);
  }

  fireDelay(delay) {
    const match = [...this.entries.entries()].find(
      ([, entry]) => entry.delay === delay
    );
    assert.ok(match, `expected a ${delay}ms timer`);
    const [id, entry] = match;
    this.entries.delete(id);
    entry.callback();
  }

  takeDelay(delay) {
    const match = [...this.entries.entries()].find(
      ([, entry]) => entry.delay === delay
    );
    assert.ok(match, `expected a ${delay}ms timer`);
    const [id, entry] = match;
    this.entries.delete(id);
    return entry.callback;
  }

  reset() {
    this.entries.clear();
  }
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
}

async function waitFor(predicate, message) {
  for (let index = 0; index < 50; index += 1) {
    if (predicate()) return;
    await flush();
  }
  throw new Error(message);
}

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const timers = new DeterministicTimers();
globalThis.setTimeout = timers.setTimeout.bind(timers);
globalThis.clearTimeout = timers.clearTimeout.bind(timers);

const { ManagedHostBrowserConnection } = await import(
  "../dev/client/connectivity/managed-host-browser.mjs"
);

test.after(() => {
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
});

test("gathering with a signaling-eligible candidate advances once after a short settle", async () => {
  timers.reset();
  let peer;
  globalThis.RTCPeerConnection = function RTCPeerConnection() {
    peer = new MockPeerConnection();
    return peer;
  };
  let ticketCount = 0;
  let signalingCount = 0;
  let signaledCandidates = null;
  const connection = new ManagedHostBrowserConnection({
    fetchImpl: async (input, init) => {
      const pathname = new URL(input).pathname;
      if (pathname.endsWith("/configuration")) {
        return Response.json(configuration);
      }
      if (pathname.endsWith("/connect")) {
        signalingCount += 1;
        signaledCandidates = JSON.parse(init.body).candidates;
        return Response.json({
          connection_id: "p111-connection",
          answer: { type: "answer", sdp: "v=0\r\n" },
          candidates: [],
        });
      }
      return Response.json({ status: "ok" });
    },
    ticketProvider: async () => {
      ticketCount += 1;
      return {
        credential: "p111-ticket",
        client_authority_kind: "host_owner_browser",
      };
    },
  });

  const connectPromise = connection.connectWebRtc({
    reconciliationEpoch: 0,
    lifecycleReason: "p111_accepted_cause",
  });
  await waitFor(
    () => peer?.localDescription,
    "browser offer was not installed before candidate gathering"
  );
  peer.emitCandidate({
    candidate: "candidate:p111 1 udp 1 candidate.invalid 9 typ srflx",
    sdpMid: "0",
  });
  await flush();

  const shortSettleDelay = timers
    .delays()
    .find((delay) => delay > 0 && delay < 5_000);
  assert.equal(
    shortSettleDelay,
    2_000,
    "P453: the first usable candidate must own one named 2 s gathering wait"
  );
  assert.equal(ticketCount, 0);
  assert.equal(signalingCount, 0);

  timers.fireDelay(shortSettleDelay);
  await connectPromise;

  assert.equal(peer.iceGatheringState, "gathering");
  assert.equal(ticketCount, 1);
  assert.equal(signalingCount, 1);
  assert.equal(signaledCandidates.length, 1);
  assert.equal(peer.listenerCount("icecandidate"), 0);
  assert.equal(peer.listenerCount("icegatheringstatechange"), 0);
  assert.equal(timers.delays().includes(20_000), false);

  peer.emitCandidate({
    candidate: "candidate:late 1 udp 1 candidate.invalid 10 typ relay",
    sdpMid: "0",
  });
  await flush();
  assert.equal(ticketCount, 1);
  assert.equal(signalingCount, 1);

  await connection.close();
  assert.deepEqual(timers.delays(), []);
});

function candidateFixture(type, suffix = "candidate.invalid") {
  return {
    candidate: `candidate:p111 1 udp 1 ${suffix} 9 typ ${type}`,
    sdpMid: "0",
    type,
    protocol: "udp",
  };
}

function createScenario({
  initialGatheringState = "gathering",
  iceTransportPolicy = "all",
  ticketFailure = false,
  ticketProvider = null,
  signalingFailure = false,
  diagnostics = [],
} = {}) {
  timers.reset();
  const peers = [];
  globalThis.RTCPeerConnection = function RTCPeerConnection() {
    const peer = new MockPeerConnection();
    peer.iceGatheringState = initialGatheringState;
    peers.push(peer);
    return peer;
  };
  let ticketCount = 0;
  let signalingCount = 0;
  const signalingPayloads = [];
  const connection = new ManagedHostBrowserConnection({
    diagnostic: (entry) => diagnostics.push(entry),
    fetchImpl: async (input, init) => {
      const pathname = new URL(input).pathname;
      if (pathname.endsWith("/configuration")) {
        return Response.json({
          ...configuration,
          ice_transport_policy: iceTransportPolicy,
        });
      }
      if (pathname.endsWith("/connect")) {
        signalingCount += 1;
        signalingPayloads.push(JSON.parse(init.body));
        if (signalingFailure) {
          return Response.json(
            { error: "bounded signaling failure" },
            { status: 503 }
          );
        }
        return Response.json({
          connection_id: `p111-connection-${signalingCount}`,
          answer: { type: "answer", sdp: "v=0\r\n" },
          candidates: [],
        });
      }
      return Response.json({ status: "ok" });
    },
    ticketProvider: async (request) => {
      ticketCount += 1;
      if (ticketFailure) throw new Error("bounded ticket failure");
      if (ticketProvider) return ticketProvider(request, ticketCount);
      return {
        credential: "p111-ticket",
        client_authority_kind: "host_owner_browser",
      };
    },
  });
  return {
    connection,
    peers,
    diagnostics,
    signalingPayloads,
    ticketCount: () => ticketCount,
    signalingCount: () => signalingCount,
  };
}

async function connectScenario(scenario, lifecycleReason) {
  const expectedPeerCount = scenario.peers.length + 1;
  const promise = scenario.connection.connectWebRtc({
    reconciliationEpoch: 0,
    lifecycleReason,
  });
  await waitFor(
    () =>
      scenario.peers.length === expectedPeerCount &&
      scenario.peers.at(-1)?.localDescription,
    `browser offer was not installed for ${lifecycleReason}`
  );
  return { promise, peer: scenario.peers.at(-1) };
}

test("fast aggregate complete proceeds once without the settle delay", async () => {
  const scenario = createScenario({ initialGatheringState: "complete" });
  const { promise, peer } = await connectScenario(
    scenario,
    "p111_fast_complete"
  );
  peer.emitCandidate(candidateFixture("host", "fast-complete.local"));
  await promise;

  assert.equal(scenario.ticketCount(), 1);
  assert.equal(scenario.signalingCount(), 1);
  assert.equal(timers.delays().includes(2_000), false);
  assert.equal(timers.delays().includes(20_000), false);
  assert.equal(peer.listenerCount("icecandidate"), 0);
  await scenario.connection.close();
  assert.deepEqual(timers.delays(), []);
});

for (const [candidateType, addressKind] of [
  ["host", "lan-host.local"],
  ["host", "concealed-host.local"],
  ["srflx", "srflx.invalid"],
  ["relay", "relay.invalid"],
]) {
  test(`${candidateType} ${addressKind} candidate satisfies the current all-policy`, async () => {
    const scenario = createScenario();
    const { promise, peer } = await connectScenario(
      scenario,
      `p111_mode_${candidateType}_${addressKind}`
    );
    peer.emitCandidate(candidateFixture(candidateType, addressKind));
    assert.deepEqual(
      timers.delays().sort((a, b) => a - b),
      [2_000, 20_000, 30_000]
    );
    timers.fireDelay(2_000);
    await promise;

    assert.equal(scenario.ticketCount(), 1);
    assert.equal(scenario.signalingCount(), 1);
    assert.equal(scenario.signalingPayloads[0].candidates.length, 1);
    assert.equal(peer.iceGatheringState, "gathering");
    await scenario.connection.close();
    assert.deepEqual(timers.delays(), []);
  });
}

test("relay policy preserves a browser-emitted relay candidate", async () => {
  const scenario = createScenario({ iceTransportPolicy: "relay" });
  const { promise, peer } = await connectScenario(
    scenario,
    "p111_relay_policy"
  );
  peer.emitCandidate(candidateFixture("relay", "relay-policy.invalid"));
  timers.fireDelay(2_000);
  await promise;

  assert.equal(scenario.connection.iceTransportPolicy, "relay");
  assert.equal(scenario.signalingCount(), 1);
  await scenario.connection.close();
  assert.deepEqual(timers.delays(), []);
});

test("no usable candidate retains the full timeout and truthful failure mapping", async () => {
  const scenario = createScenario();
  const { promise, peer } = await connectScenario(
    scenario,
    "p111_no_candidate"
  );
  peer.emitCandidate({ candidate: "", sdpMid: "0" });
  assert.deepEqual(
    timers.delays().sort((a, b) => a - b),
    [20_000, 30_000]
  );
  timers.fireDelay(20_000);
  await assert.rejects(
    promise,
    (error) =>
      error.code === "managed_webrtc_browser_ice_gather_timeout" &&
      error.managedWebRtcStage === "browser_ice_gathering"
  );

  assert.equal(scenario.ticketCount(), 0);
  assert.equal(scenario.signalingCount(), 0);
  assert.equal(peer.closed, true);
  assert.equal(peer.listenerCount("icecandidate"), 0);
  assert.equal(peer.listenerCount("icegatheringstatechange"), 0);
  assert.deepEqual(timers.delays(), []);
  await scenario.connection.close();
});

test("candidate, complete, timeout and settle boundary resolves one outcome", async () => {
  const scenario = createScenario();
  const { promise, peer } = await connectScenario(
    scenario,
    "p111_boundary_race"
  );
  peer.emitCandidate(candidateFixture("srflx", "race.invalid"));
  const lateSettle = timers.takeDelay(2_000);
  const lateTimeout = timers.takeDelay(20_000);
  peer.iceGatheringState = "complete";
  peer.emit("icegatheringstatechange");
  lateSettle();
  lateTimeout();
  await promise;

  assert.equal(scenario.ticketCount(), 1);
  assert.equal(scenario.signalingCount(), 1);
  assert.deepEqual(timers.delays(), []);
  await scenario.connection.close();
});

test("cancellation tears down the attempt before ticket or signaling", async () => {
  const scenario = createScenario();
  const { promise, peer } = await connectScenario(
    scenario,
    "p111_cancelled_attempt"
  );
  peer.emitCandidate(candidateFixture("relay", "cancel.invalid"));
  await scenario.connection.closePeer("p111_cancel", { notifyHost: false });
  await assert.rejects(
    promise,
    (error) => error.code === "managed_webrtc_stale_connect_attempt"
  );

  assert.equal(scenario.ticketCount(), 0);
  assert.equal(scenario.signalingCount(), 0);
  assert.equal(peer.listenerCount("icecandidate"), 0);
  assert.equal(peer.listenerCount("icegatheringstatechange"), 0);
  assert.deepEqual(timers.delays(), []);
  await scenario.connection.close();
});

test("replacement immediately after readiness prevents ticket and signaling", async () => {
  const scenario = createScenario();
  const first = await connectScenario(
    scenario,
    "p111_immediate_pre_ticket_replacement"
  );
  const firstRejected = assert.rejects(
    first.promise,
    (error) => error.code === "managed_webrtc_stale_connect_attempt"
  );
  first.peer.emitCandidate(candidateFixture("srflx", "pre-ticket.invalid"));
  timers.fireDelay(2_000);
  await scenario.connection.closePeer("p111_pre_ticket_replaced", {
    notifyHost: false,
  });
  await firstRejected;

  assert.equal(scenario.ticketCount(), 0);
  assert.equal(scenario.signalingCount(), 0);
  assert.equal(first.peer.closed, true);
  assert.deepEqual(timers.delays(), []);
  await scenario.connection.close();
});

test("replacement during ticket wait prevents obsolete signaling", async () => {
  let releaseFirstTicket;
  const firstTicketRelease = new Promise((resolve) => {
    releaseFirstTicket = resolve;
  });
  let observeFirstTicket;
  const firstTicketObserved = new Promise((resolve) => {
    observeFirstTicket = resolve;
  });
  const ticketAttemptIds = [];
  const scenario = createScenario({
    ticketProvider: async ({ connectionAttemptId }, ticketCount) => {
      ticketAttemptIds.push(connectionAttemptId);
      if (ticketCount === 1) {
        observeFirstTicket();
        await firstTicketRelease;
      }
      return {
        credential: `p111-ticket-${ticketCount}`,
        client_authority_kind: "host_owner_browser",
      };
    },
  });
  const first = await connectScenario(scenario, "p111_ticket_wait_obsolete");
  first.peer.emitCandidate(candidateFixture("srflx", "ticket-wait.invalid"));
  timers.fireDelay(2_000);
  await firstTicketObserved;

  const firstRejected = assert.rejects(
    first.promise,
    (error) => error.code === "managed_webrtc_stale_connect_attempt"
  );
  const second = await connectScenario(scenario, "p111_ticket_wait_current");
  await waitFor(
    () =>
      second.peer.listenerCount("icecandidate") === 1 &&
      timers.delays().includes(20_000),
    "replacement attempt did not own its ICE readiness wait"
  );
  second.peer.emitCandidate(
    candidateFixture("relay", "ticket-current.invalid")
  );
  timers.fireDelay(2_000);
  await second.promise;
  releaseFirstTicket();
  await firstRejected;

  assert.equal(scenario.ticketCount(), 2);
  assert.equal(scenario.signalingCount(), 1);
  assert.equal(scenario.signalingPayloads.length, 1);
  assert.equal(
    scenario.signalingPayloads[0].connection_attempt_id,
    ticketAttemptIds[1]
  );
  assert.notEqual(ticketAttemptIds[0], ticketAttemptIds[1]);
  assert.equal(first.peer.closed, true);
  assert.equal(second.peer.closed, false);
  assert.deepEqual(timers.delays(), []);
  await scenario.connection.close();
});

test("a replacement attempt owns readiness and obsolete callbacks stay inert", async () => {
  const scenario = createScenario();
  const first = await connectScenario(scenario, "p111_obsolete_first");
  const firstRejected = assert.rejects(
    first.promise,
    (error) => error.code === "managed_webrtc_stale_connect_attempt"
  );
  first.peer.emitCandidate(candidateFixture("srflx", "obsolete.invalid"));
  const lateFirstSettle = timers.takeDelay(2_000);
  const secondPromise = scenario.connection.connectWebRtc({
    reconciliationEpoch: 0,
    lifecycleReason: "p111_current_second",
  });
  await waitFor(
    () => scenario.peers.length === 2 && scenario.peers[1].localDescription,
    "replacement attempt did not install its offer"
  );
  const secondPeer = scenario.peers[1];
  secondPeer.emitCandidate(candidateFixture("relay", "current.invalid"));
  lateFirstSettle();
  timers.fireDelay(2_000);

  await firstRejected;
  await secondPromise;
  assert.equal(scenario.ticketCount(), 1);
  assert.equal(scenario.signalingCount(), 1);
  assert.equal(first.peer.closed, true);
  assert.equal(secondPeer.closed, false);
  assert.deepEqual(timers.delays(), []);
  await scenario.connection.close();
});

test("ticket and signaling failures retain their existing stage codes", async () => {
  for (const [options, expectedCode, expectedStage] of [
    [
      { ticketFailure: true },
      "managed_webrtc_browser_ticket_failed",
      "browser_ticket",
    ],
    [
      { signalingFailure: true },
      "managed_webrtc_signaling_exchange_failed",
      "signaling_exchange",
    ],
  ]) {
    const scenario = createScenario(options);
    const { promise, peer } = await connectScenario(
      scenario,
      `p111_failure_${expectedStage}`
    );
    peer.emitCandidate(candidateFixture("relay", `${expectedStage}.invalid`));
    timers.fireDelay(2_000);
    await assert.rejects(
      promise,
      (error) =>
        error.code === expectedCode &&
        error.managedWebRtcStage === expectedStage
    );
    assert.equal(peer.closed, true);
    assert.deepEqual(timers.delays(), []);
    await scenario.connection.close();
  }
});

test("diagnostics never retain candidate, SDP, address or credential material", async () => {
  const diagnostics = [];
  const scenario = createScenario({ diagnostics });
  const { promise, peer } = await connectScenario(
    scenario,
    "p111_diagnostic_privacy"
  );
  const privateCandidateSentinel = "candidate-private-material.invalid";
  peer.emitCandidate(candidateFixture("relay", privateCandidateSentinel));
  timers.fireDelay(2_000);
  await promise;

  const serializedDiagnostics = JSON.stringify(diagnostics);
  for (const forbidden of [
    privateCandidateSentinel,
    "candidate:p111",
    "a=fingerprint",
    "p111-ticket",
  ]) {
    assert.equal(serializedDiagnostics.includes(forbidden), false);
  }
  assert.equal(scenario.ticketCount(), 1);
  assert.equal(scenario.signalingCount(), 1);
  await scenario.connection.close();
  assert.deepEqual(timers.delays(), []);
});
