// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const releaseCheck = pathToFileURL(join(repoRoot, "tool_scripts/test_previous_release_update.mjs")).href;

test("previous-release check closes its registry and exits after the terminal report", () => {
  const childSource = `
    import { createServer } from "node:http";
    import { createConnection } from "node:net";
    import { closeRegistry } from ${JSON.stringify(releaseCheck)};

    const registry = createServer((_request, response) => response.end("ok"));
    await new Promise((resolve, reject) => {
      registry.once("error", reject);
      registry.listen(0, "127.0.0.1", resolve);
    });
    const client = createConnection(registry.address().port, "127.0.0.1");
    client.on("error", () => {});
    await new Promise((resolve) => client.once("connect", resolve));
    await closeRegistry(registry);
    console.log("previous release update check: PASS");
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", childSource], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 5_000,
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "previous release update check: PASS");
});
