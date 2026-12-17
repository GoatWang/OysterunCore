// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PRODUCT_SKILL_NAMES,
  checkProductSkillMirrors,
  syncProductSkillMirrors,
} from "./product_skill_mirror_lib.mjs";
import { parseProductSkillFrontmatter } from "./product_skill_schema_lib.mjs";

function skillSource(name, body = `# ${name}\n`) {
  return [
    "---",
    `name: ${name}`,
    `description: Test fixture for ${name}.`,
    "---",
    "",
    body.trim(),
    "",
  ].join("\n");
}

function aggregateSource() {
  return skillSource(
    "oysterun",
    [
      "# Oysterun",
      "",
      "<!-- oysterun-skill-set: true -->",
      "",
      ...PRODUCT_SKILL_NAMES.map(
        (skillName) => `- modules/${skillName}/SKILL.md`
      ),
    ].join("\n")
  );
}

function writeCanonicalSources(root) {
  const aggregatePath = join(root, "skills", "Oysterun", "SKILL.md");
  mkdirSync(join(root, "skills", "Oysterun"), { recursive: true });
  writeFileSync(aggregatePath, aggregateSource());
  for (const skillName of PRODUCT_SKILL_NAMES) {
    const skillRoot = join(root, "skills", skillName);
    mkdirSync(skillRoot, { recursive: true });
    writeFileSync(
      join(skillRoot, "SKILL.md"),
      skillSource(skillName)
    );
  }
  return aggregatePath;
}

for (const [label, source, pattern] of [
  ["missing frontmatter", "# Oysterun\n", /opening delimiter/],
  [
    "malformed YAML",
    "---\nname: [\ndescription: broken\n---\n",
    /invalid YAML/,
  ],
  [
    "empty name",
    "---\nname: ''\ndescription: valid\n---\n",
    /name must be a non-empty string/,
  ],
  [
    "empty description",
    "---\nname: oysterun\ndescription: ''\n---\n",
    /description must be a non-empty string/,
  ],
  [
    "invalid name",
    "---\nname: Oysterun Skill\ndescription: valid\n---\n",
    /lowercase hyphen-case/,
  ],
]) {
  assert.throws(
    () =>
      parseProductSkillFrontmatter(source, {
        filePath: `${label}.md`,
      }),
    pattern
  );
}

const root = mkdtempSync(join(tmpdir(), "oysterun-product-skill-schema-"));
try {
  const canonicalAggregatePath = writeCanonicalSources(root);
  const firstSync = syncProductSkillMirrors(root);
  assert.equal(firstSync.ok, true, JSON.stringify(firstSync.check.errors));
  assert.equal(firstSync.check.aggregate.canonical_schema.ok, true);
  assert.equal(firstSync.check.aggregate.host_asset_matches_source, true);

  const hostAggregatePath = join(
    root,
    "host-service",
    "assets",
    "product-skills",
    "Oysterun",
    "SKILL.md"
  );
  const hostAggregateBefore = readFileSync(hostAggregatePath, "utf8");
  writeFileSync(canonicalAggregatePath, "# Oysterun\n");
  assert.throws(
    () => syncProductSkillMirrors(root),
    /missing YAML frontmatter opening delimiter/
  );
  assert.equal(
    readFileSync(hostAggregatePath, "utf8"),
    hostAggregateBefore,
    "invalid canonical aggregate must fail before modifying mirrors"
  );
  const invalidCheck = checkProductSkillMirrors(root);
  assert.equal(invalidCheck.ok, false);
  assert.equal(
    invalidCheck.errors.some((error) =>
      /missing YAML frontmatter opening delimiter/.test(error)
    ),
    true
  );

  writeFileSync(canonicalAggregatePath, aggregateSource());
  const canonicalModulePath = join(
    root,
    "skills",
    "oysterun-mail",
    "SKILL.md"
  );
  const hostModulePath = join(
    root,
    "host-service",
    "assets",
    "product-skills",
    "Oysterun",
    "modules",
    "oysterun-mail",
    "SKILL.md"
  );
  const hostModuleBefore = readFileSync(hostModulePath, "utf8");
  writeFileSync(canonicalModulePath, "# oysterun-mail\n");
  assert.throws(
    () => syncProductSkillMirrors(root),
    /missing YAML frontmatter opening delimiter/
  );
  assert.equal(
    readFileSync(hostModulePath, "utf8"),
    hostModuleBefore,
    "invalid canonical module must fail before modifying mirrors"
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log("product skill schema: ok");
