import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";

import {
  P851ZeroTrustAuthService,
  buildCanonicalAuthPayload,
  sha256Hex,
  validateP256SpkiPublicKeyBase64,
} from "./p851-zero-trust-auth.mjs";
import {
  OYSTERUN_DOWNLOAD_QR_URL,
  QR_MAX_V40_L_BYTES,
  QR_QUIET_ZONE_MODULES,
  buildQrSvgDataUriFromText,
  createQrMatrix,
  encodeQrWirePayload,
  projectAccountBindV2Qr,
  projectBrowserApprovalV2Qr,
  projectDevicePairV2Qr,
  serializeQrJsonAscii,
} from "./qr-wire.mjs";

const webChatRequire = createRequire(
  new URL("../dev/client/web-chat/package.json", import.meta.url)
);
const jsQR = webChatRequire("jsqr");

const REPO_ROOT = new URL("../", import.meta.url);
const BOOTSTRAP_HTML_PATH = new URL(
  "dev/client/web-chat/capacitor-bootstrap/index.html",
  REPO_ROOT
);

function decodeSvgDataUriWithJsQr(svgDataUri, moduleScale = 4) {
  assert.match(svgDataUri, /^data:image\/svg\+xml;base64,/);
  const svg = Buffer.from(
    svgDataUri.slice("data:image/svg+xml;base64,".length),
    "base64"
  ).toString("utf8");
  assert.ok(svg.includes('shape-rendering="crispEdges"'), "SVG must set crispEdges");
  const viewBoxMatch = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
  assert.ok(viewBoxMatch, "SVG must include numeric viewBox");
  const size = Number(viewBoxMatch[1]);
  assert.equal(size, Number(viewBoxMatch[2]), "SVG viewBox must be square");
  assert.ok(
    svg.includes(`<rect width="${size}" height="${size}" fill="#fff"/>`),
    "SVG must have explicit white background rect"
  );

  const dark = Array.from({ length: size }, () => new Uint8Array(size));
  const rectRe = /<rect x="(\d+)" y="(\d+)" width="1" height="1"\/>/g;
  let match;
  let darkCount = 0;
  while ((match = rectRe.exec(svg)) !== null) {
    const x = Number(match[1]);
    const y = Number(match[2]);
    dark[y][x] = 1;
    darkCount += 1;
  }
  assert.ok(darkCount > 0, "SVG must contain dark module rects");

  // Verify 4-module white quiet zone on all 4 sides.
  for (let i = 0; i < size; i += 1) {
    for (let q = 0; q < QR_QUIET_ZONE_MODULES; q += 1) {
      assert.equal(dark[q][i], 0, `top quiet zone dark at (${i}, ${q})`);
      assert.equal(dark[size - 1 - q][i], 0, `bottom quiet zone dark at (${i}, ${size - 1 - q})`);
      assert.equal(dark[i][q], 0, `left quiet zone dark at (${q}, ${i})`);
      assert.equal(dark[i][size - 1 - q], 0, `right quiet zone dark at (${size - 1 - q}, ${i})`);
    }
  }

  const pxSize = size * moduleScale;
  const rgba = new Uint8ClampedArray(pxSize * pxSize * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const shade = dark[y][x] ? 0 : 255;
      for (let dy = 0; dy < moduleScale; dy += 1) {
        for (let dx = 0; dx < moduleScale; dx += 1) {
          const offset = ((y * moduleScale + dy) * pxSize + (x * moduleScale + dx)) * 4;
          rgba[offset] = shade;
          rgba[offset + 1] = shade;
          rgba[offset + 2] = shade;
          rgba[offset + 3] = 255;
        }
      }
    }
  }

  const decoded = jsQR(rgba, pxSize, pxSize, { inversionAttempts: "dontInvert" });
  assert.ok(decoded, "jsQR must decode vector SVG rasterization without inversion");
  return { size, decodedText: decoded.data };
}

function loadShippedBootstrapParsers() {
  const html = readFileSync(BOOTSTRAP_HTML_PATH, "utf8");
  const startIdx = html.indexOf("function parseAccountBindQrPayload(value)");
  assert.ok(startIdx >= 0, "parseAccountBindQrPayload must exist in capacitor-bootstrap/index.html");
  const endMarker = "const host = payload.u || payload.direct_host_url || payload.host_url || payload.url;";
  const endIdx = html.indexOf(endMarker, startIdx);
  assert.ok(endIdx > startIdx, "parseQrPayload body must exist in capacitor-bootstrap/index.html");
  const tailIdx = html.indexOf("\n        }", endIdx);
  assert.ok(tailIdx > endIdx);
  const snippet = `
    function normalizeHostOrigin(raw) {
      const url = new URL(String(raw || '').trim());
      return url.origin;
    }
    ${html.slice(startIdx, tailIdx + "\n        }".length)}
    module.exports = { parseAccountBindQrPayload, parseQrPayload };
  `;
  const sandbox = { module: { exports: {} }, URL };
  vm.runInNewContext(snippet, sandbox);
  return sandbox.module.exports;
}

const SAMPLE_FINGERPRINT =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const SAMPLE_HOST_ID = "1186acbe-e15a-46c0-856c-cee39cc175dd";
const SAMPLE_LOCAL_HOST_ID = `local-${SAMPLE_HOST_ID}`;
const SAMPLE_DEVICE_ID = "99887766-5544-3322-1100-aabbccddeeff";
const SAMPLE_ENROLLMENT_ID = "AbCdEfGhIjKlMnOpQrStUv";
const SAMPLE_ENROLLMENT_SECRET = "0123456789abcdefABCDEF_-0123456789abcdefABC";
const SAMPLE_EXPIRES_AT = "2027-01-02T03:00:00.000Z";
const SAMPLE_BIND_CODE = "bind_0123456789abcdef0123456789abcdef012345";
const SAMPLE_PUSH_BOOTSTRAP = {
  host_id: SAMPLE_HOST_ID,
  notification_registration_token:
    "p852push_0123456789abcdefABCDEF_-0123456789abcdefABC",
  purpose: "push_only",
  cloud_api_url: "https://api.oysterun.com",
  cloud_api_stage: "prod",
  expires_at: SAMPLE_EXPIRES_AT,
};

test("P908 T1: Compact wire byte counts and QR versions match §3.3 targets across all 9 flows", () => {
  const cases = [
    {
      name: "Download (Setup 2A)",
      input: OYSTERUN_DOWNLOAD_QR_URL,
      exactBytes: 29,
      exactVersion: 2,
      exactModules: 25,
    },
    {
      name: "Bind v2",
      input: {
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
      },
      exactBytes: 502,
      exactVersion: 15,
      exactModules: 77,
    },
    {
      name: "Managed Pair",
      input: {
        version: 2,
        type: "oysterun_device_pair",
        host_id: SAMPLE_HOST_ID,
        local_host_id: SAMPLE_LOCAL_HOST_ID,
        device_id: SAMPLE_DEVICE_ID,
        host_display_name: "Office Mac",
        host_fingerprint: SAMPLE_FINGERPRINT,
        host_url: "https://h-xxxxxxxxxxxx.tunnel.oysterun.com",
        target_kind: "managed_tunnel",
        allow_device_key: true,
        enrollment_id: SAMPLE_ENROLLMENT_ID,
        enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
        expires_at: SAMPLE_EXPIRES_AT,
      },
      exactBytes: 423,
      exactVersion: 13,
      exactModules: 69,
    },
    {
      name: "Managed + Custom Alias",
      input: {
        version: 2,
        type: "oysterun_device_pair",
        host_id: SAMPLE_HOST_ID,
        local_host_id: SAMPLE_LOCAL_HOST_ID,
        device_id: SAMPLE_DEVICE_ID,
        host_display_name: "Office Mac",
        host_fingerprint: SAMPLE_FINGERPRINT,
        host_url: "https://my-mac.tunnel.oysterun.com",
        custom_host_url: "https://my-mac.tunnel.oysterun.com",
        target_kind: "managed_tunnel",
        allow_device_key: true,
        enrollment_id: SAMPLE_ENROLLMENT_ID,
        enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
        expires_at: SAMPLE_EXPIRES_AT,
      },
      exactBytes: 415,
      exactVersion: 13,
      exactModules: 69,
    },
    {
      name: "Managed One-Time (unchecked)",
      input: {
        version: 2,
        type: "oysterun_device_pair",
        host_id: SAMPLE_HOST_ID,
        local_host_id: SAMPLE_LOCAL_HOST_ID,
        device_id: SAMPLE_DEVICE_ID,
        host_display_name: "Office Mac",
        host_fingerprint: SAMPLE_FINGERPRINT,
        host_url: "https://h-xxxxxxxxxxxx.tunnel.oysterun.com",
        target_kind: "managed_tunnel",
        allow_device_key: false,
        enrollment_id: SAMPLE_ENROLLMENT_ID,
        enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
        expires_at: SAMPLE_EXPIRES_AT,
      },
      exactBytes: 424,
      exactVersion: 13,
      exactModules: 69,
    },
    {
      name: "LAN / Self-Hosted (no push)",
      input: {
        version: 2,
        type: "oysterun_device_pair",
        host_id: SAMPLE_HOST_ID,
        local_host_id: SAMPLE_LOCAL_HOST_ID,
        host_display_name: "Office Mac",
        host_fingerprint: SAMPLE_FINGERPRINT,
        host_url: "https://mac.example.org",
        target_kind: "self_hosted",
        allow_device_key: true,
        enrollment_id: SAMPLE_ENROLLMENT_ID,
        enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
        expires_at: SAMPLE_EXPIRES_AT,
      },
      exactBytes: 401,
      exactVersion: 13,
      exactModules: 69,
    },
    {
      name: "Self-Hosted + Push",
      input: {
        version: 2,
        type: "oysterun_device_pair",
        host_id: SAMPLE_HOST_ID,
        local_host_id: SAMPLE_LOCAL_HOST_ID,
        host_display_name: "Office Mac",
        host_fingerprint: SAMPLE_FINGERPRINT,
        host_url: "https://mac.example.org",
        target_kind: "self_hosted",
        allow_device_key: true,
        cloud_push: SAMPLE_PUSH_BOOTSTRAP,
        enrollment_id: SAMPLE_ENROLLMENT_ID,
        enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
        expires_at: SAMPLE_EXPIRES_AT,
      },
      exactBytes: 684,
      exactVersion: 18,
      exactModules: 89,
    },
    {
      name: "Self-Hosted + Push (long domain stress)",
      input: {
        version: 2,
        type: "oysterun_device_pair",
        host_id: SAMPLE_HOST_ID,
        local_host_id: SAMPLE_LOCAL_HOST_ID,
        host_display_name: "Office Mac",
        host_fingerprint: SAMPLE_FINGERPRINT,
        host_url: `https://${"a".repeat(60)}.${"b".repeat(60)}.example.org`,
        target_kind: "self_hosted",
        allow_device_key: true,
        cloud_push: SAMPLE_PUSH_BOOTSTRAP,
        enrollment_id: SAMPLE_ENROLLMENT_ID,
        enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
        expires_at: SAMPLE_EXPIRES_AT,
      },
      exactBytes: 802,
      exactVersion: 20,
      exactModules: 97,
    },
    {
      name: "Browser Approval v2",
      input: {
        version: 2,
        type: "oysterun_browser_approval",
        host_id: SAMPLE_HOST_ID,
        host_url: "https://h-xxxxxxxxxxxx.tunnel.oysterun.com",
        transaction_id: `apr_${SAMPLE_HOST_ID}`,
        verification_code: "4829",
        browser_poll_secret: "MUST_NEVER_ENTER_QR_SECRET_VALUE",
      },
      exactBytes: 197,
      exactVersion: 9,
      exactModules: 53,
    },
  ];

  for (const c of cases) {
    const wire = encodeQrWirePayload(c.input);
    const matrix = createQrMatrix(wire);
    assert.equal(
      matrix.byteLength,
      c.exactBytes,
      `${c.name}: expected ${c.exactBytes} bytes, got ${matrix.byteLength}`
    );
    assert.equal(
      matrix.qrVersion,
      c.exactVersion,
      `${c.name}: expected V${c.exactVersion}, got V${matrix.qrVersion}`
    );
    assert.equal(
      matrix.moduleCount,
      c.exactModules,
      `${c.name}: expected ${c.exactModules} modules, got ${matrix.moduleCount}`
    );
  }
});

test("P908 T2: Strict allowlists, conflict/false protection, no v1->v2 upgrade, and zero poll-secret leakage", () => {
  const pairOut = projectDevicePairV2Qr({
    version: 2,
    type: "oysterun_device_pair",
    host_id: SAMPLE_HOST_ID,
    local_host_id: SAMPLE_LOCAL_HOST_ID,
    device_id: SAMPLE_DEVICE_ID,
    host_display_name: "Strip Me",
    host_fingerprint: SAMPLE_FINGERPRINT,
    host_url: "http://192.168.1.50:4402",
    custom_host_url: "https://alias.tunnel.oysterun.com",
    target_kind: "self_hosted",
    allow_device_key: false,
    enrollment_id: SAMPLE_ENROLLMENT_ID,
    enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
    expires_at: SAMPLE_EXPIRES_AT,
    extra_unlisted: "must-drop",
  });
  assert.deepEqual(Object.keys(pairOut), [
    "version",
    "type",
    "h",
    "host_fingerprint",
    "u",
    "target_kind",
    "allow_device_key",
    "enrollment_id",
    "enrollment_secret",
    "expires_at",
  ]);
  assert.equal(pairOut.u, "http://192.168.1.50:4402");
  assert.equal(pairOut.allow_device_key, false);
  assert.equal("local_host_id" in pairOut, false);
  assert.equal("device_id" in pairOut, false);
  assert.equal("host_display_name" in pairOut, false);
  assert.equal("custom_host_url" in pairOut, false);

  const bindOut = projectAccountBindV2Qr({
    type: "oysterun_account_bind",
    version: 2,
    bind_code: SAMPLE_BIND_CODE,
    host_id: SAMPLE_HOST_ID,
    host_display_name: "Host A",
    expires_at: SAMPLE_EXPIRES_AT,
    host_fingerprint: SAMPLE_FINGERPRINT,
    allow_device_key: false,
    local_enrollment: {
      enrollment_id: SAMPLE_ENROLLMENT_ID,
      enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
      host_fingerprint: SAMPLE_FINGERPRINT,
      allow_device_key: false,
      expires_at: SAMPLE_EXPIRES_AT,
    },
  });
  assert.equal(bindOut.allow_device_key, false);
  assert.deepEqual(Object.keys(bindOut.local_enrollment), [
    "enrollment_id",
    "enrollment_secret",
    "expires_at",
  ]);

  // Conflict rejection (never fold conflict or non-boolean to true).
  assert.throws(() =>
    projectAccountBindV2Qr({
      type: "oysterun_account_bind",
      version: 2,
      bind_code: SAMPLE_BIND_CODE,
      host_id: SAMPLE_HOST_ID,
      host_display_name: "Host A",
      expires_at: SAMPLE_EXPIRES_AT,
      host_fingerprint: SAMPLE_FINGERPRINT,
      allow_device_key: true,
      local_enrollment: {
        enrollment_id: SAMPLE_ENROLLMENT_ID,
        enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
        host_fingerprint: SAMPLE_FINGERPRINT,
        allow_device_key: false,
        expires_at: SAMPLE_EXPIRES_AT,
      },
    })
  );
  assert.throws(() =>
    projectAccountBindV2Qr({
      type: "oysterun_account_bind",
      version: 2,
      bind_code: SAMPLE_BIND_CODE,
      host_id: SAMPLE_HOST_ID,
      host_display_name: "Host A",
      expires_at: SAMPLE_EXPIRES_AT,
      host_fingerprint: SAMPLE_FINGERPRINT,
      allow_device_key: "true",
      local_enrollment: {
        enrollment_id: SAMPLE_ENROLLMENT_ID,
        enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
        expires_at: SAMPLE_EXPIRES_AT,
      },
    })
  );
  assert.throws(() =>
    projectAccountBindV2Qr({
      type: "oysterun_account_bind",
      version: 2,
      bind_code: SAMPLE_BIND_CODE,
      host_id: SAMPLE_HOST_ID,
      host_display_name: "Host A",
      expires_at: SAMPLE_EXPIRES_AT,
      host_fingerprint: SAMPLE_FINGERPRINT,
      allow_device_key: true,
      local_enrollment: {
        enrollment_id: SAMPLE_ENROLLMENT_ID,
        enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
        host_fingerprint: "sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
        expires_at: SAMPLE_EXPIRES_AT,
      },
    })
  );

  // Never silently upgrade v1 bind to v2.
  const v1BindWire = encodeQrWirePayload({
    type: "oysterun_account_bind",
    version: 1,
    bind_code: SAMPLE_BIND_CODE,
    host_id: SAMPLE_HOST_ID,
    host_display_name: "Legacy V1",
    expires_at: SAMPLE_EXPIRES_AT,
  });
  const v1Parsed = JSON.parse(v1BindWire);
  assert.equal(v1Parsed.version, 1);
  assert.equal("local_enrollment" in v1Parsed, false);

  // Minimal CLI fixture compatibility (§5.2 Note #4).
  const minimalWire = encodeQrWirePayload(
    {
      type: "oysterun_account_bind",
      version: 2,
      bind_code: "bind-a010-v2",
      host_id: "host-a010-001",
      local_enrollment: {
        enrollment_id: "enr-a010",
        enrollment_secret: "sec-a010",
        host_fingerprint: "fp-a010",
      },
    },
    { allowMinimalCliFixture: true }
  );
  const minimalParsed = JSON.parse(minimalWire);
  assert.equal(minimalParsed.version, 2);
  assert.equal(minimalParsed.host_fingerprint, "fp-a010");
  assert.equal(minimalParsed.local_enrollment.enrollment_id, "enr-a010");

  // Browser approval never leaks browser_poll_secret.
  const approvalOut = projectBrowserApprovalV2Qr({
    version: 2,
    type: "oysterun_browser_approval",
    host_id: SAMPLE_HOST_ID,
    host_url: "https://h-v5sblqhvlzkavyn3.tunnel.oysterun.com",
    transaction_id: "bap_abc123",
    verification_code: "1234",
    browser_poll_secret: "TOP_SECRET_POLL_TOKEN",
  });
  assert.deepEqual(approvalOut, {
    version: 2,
    type: "oysterun_browser_approval",
    h: SAMPLE_HOST_ID,
    u: "https://h-v5sblqhvlzkavyn3.tunnel.oysterun.com",
    approval_id: "bap_abc123",
  });
  assert.equal(JSON.stringify(approvalOut).includes("TOP_SECRET_POLL_TOKEN"), false);
});

test("P908 T3: Real shipped capacitor-bootstrap/index.html parsers accept all compact v2 QR projections verbatim", () => {
  const { parseAccountBindQrPayload, parseQrPayload } = loadShippedBootstrapParsers();

  for (const allowKey of [true, false]) {
    const bindWire = encodeQrWirePayload({
      type: "oysterun_account_bind",
      version: 2,
      bind_code: SAMPLE_BIND_CODE,
      host_id: SAMPLE_HOST_ID,
      host_display_name: "台北 Studio 😀",
      expires_at: SAMPLE_EXPIRES_AT,
      host_fingerprint: SAMPLE_FINGERPRINT,
      allow_device_key: allowKey,
      local_enrollment: {
        enrollment_id: SAMPLE_ENROLLMENT_ID,
        enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
        host_fingerprint: SAMPLE_FINGERPRINT,
        allow_device_key: allowKey,
        expires_at: SAMPLE_EXPIRES_AT,
      },
    });
    const parsedBind = parseAccountBindQrPayload(bindWire);
    assert.ok(parsedBind);
    assert.equal(parsedBind.version, 2);
    assert.equal(parsedBind.bind_code, SAMPLE_BIND_CODE);
    assert.equal(parsedBind.host_id, SAMPLE_HOST_ID);
    assert.equal(parsedBind.host_display_name, "台北 Studio 😀");
    assert.equal(parsedBind.allow_device_key, allowKey);
    assert.equal(parsedBind.host_fingerprint, SAMPLE_FINGERPRINT);
    assert.equal(parsedBind.local_enrollment.host_fingerprint, SAMPLE_FINGERPRINT);
    assert.equal(parsedBind.local_enrollment.allow_device_key, allowKey);
    assert.equal(parsedBind.local_enrollment.enrollment_id, SAMPLE_ENROLLMENT_ID);
    assert.equal(parsedBind.local_enrollment.enrollment_secret, SAMPLE_ENROLLMENT_SECRET);
  }

  const pairPushWire = encodeQrWirePayload({
    version: 2,
    type: "oysterun_device_pair",
    host_id: SAMPLE_HOST_ID,
    local_host_id: SAMPLE_LOCAL_HOST_ID,
    host_display_name: "Office",
    host_fingerprint: SAMPLE_FINGERPRINT,
    host_url: "https://host.example.com:8443",
    target_kind: "self_hosted",
    allow_device_key: false,
    cloud_push: SAMPLE_PUSH_BOOTSTRAP,
    enrollment_id: SAMPLE_ENROLLMENT_ID,
    enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
    expires_at: SAMPLE_EXPIRES_AT,
  });
  const parsedPair = parseQrPayload(pairPushWire);
  assert.equal(parsedPair.kind, "device_pair");
  assert.equal(parsedPair.origin, "https://host.example.com:8443");
  assert.equal(parsedPair.hostId, SAMPLE_HOST_ID);
  assert.equal(parsedPair.hostFingerprint, SAMPLE_FINGERPRINT);
  assert.equal(parsedPair.allowDeviceKey, false);
  assert.equal(parsedPair.targetKind, "self_hosted");
  assert.equal(parsedPair.cloudPush.purpose, "push_only");
  assert.equal(parsedPair.cloudPush.notification_registration_token, SAMPLE_PUSH_BOOTSTRAP.notification_registration_token);

  const approvalWire = encodeQrWirePayload({
    version: 2,
    type: "oysterun_browser_approval",
    host_id: SAMPLE_HOST_ID,
    host_url: "https://h-v5sblqhvlzkavyn3.tunnel.oysterun.com",
    transaction_id: "bap_tx_908",
  });
  const parsedApproval = parseQrPayload(approvalWire);
  assert.equal(parsedApproval.kind, "browser_approval");
  assert.equal(parsedApproval.origin, "https://h-v5sblqhvlzkavyn3.tunnel.oysterun.com");
  assert.equal(parsedApproval.hostId, SAMPLE_HOST_ID);
  assert.equal(parsedApproval.transactionId, "bap_tx_908");
});

test("P908 T4: 22-char base64url enrollment_id uniqueness, full 32-byte secret, canonical signature, replay/expiry/legacy enr_ compat", () => {
  const dir = mkdtempSync(join(tmpdir(), "p908-auth-"));
  let fakeNow = Date.now();
  try {
    const auth = new P851ZeroTrustAuthService({
      configDir: dir,
      getHostId: () => SAMPLE_HOST_ID,
      getHostDisplayName: () => "P908 Host",
      now: () => fakeNow,
    });
    const identity = auth.getHostIdentitySummary();

    // 500 sampled IDs: 22 unpadded base64url chars, 100% unique, full 32-byte secret.
    const seen = new Set();
    for (let i = 0; i < 500; i += 1) {
      const p = auth.createDeviceEnrollmentProof({ allowDeviceKey: true });
      assert.match(p.enrollment_id, /^[A-Za-z0-9_-]{22}$/);
      assert.equal(seen.has(p.enrollment_id), false);
      seen.add(p.enrollment_id);
      assert.equal(Buffer.from(p.enrollment_secret, "base64url").length, 32);
      assert.equal(auth.cancelDeviceEnrollmentProof(p.enrollment_id), true);
    }

    // Redeem with real P-256 canonical proof-of-possession signature, then verify replay rejection.
    const proof = auth.createDeviceEnrollmentProof({ allowDeviceKey: true });
    const entry = auth.enrollments.get(proof.enrollment_id);
    assert.ok(entry);
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pubDerB64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
    const keyInfo = validateP256SpkiPublicKeyBase64(pubDerB64);

    const signEnrollment = (enrId, enrSecret, expiresAtMs, hostId = identity.host_id) => {
      const canonical = buildCanonicalAuthPayload({
        operation: "device-enrollment",
        hostId,
        hostFingerprint: identity.host_fingerprint,
        credentialId: keyInfo.keyFingerprint,
        transactionId: enrId,
        nonce: enrSecret,
        expiresAtMs,
        extra: { public_key_fingerprint: keyInfo.keyFingerprint },
      });
      const signer = createSign("SHA256");
      signer.update(canonical);
      signer.end();
      return signer.sign(privateKey).toString("base64");
    };

    const sigB64 = signEnrollment(proof.enrollment_id, proof.enrollment_secret, entry.expires_at_ms);
    const okRes = auth.enrollNativeHardwareDevice({
      enrollmentId: proof.enrollment_id,
      enrollmentSecret: proof.enrollment_secret,
      hostId: identity.host_id,
      hostFingerprint: identity.host_fingerprint,
      publicKeySpkiB64: pubDerB64,
      proofOfPossessionSignatureB64: sigB64,
      label: "iPhone P908",
      platform: "ios",
      hardwareBacked: true,
    });
    assert.equal(okRes.ok, true, `Expected enrollment to succeed: ${JSON.stringify(okRes)}`);

    // Replay must fail.
    const replayRes = auth.enrollNativeHardwareDevice({
      enrollmentId: proof.enrollment_id,
      enrollmentSecret: proof.enrollment_secret,
      hostId: identity.host_id,
      hostFingerprint: identity.host_fingerprint,
      publicKeySpkiB64: pubDerB64,
      proofOfPossessionSignatureB64: sigB64,
      label: "iPhone P908",
      platform: "ios",
      hardwareBacked: true,
    });
    assert.equal(replayRes.ok, false);
    assert.equal(replayRes.code, "enrollment_proof_invalid");

    // Wrong host rejection.
    const wrongHostProof = auth.createDeviceEnrollmentProof({ allowDeviceKey: true });
    const wrongHostRes = auth.enrollNativeHardwareDevice({
      enrollmentId: wrongHostProof.enrollment_id,
      enrollmentSecret: wrongHostProof.enrollment_secret,
      hostId: "wrong-host-id",
      hostFingerprint: identity.host_fingerprint,
      publicKeySpkiB64: pubDerB64,
      proofOfPossessionSignatureB64: sigB64,
      label: "iPhone P908",
      platform: "ios",
      hardwareBacked: true,
    });
    assert.equal(wrongHostRes.ok, false);
    assert.equal(wrongHostRes.code, "host_identity_mismatch");
    assert.equal(auth.cancelDeviceEnrollmentProof(wrongHostProof.enrollment_id), true);

    // One-time-only (allow_device_key: false) rejects persistent device key enrollment.
    const oneTimeProof = auth.createDeviceEnrollmentProof({ allowDeviceKey: false });
    const oneTimeEntry = auth.enrollments.get(oneTimeProof.enrollment_id);
    const oneTimeSig = signEnrollment(
      oneTimeProof.enrollment_id,
      oneTimeProof.enrollment_secret,
      oneTimeEntry.expires_at_ms
    );
    const oneTimeRes = auth.enrollNativeHardwareDevice({
      enrollmentId: oneTimeProof.enrollment_id,
      enrollmentSecret: oneTimeProof.enrollment_secret,
      hostId: identity.host_id,
      hostFingerprint: identity.host_fingerprint,
      publicKeySpkiB64: pubDerB64,
      proofOfPossessionSignatureB64: oneTimeSig,
      label: "iPhone P908",
      platform: "ios",
      hardwareBacked: true,
    });
    assert.equal(oneTimeRes.ok, false);
    assert.equal(oneTimeRes.code, "one_time_qr_enrollment_not_allowed");
    assert.equal(auth.cancelDeviceEnrollmentProof(oneTimeProof.enrollment_id), true);

    // Expired proof rejection.
    const expProof = auth.createDeviceEnrollmentProof({ allowDeviceKey: true });
    const expEntry = auth.enrollments.get(expProof.enrollment_id);
    const expSig = signEnrollment(expProof.enrollment_id, expProof.enrollment_secret, expEntry.expires_at_ms);
    fakeNow = expEntry.expires_at_ms + 1000;
    const expRes = auth.enrollNativeHardwareDevice({
      enrollmentId: expProof.enrollment_id,
      enrollmentSecret: expProof.enrollment_secret,
      hostId: identity.host_id,
      hostFingerprint: identity.host_fingerprint,
      publicKeySpkiB64: pubDerB64,
      proofOfPossessionSignatureB64: expSig,
      label: "iPhone P908",
      platform: "ios",
      hardwareBacked: true,
    });
    assert.equal(expRes.ok, false);
    assert.equal(expRes.code, "enrollment_proof_expired");

    // Legacy enr_<uuid> ID compatibility: redemption & cancellation work identically as opaque string.
    const legacyCancelId = "enr_11111111-2222-3333-4444-555555555555";
    auth.enrollments.set(legacyCancelId, {
      enrollment_id: legacyCancelId,
      host_id: identity.host_id,
      secret_hash: sha256Hex("legacy-cancel-secret"),
      expires_at: new Date(fakeNow + 60_000).toISOString(),
      expires_at_ms: fakeNow + 60_000,
      source: "pairing_qr",
      allow_device_key: true,
      consumed: false,
      cancelled: false,
    });
    assert.equal(auth.cancelDeviceEnrollmentProof(legacyCancelId), true);
    assert.equal(auth.cancelDeviceEnrollmentProof(legacyCancelId), false);

    const legacyRedeemId = "enr_22222222-3333-4444-5555-666666666666";
    const legacySecret = "legacy-secret-32-bytes-placeholder-value";
    const legacyExp = fakeNow + 60_000;
    auth.enrollments.set(legacyRedeemId, {
      enrollment_id: legacyRedeemId,
      host_id: identity.host_id,
      secret_hash: sha256Hex(legacySecret),
      expires_at: new Date(legacyExp).toISOString(),
      expires_at_ms: legacyExp,
      source: "pairing_qr",
      allow_device_key: true,
      consumed: false,
      cancelled: false,
    });
    const { publicKey: pub2, privateKey: priv2 } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pub2B64 = pub2.export({ type: "spki", format: "der" }).toString("base64");
    const keyInfo2 = validateP256SpkiPublicKeyBase64(pub2B64);
    const legacyCanonical = buildCanonicalAuthPayload({
      operation: "device-enrollment",
      hostId: identity.host_id,
      hostFingerprint: identity.host_fingerprint,
      credentialId: keyInfo2.keyFingerprint,
      transactionId: legacyRedeemId,
      nonce: legacySecret,
      expiresAtMs: legacyExp,
      extra: { public_key_fingerprint: keyInfo2.keyFingerprint },
    });
    const signer2 = createSign("SHA256");
    signer2.update(legacyCanonical);
    signer2.end();
    const legacySig = signer2.sign(priv2).toString("base64");
    const legacyRes = auth.enrollNativeHardwareDevice({
      enrollmentId: legacyRedeemId,
      enrollmentSecret: legacySecret,
      hostId: identity.host_id,
      hostFingerprint: identity.host_fingerprint,
      publicKeySpkiB64: pub2B64,
      proofOfPossessionSignatureB64: legacySig,
      label: "Legacy ID Phone",
      platform: "ios",
      hardwareBacked: true,
    });
    assert.equal(legacyRes.ok, true, `Legacy enr_ ID must redeem cleanly: ${JSON.stringify(legacyRes)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P908 T5 & T6: Real jsQR SVG decode + lossless ASCII Unicode escaping (台北😀, quotes, backslashes)", () => {
  const trickyBind = {
    type: "oysterun_account_bind",
    version: 2,
    bind_code: SAMPLE_BIND_CODE,
    host_id: SAMPLE_HOST_ID,
    host_display_name: '台北 "Lab" \\ Node 😀',
    expires_at: SAMPLE_EXPIRES_AT,
    host_fingerprint: SAMPLE_FINGERPRINT,
    allow_device_key: true,
    local_enrollment: {
      enrollment_id: SAMPLE_ENROLLMENT_ID,
      enrollment_secret: SAMPLE_ENROLLMENT_SECRET,
      expires_at: SAMPLE_EXPIRES_AT,
    },
  };
  const wire = encodeQrWirePayload(trickyBind);
  // Pure 7-bit ASCII wire text, escaped once (no double backslash before u53f0).
  assert.match(wire, /^[\x20-\x7e]+$/);
  assert.ok(wire.includes("\\u53f0\\u5317"), "CJK must be single-pass \\uXXXX escaped");
  assert.ok(wire.includes("\\ud83d\\ude00"), "Emoji surrogate pair must be \\uXXXX escaped");
  assert.equal(wire.includes("\\\\u53f0"), false, "Must never double-escape \\uXXXX");
  assert.equal(JSON.parse(wire).host_display_name, '台北 "Lab" \\ Node 😀');

  const svgUri = buildQrSvgDataUriFromText(wire);
  const { decodedText } = decodeSvgDataUriWithJsQr(svgUri, 4);
  assert.equal(decodedText, wire);
  assert.deepEqual(JSON.parse(decodedText), projectAccountBindV2Qr(trickyBind));

  // Verify standalone serializeQrJsonAscii round-trip with control chars too.
  const controlObj = { text: "line1\nline2\t\"quoted\"\\台北😀" };
  const ascii = serializeQrJsonAscii(controlObj);
  assert.match(ascii, /^[\x20-\x7e]+$/);
  assert.deepEqual(JSON.parse(ascii), controlObj);
});

test("P908 T7: V40-L overflow fails closed without leaking secrets", () => {
  const secretToken = "SUPER_SECRET_ENROLLMENT_TOKEN_DO_NOT_LEAK_908";
  const oversized = {
    type: "oysterun_account_bind",
    version: 2,
    bind_code: "bind_secret_code_908",
    host_id: SAMPLE_HOST_ID,
    host_display_name: "X".repeat(QR_MAX_V40_L_BYTES + 200),
    expires_at: SAMPLE_EXPIRES_AT,
    host_fingerprint: SAMPLE_FINGERPRINT,
    allow_device_key: true,
    local_enrollment: {
      enrollment_id: SAMPLE_ENROLLMENT_ID,
      enrollment_secret: secretToken,
      expires_at: SAMPLE_EXPIRES_AT,
    },
  };
  assert.throws(
    () => encodeQrWirePayload(oversized),
    (err) => {
      assert.equal(err.code, "QR_PAYLOAD_OVERFLOW");
      assert.equal(err.message.includes(secretToken), false);
      assert.equal(err.message.includes("bind_secret_code_908"), false);
      return true;
    }
  );
});

test("P908 T8: Web QR CSS targets and P800 container-query compatibility invariants hold", () => {
  const setupCss = readFileSync(
    new URL("dev/client/web-chat/src/oysterun/surfaces/setup/OysterunSetupSurface.css", REPO_ROOT),
    "utf8"
  );
  assert.match(setupCss, /#setup-download-qr-image\s*\{\s*inline-size:\s*min\(100%,\s*231px\)/);
  assert.match(setupCss, /#setup-pair-qr-image\s*\{\s*inline-size:\s*min\(100%,\s*504px,\s*calc\(100dvh - 35px\)\)/);

  const webStyles = readFileSync(
    new URL("dev/client/web/src/styles.css", REPO_ROOT),
    "utf8"
  );
  assert.match(webStyles, /\.host-login-qr-panel\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(webStyles, /\.host-login-qr-image\s*\{[\s\S]*?inline-size:\s*min\(100%,\s*504px,\s*calc\(100dvh - 120px\)\)/);

  const sharedFrame = readFileSync(
    new URL("dev/client/web-chat/src/oysterun/surfaces/shared/SharedHostFrame.tsx", REPO_ROOT),
    "utf8"
  );
  assert.match(sharedFrame, /@container host-prefs \(max-width: 599\.98px\)/);
  assert.doesNotMatch(sharedFrame, /@container\s+host-prefs\s*\(\s*min-width:\s*600px\s*\)/);

  const authCss = readFileSync(
    new URL("dev/client/web-chat/src/oysterun/OysterunHostAuthBoundary.css", REPO_ROOT),
    "utf8"
  );
  assert.match(authCss, /\.oysterun-host-login-approval-qr\s*\{[\s\S]*?inline-size:\s*min\(100%,\s*366px\)/);
  assert.doesNotMatch(authCss, /width:\s*100vw/);
});
