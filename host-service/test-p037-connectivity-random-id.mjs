// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createConnectivityRandomId } from "../dev/client/connectivity/random-id.mjs";

const nativeId = createConnectivityRandomId({
  randomUUID() {
    return "12345678-1234-4123-8123-123456789abc";
  },
});
assert.equal(nativeId, "12345678-1234-4123-8123-123456789abc");

const deterministicBytes = Uint8Array.from({ length: 16 }, (_, index) => index);
const fallbackId = createConnectivityRandomId({
  getRandomValues(bytes) {
    bytes.set(deterministicBytes);
    return bytes;
  },
});
assert.equal(fallbackId, "00010203-0405-4607-8809-0a0b0c0d0e0f");
assert.match(
  fallbackId,
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
);

assert.throws(
  () => createConnectivityRandomId({}),
  /requires crypto\.randomUUID\(\) or crypto\.getRandomValues\(\)/,
);

console.log("P037 connectivity random ID checks passed");
