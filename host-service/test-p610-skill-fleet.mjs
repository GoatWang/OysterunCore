// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OYSTERUN_SKILL_INSTALL_RECORD,
  OYSTERUN_SKILL_SLOTS,
  listOysterunSkillFolders,
  markOysterunSkillsReminderSeen,
  readOysterunSkillsReminder,
  readOysterunSkillsStatus,
  updateAllOysterunSkills,
} from "./oysterun-skill-fleet.mjs";
import {
  buildProductSkillFileManifest,
  getOysterunProviderSkillSourceRoot,
  installOysterunProviderSkillSet,
} from "./session-manager.mjs";
import { HOST_PRODUCT_CAPABILITY_SCOPES } from "./runtime-capability-catalog.mjs";

const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
const sourceRoot = getOysterunProviderSkillSourceRoot();

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), "p610-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "root");
  mkdirSync(root);
  const project = (name) => { const path = join(root, name); mkdirSync(path, { recursive: true }); return path; };
  return { dir, root, project };
}

const install = ({ cwd, provider }) => installOysterunProviderSkillSet({ cwd, provider, overwrite: true });
const options = (root, sessionFolders = []) => ({ browseRoot: root, sessionFolders, sourceRoot, buildManifest: buildProductSkillFileManifest });
const slot = (status, name, root) => status.folders.find((folder) => folder.name === name).skills.find((skill) => skill.root === root);

function makeOlder(target) {
  // An older Host's copy: one module file differs and there is no install record.
  writeFileSync(join(target, "modules", "oysterun-mail", "SKILL.md"), "older text\n");
  rmSync(join(target, OYSTERUN_SKILL_INSTALL_RECORD), { force: true });
}

test("slots: one row per skill folder, agy and OpenCode share .agents/skills", () => {
  assert.deepEqual(OYSTERUN_SKILL_SLOTS.map((s) => [s.root, s.providers]), [
    [".claude/skills", ["claude"]], [".codex/skills", ["codex"]], [".grok/skills", ["xai"]], [".agents/skills", ["agy", "opencode"]],
  ]);
});

test("a Host install writes the hash record and reads as up to date", (t) => {
  const { root, project } = workspace(t);
  const a = project("a");
  install({ cwd: a, provider: "claude" });
  assert.ok(existsSync(join(a, ".claude/skills/Oysterun", OYSTERUN_SKILL_INSTALL_RECORD)));
  const status = readOysterunSkillsStatus(options(root));
  assert.equal(slot(status, "a", ".claude/skills").state, "up_to_date");
  assert.equal(slot(status, "a", ".codex/skills").state, "not_installed");
});

test("folders: Browser Root first level plus Session folders inside it, nothing outside", (t) => {
  const { dir, root, project } = workspace(t);
  project("a"); project(".hidden"); project("b/deep/child");
  const outside = join(dir, "outside"); mkdirSync(outside);
  symlinkSync(outside, join(root, "link"));
  const folders = listOysterunSkillFolders({ browseRoot: root, sessionFolders: [join(root, "b/deep/child"), outside, "", join(root, "missing")] });
  assert.deepEqual(folders.map((f) => [f.path.slice(f.path.indexOf("/root/")), f.source]), [
    ["/root/a", "browser_root"], ["/root/b", "browser_root"], ["/root/b/deep/child", "session"],
  ]);
});

test("update all: outdated owned copies update; missing stay missing; not owned and user-edited are skipped", async (t) => {
  const { root, project } = workspace(t);
  const old = project("old"); install({ cwd: old, provider: "codex" }); makeOlder(join(old, ".codex/skills/Oysterun"));
  const edited = project("edited"); install({ cwd: edited, provider: "agy" });
  writeFileSync(join(edited, ".agents/skills/Oysterun/SKILL.md"), readFileSync(join(edited, ".agents/skills/Oysterun/SKILL.md"), "utf8") + "\nmy note\n");
  const foreign = project("foreign"); mkdirSync(join(foreign, ".claude/skills/Oysterun"), { recursive: true });
  writeFileSync(join(foreign, ".claude/skills/Oysterun/SKILL.md"), "user's own skill\n");
  const before = readOysterunSkillsStatus(options(root));
  assert.equal(slot(before, "old", ".codex/skills").state, "outdated");
  assert.equal(slot(before, "edited", ".agents/skills").state, "modified");
  assert.equal(slot(before, "foreign", ".claude/skills").state, "not_owned");
  assert.equal(before.updatable, 1);
  assert.equal(slot(before, "old", ".codex/skills").files_differ, 1);

  const job = {};
  const result = await updateAllOysterunSkills({ ...options(root), install, job });
  assert.equal(job.state, "finished");
  assert.equal(job.total, 1);
  assert.equal(job.done, 1);
  assert.deepEqual(result.updated.map((u) => [u.folder.endsWith("/old"), u.root]), [[true, ".codex/skills"]]);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.skipped.map((s) => [s.root, s.state]).sort(), [[".agents/skills", "modified"], [".claude/skills", "not_owned"]]);
  assert.equal(slot(result.after, "old", ".codex/skills").state, "up_to_date");
  assert.equal(readFileSync(join(foreign, ".claude/skills/Oysterun/SKILL.md"), "utf8"), "user's own skill\n");
  assert.match(readFileSync(join(edited, ".agents/skills/Oysterun/SKILL.md"), "utf8"), /my note/);
  assert.equal(existsSync(join(old, ".claude")), false, "a missing skill set is not installed");
  assert.equal(result.after.updatable, 0);
});

test("one failing install is reported and the others still update", async (t) => {
  const { root, project } = workspace(t);
  for (const name of ["x", "y"]) { const p = project(name); install({ cwd: p, provider: "claude" }); makeOlder(join(p, ".claude/skills/Oysterun")); }
  const result = await updateAllOysterunSkills({ ...options(root), install: (args) => { if (args.cwd.endsWith("/x")) throw Object.assign(new Error("disk full"), { reason: "write_failed" }); return install(args); } });
  assert.deepEqual(result.failed.map((f) => [f.folder.endsWith("/x"), f.reason]), [[true, "write_failed"]]);
  assert.equal(result.updated.length, 1);
});

test("Host routes: status readable with skills:read, update-all and dismiss only for the Host owner", () => {
  assert.ok(HOST_PRODUCT_CAPABILITY_SCOPES.includes("skills:read"));
  assert.ok(!HOST_PRODUCT_CAPABILITY_SCOPES.some((scope) => scope.startsWith("provider_skill:")));
  const start = serverSource.indexOf('path === "/skills/status" || path === "/skills/update-all"');
  assert.ok(start > 0);
  const block = serverSource.slice(start, start + 1600);
  assert.match(block, /if \(!read && isRuntimeCapabilityOnly\(claims\)\)[\s\S]*?403[\s\S]*?oysterun_skills_update_owner_only/);
  assert.ok(block.indexOf("oysterun_skills_update_owner_only") < block.indexOf("requireDashboardMode"), "Session tokens get the clear refusal first");
  assert.match(block, /read \? !requireDashboardOrRuntimeCapability\(claims, res, \{ scope: "skills:read" \}\) : !requireDashboardMode\(claims, res\)/);
});

test("a re-install keeps the old copy when the new copy cannot be built", (t) => {
  const { root, project } = workspace(t);
  const a = project("a");
  install({ cwd: a, provider: "claude" });
  const target = join(a, ".claude/skills/Oysterun");
  writeFileSync(join(target, "SKILL.md"), readFileSync(join(target, "SKILL.md"), "utf8") + "\nkept\n");
  rmSync(join(target, OYSTERUN_SKILL_INSTALL_RECORD));
  // A broken source (a symlink inside it) makes the copy fail.
  const dir = mkdtempSync(join(tmpdir(), "p610-src-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hostAssetRoot = join(dir, "assets");
  mkdirSync(join(hostAssetRoot, "Oysterun"), { recursive: true });
  for (const name of ["oysterun-sessions", "oysterun-session-chat", "oysterun-scheduler", "oysterun-mail", "oysterun-notifications", "oysterun-website", "oysterun-telegram", "oysterun-usage"]) {
    mkdirSync(join(hostAssetRoot, "Oysterun", "modules", name), { recursive: true });
    writeFileSync(join(hostAssetRoot, "Oysterun", "modules", name, "SKILL.md"), "x\n");
  }
  writeFileSync(join(hostAssetRoot, "Oysterun", "SKILL.md"), "<!-- oysterun-skill-set: true -->\n");
  symlinkSync("/etc/hosts", join(hostAssetRoot, "Oysterun", "zz-link"));
  assert.throws(() => installOysterunProviderSkillSet({ cwd: a, provider: "claude", overwrite: true, productSkillRoots: { hostAssetRoot } }));
  assert.match(readFileSync(join(target, "SKILL.md"), "utf8"), /kept/);
  const leftovers = readdirSync(join(a, ".claude/skills")).filter((name) => name !== "Oysterun");
  assert.deepEqual(leftovers, [], "no staged folder is left behind");
});

test("reminder: shown once per Host version while older copies exist", (t) => {
  const { dir } = workspace(t);
  assert.equal(readOysterunSkillsReminder({ configDir: dir, version: "1.0.0", outdated: 0 }).visible, false);
  assert.equal(readOysterunSkillsReminder({ configDir: dir, version: "1.0.0", outdated: 3 }).visible, true);
  markOysterunSkillsReminderSeen({ configDir: dir, version: "1.0.0" });
  assert.equal(readOysterunSkillsReminder({ configDir: dir, version: "1.0.0", outdated: 3 }).visible, false);
  assert.equal(readOysterunSkillsReminder({ configDir: dir, version: "1.0.1", outdated: 3 }).visible, true);
});

test("product source trees (skills/Oysterun, host-service/assets/product-skills/Oysterun, deeper provider roots) are never read or touched", async (t) => {
  const { root, project } = workspace(t);
  const checkout = project("OysterunCheckout");
  const sources = [
    join(checkout, "skills", "Oysterun"),
    join(checkout, "host-service", "assets", "product-skills", "Oysterun"),
    join(checkout, "sub", "deeper", ".claude", "skills", "Oysterun"),
  ];
  for (const dir of sources) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "<!-- oysterun-skill-set: true -->\nolder source copy\n");
  }
  const status = readOysterunSkillsStatus(options(root));
  assert.deepEqual(status.folders.map((f) => f.name), ["OysterunCheckout"]);
  assert.deepEqual(status.folders[0].skills.map((s) => s.state), ["not_installed", "not_installed", "not_installed", "not_installed"]);
  assert.ok(status.folders.flatMap((f) => f.skills).every((s) => /\/\.(claude|codex|grok|agents)\/skills\/Oysterun$/.test(s.target)));
  const result = await updateAllOysterunSkills({ ...options(root), install: () => { throw new Error("must not install"); } });
  assert.deepEqual([result.updated, result.failed, result.skipped], [[], [], []]);
  for (const dir of sources) assert.equal(readFileSync(join(dir, "SKILL.md"), "utf8"), "<!-- oysterun-skill-set: true -->\nolder source copy\n");
  assert.equal(existsSync(join(checkout, ".claude")), false);
});
