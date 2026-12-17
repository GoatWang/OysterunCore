// P630: an Agent ID that keeps its case or underscores (AttentionManager, 2027_ItalyTrip, DinosaurMigration) names
// the Browser Root project whose id is the same lowercase slug as the folder; existing lowercase ids are unchanged.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserRootProjectIndex, deriveBrowserRootProjectId } from "./browser-root-project-index.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "oysterun-p630-")));
let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};
try {
  const folders = {};
  for (const name of ["AttentionManager", "2027_ItalyTrip", "DinosaurMigration", "screenmark", "My_Mixed-Case Notes"]) {
    folders[name] = join(root, name);
    mkdirSync(join(folders[name], ".oysterun"), { recursive: true });
    writeFileSync(join(folders[name], ".oysterun", "config.json"), JSON.stringify({ web: { root: "site", access: "public" } }));
  }
  const index = new BrowserRootProjectIndex({ resolveRoot: () => root });
  index.refresh({ reason: "test" });

  check("the folder slug is the project id", () => {
    assert.deepEqual(
      ["AttentionManager", "2027_ItalyTrip", "DinosaurMigration", "My_Mixed-Case Notes"].map(deriveBrowserRootProjectId),
      ["attentionmanager", "2027-italytrip", "dinosaurmigration", "my-mixed-case-notes"]
    );
  });

  check("an Agent ID with capitals, underscores or both finds its project", () => {
    for (const [agentId, folder] of [
      ["AttentionManager", "AttentionManager"],
      ["2027_ItalyTrip", "2027_ItalyTrip"],
      ["DinosaurMigration", "DinosaurMigration"],
      ["My_Mixed-Case_Notes", "My_Mixed-Case Notes"],
    ]) {
      const project = index.resolveProject(agentId);
      assert.equal(project.agent_folder, realpathSync(folders[folder]), agentId);
      assert.equal(project.project_id, deriveBrowserRootProjectId(folder), agentId);
      assert.equal(index.resolveSessionStartFolder(agentId), realpathSync(folders[folder]), `session start ${agentId}`);
    }
  });

  check("lowercase ids and existing projects are unchanged", () => {
    assert.equal(index.resolveProject("attentionmanager").agent_folder, realpathSync(folders.AttentionManager));
    assert.equal(index.resolveProject("2027-italytrip").agent_folder, realpathSync(folders["2027_ItalyTrip"]));
    assert.equal(index.resolveProject("screenmark").project_id, "screenmark");
  });

  check("an unknown id is still unknown, and only direct children are found", () => {
    assert.throws(() => index.resolveProject("NotThere"), (e) => e.code === "browser_root_project_not_found" && /NotThere/.test(e.message));
    assert.throws(() => index.resolveSessionStartFolder("../outside"), (e) => e.code === "agent_folder_missing");
  });
  console.log(`# pass ${passed}`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
