import { randomUUID } from "node:crypto";
import {
  Audio,
  PeerConnection,
  cleanup,
  getLibraryVersion,
  initLogger,
  preload,
} from "node-datachannel";

const activePeers = new Map();
let initialized = false;

function emitDiagnostic(callback, event) {
  callback?.({
    schema: "oysterun.connectivity.webrtc_diagnostic.v1",
    at: new Date().toISOString(),
    ...event,
  });
}

function ensureRuntimeInitialized(logger) {
  if (initialized) return;
  preload();
  // The 0.32.3 type declares this callback optional, but the native binding
  // requires one. Keep that workaround at this adapter boundary.
  initLogger("Error", (level, message) => logger?.({ level, message }));
  initialized = true;
}

export function normalizeDtlsFingerprintSha256(fingerprint) {
  if (fingerprint?.algorithm !== "sha-256") {
    throw new Error("WebRTC peer must use a SHA-256 DTLS fingerprint");
  }
  const compact = String(fingerprint.value || "")
    .replaceAll(":", "")
    .trim()
    .toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(compact)) {
    throw new Error("WebRTC peer returned an invalid SHA-256 DTLS fingerprint");
  }
  return compact;
}

export function createNodeWebRtcPeer({
  peerName,
  iceServers = [],
  diagnostic,
  logger,
  config = {},
}) {
  if (typeof peerName !== "string" || !peerName.trim()) {
    throw new Error("peerName is required");
  }
  ensureRuntimeInitialized(logger);
  const connectionId = randomUUID();
  const peer = new PeerConnection(peerName.trim(), {
    iceServers,
    disableFingerprintVerification: false,
    ...config,
  });
  let closed = false;
  activePeers.set(connectionId, peer);

  peer.onStateChange((state) => {
    emitDiagnostic(diagnostic, {
      event_type: "peer_state_changed",
      connection_id: connectionId,
      state,
    });
    if (state === "closed") {
      activePeers.delete(connectionId);
    }
  });
  peer.onIceStateChange((state) => {
    emitDiagnostic(diagnostic, {
      event_type: "ice_state_changed",
      connection_id: connectionId,
      state,
    });
  });
  peer.onGatheringStateChange((state) => {
    emitDiagnostic(diagnostic, {
      event_type: "ice_gathering_state_changed",
      connection_id: connectionId,
      state,
    });
  });

  function close() {
    if (closed) return;
    closed = true;
    activePeers.delete(connectionId);
    peer.close();
    emitDiagnostic(diagnostic, {
      event_type: "peer_closed",
      connection_id: connectionId,
    });
  }

  return {
    connectionId,
    createOrderedDataChannel(label) {
      if (closed) throw new Error("WebRTC peer is closed");
      return peer.createDataChannel(label, { unordered: false });
    },
    onDataChannel(callback) {
      peer.onDataChannel(callback);
    },
    onLocalDescription(callback) {
      peer.onLocalDescription((sdp, type) => callback({ sdp, type }));
    },
    onLocalCandidate(callback) {
      peer.onLocalCandidate((candidate, mid) => callback({ candidate, mid }));
    },
    onGatheringStateChange(callback) {
      peer.onGatheringStateChange(callback);
    },
    setRemoteDescription({ sdp, type }) {
      peer.setRemoteDescription(sdp, type);
    },
    addRemoteCandidate({ candidate, mid }) {
      peer.addRemoteCandidate(candidate, mid);
    },
    localDescription() {
      return peer.localDescription();
    },
    remoteFingerprintSha256() {
      return normalizeDtlsFingerprintSha256(peer.remoteFingerprint());
    },
    selectedCandidatePair() {
      return peer.getSelectedCandidatePair();
    },
    state() {
      return peer.state();
    },
    iceState() {
      return peer.iceState();
    },
    gatheringState() {
      return peer.gatheringState();
    },
    signalingState() {
      return peer.signalingState();
    },
    stats() {
      return {
        bytes_sent: peer.bytesSent(),
        bytes_received: peer.bytesReceived(),
        rtt_ms: peer.rtt(),
        selected_candidate_pair: peer.getSelectedCandidatePair(),
      };
    },
    supportsFutureAudioTrack() {
      const audio = new Audio("oysterun-audio-probe", "SendRecv");
      return (
        typeof audio.addOpusCodec === "function" &&
        typeof peer.addTrack === "function"
      );
    },
    close,
  };
}

export function getNodeWebRtcRuntimeStatus() {
  return {
    initialized,
    library: "node-datachannel",
    binding_version: "0.32.3",
    native_library_version: initialized ? getLibraryVersion() : null,
    active_peer_count: activePeers.size,
  };
}

export function shutdownNodeWebRtcRuntime() {
  if (activePeers.size > 0) {
    throw new Error(
      `Cannot shut down node-datachannel with ${activePeers.size} active peer(s)`
    );
  }
  if (!initialized) return;
  cleanup();
  initialized = false;
}
