// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "@playwright/test";
import { adaptNodeDataChannel } from "./connectivity/data-channel-adapter.mjs";
import {
  createNodeWebRtcPeer,
  getNodeWebRtcRuntimeStatus,
  shutdownNodeWebRtcRuntime,
} from "./connectivity/node-webrtc-runtime.mjs";
import {
  classifySelectedPath,
  sanitizeSelectedCandidatePair,
} from "./connectivity/webrtc-signaling-service.mjs";
import { assertManualTurnTargetAllowed } from "./connectivity/cloud-isolation-guard.mjs";

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitUntil(predicate, message, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(20);
  }
  throw new Error(message);
}

function compactFingerprint(value) {
  return value.replaceAll(":", "").trim().toLowerCase();
}

async function main() {
  const configuredBrowser = process.env.OYSTERUN_P037_BROWSER_BIN;
  const macChrome =
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const executablePath =
    configuredBrowser || (existsSync(macChrome) ? macChrome : undefined);
  const turnHost = process.env.OYSTERUN_P037_TURN_HOST;
  const turnPort = Number(process.env.OYSTERUN_P037_TURN_PORT || 3478);
  const turnTransport = process.env.OYSTERUN_P037_TURN_TRANSPORT || "udp";
  const nodeTurnPort = Number(
    process.env.OYSTERUN_P037_NODE_TURN_PORT || turnPort
  );
  const nodeTurnTransport =
    process.env.OYSTERUN_P037_NODE_TURN_TRANSPORT || turnTransport;
  const turnUsername = process.env.OYSTERUN_P037_TURN_USERNAME;
  const turnPassword = process.env.OYSTERUN_P037_TURN_PASSWORD;
  const useTurn = Boolean(turnHost);
  if (
    useTurn &&
    (!turnUsername ||
      !turnPassword ||
      !["udp", "tls"].includes(turnTransport) ||
      !["udp", "tls"].includes(nodeTurnTransport) ||
      !Number.isInteger(turnPort) ||
      turnPort < 1 ||
      turnPort > 65535 ||
      !Number.isInteger(nodeTurnPort) ||
      nodeTurnPort < 1 ||
      nodeTurnPort > 65535)
  ) {
    throw new Error("TURN interop requires valid Host, Port, Username, and Password");
  }
  if (useTurn) {
    await assertManualTurnTargetAllowed({
      turnHost,
      source: "test-p037-webrtc-browser-interop",
    });
  }
  const browserPeerConfig = useTurn
    ? {
        iceServers: [
          {
            urls:
              turnTransport === "tls"
                ? `turns:${turnHost}:${turnPort}?transport=tcp`
                : `turn:${turnHost}:${turnPort}?transport=udp`,
            username: turnUsername,
            credential: turnPassword,
          },
        ],
        iceTransportPolicy: "relay",
      }
    : {};
  const nodePeerOptions = useTurn
    ? {
        iceServers: [
          {
            hostname: turnHost,
            port: nodeTurnPort,
            username: turnUsername,
            password: turnPassword,
            relayType: nodeTurnTransport === "tls" ? "TurnTls" : "TurnUdp",
          },
        ],
        config: { iceTransportPolicy: "relay" },
      }
    : {};
  const browser = await chromium.launch({ headless: true, executablePath });
  const page = await browser.newPage();
  let peer = null;
  let nodeHasRemoteDescription = false;
  let pendingBrowserCandidates = [];
  let nodeLocalCandidates = [];
  let nodeDiagnostics = [];
  let nodeLogs = [];
  let signalingFailure = null;

  try {
    await page.exposeFunction("p037DescriptionToNode", async (description) => {
      peer.setRemoteDescription(description);
      nodeHasRemoteDescription = true;
      for (const candidate of pendingBrowserCandidates.splice(0)) {
        peer.addRemoteCandidate(candidate);
      }
    });
    await page.exposeFunction("p037CandidateToNode", async (candidate) => {
      if (!nodeHasRemoteDescription) {
        pendingBrowserCandidates.push(candidate);
        return;
      }
      peer.addRemoteCandidate(candidate);
    });
    await page.goto("about:blank");
    await page.evaluate((peerConfig) => {
      window.p037PeerConfig = peerConfig;
      window.p037CreatePeer = () => {
        window.p037?.pc?.close();
        const state = {
          pc: new RTCPeerConnection(window.p037PeerConfig),
          channels: {},
          messages: { control: [], events: [], bulk: [] },
          pendingCandidates: [],
          localCandidates: [],
          iceCandidateErrors: [],
        };
        window.p037 = state;
        state.pc.addEventListener("icecandidate", (event) => {
          if (!event.candidate) return;
          state.localCandidates.push(event.candidate.candidate);
          void window.p037CandidateToNode({
            candidate: event.candidate.candidate,
            mid: event.candidate.sdpMid || "0",
          });
        });
        state.pc.addEventListener("icecandidateerror", (event) => {
          state.iceCandidateErrors.push({
            error_code: event.errorCode,
            error_text: event.errorText,
            url: event.url,
          });
        });
        state.pc.addEventListener("datachannel", (event) => {
          const channel = event.channel;
          channel.binaryType = "arraybuffer";
          state.channels[channel.label] = channel;
          channel.addEventListener("message", (message) => {
            state.messages[channel.label].push(
              Array.from(new Uint8Array(message.data))
            );
          });
        });
      };
      window.p037AcceptNodeDescription = async ({ sdp, type }) => {
        const state = window.p037;
        await state.pc.setRemoteDescription({ sdp, type });
        for (const candidate of state.pendingCandidates.splice(0)) {
          await state.pc.addIceCandidate(candidate);
        }
        if (type === "offer") {
          const answer = await state.pc.createAnswer();
          await state.pc.setLocalDescription(answer);
          await window.p037DescriptionToNode({
            sdp: state.pc.localDescription.sdp,
            type: state.pc.localDescription.type,
          });
        }
      };
      window.p037AcceptNodeCandidate = async ({ candidate, mid }) => {
        const state = window.p037;
        const value = { candidate, sdpMid: mid };
        if (!state.pc.remoteDescription) {
          state.pendingCandidates.push(value);
          return;
        }
        await state.pc.addIceCandidate(value);
      };
      window.p037CreatePeer();
    }, browserPeerConfig);

    function createConnectedNodeSide(index) {
      peer = createNodeWebRtcPeer({
        peerName: `p037-browser-interop-${index}`,
        ...nodePeerOptions,
        diagnostic: (event) => nodeDiagnostics.push(event),
        logger: (event) => nodeLogs.push(event),
      });
      peer.onLocalDescription((description) => {
        void page
          .evaluate(
            (value) => window.p037AcceptNodeDescription(value),
            description
          )
          .catch((error) => {
            signalingFailure = error;
          });
      });
      peer.onLocalCandidate((candidate) => {
        nodeLocalCandidates.push(candidate.candidate);
        void page
          .evaluate(
            (value) => window.p037AcceptNodeCandidate(value),
            candidate
          )
          .catch((error) => {
            signalingFailure = error;
          });
      });
      const rawChannels = {
        control: peer.createOrderedDataChannel("control"),
        events: peer.createOrderedDataChannel("events"),
        bulk: peer.createOrderedDataChannel("bulk"),
      };
      return {
        rawChannels,
        channels: Object.fromEntries(
          Object.entries(rawChannels).map(([name, channel]) => [
            name,
            adaptNodeDataChannel(channel),
          ])
        ),
      };
    }

    async function waitForConnection(channels) {
      try {
        await waitUntil(
          async () => {
            if (signalingFailure) throw signalingFailure;
            const browserReady = await page.evaluate(() =>
              ["control", "events", "bulk"].every(
                (name) => window.p037.channels[name]?.readyState === "open"
              )
            );
            return (
              peer.state() === "connected" &&
              browserReady &&
              Object.values(channels).every((channel) => channel.isOpen())
            );
          },
          "Browser and Node did not open all three DataChannels",
          useTurn ? 30_000 : 15_000
        );
      } catch (error) {
        const browserState = await page.evaluate(() => ({
          connection_state: window.p037.pc.connectionState,
          ice_connection_state: window.p037.pc.iceConnectionState,
          ice_gathering_state: window.p037.pc.iceGatheringState,
          signaling_state: window.p037.pc.signalingState,
          local_candidates: window.p037.localCandidates,
          ice_candidate_errors: window.p037.iceCandidateErrors,
          channels: Object.fromEntries(
            ["control", "events", "bulk"].map((name) => [
              name,
              window.p037.channels[name]?.readyState || "missing",
            ])
          ),
        }));
        error.message += `: ${JSON.stringify({
          node_peer_state: peer.state(),
          node_channels: Object.fromEntries(
            Object.entries(channels).map(([name, channel]) => [
              name,
              channel.isOpen() ? "open" : "not_open",
            ])
          ),
          selected_candidate_pair: peer.selectedCandidatePair(),
          node_local_candidates: nodeLocalCandidates,
          node_diagnostics: nodeDiagnostics,
          node_logs: nodeLogs,
          browser: browserState,
          signaling_failure: signalingFailure?.message || null,
        })}`;
        throw error;
      }
    }

    const encoder = new TextEncoder();
    const receivedByNode = { control: [], events: [], bulk: [] };
    let connection = createConnectedNodeSide(1);
    for (const [name, channel] of Object.entries(connection.channels)) {
      channel.onMessage((message) => receivedByNode[name].push([...message]));
    }
    await waitForConnection(connection.channels);
    const firstConnectionId = peer.connectionId;

    for (const name of ["control", "events", "bulk"]) {
      connection.channels[name].sendBinary(
        encoder.encode(`node-to-browser:${name}`)
      );
    }
    await page.evaluate(() => {
      const encoder = new TextEncoder();
      for (const name of ["control", "events", "bulk"]) {
        window.p037.channels[name].send(
          encoder.encode(`browser-to-node:${name}`)
        );
      }
    });
    await waitUntil(
      async () => {
        const browserCounts = await page.evaluate(() =>
          Object.fromEntries(
            Object.entries(window.p037.messages).map(([name, messages]) => [
              name,
              messages.length,
            ])
          )
        );
        return (
          Object.values(browserCounts).every((count) => count === 1) &&
          Object.values(receivedByNode).every((messages) => messages.length === 1)
        );
      },
      "Browser/Node three-channel messages were not delivered"
    );

    const browserLocalFingerprint = await page.evaluate(() => {
      const match = window.p037.pc.localDescription.sdp.match(
        /^a=fingerprint:sha-256 (.+)$/m
      );
      return match?.[1] || null;
    });
    assert.equal(
      compactFingerprint(browserLocalFingerprint),
      peer.remoteFingerprintSha256()
    );

    await page.evaluate(() => {
      for (const channel of Object.values(window.p037.channels)) channel.close();
      window.p037.pc.close();
      window.p037CreatePeer();
    });
    peer.close();
    await sleep(100);
    assert.equal(getNodeWebRtcRuntimeStatus().active_peer_count, 0);

    nodeHasRemoteDescription = false;
    pendingBrowserCandidates = [];
    nodeLocalCandidates = [];
    nodeDiagnostics = [];
    nodeLogs = [];
    signalingFailure = null;
    connection = createConnectedNodeSide(2);
    for (const [name, channel] of Object.entries(connection.channels)) {
      channel.onMessage((message) => receivedByNode[name].push([...message]));
    }
    await waitForConnection(connection.channels);
    assert.notEqual(peer.connectionId, firstConnectionId);
    assert.equal(getNodeWebRtcRuntimeStatus().active_peer_count, 1);

    connection.channels.control.sendBinary(
      encoder.encode("after-peer-replacement")
    );
    await page.evaluate(() => {
      window.p037.channels.control.send(
        new TextEncoder().encode("browser-after-peer-replacement")
      );
    });
    await waitUntil(
      async () =>
        (await page.evaluate(
          () => window.p037.messages.control.length === 1
        )) && receivedByNode.control.length === 2,
      "DataChannel did not deliver after PeerConnection replacement"
    );
    const selectedCandidatePair = peer.selectedCandidatePair();
    assert.ok(selectedCandidatePair, "ICE selected candidate pair is missing");
    const selectedPath = classifySelectedPath(selectedCandidatePair);
    if (useTurn) {
      assert.equal(selectedCandidatePair.local.type, "relay");
      assert.equal(selectedCandidatePair.remote.type, "relay");
      assert.ok(
        ["turn_udp", "turn_tcp_tls"].includes(selectedPath),
        `TURN interop selected unexpected path ${selectedPath}`
      );
    } else {
      assert.ok(
        ["lan", "ipv6", "stun_direct"].includes(selectedPath),
        `Direct interop selected unexpected path ${selectedPath}`
      );
    }

    process.stdout.write(
      `${JSON.stringify({
        status: "ok",
        browser: "chromium",
        host_library: "node-datachannel",
        transport_mode: useTurn
          ? `turn_browser_${turnTransport}_node_${nodeTurnTransport}`
          : "direct",
        data_channels: ["control", "events", "bulk"],
        browser_node_binary_delivery: true,
        dtls_fingerprint_bound: true,
        peer_replacement_restart: true,
        single_active_peer: true,
        selected_path: selectedPath,
        selected_candidate_pair:
          sanitizeSelectedCandidatePair(selectedCandidatePair),
      })}\n`
    );
  } finally {
    await page
      .evaluate(() => {
        for (const channel of Object.values(window.p037?.channels || {})) {
          channel.close();
        }
        window.p037?.pc?.close();
      })
      .catch(() => {});
    peer?.close();
    await browser.close();
    await sleep(100);
    shutdownNodeWebRtcRuntime();
  }
}

main().catch((error) => {
  process.stderr.write(`${error?.stack || error}\n`);
  process.exitCode = 1;
});
