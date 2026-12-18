// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("packaged retry policy is valid and included in host-service npm pack", () => {
  // P840 T4: cross-repo parity against private operation/connectivity/retry-policy.json
  // is verified in private GoatWang/Oysterun against OYSTERUN_CORE_REPO.
  const packaged = JSON.parse(
    readFileSync(new URL("./connectivity/retry-policy.json", import.meta.url), "utf8")
  );
  assert.equal(typeof packaged, "object");
  assert.ok(packaged !== null && Object.keys(packaged).length > 0, "retry-policy.json must be non-empty");

  const packed = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: new URL(".", import.meta.url),
    encoding: "utf8",
  });
  assert.equal(packed.status, 0, packed.stderr);
  const files = JSON.parse(packed.stdout)[0].files.map((entry) => entry.path);
  assert.ok(files.includes("connectivity/retry-policy.json"));
});
