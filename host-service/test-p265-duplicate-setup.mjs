// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

test("Duplicate and Resume execute the shared Setup navigation contract", async (t) => {
  const webRoot = new URL("../dev/client/web-chat/", import.meta.url);
  const directory = mkdtempSync(join(new URL("node_modules/", webRoot).pathname, ".p265-actions-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const { build } = createRequire(new URL("package.json", webRoot))("esbuild");
  const output = join(directory, "actions.mjs");
  await build({ entryPoints: [new URL("src/oysterun/sessionRowActions.tsx", webRoot).pathname], outfile: output, bundle: true, platform: "node", format: "esm", nodePaths: [new URL("node_modules", webRoot).pathname], loader: { ".css": "empty", ".svg": "dataurl", ".png": "dataurl" } });
  globalThis.window = { location: { origin: "https://task.invalid", href: "https://task.invalid/app/sessions" }, localStorage: { getItem: () => null, setItem: () => undefined }, addEventListener: () => undefined };
  t.after(() => delete globalThis.window);
  const actions = await import(`${pathToFileURL(output).href}?test=${Date.now()}`);
  const paths = [];
  const row = { session_id: "session / one" };
  actions.openSessionSetupForRow("duplicate", row, (path) => paths.push(path));
  actions.openSessionSetupForRow("resume", row, (path) => paths.push(path));
  assert.deepEqual(paths, ["/app/session-setup?source_session_id=session%20%2F%20one", "/app/session-setup?source_session_id=session%20%2F%20one&resume=1"]);
  assert.equal(actions.RUNNING_SESSION_ROW_ACTIONS.find((item) => item.id === "duplicate").label, "Duplicate Setup");
  assert.equal(actions.HISTORY_SESSION_ROW_ACTIONS.find((item) => item.id === "resume").label, "Resume Chat");
});
