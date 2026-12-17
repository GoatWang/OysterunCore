// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAgentFolderAvailability, requireAgentFolder, agentFolderErrorResponse } from "./agent-folder-availability.mjs";

test("folder availability follows disappearance/restoration and separates permission errors", () => {
  const root = mkdtempSync(join(tmpdir(), "p261-folder-"));
  const folder = join(root, "source");
  mkdirSync(folder);
  try {
    assert.equal(readAgentFolderAvailability(folder).available, true);
    renameSync(folder, `${folder}-held`);
    assert.equal(readAgentFolderAvailability(folder).reason, "agent_folder_missing");
    renameSync(`${folder}-held`, folder);
    assert.equal(readAgentFolderAvailability(folder).available, true);
    assert.equal(agentFolderErrorResponse(Object.assign(new Error("vanished"), { code: "ENOENT" }), folder).code, "ENOENT");
    renameSync(folder, `${folder}-held`);
    writeFileSync(folder, "not a directory");
    assert.throws(() => requireAgentFolder(folder), { code: "agent_folder_missing" });
    rmSync(folder);
    renameSync(`${folder}-held`, folder);
    for (const code of ["EACCES", "EPERM", "EIO", "ELOOP"]) {
      const error = Object.assign(new Error(code), { code });
      assert.equal(readAgentFolderAvailability(folder, { realpathSync() { throw error; } }).reason, "agent_folder_unreadable");
      assert.equal(agentFolderErrorResponse(error).code, code);
    }
  } finally {
    rmSync(root, { recursive: true });
  }
});
