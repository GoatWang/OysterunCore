import { execFile } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";
import tls from "node:tls";
import { promisify } from "node:util";
import { buildCloudApiUrl, resolveCloudBackendStage, resolveCloudBackendUrl } from "../config.mjs";
import { listenerPin, LISTENER_AUDIENCE } from "../host-listener-identity.mjs";

const exec = promisify(execFile);
// The selected Host's identity contradicts this command: another Host owns the
// address, or a listener or saved login names a different Host. Retrying the
// same input cannot succeed.
export class HostIdentityError extends Error {}
const loopbacks = new Set(["127.0.0.1", "[::1]", "localhost"]);
export function isLoopback(origin) { return loopbacks.has(new URL(origin).hostname); }
export function hostOrigin(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("A Host address is required");
  const text = value.trim();
  const url = new URL(text);
  if (!["http:", "https:"].includes(url.protocol) || !/^https?:\/\/[^/?#\\\s@]+\/?$/i.test(text) || (url.protocol !== "https:" && !isLoopback(url.origin)))
    throw new Error("Specify a single HTTPS Host origin or an exact local listener");
  return url.origin;
}
// P852: Display/shareable link validation (sessions url, chat search open_url) accepts
// configured self-hosted fixed-IP http:// origins while hostOrigin() above keeps
// authenticated CLI transport strictly protected.
export function displayHostOrigin(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("A Host address is required");
  const text = value.trim();
  const url = new URL(text);
  if (!["http:", "https:"].includes(url.protocol) || !/^https?:\/\/[^/?#\\\s@]+\/?$/i.test(text)) {
    throw new Error("Specify a single HTTP or HTTPS Host origin");
  }
  return url.origin;
}
export const isManaged = origin => new URL(origin).hostname.endsWith(".tunnel.oysterun.com");
export const isPermanent = origin => /^https:\/\/h-[a-z2-7]{16}\.tunnel\.oysterun\.com$/.test(origin);

export function linuxListeners(rows, uid, family) {
  const local = family === 4 ? ["0100007F", "00000000"] : ["00000000000000000000000001000000", "0".repeat(32)];
  return rows.trim().split("\n").flatMap(line => {
    const fields = line.trim().split(/\s+/);
    const [address, port] = (fields[1] || "").split(":");
    if (fields[3] !== "0A" || Number(fields[7]) !== uid || !local.includes(address)) return [];
    return [`http://${family === 4 ? "127.0.0.1" : "[::1]"}:${parseInt(port, 16)}`];
  });
}
export function macListeners(rows, processes, uid) {
  const pids = new Set(processes.trim().split("\n").map(line => line.trim().split(/\s+/))
    .filter(([, owner]) => Number(owner) === uid).map(([pid]) => pid));
  return rows.split("\n").flatMap(line => {
    const fields = line.trim().split(/\s+/);
    const pid = line.match(/\s+[^\s:]*:(\d+)\s+[0-9a-f]+\s/i)?.[1];
    const local = fields[3]?.match(/^(127\.0\.0\.1|::1|\*)\.(\d+)$/);
    if (fields[5] !== "LISTEN" || !pids.has(pid) || !local) return [];
    const origins = [];
    if (local[1] !== "::1" && fields[0] !== "tcp6") origins.push("http://127.0.0.1:" + local[2]);
    if (local[1] !== "127.0.0.1" && fields[0].includes("6")) origins.push("http://[::1]:" + local[2]);
    return origins;
  });
}
export async function ownedListeners() {
  const uid = process.getuid?.();
  if (process.platform === "linux") {
    const [v4, v6] = await Promise.all([readFile("/proc/net/tcp", "utf8"),
      readFile("/proc/net/tcp6", "utf8").catch(e => { if (e.code !== "ENOENT") throw e; return ""; })]);
    return [...linuxListeners(v4, uid, 4), ...linuxListeners(v6, uid, 6)];
  }
  if (process.platform !== "darwin") return [];
  const args = { timeout: 1500, maxBuffer: 16 * 1024 * 1024 };
  const [sockets, processes] = await Promise.all([exec("/usr/sbin/netstat", ["-anv", "-p", "tcp"], args),
    exec("/bin/ps", ["-axo", "pid=,uid="], args)]);
  return macListeners(sockets.stdout, processes.stdout, uid);
}

// P726: a request that fails (refused, reset, timed out) means nothing answered yet; any HTTP reply, whatever its
// status or body, is an answer from that listener and is judged as one.
async function requestHealth(origin, fetchFn, timeout) {
  const signal = AbortSignal.timeout(timeout);
  return fetchFn(origin + "/health?cli_identity=1", { redirect: "manual", signal });
}

async function readHealthBody(res) {
  if (!res.ok) throw new Error("Host health unavailable");
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 64 * 1024) throw new Error("Host health response too large");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(Buffer.concat(chunks));
}

export function verifyListenerIdentity(description, { keys, stage, origin, hostId }) {
  const token = description.identity;
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 3) throw new Error("Missing Host identity");
  const header = JSON.parse(Buffer.from(parts[0], "base64url"));
  const jwk = keys.find(key => key.kid === header.kid && key.alg === "ES256" && key.crv === "P-256" && key.kty === "EC");
  if (header.alg !== "ES256" || !jwk || !verify("sha256", Buffer.from(parts.slice(0, 2).join(".")),
    { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(parts[2], "base64url")))
    throw new Error("Invalid listener signature");
  const c = JSON.parse(Buffer.from(parts[1], "base64url"));
  const now = Date.now() / 1000;
  if (c.iss !== "oysterun-cloud" || c.aud !== LISTENER_AUDIENCE || c.stage !== stage ||
      !Number.isFinite(c.exp) || !Number.isFinite(c.iat) || c.iat > now + 30 || c.exp <= now ||
      !c.sub || (hostId && c.sub !== hostId) || !Array.isArray(c.origins) || !c.origins.includes(origin) ||
      !isPermanent(c.origins[0]) || c.spki_sha256 !== listenerPin(description.certificate))
    throw new Error("Listener identity does not match the selected Host");
  return { hostId: c.sub, permanent: c.origins[0], origins: c.origins };
}

// The HTTP operation is written only after this socket has completed TLS.
// Each reconnect creates another handshake; no request can follow a redirect.
async function connectPeer(origin, certificate) {
  const url = new URL(origin);
  const socket = await new Promise((resolve, reject) => {
    const req = http.request({ hostname: url.hostname.replace(/^\[|\]$/g, ""), port: url.port,
      method: "CONNECT", path: "/cli-listener", agent: false, signal: AbortSignal.timeout(1500) });
    req.on("error", reject);
    req.on("connect", (res, sock, head) => {
      if (res.statusCode !== 200 || head.length) { sock.destroy(); reject(new Error("Listener upgrade rejected")); }
      else resolve(sock);
    });
    req.end();
  });
  return new Promise((resolve, reject) => {
    // The listener's key is pinned instead of validated as a WebPKI chain: the
    // TLS 1.3 handshake proves possession of the presented key, and only the
    // exact pinned key is accepted before any request is written.
    const secure = tls.connect({ socket, rejectUnauthorized: false, minVersion: "TLSv1.3" });
    const timer = setTimeout(() => secure.destroy(new Error("Host handshake timed out")), 1500);
    secure.once("error", error => { clearTimeout(timer); reject(error); });
    secure.once("secureConnect", () => {
      clearTimeout(timer);
      if (listenerPin(secure.getPeerCertificate().raw) !== listenerPin(certificate)) {
        secure.destroy(new Error("Host listener key changed"));
        return;
      }
      resolve(secure);
    });
  });
}

async function sendLocal(socket, path, init) {
  const agent = new http.Agent({ keepAlive: false });
  agent.createConnection = () => socket;
  // P742: Node frames a body only for methods that default to chunked encoding;
  // a DELETE body without Content-Length never reaches the Host.
  const body = init.body === undefined || init.body === null ? undefined : Buffer.from(init.body);
  const headers = { ...init.headers, ...(body ? { "Content-Length": String(body.length) } : {}) };
  try {
    return await new Promise((resolve, reject) => {
      const req = http.request({ hostname: "localhost", path, method: init.method || "GET", headers, agent }, res => {
        const chunks = [];
        res.on("data", chunk => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => resolve(new Response([204, 205, 304].includes(res.statusCode) ? null : Buffer.concat(chunks),
          { status: res.statusCode, headers: res.headers })));
      });
      req.on("error", reject);
      req.end(body);
    });
  } finally { agent.destroy(); }
}

// P726: a selected Host's own listener is pinned by its binding, so its probe may
// wait for a Host that is still restoring Sessions after a restart. While no
// listener answers at all (stopping, starting, busy), the CLI waits briefly and
// then says so; a listener that answers with another key or identity is still
// refused at once (P702 wrong-Host protection).
const BINDING_PROBE_MS = 2000;
const RESTART_WAIT_MS = 30000; // the walk VM was down about 19 s during one restart
const RESTART_RETRY_MS = 500;

export async function selectHostRoute(target, { fetchFn = fetch, list = ownedListeners,
    backend = resolveCloudBackendUrl(), stage = resolveCloudBackendStage(),
    bindingProbeMs = BINDING_PROBE_MS, restartWaitMs = RESTART_WAIT_MS, restartRetryMs = RESTART_RETRY_MS,
    now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const { origin, binding, legacyRuntime } = target;
  const canonicalLocal =
    binding && typeof binding.pin === "string" && /^[0-9a-f]{64}$/.test(binding.pin)
      ? `local-${binding.pin}`
      : "";
  const promotedLocal = Boolean(
    binding &&
    target.requireLocal &&
    canonicalLocal &&
    binding.host_id &&
    binding.host_id !== canonicalLocal &&
    (binding.local_host_id === undefined || binding.local_host_id === canonicalLocal) &&
    target.profile?.host_id === canonicalLocal
  );
  let id = target.profile?.host_id || binding?.host_id || null;
  let permanent = origin;
  const cloud = async path => {
    const url = buildCloudApiUrl(backend, path, stage);
    hostOrigin(new URL(url).origin);
    const res = await fetchFn(url, { redirect: "error", signal: AbortSignal.timeout(4000) });
    if (res.status === 404) throw new HostIdentityError("Cloud has no Host at this address");
    if (!res.ok) throw new Error("Cloud could not verify this Host (" + res.status + ")");
    return res.json();
  };
  const managed = isManaged(origin);
  if (legacyRuntime && (isLoopback(origin) || (managed && !isPermanent(origin))))
    throw new Error("Resume the Session to verify its current Host listener");
  if (!legacyRuntime && managed && !isPermanent(origin)) {
    const owner = await cloud("/api/connectivity/listener-name/" + new URL(origin).hostname);
    const expectedOwnerId = promotedLocal ? binding.host_id : id;
    const bindingPermanent = promotedLocal ? binding.origins?.find(isPermanent) || "" : "";
    if (
      !isPermanent(owner.origin) ||
      !owner.host_id ||
      (expectedOwnerId && owner.host_id !== expectedOwnerId) ||
      (bindingPermanent && owner.origin !== bindingPermanent)
    ) {
      throw new HostIdentityError("The Host address has changed ownership. Sign in to the intended Host.");
    }
    id = owner.host_id;
    permanent = owner.origin;
  }
  function remote() {
    if (isLoopback(permanent)) throw new Error("Could not verify the local Host listener");
    return { hostId: id, permanent, request: (path, init) => fetchFn(permanent + path, { ...init, redirect: "error" }) };
  }
  if (legacyRuntime || (!binding && !managed)) return remote();
  const candidates = binding
    ? [`http://127.0.0.1:${binding.port}`, `http://[::1]:${binding.port}`]
    : await list().catch(() => []);
  let keys;
  const started = now();
  for (;;) {
    const attempt = await probeLocal();
    if (attempt.route) return attempt.route;
    // Only a pinned binding that no listener answered is worth waiting for.
    if (!(binding && target.requireLocal) || attempt.answered) break;
    if (now() - started >= restartWaitMs)
      throw new Error(`The selected Host is not answering on its local listener (port ${binding.port}). It may be restarting; try again shortly.`);
    await sleep(restartRetryMs);
  }
  if (binding && target.requireLocal) throw new Error("Selected Host configuration does not match its listener");
  if (!isLoopback(permanent) && !id && isPermanent(permanent)) {
    const owner = await cloud("/api/connectivity/listener-name/" + new URL(permanent).hostname);
    if (owner.origin !== permanent || !owner.host_id) throw new HostIdentityError("Permanent Host identity mismatch");
    id = owner.host_id;
  }
  return remote();

  // One pass over the candidates. `answered` is true when a listener replied but
  // is not the pinned, verified one (or its key changed): that is a refusal, not
  // a Host that is still starting.
  async function probeLocal() {
    let answered = false;
    const matches = await Promise.all([...new Set(candidates)].map(async candidate => {
      let res;
      try { res = await requestHealth(candidate, fetchFn, binding ? bindingProbeMs : 150); } catch { return null; }
      const match = await (async () => {
        try {
          const health = await readHealthBody(res);
          const description = health.cli_listener;
          if (!description?.certificate) return null;
          let identity;
          if (binding) {
            if (listenerPin(description.certificate) !== binding.pin) return null;
            const localAlias = canonicalLocal || ("local-" + binding.pin);
            if (binding.local_host_id !== undefined && binding.local_host_id !== localAlias) {
              throw new HostIdentityError("Host binding conflicts with saved login");
            }
            if (id && id !== binding.host_id && id !== localAlias) {
              throw new HostIdentityError("Host binding conflicts with saved login");
            }
            identity = { hostId: binding.host_id, permanent: binding.origins.find(isPermanent) || permanent };
          } else {
            if (!health.host_origins?.includes(origin)) return null;
            keys ??= cloud("/api/connectivity/authority/jwks");
            identity = verifyListenerIdentity(description, { stage, origin, hostId: id, keys: (await keys).keys });
          }
          return { candidate, cert: description.certificate, ...identity };
        } catch { return null; }
      })();
      if (!match) answered = true;
      return match;
    }));
    const peers = matches.filter(Boolean);
    if (new Set(peers.map(peer => peer.hostId + ":" + listenerPin(peer.cert))).size > 1)
      throw new HostIdentityError("Conflicting local Host identities");
    for (const peer of peers) {
      let first;
      try { first = await connectPeer(peer.candidate, peer.cert); }
      catch (error) {
        // A changed key is a different listener; a refused or slow handshake is a
        // Host that is not ready yet.
        if (error.message === "Host listener key changed") answered = true;
        continue;
      }
      return { route: { hostId: peer.hostId, permanent: peer.permanent,
        close() { first?.destroy(); first = null; },
        async request(path, init) {
          const socket = first || await connectPeer(peer.candidate, peer.cert);
          first = null;
          return sendLocal(socket, path, init);
        } } };
    }
    return { answered };
  }
}
