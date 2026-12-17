// P690 + P630 (Manager decision, ROUND_20261129): a /sites project segment that ends in
// stray Markdown symbols (*, ~, a backtick, %60) never names a project, so the address
// gets P690's explanation page; a trailing _ names a project only when that project's
// own folder name ends that way. P630's case/underscore resolution is unchanged.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { BrowserRootProjectIndex } from "./browser-root-project-index.mjs";
import { isStrayWebsiteProjectSegment } from "./website-error-page.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "oysterun-p690-p630-")));
let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};
try {
  for (const name of ["agents", "AttentionManager", "2027_ItalyTrip", "DinosaurMigration", "Trail_", "Foo_Bar", "foo-bar"]) {
    mkdirSync(join(root, name, ".oysterun"), { recursive: true });
    writeFileSync(join(root, name, ".oysterun", "config.json"), JSON.stringify({ web: { root: "site", access: "public" } }));
  }
  const index = new BrowserRootProjectIndex({ resolveRoot: () => root });
  index.refresh({ reason: "test" });
  const names = index.listProjects({ includeConflicts: false }).map((p) => basename(p.agent_folder));
  const stray = (segment) => isStrayWebsiteProjectSegment(segment, names);

  check("trailing *, ~, backtick and %60 never name a project", () => {
    for (const segment of ["agents**", "agents*", "agents~", "agents`", "agents%60", "AttentionManager*", "agents_*", "agents*_~"]) {
      assert.equal(stray(segment), true, segment);
    }
    // Without the guard P630's slug match would open the project.
    assert.equal(index.resolveProject("agents**").project_id, "agents");
  });

  check("a trailing _ names a project only when its folder name ends that way", () => {
    assert.equal(stray("Trail_"), false);
    assert.equal(index.resolveProject("Trail_").project_id, "trail");
    assert.equal(stray("agents_"), true);
    assert.equal(stray("AttentionManager_"), true);
    assert.equal(stray("trail_"), true, "exact folder name only");
  });

  check("P630: Agent IDs with capitals or underscores still resolve", () => {
    for (const [segment, id] of [["AttentionManager", "attentionmanager"], ["2027_ItalyTrip", "2027-italytrip"], ["DinosaurMigration", "dinosaurmigration"], ["agents", "agents"]]) {
      assert.equal(stray(segment), false, segment);
      assert.equal(index.resolveProject(segment).project_id, id);
    }
  });

  check("P630: Foo_Bar and foo-bar sharing a slug are still refused", () => {
    assert.equal(stray("Foo_Bar"), false);
    assert.throws(() => index.resolveProject("Foo_Bar"), (error) => error.code === "browser_root_project_id_collision");
    assert.throws(() => index.resolveProject("foo-bar"), (error) => error.code === "browser_root_project_id_collision");
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`p690 + p630 stray project segment: ${passed} passed`);
