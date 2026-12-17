// P676 (Owner 2026-11-25): a Session-data request that times out on the
// current WebRTC connection rebuilds it only on real loss. Two real
// node-datachannel peers (the Host's libdatachannel) and the product
// OysterunWebRtcLogicalTransport talk through a UDP shaper that adds one-way
// delay, a bottleneck rate and a drop-tail queue (method of the readiness
// connection recovery investigation).
// The 5 s Session-data limit is unchanged; at that point the browser runs
// decideAfterRequestTimeout, as managed-host-browser.mjs does.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import dgram from "node:dgram";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { adaptNodeDataChannel } from "./connectivity/data-channel-adapter.mjs";
import { createNodeWebRtcPeer, shutdownNodeWebRtcRuntime } from "./connectivity/node-webrtc-runtime.mjs";
import * as logical from "./connectivity/webrtc-logical-transport.mjs";

const { OysterunWebRtcLogicalTransport } = logical;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => performance.now();
const SESSION_DATA_TIMEOUT_MS = 5_000; // OysterunHostClient readOysterunSessionDataBatch

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const address of list || []) if (address.family === "IPv4" && !address.internal) return address.address;
  }
  return null;
}

function shapedLink({ rateBps, delayMs, queueBytes, send }) {
  let nextFree = 0;
  let blackhole = false;
  return {
    push(message) {
      if (blackhole) return;
      const t = now();
      if (!rateBps) { setTimeout(() => send(message), delayMs); return; }
      const backlogBytes = Math.max(0, nextFree - t) * rateBps / 1000;
      if (backlogBytes + message.length > queueBytes) return;
      nextFree = Math.max(t, nextFree) + (message.length * 1000) / rateBps;
      setTimeout(() => send(message), nextFree - t + delayMs);
    },
    setBlackhole(value) { blackhole = value; },
  };
}

async function createShaper(profile, hostAddress) {
  const a = dgram.createSocket("udp4");
  const b = dgram.createSocket("udp4");
  await new Promise((done) => a.bind(0, "0.0.0.0", done));
  await new Promise((done) => b.bind(0, "0.0.0.0", done));
  let clientAddress = null;
  let closed = false;
  const toHost = shapedLink({ ...profile.up, send: (m) => { if (!closed) b.send(m, hostAddress.port, hostAddress.address); } });
  const toClient = shapedLink({ ...profile.down, send: (m) => { if (!closed && clientAddress) a.send(m, clientAddress.port, clientAddress.address); } });
  a.on("message", (m, rinfo) => { clientAddress = rinfo; toHost.push(m); });
  b.on("message", (m, rinfo) => { if (rinfo.port === hostAddress.port && rinfo.address === hostAddress.address) toClient.push(m); });
  return {
    port: a.address().port,
    setBlackhole(value) { toHost.setBlackhole(value); toClient.setBlackhole(value); },
    close() { closed = true; a.close(); b.close(); },
  };
}

const PROFILES = {
  lan: { rtt: 4, up: { rateBps: 0, delayMs: 1 }, down: { rateBps: 0, delayMs: 1 } },
  stun_4g: { rtt: 60, up: { rateBps: 1_000_000, delayMs: 30, queueBytes: 256_000 }, down: { rateBps: 1_500_000, delayMs: 30, queueBytes: 256_000 } },
  turn_corp: { rtt: 150, up: { rateBps: 500_000, delayMs: 75, queueBytes: 256_000 }, down: { rateBps: 800_000, delayMs: 75, queueBytes: 256_000 } },
};

async function connect(t, profileName) {
  const lan = lanAddress();
  const profile = PROFILES[profileName];
  const client = createNodeWebRtcPeer({ peerName: "p676-client" });
  const host = createNodeWebRtcPeer({ peerName: "p676-host" });
  let shaper = null;
  client.onLocalDescription((d) => host.setRemoteDescription(d));
  host.onLocalDescription((d) => client.setRemoteDescription(d));
  // The client's candidates never reach the Host: every packet crosses the shaper.
  client.onLocalCandidate(() => {});
  host.onLocalCandidate(async ({ candidate, mid }) => {
    const match = /candidate:\S+ 1 UDP \d+ (\S+) (\d+) typ host/i.exec(candidate);
    if (!match || match[1] !== lan || shaper) return;
    shaper = await createShaper(profile, { address: match[1], port: Number(match[2]) });
    client.addRemoteCandidate({ candidate: candidate.replace(`${match[1]} ${match[2]} typ host`, `${lan} ${shaper.port} typ host`), mid });
  });
  const clientChannels = Object.fromEntries(["control", "events", "bulk"].map((name) =>
    [name, adaptNodeDataChannel(client.createOrderedDataChannel(name))]));
  const hostChannels = {};
  host.onDataChannel((channel) => { const adapted = adaptNodeDataChannel(channel); hostChannels[adapted.label] = adapted; });
  const deadline = Date.now() + 20_000;
  while (!["control", "events", "bulk"].every((n) => clientChannels[n].isOpen() && hostChannels[n]?.isOpen())) {
    if (Date.now() > deadline) throw new Error("peers did not connect through the shaper");
    await sleep(20);
  }
  const clientT = new OysterunWebRtcLogicalTransport({ channels: clientChannels, timeoutMs: 120_000 });
  const hostT = new OysterunWebRtcLogicalTransport({ channels: hostChannels, timeoutMs: 120_000 });
  t.after(async () => {
    try { client.close(); } catch {}
    try { host.close(); } catch {}
    shaper?.close();
    await sleep(200);
  });
  return { clientT, hostT, shaper: () => shaper, rtt: profile.rtt };
}

// One Session switch: a large history request, then 150 ms later the small
// Session-list request that the 5 s limit covers.
async function sessionSwitch(t, { profile, historyBytes = 0, previews = "normal", legacyHost = false }) {
  const conn = await connect(t, profile);
  const history = randomBytes(historyBytes);
  conn.hostT.onRequest(async (request) => {
    if (request.path === "/history") return { status: 200, headers: { "content-type": "application/octet-stream" }, body_encoding: "bytes", body: history };
    if (request.path === "/sessions/previews") {
      if (previews === "stuck") return new Promise(() => {});
      if (previews === "slow") await sleep(8_000);
      return { status: 200, body: { rows: [] } };
    }
    if (request.path === "/health") return { status: 200, body: { ok: true } };
    return { status: 404, body: {} }; // a pre-P676 Host's HTTP answer to the status path
  });
  if (legacyHost) {
    // A Host from before P676: its transport has no status answer, so the probe
    // reaches the HTTP handler like any request.
    conn.hostT.answerRequestStatus = (requestId, request) => conn.hostT.handleIncomingRequest(requestId, request);
  }
  if (previews === "lost") {
    // P599 (2026-11-22) reproduction: the Session-data request never reaches the
    // Host handler, while every other request is answered.
    const original = conn.hostT.handleIncomingRequest.bind(conn.hostT);
    conn.hostT.handleIncomingRequest = (id, request) => request?.path === "/sessions/previews" ? Promise.resolve() : original(id, request);
  }
  await conn.clientT.request({ method: "GET", path: "/health", headers: {} }, { timeoutMs: 10_000 });
  const t0 = now();
  let historyDoneAt = null;
  if (historyBytes > 0) {
    void conn.clientT.request({ method: "GET", path: "/history", headers: {} }, { timeoutMs: 120_000 })
      .then(() => { historyDoneAt = now(); }, () => {});
  }
  await sleep(150);
  if (previews === "dead") conn.shaper().setBlackhole(true);
  const smallId = `p676small${Math.floor(Math.random() * 1e9)}`;
  let smallDone = false;
  void conn.clientT.request({ method: "GET", path: "/sessions/previews", headers: {} }, { timeoutMs: 120_000, requestId: smallId })
    .then(() => { smallDone = true; }, () => {});
  const t1 = now();
  while (!smallDone && now() - t1 < SESSION_DATA_TIMEOUT_MS) await sleep(20);
  if (smallDone) return { timedOut: false };
  const decision = await logical.decideAfterRequestTimeout(conn.clientT, [smallId], { rttMs: conn.rtt });
  const decidedAt = now();
  return { timedOut: true, ...decision, sinceSmallMs: Math.round(decidedAt - t1), historyDoneAt, decidedAt, t0 };
}

test("P676 decision limits scale with the measured RTT", () => {
  assert.deepEqual(logical.requestTimeoutDecisionLimits(4), { silenceMs: 2_000, probeTimeoutMs: 1_500 });
  assert.deepEqual(logical.requestTimeoutDecisionLimits(150), { silenceMs: 2_000, probeTimeoutMs: 1_500 });
  assert.deepEqual(logical.requestTimeoutDecisionLimits(400), { silenceMs: 3_200, probeTimeoutMs: 2_400 });
  assert.deepEqual(logical.requestTimeoutDecisionLimits(null), { silenceMs: 2_000, probeTimeoutMs: 1_500 });
});

test("P676 slow but alive: a large history ahead of the Session list on a TURN path keeps the connection", async (t) => {
  const result = await sessionSwitch(t, { profile: "turn_corp", historyBytes: 6 * 1024 * 1024 });
  assert.equal(result.timedOut, true, "the current 5 s rule would have rebuilt here");
  assert.match(result.decision, /^keep_/, JSON.stringify(result));
});

test("P676 Host slow on this request: kept, no rebuild", async (t) => {
  const result = await sessionSwitch(t, { profile: "lan", previews: "slow" });
  assert.equal(result.decision, "keep_host_working", JSON.stringify(result));
});

test("P676 Host stuck on this request: kept (a rebuild would not help)", async (t) => {
  const result = await sessionSwitch(t, { profile: "lan", previews: "stuck" });
  assert.equal(result.decision, "keep_host_working", JSON.stringify(result));
});

test("P676 request lost on this connection (2026-11-22 case): rebuilt within 6 s of the request", async (t) => {
  const result = await sessionSwitch(t, { profile: "lan", previews: "lost" });
  assert.equal(result.decision, "rebuild_request_lost", JSON.stringify(result));
  assert.ok(result.sinceSmallMs <= 6_000, JSON.stringify(result));
});

test("P676 request lost behind a large transfer: rebuilt within 1 s after the transfer", async (t) => {
  // 6 MB on the TURN profile takes about 9 s, so it is still in flight at the 5 s limit.
  const result = await sessionSwitch(t, { profile: "turn_corp", historyBytes: 6 * 1024 * 1024, previews: "lost" });
  assert.equal(result.decision, "rebuild_request_lost", JSON.stringify(result));
  assert.ok(result.historyDoneAt !== null && result.sinceSmallMs > SESSION_DATA_TIMEOUT_MS + 500,
    `the transfer must outlast the timeout: ${JSON.stringify(result)}`);
  const afterTransfer = result.decidedAt - result.historyDoneAt;
  assert.ok(afterTransfer <= 1_000, JSON.stringify({ ...result, afterTransfer }));
});

test("P676 dead connection (every packet dropped): rebuilt within 7 s of the request", async (t) => {
  const result = await sessionSwitch(t, { profile: "lan", previews: "dead" });
  assert.equal(result.decision, "rebuild_dead", JSON.stringify(result));
  assert.ok(result.sinceSmallMs <= 7_000, JSON.stringify(result));
});

test("P676 Host before P676: the probe gets the HTTP 404 and the P599 rebuild stays", async (t) => {
  const result = await sessionSwitch(t, { profile: "lan", previews: "stuck", legacyHost: true });
  assert.equal(result.decision, "rebuild_legacy_host", JSON.stringify(result));
});

// P676 scope correction 1 (2026-11-29): a WebRTC request failed during a Session
// switch; the P463 /health probe (2 s) is sent while a large first page is still
// on its way, as in the walk recheck (4G-like throttle, 2.5-3.2 MB first pages).
const HEALTH_PROBE_TIMEOUT_MS = 2_000; // managed-host-browser.mjs MANAGED_HEALTH_PROBE_TIMEOUT_MS

async function requestFailedProbe(t, { profile, historyBytes = 0, dead = false }) {
  const conn = await connect(t, profile);
  const history = randomBytes(historyBytes);
  conn.hostT.onRequest(async (request) => {
    if (request.path === "/history") return { status: 200, headers: { "content-type": "application/octet-stream" }, body_encoding: "bytes", body: history };
    if (request.path === "/health") return { status: 200, body: { ok: true } };
    return { status: 404, body: {} };
  });
  await conn.clientT.request({ method: "GET", path: "/health", headers: {} }, { timeoutMs: 10_000 });
  let historyDoneAt = null;
  if (historyBytes > 0) {
    void conn.clientT.request({ method: "GET", path: "/history", headers: {} }, { timeoutMs: 120_000 })
      .then(() => { historyDoneAt = now(); }, () => {});
    await sleep(1_000); // the large response is flowing when the other request fails
  }
  if (dead) conn.shaper().setBlackhole(true);
  // Side by side: the old probe alone, as P463 runs it (does /health answer
  // within 2 s?), and the new decision.
  const t1 = now();
  const [plainAnswered, decision] = await Promise.all([
    conn.clientT.request({ method: "GET", path: "/health", headers: {} }, { timeoutMs: HEALTH_PROBE_TIMEOUT_MS }).then(() => true, () => false),
    logical.decideAfterHealthProbe(conn.clientT, { probeTimeoutMs: HEALTH_PROBE_TIMEOUT_MS, rttMs: conn.rtt }),
  ]);
  return { ...decision, plainAnswered, sinceProbeMs: Math.round(now() - t1), historyDoneAt, decidedAt: now() };
}

test("P676 correction 1: request failed while an 8 MB first page flows on a 4G path -> no rebuild", async (t) => {
  // 8 MB at about 1.5 MB/s: still about 4 s to go when the probe is sent.
  const result = await requestFailedProbe(t, { profile: "stun_4g", historyBytes: 8 * 1024 * 1024 });
  assert.equal(result.plainAnswered, false, `the P463 2 s probe alone would have rebuilt here: ${JSON.stringify(result)}`);
  assert.equal(result.decision, "keep_progress", JSON.stringify(result));
  assert.ok(result.waited_ms > HEALTH_PROBE_TIMEOUT_MS, JSON.stringify(result));
  assert.ok(result.historyDoneAt !== null && result.decidedAt - result.historyDoneAt <= 1_000, JSON.stringify(result));
});

test("P676 correction 1: request failed while a 6 MB first page flows on a TURN path -> no rebuild", async (t) => {
  const result = await requestFailedProbe(t, { profile: "turn_corp", historyBytes: 6 * 1024 * 1024 });
  assert.equal(result.plainAnswered, false, JSON.stringify(result));
  assert.equal(result.decision, "keep_progress", JSON.stringify(result));
});

test("P676 correction 1: request failed on an idle healthy connection -> /health answers, kept", async (t) => {
  const result = await requestFailedProbe(t, { profile: "stun_4g" });
  assert.equal(result.decision, "health_answered", JSON.stringify(result));
  assert.ok(result.waited_ms < HEALTH_PROBE_TIMEOUT_MS, JSON.stringify(result));
});

test("P676 correction 1: request failed and no data arrives (dead path) -> rebuilt within the old 2 s probe timing", async (t) => {
  const result = await requestFailedProbe(t, { profile: "lan", dead: true });
  assert.equal(result.decision, "rebuild_dead", JSON.stringify(result));
  assert.ok(result.sinceProbeMs <= HEALTH_PROBE_TIMEOUT_MS + 300, JSON.stringify(result));
});

test("P676 correction 1: the connection dies during a large transfer -> rebuilt about 2 s after data stops", async (t) => {
  const conn = await connect(t, "stun_4g");
  const history = randomBytes(6 * 1024 * 1024);
  conn.hostT.onRequest(async (request) => request.path === "/history"
    ? { status: 200, headers: {}, body_encoding: "bytes", body: history }
    : { status: 200, body: { ok: true } });
  const historyDone = conn.clientT.request({ method: "GET", path: "/history", headers: {} }, { timeoutMs: 120_000 }).catch(() => {});
  await sleep(1_000);
  const t1 = now();
  setTimeout(() => conn.shaper().setBlackhole(true), 1_500);
  const result = await logical.decideAfterHealthProbe(conn.clientT, { probeTimeoutMs: HEALTH_PROBE_TIMEOUT_MS, rttMs: conn.rtt });
  const sinceDeathMs = Math.round(now() - t1 - 1_500);
  assert.equal(result.decision, "rebuild_dead", JSON.stringify(result));
  assert.ok(result.waited_ms > HEALTH_PROBE_TIMEOUT_MS, `data was still flowing at the 2 s limit: ${JSON.stringify(result)}`);
  assert.ok(sinceDeathMs <= 2_000 + 500, JSON.stringify({ ...result, sinceDeathMs }));
  // Let the Host finish its send before the peers close (no late rejection).
  conn.shaper().setBlackhole(false);
  await Promise.race([historyDone, sleep(60_000)]);
});

test("P676 the browser client decides before rebuilding and records each decision", () => {
  const source = readFileSync(new URL("../dev/client/connectivity/managed-host-browser.mjs", import.meta.url), "utf8");
  assert.match(source, /void this\.decideAfterSessionDataTimeout\(carryingPeer, requestId\);/);
  assert.doesNotMatch(source, /=== this\.peer\) \{\s*this\.rebuildAfterSessionDataTimeout\(carryingPeer\);/);
  const block = source.slice(source.indexOf("async decideAfterSessionDataTimeout("), source.indexOf("rebuildAfterSessionDataTimeout(peer, {"));
  assert.match(block, /decideAfterRequestTimeout\(transport, \[requestId\], \{ rttMs \}\)/);
  assert.match(block, /result: rebuild \? "restart" : "preserved",\s*decision: result\.decision,/);
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const fields = server.slice(server.indexOf("const MANAGED_WEBRTC_LOG_FIELDS"), server.indexOf("]);", server.indexOf("const MANAGED_WEBRTC_LOG_FIELDS")));
  for (const field of ['"decision"', '"rtt_ms"', '"duration_ms"', '"peer_created_ms"', '"answer_description_ms"', '"ice_gathering_ms"']) {
    assert.ok(fields.includes(field), field);
  }
});

test.after(() => shutdownNodeWebRtcRuntime());
