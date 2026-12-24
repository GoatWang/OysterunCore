// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { assertManualTurnTargetAllowed } from "./connectivity/cloud-isolation-guard.mjs";
import crypto from "node:crypto";
import dgram from "node:dgram";
import fs from "node:fs";
import net from "node:net";
import { chromium } from "@playwright/test";

const STUN_BINDING_REQUEST = 0x0001;
const STUN_BINDING_SUCCESS = 0x0101;
const STUN_MAGIC_COOKIE = 0x2112a442;
const XOR_MAPPED_ADDRESS = 0x0020;

function requiredEnv(name) {
  const value = String(process.env[name] || "").trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function turnRestPassword(secret, username) {
  return crypto.createHmac("sha1", secret).update(username).digest("base64");
}

function parseXorMappedAddress(message, transactionId) {
  assert.equal(message.readUInt16BE(0), STUN_BINDING_SUCCESS);
  assert.equal(message.readUInt32BE(4), STUN_MAGIC_COOKIE);
  assert.deepEqual(message.subarray(8, 20), transactionId);
  const messageLength = message.readUInt16BE(2);
  let offset = 20;
  while (offset + 4 <= 20 + messageLength) {
    const type = message.readUInt16BE(offset);
    const length = message.readUInt16BE(offset + 2);
    const value = message.subarray(offset + 4, offset + 4 + length);
    if (type === XOR_MAPPED_ADDRESS) {
      const family = value[1];
      const port = value.readUInt16BE(2) ^ (STUN_MAGIC_COOKIE >>> 16);
      if (family === 0x01) {
        const cookie = Buffer.alloc(4);
        cookie.writeUInt32BE(STUN_MAGIC_COOKIE);
        const address = [...value.subarray(4, 8)]
          .map((byte, index) => byte ^ cookie[index])
          .join(".");
        return { family: "ipv4", address, port };
      }
      if (family === 0x02) {
        const mask = Buffer.concat([
          Buffer.from([0x21, 0x12, 0xa4, 0x42]),
          transactionId,
        ]);
        const decoded = Buffer.from(
          value.subarray(4, 20).map((byte, index) => byte ^ mask[index])
        );
        const address = Array.from({ length: 8 }, (_, index) =>
          decoded.readUInt16BE(index * 2).toString(16)
        ).join(":");
        return { family: "ipv6", address, port };
      }
      throw new Error(`Unsupported XOR-MAPPED-ADDRESS family ${family}`);
    }
    offset += 4 + Math.ceil(length / 4) * 4;
  }
  throw new Error("STUN response did not contain XOR-MAPPED-ADDRESS");
}

async function probeStun(hostname, port) {
  const transactionId = crypto.randomBytes(12);
  const request = Buffer.alloc(20);
  request.writeUInt16BE(STUN_BINDING_REQUEST, 0);
  request.writeUInt32BE(STUN_MAGIC_COOKIE, 4);
  transactionId.copy(request, 8);
  const socket = dgram.createSocket("udp4");
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("STUN binding request timed out"));
      }, 5_000);
      socket.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      socket.once("message", (message) => {
        clearTimeout(timer);
        try {
          resolve(parseXorMappedAddress(message, transactionId));
        } catch (error) {
          reject(error);
        }
      });
      socket.send(request, port, hostname);
    });
  } finally {
    socket.close();
  }
}

async function assertPlainTcpPortUnavailable(hostname, port) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: hostname, port });
    const timer = setTimeout(() => {
      socket.destroy();
      resolve("filtered");
    }, 5_000);
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.destroy();
      reject(new Error(`Plain TURN/TCP ${port} is unexpectedly open`));
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      if (error.code === "ECONNREFUSED") {
        resolve("refused");
        return;
      }
      reject(error);
    });
  });
}

async function gatherBrowserCandidates(browser, iceServer) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(async (server) => {
      const peer = new RTCPeerConnection({
        iceServers: [server],
        iceTransportPolicy: "relay",
      });
      const candidates = [];
      const errors = [];
      peer.createDataChannel("control");
      peer.addEventListener("icecandidate", (event) => {
        if (event.candidate) candidates.push(event.candidate.candidate);
      });
      peer.addEventListener("icecandidateerror", (event) => {
        errors.push({
          error_code: event.errorCode,
          error_text: event.errorText,
          url: event.url,
        });
      });
      const complete = new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("ICE candidate gathering timed out")),
          12_000
        );
        peer.addEventListener("icegatheringstatechange", () => {
          if (peer.iceGatheringState !== "complete") return;
          clearTimeout(timer);
          resolve();
        });
      });
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      await complete;
      peer.close();
      return { candidates, errors };
    }, iceServer);
  } finally {
    await page.close();
  }
}

function relayCandidates(result) {
  return result.candidates.filter((candidate) =>
    /\btyp relay\b/.test(candidate)
  );
}

async function main() {
  const rawTurnHost = requiredEnv("OYSTERUN_P037_TURN_HOST");
  const rawStunHost = (process.env.OYSTERUN_P037_STUN_HOST || "").trim() || rawTurnHost;
  const { turnHost: turnHostname, stunHost: stunHostname } =
    await assertManualTurnTargetAllowed({
      turnHost: rawTurnHost,
      stunHost: rawStunHost,
      source: "manual-p037-turn-data-plane",
    });
  const secret = fs
    .readFileSync(requiredEnv("OYSTERUN_P037_TURN_SECRET_FILE"), "utf8")
    .trim();
  assert.ok(secret.length >= 32, "TURN REST secret is unexpectedly short");

  const nowSeconds = Math.floor(Date.now() / 1000);
  const nonce = crypto.randomBytes(8).toString("hex");
  const stageTag = (process.env.OYSTERUN_P037_TURN_STAGE || "isolated").trim() || "isolated";
  const validUsername = `${nowSeconds + 3600}:${stageTag}:p037-data-plane-${nonce}`;
  const validCredential = turnRestPassword(secret, validUsername);
  const expiredUsername = `${nowSeconds - 60}:${stageTag}:p037-expired-${nonce}`;
  const expiredCredential = turnRestPassword(secret, expiredUsername);

  const stunMapping = await probeStun(stunHostname, 3478);
  assert.ok(stunMapping.address);
  assert.ok(stunMapping.port > 0);
  const plaintextTcpState = await assertPlainTcpPortUnavailable(
    turnHostname,
    3478
  );

  const configuredBrowser = process.env.OYSTERUN_P037_BROWSER_BIN;
  const macChrome =
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const executablePath =
    configuredBrowser || (fs.existsSync(macChrome) ? macChrome : undefined);
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const udp = await gatherBrowserCandidates(browser, {
      urls: `turn:${turnHostname}:3478?transport=udp`,
      username: validUsername,
      credential: validCredential,
    });
    const tls = await gatherBrowserCandidates(browser, {
      urls: `turns:${turnHostname}:443?transport=tcp`,
      username: validUsername,
      credential: validCredential,
    });
    const wrong = await gatherBrowserCandidates(browser, {
      urls: `turn:${turnHostname}:3478?transport=udp`,
      username: validUsername,
      credential: `${validCredential}-wrong`,
    });
    const expired = await gatherBrowserCandidates(browser, {
      urls: `turn:${turnHostname}:3478?transport=udp`,
      username: expiredUsername,
      credential: expiredCredential,
    });

    assert.ok(
      relayCandidates(udp).length > 0,
      "TURN/UDP returned no relay candidate"
    );
    assert.ok(
      relayCandidates(tls).length > 0,
      "TURN/TLS returned no relay candidate"
    );
    assert.equal(relayCandidates(wrong).length, 0);
    assert.equal(relayCandidates(expired).length, 0);

    process.stdout.write(
      `${JSON.stringify({
        status: "ok",
        stun_mapping: {
          family: stunMapping.family,
          address_redacted: true,
          port_valid: true,
        },
        turn_udp_relay_candidate: true,
        turn_tls_relay_candidate: true,
        wrong_credential_rejected: true,
        expired_credential_rejected: true,
        plaintext_turn_tcp_3478_absent: true,
        plaintext_turn_tcp_3478_state: plaintextTcpState,
      })}\n`
    );
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  process.stderr.write(`${error?.stack || error}\n`);
  process.exitCode = 1;
});
