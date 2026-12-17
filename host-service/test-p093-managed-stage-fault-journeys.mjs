// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const listeners = new Map();
const documentListeners = new Map();
const connectionListeners = new Map();
const localValues = new Map([["oysterun_token", "p093-bounded-test-token"]]);
const sessionValues = new Map();

globalThis.window = {
  location: {
    href: "https://h-abcdefghijklmnop.tunnel.oysterun.com/app/sessions",
    origin: "https://h-abcdefghijklmnop.tunnel.oysterun.com",
  },
};
globalThis.document = {
  visibilityState: "visible",
  addEventListener(name, listener) {
    documentListeners.set(name, listener);
  },
  removeEventListener(name, listener) {
    if (documentListeners.get(name) === listener) documentListeners.delete(name);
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
globalThis.addEventListener = (name, listener) => listeners.set(name, listener);
globalThis.removeEventListener = (name, listener) => {
  if (listeners.get(name) === listener) listeners.delete(name);
};
globalThis.localStorage = {
  getItem(key) {
    return localValues.get(key) ?? null;
  },
  setItem(key, value) {
    localValues.set(key, String(value));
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

const { ManagedHostBrowserConnection } = await import(
  "../dev/client/connectivity/managed-host-browser.mjs"
);

const fingerprint = Array.from({ length: 32 }, () => "00").join(":");
const configuration = {
  status: "managed_webrtc_available",
  transport_contract: "oysterun.managed_webrtc.v1",
  transport_protocol_version: 1,
  ice_transport_policy: "all",
  ice_servers: [],
};

class MockDataChannel {
  constructor({ label, open }) {
    this.label = label;
    this.binaryType = "arraybuffer";
    this.readyState = open ? "open" : "connecting";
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
  constructor(mode) {
    this.mode = mode;
    this.iceGatheringState = mode === "ice_never_completes" ? "gathering" : "complete";
    this.connectionState = mode === "channels_never_open" ? "connected" : "connected";
    this.iceConnectionState = "connected";
    this.localDescription = null;
    this.listeners = new Map();
    this.channels = [];
  }

  createDataChannel(label) {
    const channel = new MockDataChannel({
      label,
      open: this.mode !== "channels_never_open",
    });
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
    if (this.mode !== "ice_never_completes") {
      this.listeners.get("icecandidate")?.({
        candidate: {
          candidate:
            "candidate:p093 1 udp 2122260223 healthy.invalid 44444 typ host",
          sdpMid: "0",
        },
      });
    }
  }

  async setRemoteDescription() {}

  async addIceCandidate() {}

  addEventListener(name, listener) {
    this.listeners.set(name, listener);
  }

  removeEventListener(name, listener) {
    if (this.listeners.get(name) === listener) this.listeners.delete(name);
  }

  close() {
    this.connectionState = "closed";
    for (const channel of this.channels) channel.close();
  }
}

function boundedDiagnostics(entries) {
  const fields = [
    "event_type",
    "stage",
    "error_code",
    "stage_duration_ms",
    "selected_path",
    "lifecycle_reason",
  ];
  return entries.map((entry) =>
    Object.fromEntries(
      fields
        .filter((field) => entry[field] !== undefined)
        .map((field) => [field, entry[field]])
    )
  );
}

async function runJourney({ id, peerMode, signalingDelayMs = 0, expectedError = null }) {
  globalThis.RTCPeerConnection = function RTCPeerConnection() {
    return new MockPeerConnection(peerMode);
  };
  const diagnostics = [];
  const fetchImpl = async (input) => {
    const pathname = new URL(input).pathname;
    if (pathname.endsWith("/configuration")) return Response.json(configuration);
    if (pathname.endsWith("/connect")) {
      if (signalingDelayMs > 0) {
        await new Promise((resolveWait) => setTimeout(resolveWait, signalingDelayMs));
      }
      return Response.json({
        connection_id: "p093-bounded-connection",
        answer: { type: "answer", sdp: "v=0\r\n" },
        candidates: [],
      });
    }
    return Response.json({ status: "ok" });
  };
  const connection = new ManagedHostBrowserConnection({
    fetchImpl,
    diagnostic: (entry) => diagnostics.push(entry),
    ticketProvider: async () => ({
      credential: "p093-bounded-ticket",
      client_authority_kind: "host_owner_browser",
    }),
  });
  const startedAt = Date.now();
  let observedError = null;
  try {
    await connection.connectWebRtc({
      reconciliationEpoch: 0,
      lifecycleReason: `p093_${id}`,
    });
  } catch (error) {
    observedError = error;
  }
  const durationMs = Date.now() - startedAt;
  if (expectedError) {
    assert.equal(observedError?.code, expectedError);
  } else {
    assert.equal(observedError, null);
  }
  const status = connection.status();
  assert.equal(status.last_request_failed, false);
  assert.equal(status.connection_state, "connected");
  assert.equal(
    diagnostics.some((entry) => entry.event_type === "matrix_sync_state_changed"),
    false
  );
  await connection.close();
  return {
    id,
    duration_ms: durationMs,
    expected_error: expectedError,
    observed_error: observedError?.code ?? null,
    connection_state_after_stage: status.connection_state,
    last_request_failed_after_stage: status.last_request_failed,
    selected_path_after_stage: status.active_path_kind,
    matrix_sync_state_transition_count: 0,
    diagnostics: boundedDiagnostics(diagnostics),
  };
}

const results = [];
results.push(
  await runJourney({
    id: "R5_browser_ice_unreachable",
    peerMode: "ice_never_completes",
    expectedError: "managed_webrtc_browser_ice_gather_timeout",
  })
);
results.push(
  await runJourney({
    id: "R6_signaling_delayed_after_ice",
    peerMode: "healthy",
    signalingDelayMs: 800,
  })
);
results.push(
  await runJourney({
    id: "R7_datachannels_never_open",
    peerMode: "channels_never_open",
    expectedError: "managed_webrtc_datachannel_open_timeout",
  })
);

assert.ok(results[0].duration_ms >= 19_000);
assert.ok(results[1].duration_ms >= 700);
assert.ok(results[2].duration_ms >= 19_000);

const outputIndex = process.argv.indexOf("--output");
if (outputIndex >= 0) {
  const outputPath = resolve(process.argv[outputIndex + 1]);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(
    outputPath,
    `${JSON.stringify(
      {
        contract: "p093_managed_stage_fault_journeys_v1",
        candidate: process.env.P093_CANDIDATE_SHA || "unset",
        results,
      },
      null,
      2
    )}\n`,
    { mode: 0o600 }
  );
}

console.log("P093 R5-R7 managed stage fault journeys passed");
