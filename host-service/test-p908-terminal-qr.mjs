import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runCliAccountBind } from "./cli-account-bind.mjs";
import { runCliShowQr } from "./cli-self-hosted.mjs";
import {
  OYSTERUN_DOWNLOAD_QR_URL,
  QR_QUIET_ZONE_MODULES,
  encodeQrWirePayload,
} from "./qr-wire.mjs";
import { ensureLocalServiceControlToken } from "./service-control-token.mjs";
import {
  ANSI_RESET,
  ANSI_WHITE_ON_BLACK,
  buildPaddedQrBitmap,
  isTerminalColorDisabled,
  planTerminalQrRender,
  renderQrBitmapToHalfBlocks,
} from "./terminal-qr.mjs";

const webChatRequire = createRequire(
  new URL("../dev/client/web-chat/package.json", import.meta.url)
);
const jsQR = webChatRequire("jsqr");

function createSyntheticTty({ isTTY = true, columns = 120, rows = 65 } = {}) {
  const emitter = new EventEmitter();
  const chunks = [];
  emitter.isTTY = isTTY;
  emitter.columns = columns;
  emitter.rows = rows;
  emitter.write = (chunk) => {
    chunks.push(String(chunk));
    return true;
  };
  emitter.getOutput = () => chunks.join("");
  emitter.getChunks = () => chunks;
  return emitter;
}

function decodeHalfBlockQrWithJsQr(output, { expectAnsi = false, scale = 1, moduleScale = 4 } = {}) {
  const rawLines = output.split(/\r?\n/).filter((line) => line.length > 0);
  const qrLines = [];
  for (const line of rawLines) {
    if (expectAnsi) {
      if (line.startsWith(ANSI_WHITE_ON_BLACK) && line.endsWith(ANSI_RESET)) {
        const inner = line.slice(ANSI_WHITE_ON_BLACK.length, line.length - ANSI_RESET.length);
        assert.match(inner, /^[█▀▄ ]+$/, "ANSI QR line must contain only half-block glyphs");
        qrLines.push(inner);
      }
    } else if (/^[█▀▄ ]+$/.test(line) && line.length >= 25) {
      qrLines.push(line);
    }
  }
  assert.ok(qrLines.length > 0, "No QR half-block lines found in terminal output");
  const width = qrLines[0].length;
  for (const l of qrLines) {
    assert.equal(l.length, width, "All QR terminal rows must have identical column width");
  }

  // Reconstruct pixel grid (true = dark, false = light) from half-blocks.
  const grid = [];
  for (const line of qrLines) {
    const top = new Uint8Array(width);
    const bottom = new Uint8Array(width);
    for (let x = 0; x < width; x += 1) {
      const ch = line[x];
      if (ch === "█") {
        top[x] = 0;
        bottom[x] = 0;
      } else if (ch === "▀") {
        top[x] = 0;
        bottom[x] = 1;
      } else if (ch === "▄") {
        top[x] = 1;
        bottom[x] = 0;
      } else {
        top[x] = 1;
        bottom[x] = 1;
      }
    }
    grid.push(top, bottom);
  }

  // Verify 4-module white quiet zone on all 4 sides (scaled by `scale`).
  const qPx = QR_QUIET_ZONE_MODULES * scale;
  const height = grid.length;
  for (let x = 0; x < width; x += 1) {
    for (let q = 0; q < qPx; q += 1) {
      assert.equal(grid[q][x], 0, `top quiet zone dark at (${x}, ${q})`);
      assert.equal(grid[height - 1 - q][x], 0, `bottom quiet zone dark at (${x}, ${height - 1 - q})`);
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let q = 0; q < qPx; q += 1) {
      assert.equal(grid[y][q], 0, `left quiet zone dark at (${q}, ${y})`);
      assert.equal(grid[y][width - 1 - q], 0, `right quiet zone dark at (${width - 1 - q}, ${y})`);
    }
  }

  const pxW = width * moduleScale;
  const pxH = height * moduleScale;
  const rgba = new Uint8ClampedArray(pxW * pxH * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const shade = grid[y][x] ? 0 : 255;
      for (let dy = 0; dy < moduleScale; dy += 1) {
        for (let dx = 0; dx < moduleScale; dx += 1) {
          const offset = ((y * moduleScale + dy) * pxW + (x * moduleScale + dx)) * 4;
          rgba[offset] = shade;
          rgba[offset + 1] = shade;
          rgba[offset + 2] = shade;
          rgba[offset + 3] = 255;
        }
      }
    }
  }
  const decoded = jsQR(rgba, pxW, pxH, { inversionAttempts: "dontInvert" });
  assert.ok(decoded, "jsQR must decode terminal half-block QR without inversion");
  return { width, lines: qrLines.length, decodedText: decoded.data };
}

const SAMPLE_FINGERPRINT =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const SAMPLE_HOST_ID = "1186acbe-e15a-46c0-856c-cee39cc175dd";
const SAMPLE_ENROLLMENT_ID = "AbCdEfGhIjKlMnOpQrStUv";
const SAMPLE_ENROLLMENT_SECRET = "0123456789abcdefABCDEF_-0123456789abcdefABC";
const SAMPLE_EXPIRES_AT = "2027-01-02T03:00:00.000Z";
const SAMPLE_BIND_CODE = "bind_0123456789abcdef0123456789abcdef012345";

const SAMPLE_BIND_PAYLOAD = {
  type: "oysterun_account_bind",
  version: 2,
  bind_code: SAMPLE_BIND_CODE,
  host_id: SAMPLE_HOST_ID,
  host_display_name: "Office Mac",
  expires_at: SAMPLE_EXPIRES_AT,
  host_fingerprint: SAMPLE_FINGERPRINT,
  allow_device_key: true,
  local_enrollment: {
    enrollment_id: SAMPLE_ENROLLMENT_ID,
    enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
    host_fingerprint: SAMPLE_FINGERPRINT,
    allow_device_key: true,
    expires_at: SAMPLE_EXPIRES_AT,
  },
};

const SAMPLE_MANAGED_PAIR_WIRE = encodeQrWirePayload({
  version: 2,
  type: "oysterun_device_pair",
  host_id: SAMPLE_HOST_ID,
  host_fingerprint: SAMPLE_FINGERPRINT,
  host_url: "https://h-xxxxxxxxxxxx.tunnel.oysterun.com",
  target_kind: "managed_tunnel",
  allow_device_key: true,
  enrollment_id: SAMPLE_ENROLLMENT_ID,
  enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
  expires_at: SAMPLE_EXPIRES_AT,
});

const SAMPLE_LONG_PUSH_WIRE = encodeQrWirePayload({
  version: 2,
  type: "oysterun_device_pair",
  host_id: SAMPLE_HOST_ID,
  host_fingerprint: SAMPLE_FINGERPRINT,
  host_url: `https://${"a".repeat(60)}.${"b".repeat(60)}.example.org`,
  target_kind: "self_hosted",
  allow_device_key: true,
  cloud_push: {
    host_id: SAMPLE_HOST_ID,
    notification_registration_token:
      "p852push_0123456789abcdefABCDEF_-0123456789abcdefABC",
    purpose: "push_only",
    cloud_api_url: "https://api.oysterun.com",
    cloud_api_stage: "prod",
    expires_at: SAMPLE_EXPIRES_AT,
  },
  enrollment_id: SAMPLE_ENROLLMENT_ID,
  enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
  expires_at: SAMPLE_EXPIRES_AT,
});

test("P908 Term T1: 4-module quiet zone, explicit white-on-black ANSI, scale=1 & scale=2 jsQR decode, and Unicode round-trip", () => {
  const unicodeBindWire = encodeQrWirePayload({
    ...SAMPLE_BIND_PAYLOAD,
    host_display_name: "台北 Studio 😀",
  });
  for (const scale of [1, 2]) {
    const bmp = buildPaddedQrBitmap(unicodeBindWire, { scale });
    const colored = renderQrBitmapToHalfBlocks(bmp, { useColor: true });
    const decodedColored = decodeHalfBlockQrWithJsQr(colored, { expectAnsi: true, scale });
    assert.equal(decodedColored.decodedText, unicodeBindWire);
    assert.equal(JSON.parse(decodedColored.decodedText).host_display_name, "台北 Studio 😀");

    const plain = renderQrBitmapToHalfBlocks(bmp, { useColor: false });
    assert.equal(plain.includes("\x1b["), false);
    const decodedPlain = decodeHalfBlockQrWithJsQr(plain, { expectAnsi: false, scale });
    assert.equal(decodedPlain.decodedText, unicodeBindWire);
  }
});

test("P908 Term T2: Synthetic TTY size matrix (80x24, 80x50, 85x45, 86x45, 120x65, unknown, non-TTY)", () => {
  const bindWire = encodeQrWirePayload(SAMPLE_BIND_PAYLOAD);

  // 80x24: download fits (s=1), managed pair & bind fail without emitting QR or secrets.
  const tty80x24 = createSyntheticTty({ isTTY: true, columns: 80, rows: 24 });
  const dl80x24 = planTerminalQrRender(OYSTERUN_DOWNLOAD_QR_URL, { stdout: tty80x24, env: {} });
  assert.equal(dl80x24.rendered, true);
  assert.equal(dl80x24.scale, 1);

  const pair80x24 = planTerminalQrRender(SAMPLE_MANAGED_PAIR_WIRE, { stdout: tty80x24, env: {} });
  assert.equal(pair80x24.rendered, false);
  assert.equal(pair80x24.reason, "too_small");
  assert.equal(pair80x24.output, null);
  assert.match(pair80x24.guidance, /78×41/);
  assert.equal(pair80x24.guidance.includes(SAMPLE_ENROLLMENT_SECRET), false);

  const bind80x24 = planTerminalQrRender(bindWire, { stdout: tty80x24, env: {} });
  assert.equal(bind80x24.rendered, false);
  assert.match(bind80x24.guidance, /86×45/);
  assert.equal(bind80x24.guidance.includes(SAMPLE_ENROLLMENT_SECRET), false);
  assert.equal(bind80x24.guidance.includes(SAMPLE_BIND_CODE), false);

  // 80x50: download upgrades to scale=2 (66x33), managed pair fits scale=1 (77x39), bind still needs 86 cols.
  const tty80x50 = createSyntheticTty({ isTTY: true, columns: 80, rows: 50 });
  const dl80x50 = planTerminalQrRender(OYSTERUN_DOWNLOAD_QR_URL, { stdout: tty80x50, env: {} });
  assert.equal(dl80x50.rendered, true);
  assert.equal(dl80x50.scale, 2);

  const pair80x50 = planTerminalQrRender(SAMPLE_MANAGED_PAIR_WIRE, { stdout: tty80x50, env: {} });
  assert.equal(pair80x50.rendered, true);
  assert.equal(pair80x50.scale, 1);
  assert.equal(
    decodeHalfBlockQrWithJsQr(pair80x50.output, { expectAnsi: true, scale: 1 }).decodedText,
    SAMPLE_MANAGED_PAIR_WIRE
  );

  const bind80x50 = planTerminalQrRender(bindWire, { stdout: tty80x50, env: {} });
  assert.equal(bind80x50.rendered, false);

  // 85x45 fails bind (needs 86 cols due to 1-col wrap margin); 86x45 succeeds!
  const tty85x45 = createSyntheticTty({ isTTY: true, columns: 85, rows: 45 });
  assert.equal(planTerminalQrRender(bindWire, { stdout: tty85x45, env: {} }).rendered, false);

  const tty86x45 = createSyntheticTty({ isTTY: true, columns: 86, rows: 45 });
  const bind86x45 = planTerminalQrRender(bindWire, { stdout: tty86x45, env: {} });
  assert.equal(bind86x45.rendered, true);
  assert.equal(bind86x45.scale, 1);
  assert.equal(
    decodeHalfBlockQrWithJsQr(bind86x45.output, { expectAnsi: true, scale: 1 }).decodedText,
    bindWire
  );

  // 120x65 fits even the long-domain self-hosted + push QR.
  const tty120x65 = createSyntheticTty({ isTTY: true, columns: 120, rows: 65 });
  const longPush = planTerminalQrRender(SAMPLE_LONG_PUSH_WIRE, { stdout: tty120x65, env: {} });
  assert.equal(longPush.rendered, true);
  assert.equal(longPush.scale, 1);
  assert.equal(
    decodeHalfBlockQrWithJsQr(longPush.output, { expectAnsi: true, scale: 1 }).decodedText,
    SAMPLE_LONG_PUSH_WIRE
  );

  // Unknown TTY size: fail closed with guidance, zero secrets.
  const ttyUnknown = createSyntheticTty({ isTTY: true });
  ttyUnknown.columns = undefined;
  ttyUnknown.rows = undefined;
  const unknownPlan = planTerminalQrRender(bindWire, { stdout: ttyUnknown, env: {} });
  assert.equal(unknownPlan.rendered, false);
  assert.equal(unknownPlan.reason, "unknown_size");
  assert.match(unknownPlan.guidance, /86×45/);

  // Non-TTY pipe: plain uncolored scale-1 half-blocks compatible with legacy pipe readers.
  const pipeOut = createSyntheticTty({ isTTY: false, columns: undefined, rows: undefined });
  const pipePlan = planTerminalQrRender(bindWire, { stdout: pipeOut, env: {} });
  assert.equal(pipePlan.rendered, true);
  assert.equal(pipePlan.useColor, false);
  assert.equal(pipePlan.output.includes("\x1b["), false);
  assert.equal(
    decodeHalfBlockQrWithJsQr(pipePlan.output, { expectAnsi: false, scale: 1 }).decodedText,
    bindWire
  );
});

test("P908 Term T3: NO_COLOR standard (empty string allowed) and TERM=dumb handling", () => {
  assert.equal(isTerminalColorDisabled({ env: {} }), false);
  assert.equal(isTerminalColorDisabled({ env: { NO_COLOR: "" } }), false);
  assert.equal(isTerminalColorDisabled({ env: { NO_COLOR: "1" } }), true);
  assert.equal(isTerminalColorDisabled({ env: { TERM: "dumb" } }), true);
  assert.equal(isTerminalColorDisabled({ env: { TERM: "xterm-256color" } }), false);

  const tty = createSyntheticTty({ isTTY: true, columns: 120, rows: 65 });
  const withEmptyNoColor = planTerminalQrRender(OYSTERUN_DOWNLOAD_QR_URL, {
    stdout: tty,
    env: { NO_COLOR: "" },
  });
  assert.equal(withEmptyNoColor.rendered, true);
  assert.equal(withEmptyNoColor.useColor, true);

  const withNoColor = planTerminalQrRender(OYSTERUN_DOWNLOAD_QR_URL, {
    stdout: tty,
    env: { NO_COLOR: "1" },
  });
  assert.equal(withNoColor.rendered, false);
  assert.equal(withNoColor.reason, "color_disabled");

  const withDumb = planTerminalQrRender(OYSTERUN_DOWNLOAD_QR_URL, {
    stdout: tty,
    env: { TERM: "dumb" },
  });
  assert.equal(withDumb.rendered, false);
  assert.equal(withDumb.reason, "color_disabled");
});

test("P908 Term T4: runCliAccountBind resize listener prints same QR once on resize and cleans up on complete/cancel/expire", async () => {
  const dir = mkdtempSync(join(tmpdir(), "p908-bind-resize-"));
  const configDir = join(dir, ".oysterun");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({ local_host_id: SAMPLE_HOST_ID, port: 4499 }),
    "utf8"
  );
  ensureLocalServiceControlToken({ configDir });

  const prevCfg = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  try {
    // Case A: Starts at 80x24 -> skips QR -> resize to 120x65 renders exact QR ONCE -> 2nd resize does not duplicate -> listener removed.
    const ttyA = createSyntheticTty({ isTTY: true, columns: 80, rows: 24 });
    const stderrA = createSyntheticTty({ isTTY: false });
    let pollCountA = 0;
    const resultA = await runCliAccountBind({
      port: 4499,
      configDir,
      stdout: ttyA,
      stderr: stderrA,
      env: {},
      skipAppDownloadPrompt: true,
      pollIntervalMs: 60,
      fetchFn: async (url) => {
        if (url.endsWith("/health")) {
          return new Response(
            JSON.stringify({ status: "ok", host_local_ready: true, local_host_id: SAMPLE_HOST_ID }),
            { status: 200 }
          );
        }
        if (url.endsWith("/setup/phone-pair/start")) {
          return new Response(
            JSON.stringify({
              bind_code: SAMPLE_BIND_CODE,
              login_url: `https://api.oysterun.com/account/bind?bind_code=${SAMPLE_BIND_CODE}`,
              expires_at: new Date(Date.now() + 600_000).toISOString(),
              expires_in_seconds: 600,
              qr_payload: SAMPLE_BIND_PAYLOAD,
            }),
            { status: 200 }
          );
        }
        if (url.includes("/setup/phone-pair/status")) {
          pollCountA += 1;
          if (pollCountA === 1) {
            // Confirm no QR yet before resize, guidance mentions 86x45 and local Setup,
            // and FULL stdout+stderr contains NEITHER raw bind_code NOR enrollment_secret (V3).
            const beforeAll = `${ttyA.getOutput()}\n${stderrA.getOutput()}`;
            assert.equal(beforeAll.includes(ANSI_WHITE_ON_BLACK), false);
            assert.match(beforeAll, /86×45/);
            assert.match(beforeAll, /http:\/\/localhost:4499\/app\/setup/);
            assert.equal(beforeAll.includes("Option 2"), false, "Must not mention missing Option 2");
            assert.equal(beforeAll.includes(SAMPLE_BIND_CODE), false, "Must not leak raw bind_code on 80x24 TTY");
            assert.equal(beforeAll.includes(SAMPLE_ENROLLMENT_SECRET), false, "Must not leak enrollment_secret on 80x24 TTY");
            assert.equal(ttyA.listenerCount("resize"), 1);
            // Resize terminal wide enough and emit twice to prove one-shot render.
            ttyA.columns = 120;
            ttyA.rows = 65;
            ttyA.emit("resize");
            ttyA.emit("resize");
            assert.equal(ttyA.listenerCount("resize"), 0);
            return new Response(JSON.stringify({ status: "pending", remote_ready: false }), {
              status: 200,
            });
          }
          return new Response(
            JSON.stringify({
              status: "bound",
              remote_ready: true,
              remote_url: "https://h-v5sblqhvlzkavyn3.tunnel.oysterun.com",
            }),
            { status: 200 }
          );
        }
        return new Response("not found", { status: 404 });
      },
    });
    assert.equal(resultA.ok, true);
    assert.equal(ttyA.listenerCount("resize"), 0);
    const outA = ttyA.getOutput();
    const ansiLinesA = outA
      .split("\n")
      .filter((l) => l.startsWith(ANSI_WHITE_ON_BLACK) && l.endsWith(ANSI_RESET));
    assert.equal(ansiLinesA.length, 43, "Resize must render the 43-line Bind v2 QR exactly once");
    assert.equal(
      decodeHalfBlockQrWithJsQr(outA, { expectAnsi: true, scale: 1 }).decodedText,
      encodeQrWirePayload(SAMPLE_BIND_PAYLOAD)
    );

    // Case B: Cancelled while still undersized (85x45, NO_COLOR/TERM=dumb) -> zero bind_code/secret, listener detached.
    for (const caseSpec of [
      { label: "85x45", columns: 85, rows: 45, env: {}, expectResize: true },
      { label: "NO_COLOR=1", columns: 120, rows: 65, env: { NO_COLOR: "1" }, expectResize: false },
      { label: "TERM=dumb", columns: 120, rows: 65, env: { TERM: "dumb" }, expectResize: false },
    ]) {
      const ttyB = createSyntheticTty({ isTTY: true, columns: caseSpec.columns, rows: caseSpec.rows });
      const stderrB = createSyntheticTty({ isTTY: false });
      const resultB = await runCliAccountBind({
        port: 4499,
        configDir,
        stdout: ttyB,
        stderr: stderrB,
        env: caseSpec.env,
        skipAppDownloadPrompt: true,
        pollIntervalMs: 50,
        fetchFn: async (url) => {
          if (url.endsWith("/health")) {
            return new Response(
              JSON.stringify({ status: "ok", host_local_ready: true, local_host_id: SAMPLE_HOST_ID }),
              { status: 200 }
            );
          }
          if (url.endsWith("/setup/phone-pair/start")) {
            return new Response(
              JSON.stringify({
                bind_code: SAMPLE_BIND_CODE,
                login_url: `https://api.oysterun.com/account/bind?bind_code=${SAMPLE_BIND_CODE}`,
                expires_at: new Date(Date.now() + 600_000).toISOString(),
                expires_in_seconds: 600,
                qr_payload: SAMPLE_BIND_PAYLOAD,
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ status: "cancelled" }), { status: 200 });
        },
      });
      assert.equal(resultB.status, "cancelled", caseSpec.label);
      assert.equal(ttyB.listenerCount("resize"), 0, caseSpec.label);
      const allB = `${ttyB.getOutput()}\n${stderrB.getOutput()}`;
      assert.equal(allB.includes(ANSI_WHITE_ON_BLACK), false, `${caseSpec.label}: must not emit QR`);
      assert.equal(allB.includes(SAMPLE_BIND_CODE), false, `${caseSpec.label}: must not leak raw bind_code`);
      assert.equal(allB.includes(SAMPLE_ENROLLMENT_SECRET), false, `${caseSpec.label}: must not leak enrollment_secret`);
      assert.equal(allB.includes("Option 2"), false, `${caseSpec.label}: must not reference Option 2`);
      ttyB.columns = 120;
      ttyB.rows = 65;
      ttyB.emit("resize");
      assert.equal(ttyB.getOutput().includes(ANSI_WHITE_ON_BLACK), false, `${caseSpec.label}: late resize after cancel must not render`);
    }

    // Case C: Large TTY (120x65) preserves Option 2 login_url + Option 1 ANSI QR.
    const ttyC = createSyntheticTty({ isTTY: true, columns: 120, rows: 65 });
    const stderrC = createSyntheticTty({ isTTY: false });
    const resultC = await runCliAccountBind({
      port: 4499,
      configDir,
      stdout: ttyC,
      stderr: stderrC,
      env: {},
      skipAppDownloadPrompt: true,
      pollIntervalMs: 50,
      fetchFn: async (url) => {
        if (url.endsWith("/health")) {
          return new Response(
            JSON.stringify({ status: "ok", host_local_ready: true, local_host_id: SAMPLE_HOST_ID }),
            { status: 200 }
          );
        }
        if (url.endsWith("/setup/phone-pair/start")) {
          return new Response(
            JSON.stringify({
              bind_code: SAMPLE_BIND_CODE,
              login_url: `https://api.oysterun.com/account/bind?bind_code=${SAMPLE_BIND_CODE}`,
              expires_at: new Date(Date.now() + 600_000).toISOString(),
              expires_in_seconds: 600,
              qr_payload: SAMPLE_BIND_PAYLOAD,
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            status: "bound",
            remote_ready: true,
            remote_url: "https://h-xxxxxxxxxxxx.tunnel.oysterun.com",
          }),
          { status: 200 }
        );
      },
    });
    assert.equal(resultC.ok, true);
    const outC = ttyC.getOutput();
    assert.ok(outC.includes("Option 2"), "Large TTY must preserve Option 2");
    assert.ok(outC.includes(`https://api.oysterun.com/account/bind?bind_code=${SAMPLE_BIND_CODE}`), "Large TTY must preserve browser link");
    assert.equal(
      decodeHalfBlockQrWithJsQr(outC, { expectAnsi: true, scale: 1 }).decodedText,
      encodeQrWirePayload(SAMPLE_BIND_PAYLOAD)
    );
  } finally {
    if (prevCfg === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = prevCfg;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P908 Term T5: runCliShowQr prints instruction before QR (R=2), handles TTY sizing, and preserves --json contract", async () => {
  const dir = mkdtempSync(join(tmpdir(), "p908-show-qr-"));
  const configDir = join(dir, ".oysterun");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({ local_host_id: SAMPLE_HOST_ID, port: 4498 }),
    "utf8"
  );
  ensureLocalServiceControlToken({ configDir });

  const mockFetch = async (url) => {
    if (url.endsWith("/health")) {
      return new Response(
        JSON.stringify({
          status: "ok",
          host_local_ready: true,
          local_host_id: SAMPLE_HOST_ID,
          setup_required: false,
          pairing_qr_available: true,
          pairing_qr_target_url: "https://h-xxxxxxxxxxxx.tunnel.oysterun.com",
        }),
        { status: 200 }
      );
    }
    if (url.endsWith("/auth/pairing-qr")) {
      return new Response(
        JSON.stringify({
          status: "pairing_qr_created",
          host_url: "https://h-xxxxxxxxxxxx.tunnel.oysterun.com",
          expires_at: SAMPLE_EXPIRES_AT,
          qr_payload_compact_text: SAMPLE_MANAGED_PAIR_WIRE,
        }),
        { status: 200 }
      );
    }
    return new Response("not found", { status: 404 });
  };

  try {
    // 80x50 TTY: prints instruction BEFORE QR (zero trailing lines after QR), decodes cleanly via jsQR.
    const ttyFit = createSyntheticTty({ isTTY: true, columns: 80, rows: 50 });
    const errFit = createSyntheticTty({ isTTY: false });
    const rcFit = await runCliShowQr([], {
      fetchFn: mockFetch,
      stdin: createSyntheticTty({ isTTY: true }),
      stdout: ttyFit,
      stderr: errFit,
      env: {},
      configDir,
      port: 4498,
    });
    assert.equal(rcFit, 0);
    const outFit = ttyFit.getOutput();
    const instrIdx = outFit.indexOf("Scan inside the Oysterun mobile app to pair this Host.");
    const qrStartIdx = outFit.indexOf(ANSI_WHITE_ON_BLACK);
    assert.ok(instrIdx >= 0 && qrStartIdx > instrIdx, "Instruction must precede QR so R=2 holds");
    assert.ok(outFit.trimEnd().endsWith(ANSI_RESET), "No trailing text lines after QR");
    assert.equal(
      decodeHalfBlockQrWithJsQr(outFit, { expectAnsi: true, scale: 1 }).decodedText,
      SAMPLE_MANAGED_PAIR_WIRE
    );

    // 80x24 TTY: skips QR cleanly with guidance & zero secrets.
    const ttySmall = createSyntheticTty({ isTTY: true, columns: 80, rows: 24 });
    const rcSmall = await runCliShowQr([], {
      fetchFn: mockFetch,
      stdin: createSyntheticTty({ isTTY: true }),
      stdout: ttySmall,
      stderr: errFit,
      env: {},
      configDir,
      port: 4498,
    });
    assert.equal(rcSmall, 0);
    assert.equal(ttySmall.getOutput().includes(ANSI_WHITE_ON_BLACK), false);
    assert.match(ttySmall.getOutput(), /78×41/);
    assert.equal(ttySmall.getOutput().includes(SAMPLE_ENROLLMENT_SECRET), false);

    // --json contract unchanged.
    const jsonOut = createSyntheticTty({ isTTY: false });
    const rcJson = await runCliShowQr(["--json"], {
      fetchFn: mockFetch,
      stdin: createSyntheticTty({ isTTY: false }),
      stdout: jsonOut,
      stderr: errFit,
      env: {},
      configDir,
      port: 4498,
    });
    assert.equal(rcJson, 0);
    const parsedJson = JSON.parse(jsonOut.getOutput());
    assert.equal(parsedJson.ok, true);
    assert.equal(parsedJson.qr_payload_compact_text, SAMPLE_MANAGED_PAIR_WIRE);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
