// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const messageLifecycle = readFileSync(
  new URL(
    "../dev/client/web-chat/src/oysterun/OysterunMessageLifecycleCache.ts",
    import.meta.url
  ),
  "utf8"
);

assert.match(
  messageLifecycle,
  /if \(stopped \|\| document\.visibilityState !== 'visible'\) return;/
);
assert.ok(
  messageLifecycle.match(
    /document\.addEventListener\('visibilitychange', handleVisibilityChange\);/g
  )?.length >= 2
);
assert.ok(
  messageLifecycle.match(
    /document\.removeEventListener\('visibilitychange', handleVisibilityChange\);/g
  )?.length >= 2
);

console.log("P037 background transport lifecycle checks passed");
