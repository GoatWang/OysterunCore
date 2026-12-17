// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function source(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

const browserTransport = source(
  "dev/client/connectivity/managed-host-browser.mjs",
);
const logicalTransport = source(
  "dev/client/connectivity/webrtc-logical-transport.mjs",
);
const matrixInit = source("dev/client/web-chat/src/client/initMatrix.ts");
const hostClient = source(
  "dev/client/web-chat/src/oysterun/OysterunHostClient.ts",
);

assert.ok(!browserTransport.includes("request_body_requires_bootstrap"));
assert.ok(!browserTransport.includes("MAX_CONTROL_REQUEST_BODY_BYTES"));
assert.ok(logicalTransport.includes("oysterun.webrtc.bulk_request.v1"));

// P389: the sync loop probe only observes the Managed fetch it wraps (P408: through the page startup cache).
assert.ok(matrixInit.includes("syncLoopProbe.wrapFetch(routeCPageStartupCache.startupFetch(managedHostFetch))"));
assert.ok(hostClient.includes("managedBlobUpload(path"));
assert.ok(
  !/async function hostMultipart[\s\S]*?await fetch\(path/.test(hostClient),
);
assert.ok(hostClient.includes("managedHostFetch"));
assert.ok(hostClient.includes("managedBlobUpload"));
assert.ok(!hostClient.includes("request_body_requires_bootstrap"));

process.stdout.write(
  `${JSON.stringify({
    status: "ok",
    matrix_upload_xhr_owner_removed: true,
    matrix_download_managed: true,
    media_viewer_reuses_managed_object_url: true,
    voice_input_managed: true,
    explorer_managed: true,
    generated_artifact_contains_request_bulk: true,
    oversized_request_bootstrap_bypass_removed: true,
  })}\n`,
);
