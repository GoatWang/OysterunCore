// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { resolveProductRuntimeHostOrigin } from "./product-runtime-host-origin.mjs";

// P698/P702: a Session or Scheduler run on this Host always reaches it over its
// own loopback listener. The registered Tunnel URL, retired Direct URLs and old
// connection modes never select the runtime address; public links come from
// the Host address instead.
test("runtime origin is this Host's loopback listener, registered or not", () => {
  for (const port of [8802, 49435]) {
    assert.equal(resolveProductRuntimeHostOrigin({ port }), `http://127.0.0.1:${port}`);
    assert.equal(resolveProductRuntimeHostOrigin({ port: String(port) }), `http://127.0.0.1:${port}`);
  }
});

test("an invalid listener port fails instead of producing an address", () => {
  for (const port of [undefined, null, "", 0, 65536, 1.5, "abc"]) {
    assert.throws(() => resolveProductRuntimeHostOrigin({ port }), /Invalid Host listener port/);
  }
});
