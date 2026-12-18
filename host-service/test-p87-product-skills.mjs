// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PRODUCT_SKILL_NAMES,
  checkProductSkillMirrors,
} from "../tool_scripts/product_skill_mirror_lib.mjs";
import { validateProductSkillFile } from "../tool_scripts/product_skill_schema_lib.mjs";
import { npmDocsToInclude } from "../tool_scripts/oysterun_npm_package_manifest.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

const expectedSkills = [
  "oysterun-sessions",
  "oysterun-session-chat",
  "oysterun-scheduler",
  "oysterun-mail",
  "oysterun-notifications",
  "oysterun-website",
  "oysterun-telegram",
  "oysterun-usage",
  "oysterun-bug-report",
];

const retiredBroadSkills = [
  "oysterun-host-startup",
  "oysterun-session-ops",
  "oysterun-website-authoring",
];

const wrapperBySkill = {
  "oysterun-sessions": ["sessions", "oysterun_sessions.mjs"],
  "oysterun-session-chat": ["chat", "oysterun_session_chat.mjs"],
  "oysterun-scheduler": ["scheduler", "oysterun_scheduler.mjs"],
  "oysterun-mail": ["mail", "oysterun_mail.mjs"],
  "oysterun-notifications": ["notifications", "oysterun_notifications.mjs"],
  "oysterun-website": ["website", "oysterun_website.mjs"],
  "oysterun-telegram": ["telegram", "oysterun_telegram.mjs"],
  "oysterun-usage": ["usage", "oysterun_usage.mjs"],
  "oysterun-bug-report": ["bug-report", "oysterun_bug_report.mjs"],
};

function source(relativePath) {
  return readFileSync(join(repoRoot, relativePath), "utf8");
}

function assertIncludesAll(value, snippets, label) {
  for (const snippet of snippets) {
    assert.ok(value.includes(snippet), `${label}: missing ${snippet}`);
  }
}

function assertFile(relativePath) {
  const filePath = join(repoRoot, relativePath);
  assert.ok(existsSync(filePath), `expected file ${relativePath}`);
  assert.ok(statSync(filePath).isFile(), `expected regular file ${relativePath}`);
}

function assertMissingPath(relativePath) {
  assert.ok(!existsSync(join(repoRoot, relativePath)), `expected absent path ${relativePath}`);
}

// P353 (Owner Q5c): a helper runs only the Host-injected OYSTERUN_CLI_BIN and
// fails with a clear message when it is missing.
const cliStubDir = mkdtempSync(join(tmpdir(), "oysterun-p353-cli-stub-"));
const cliStub = join(cliStubDir, "cli-stub.mjs");
writeFileSync(cliStub, "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");
function helperEnv(extra = {}) {
  const env = { PATH: process.env.PATH || "/usr/bin:/bin", HOME: cliStubDir, ...extra };
  return env;
}
function assertWrapperRequiresInjectedCli(skillName, moduleName, wrapperName) {
  const wrapper = join(repoRoot, "skills", skillName, "scripts", wrapperName);
  const missing = spawnSync(process.execPath, [wrapper, "list"], { env: helperEnv(), encoding: "utf8" });
  assert.equal(missing.status, 1, `${wrapperName} must fail without OYSTERUN_CLI_BIN`);
  assert.match(missing.stderr, /OYSTERUN_CLI_BIN is not set/);
  assert.equal(missing.stdout, "");
  const injected = spawnSync(process.execPath, [wrapper, "list", "--json"], {
    env: helperEnv({ OYSTERUN_CLI_BIN: cliStub }),
    encoding: "utf8",
  });
  assert.equal(injected.status, 0, injected.stderr);
  assert.deepEqual(JSON.parse(injected.stdout), [moduleName, "list", "--json"]);
}

assert.deepEqual(PRODUCT_SKILL_NAMES, expectedSkills);

const mirrorCheck = checkProductSkillMirrors(repoRoot);
assert.equal(mirrorCheck.ok, true, JSON.stringify(mirrorCheck.errors));
assert.deepEqual(mirrorCheck.product_skills, expectedSkills);
assert.equal(mirrorCheck.aggregate.canonical_schema.ok, true);
assert.equal(mirrorCheck.aggregate.host_asset_matches_source, true);
assertMissingPath(".codex/skills");
assert.equal(
  mirrorCheck.aggregate.canonical_schema.ownership_marker_present,
  true
);
assert.equal(mirrorCheck.aggregate.canonical_schema.module_routes_complete, true);
for (const aggregatePath of [
  "skills/Oysterun/SKILL.md",
  "host-service/assets/product-skills/Oysterun/SKILL.md",
]) {
  const validation = validateProductSkillFile(join(repoRoot, aggregatePath), {
    expectedName: "oysterun",
  });
  assert.equal(validation.ok, true);
  assert.equal(validation.name, "oysterun");
  assertIncludesAll(
    source(aggregatePath),
    [
      "<!-- oysterun-skill-set: true -->",
      ...expectedSkills.map(
        (skillName) => `modules/${skillName}/SKILL.md`
      ),
    ],
    aggregatePath
  );
}

for (const skillName of expectedSkills) {
  const [moduleName, wrapperName] = wrapperBySkill[skillName];
  for (const root of [
    "skills",
    "host-service/assets/product-skills",
  ]) {
    assertFile(`${root}/${skillName}/SKILL.md`);
    assertFile(`${root}/${skillName}/scripts/${wrapperName}`);
  }
  const skillSource = source(`skills/${skillName}/SKILL.md`);
  assert.equal(
    validateProductSkillFile(
      join(repoRoot, "skills", skillName, "SKILL.md"),
      { expectedName: skillName }
    ).ok,
    true
  );
  for (const aggregateRoot of [
    "skills/Oysterun",
    "host-service/assets/product-skills/Oysterun",
  ]) {
    const aggregateModulePath = `${aggregateRoot}/modules/${skillName}/SKILL.md`;
    assertFile(aggregateModulePath);
  }
  const wrapperSource = source(`skills/${skillName}/scripts/${wrapperName}`);
  assertIncludesAll(
    wrapperSource,
    [`const PRODUCT_MODULE = "${moduleName}";`, "OYSTERUN_CLI_BIN", "spawnSync"],
    `${skillName} wrapper`
  );
  // P353 (Owner Q5c): no fallback to a repository or globally installed CLI.
  assert.ok(
    !wrapperSource.includes('command: "oysterun"') &&
      !wrapperSource.includes("findRepoCli"),
    `${skillName} wrapper must not fall back to another oysterun`
  );
  assertWrapperRequiresInjectedCli(skillName, moduleName, wrapperName);
}

for (const retiredSkill of retiredBroadSkills) {
  assertMissingPath(`skills/${retiredSkill}`);
  assertMissingPath(`.codex/skills/${retiredSkill}`);
  assertMissingPath(`host-service/assets/product-skills/${retiredSkill}`);
}

const sessionManagerSource = source("host-service/session-manager.mjs");
const mirrorLibSource = source("tool_scripts/product_skill_mirror_lib.mjs");
for (const skillName of expectedSkills) {
  assert.ok(sessionManagerSource.includes(`"${skillName}"`));
  assert.ok(mirrorLibSource.includes(`"${skillName}"`));
}
for (const retiredSkill of retiredBroadSkills) {
  assert.ok(!sessionManagerSource.includes(`"${retiredSkill}"`));
  assert.ok(!mirrorLibSource.includes(`"${retiredSkill}"`));
}

// Owner 2026-10-22 (P353 R2-A10): the posts index and phone-first rules are
// product design that must stay in the Website skill.
const normalizedWebsiteSkill = source("skills/oysterun-website/SKILL.md").replace(/\s+/g, " ");
assertIncludesAll(
  normalizedWebsiteSkill,
  [
    "`index.html` is the posts index, not a post",
    "`posts/<slug>/index.html`",
    "homepage, landing page or single-page app",
    "375px-wide phone screen first",
    "viewport-fit=cover",
    "44x44",
    "Do not depend on hover-only interactions",
    "scroll sideways",
    "scrollable area",
    "Do not claim offline support",
  ],
  "oysterun-website product design"
);

// P353 (Owner Q4): the direct-Host send_mail.mjs helper is removed everywhere.
for (const root of [
  "skills/oysterun-mail",
  "skills/Oysterun/modules/oysterun-mail",
  "host-service/assets/product-skills/oysterun-mail",
  "host-service/assets/product-skills/Oysterun/modules/oysterun-mail",
]) {
  assertMissingPath(`${root}/scripts/send_mail.mjs`);
}

// P353 (Owner Q2): one shared Session activity file, installed with the
// skills; oysterun-session-chat reaches it by a path that resolves in the
// installed layout.
const installedModules = join(repoRoot, "host-service/assets/product-skills/Oysterun/modules");
assertFile("host-service/assets/product-skills/Oysterun/modules/oysterun-sessions/references/session-activity.md");
const chatActivityLink = "../oysterun-sessions/references/session-activity.md";
assert.ok(source("skills/oysterun-session-chat/SKILL.md").includes(chatActivityLink));
assert.ok(existsSync(resolve(installedModules, "oysterun-session-chat", chatActivityLink)));

// P778 (Owner "A" 2026-12-07): the address in a Refer Message link is the
// reader's own Host, not another Host named by the user; the Session must
// run messages-around on its own Host and report only a real command failure.
for (const path of [
  "skills/oysterun-session-chat/SKILL.md",
  "skills/Oysterun/modules/oysterun-session-chat/SKILL.md",
  "host-service/assets/product-skills/oysterun-session-chat/SKILL.md",
  "host-service/assets/product-skills/Oysterun/modules/oysterun-session-chat/SKILL.md",
]) {
  assertIncludesAll(
    source(path).replace(/\s+/g, " "),
    [
      "The `<Host>` part of the link is the Host's public address, usually your own Host.",
      "It is not another Host named by the user.",
      "Run the command on your own Host without `--host`",
      "do not decide you lack access only because you see that address",
      "Always run the command.",
      "Report an error only when the command actually fails",
    ],
    `${path} Refer Message own Host`
  );
}
for (const path of [
  "skills/Oysterun/SKILL.md",
  "host-service/assets/product-skills/Oysterun/SKILL.md",
]) {
  assertIncludesAll(
    source(path).replace(/\s+/g, " "),
    ["The address inside a Refer Message link is not the user naming another Host; read that message on your own Host (`oysterun-session-chat`)."],
    `${path} Refer Message link is not another Host`
  );
}

// P353 (Owner Q5a/Q5b): the Host's single provider skill-folder table covers
// Grok, and Grok Sessions get the product skills installed.
const { oysterunProductSkillRoot } = await import("./provider-skill-roots.mjs");
assert.equal(oysterunProductSkillRoot("claude"), ".claude/skills/Oysterun");
assert.equal(oysterunProductSkillRoot("codex"), ".codex/skills/Oysterun");
assert.equal(oysterunProductSkillRoot("xai"), ".grok/skills/Oysterun");
assert.equal(oysterunProductSkillRoot("debug-fixture"), null);
assert.ok(
  source("host-service/matrix-facade.mjs").includes(
    "product_skill_root: oysterunProductSkillRoot("
  ),
  "the Chat bootstrap must carry the Host-owned skill folder"
);
{
  const {
    getOysterunProviderSkillInstallationStatus,
    installOysterunProviderSkillSet,
  } = await import("./session-manager.mjs");
  const agentFolder = mkdtempSync(join(tmpdir(), "oysterun-p353-xai-skill-"));
  try {
    const before = getOysterunProviderSkillInstallationStatus({ cwd: agentFolder, provider: "xai" });
    assert.equal(before.provider_supported, true);
    assert.notEqual(before.reason, "unsupported_provider_skill_root");
    assert.equal(before.skill_set_target, join(realpathSync(agentFolder), ".grok", "skills", "Oysterun"));
    const installed = installOysterunProviderSkillSet({ cwd: agentFolder, provider: "xai" });
    assert.equal(installed.installed, true);
    assert.equal(installed.ownership_marker_valid, true);
    for (const skillName of expectedSkills) {
      assert.ok(
        existsSync(join(agentFolder, ".grok", "skills", "Oysterun", "modules", skillName, "SKILL.md")),
        `xai install must include ${skillName}`
      );
    }
  } finally {
    rmSync(agentFolder, { recursive: true, force: true });
  }
}

const packageSource = source("tool_scripts/package_oysterun_npm.mjs");
assertIncludesAll(
  packageSource,
  [
    'copyDirRelative("host-service", "host-service", hostServiceFilter)',
    'checkProductSkillMirrors(repoRoot)',
    "product skill validation failed",
  ],
  "package inclusion"
);
assert.ok(Array.isArray(npmDocsToInclude), "npmDocsToInclude export remains defined");

// P840 T8 + R4: sync_product_skills.mjs syncs approved Host mirrors without creating .codex/skills,
// and checkProductSkillMirrors ignores unrelated untracked .codex/skills/<dev-skill> while still rejecting
// retired Oysterun product paths under .codex/skills/.
assertFile("tool_scripts/sync_product_skills.mjs");
{
  const { cpSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { syncProductSkillMirrors } = await import("../tool_scripts/product_skill_mirror_lib.mjs");
  const skillFixtureRoot = mkdtempSync(join(tmpdir(), "oysterun-p840-skills-"));
  try {
    cpSync(join(repoRoot, "skills"), join(skillFixtureRoot, "skills"), { recursive: true });
    const synced = syncProductSkillMirrors(skillFixtureRoot);
    assert.equal(synced.ok, true, JSON.stringify(synced.check?.errors));
    assert.equal(existsSync(join(skillFixtureRoot, ".codex", "skills")), false, "sync must never create .codex/skills");
    assert.equal(existsSync(join(skillFixtureRoot, "host-service", "assets", "product-skills", "Oysterun", "SKILL.md")), true);

    // Unrelated local developer skill under .codex/skills/ must not falsely block packaging (R4)
    mkdirSync(join(skillFixtureRoot, ".codex", "skills", "local-dev-helper"), { recursive: true });
    writeFileSync(join(skillFixtureRoot, ".codex", "skills", "local-dev-helper", "SKILL.md"), "# Local helper\n");
    const withUnrelated = checkProductSkillMirrors(skillFixtureRoot);
    assert.equal(withUnrelated.ok, true, JSON.stringify(withUnrelated.errors));

    // Retired Oysterun product skill mirror under .codex/skills/Oysterun must still fail closed (R4)
    mkdirSync(join(skillFixtureRoot, ".codex", "skills", "Oysterun"), { recursive: true });
    writeFileSync(join(skillFixtureRoot, ".codex", "skills", "Oysterun", "SKILL.md"), "# Retired\n");
    const withRetired = checkProductSkillMirrors(skillFixtureRoot);
    assert.equal(withRetired.ok, false);
    assert.ok(
      withRetired.errors.some((entry) => entry.includes("retired Oysterun product skill mirror")),
      JSON.stringify(withRetired.errors)
    );
  } finally {
    rmSync(skillFixtureRoot, { recursive: true, force: true });
  }
}

rmSync(cliStubDir, { recursive: true, force: true });
console.log("P87 product skill focused assertions PASS");
