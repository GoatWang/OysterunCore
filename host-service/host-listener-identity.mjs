import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:https";
import { writeAtomicJsonFile, writeAtomicTextFile } from "./atomic-file.mjs";
import { assertStoragePath, assertStorageRoot } from "./storage-layout.mjs";
import { withStorageLock } from "./storage-lock.mjs";
import { buildCloudApiUrl } from "./config.mjs";

export const LISTENER_AUDIENCE = "oysterun.host-listener.v1";
export function listenerPin(cert) {
  const spki = new X509Certificate(cert).publicKey.export({ format: "der", type: "spki" });
  return createHash("sha256").update(spki).digest("hex");
}

export function localListenerBindingPath(root) {
  const dir = join(assertStorageRoot(root), "listener-identity");
  assertStoragePath(dir, { directory: true });
  const path = join(dir, "binding.json");
  assertStoragePath(path);
  return path;
}

// Minimal DER encoding for one self-signed ECDSA P-256 certificate. The CLI
// pins its public key; the certificate only carries that key into TLS.
function der(tag, ...parts) {
  const body = Buffer.concat(parts);
  const size = [];
  for (let n = body.length; n > 0; n = Math.floor(n / 256)) size.unshift(n % 256);
  const length = body.length < 128 ? [body.length] : [0x80 | size.length, ...size];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}
const oid = hex => der(0x06, Buffer.from(hex, "hex"));
const ECDSA_SHA256 = der(0x30, oid("2a8648ce3d040302"));
const LISTENER_NAME = der(0x30, der(0x31, der(0x30, oid("550403"), der(0x0c, Buffer.from("oysterun-listener")))));
function certificateTime(date) {
  const text = date.toISOString().replace(/[-:T]/g, "").replace(/\.\d+Z$/, "Z");
  // RFC 5280: UTCTime through 2049, GeneralizedTime from 2050.
  return date.getUTCFullYear() < 2050 ? der(0x17, Buffer.from(text.slice(2))) : der(0x18, Buffer.from(text));
}
function selfSignedCertificate(keyPem) {
  const key = createPrivateKey(keyPem);
  const spki = createPublicKey(key).export({ format: "der", type: "spki" });
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x3f) | 0x40; // positive and minimally encoded
  const now = Date.now();
  const tbs = der(0x30, der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), ECDSA_SHA256, LISTENER_NAME,
    der(0x30, certificateTime(new Date(now - 3600_000)), certificateTime(new Date(now + 3650 * 86400_000))),
    LISTENER_NAME, spki);
  const signature = sign("sha256", tbs, { key, dsaEncoding: "der" });
  const body = der(0x30, tbs, ECDSA_SHA256, der(0x03, Buffer.from([0]), signature)).toString("base64");
  return `-----BEGIN CERTIFICATE-----\n${body.match(/.{1,64}/g).join("\n")}\n-----END CERTIFICATE-----\n`;
}

function listenerKeys(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return withStorageLock(join(dir, "identity.lock"), () => {
    const keyPath = join(dir, "key.pem");
    const certPath = join(dir, "listener.pem");
    assertStoragePath(keyPath);
    assertStoragePath(certPath);
    if (!existsSync(keyPath)) {
      const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      writeAtomicTextFile(keyPath, privateKey.export({ format: "pem", type: "pkcs8" }));
    }
    let cert = existsSync(certPath) ? readFileSync(certPath, "utf8") : "";
    if (!cert || Date.parse(new X509Certificate(cert).validTo) < Date.now() + 86400_000) {
      cert = selfSignedCertificate(readFileSync(keyPath));
      writeAtomicTextFile(certPath, cert);
    }
    return { key: readFileSync(keyPath), cert };
  });
}

// CONNECT switches the existing HTTP listener to TLS without allocating a
// second port. The ordinary Host handler still authenticates every operation.
export function attachHostListenerIdentity(server, { root, port, registration, addresses, fetchFn = fetch }) {
  const bindingPath = localListenerBindingPath(root);
  const { key, cert } = listenerKeys(join(root, "listener-identity"));
  const pin = listenerPin(cert);
  const secure = createServer({ key, cert, minVersion: "TLSv1.3" }, (req, res) => server.emit("request", req, res));
  server.on("connect", (req, socket, head) => {
    if (req.url !== "/cli-listener" || head.length ||
        !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(socket.remoteAddress)) return socket.destroy();
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    secure.emit("connection", socket);
  });
  let attestation = null;
  let lastNames;
  let nextRenewal = 0;
  let pending;
  function binding() {
    const registered = registration();
    const localHostId = "local-" + pin;
    return {
      version: 1,
      config_dir: assertStorageRoot(root),
      generation: process.pid,
      host_id: registered?.deviceId || localHostId,
      // P848: preserve local_host_id across first-time Cloud binding so active
      // Sessions, Agents, and Schedulers keep verified CLI listener continuity.
      local_host_id: localHostId,
      pin,
      port,
      origins: addresses().host_origins.filter(origin => origin.startsWith("https://")),
    };
  }
  function renew() {
    const current = binding();
    const names = JSON.stringify([current.host_id, current.origins]);
    if (lastNames !== names) {
      lastNames = names;
      nextRenewal = 0;
      attestation = null;
      writeAtomicJsonFile(bindingPath, current);
    }
    const reg = registration();
    if (!reg || pending || Date.now() < nextRenewal) return pending;
    const context = [LISTENER_AUDIENCE, reg.backendStage, reg.deviceId, pin].join("\n");
    nextRenewal = Date.now() + 60_000;
    pending = (async () => {
      const endpoint = buildCloudApiUrl(reg.backendUrl, "/api/connectivity/host/listener-identity", reg.backendStage);
      const url = new URL(endpoint);
      if (url.protocol !== "https:" && !(url.protocol === "http:" &&
          ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))) return;
      const response = await fetchFn(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + reg.deviceToken },
        body: JSON.stringify({ certificate: cert, proof: sign("sha256", Buffer.from(context), key).toString("base64") }) });
      // A Cloud without listener attestation (before its deployment) is asked
      // again hourly; the local binding works without it.
      if (response.status === 404) nextRenewal = Date.now() + 3600_000;
      if (!response.ok) return;
      const data = await response.json();
      if (typeof data.identity === "string" && names === lastNames) {
        attestation = data.identity;
        nextRenewal = Date.now() + 6 * 3600_000;
      }
    })().catch(() => {}).finally(() => { pending = null; });
    return pending;
  }
  renew();
  const timer = setInterval(renew, 60_000);
  timer.unref();
  server.once("close", () => clearInterval(timer));
  return { binding, describe() { renew(); return { certificate: cert, identity: attestation }; } };
}
