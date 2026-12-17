import { readFileSync } from "node:fs";
import YAML from "yaml";

export const PRODUCT_SKILL_NAME_PATTERN =
  /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function fail(filePath, message) {
  throw new Error(`${filePath}: ${message}`);
}

export function parseProductSkillFrontmatter(source, {
  filePath = "SKILL.md",
  expectedName = null,
} = {}) {
  const normalizedSource = String(source || "").replace(/\r\n?/g, "\n");
  const lines = normalizedSource.split("\n");
  if (lines[0] !== "---") {
    fail(filePath, "missing YAML frontmatter opening delimiter");
  }
  const closingIndex = lines.indexOf("---", 1);
  if (closingIndex < 0) {
    fail(filePath, "missing YAML frontmatter closing delimiter");
  }

  let metadata;
  try {
    metadata = YAML.parse(lines.slice(1, closingIndex).join("\n"));
  } catch (err) {
    fail(filePath, `invalid YAML frontmatter: ${err.message}`);
  }
  if (
    !metadata ||
    typeof metadata !== "object" ||
    Array.isArray(metadata)
  ) {
    fail(filePath, "YAML frontmatter must be a mapping");
  }

  const name =
    typeof metadata.name === "string" ? metadata.name.trim() : "";
  const description =
    typeof metadata.description === "string"
      ? metadata.description.trim()
      : "";
  if (!name) fail(filePath, "frontmatter name must be a non-empty string");
  if (!description) {
    fail(filePath, "frontmatter description must be a non-empty string");
  }
  if (!PRODUCT_SKILL_NAME_PATTERN.test(name)) {
    fail(filePath, "frontmatter name must use lowercase hyphen-case");
  }
  if (expectedName && name !== expectedName) {
    fail(filePath, `frontmatter name must be ${expectedName}`);
  }

  return {
    metadata: {
      ...metadata,
      name,
      description,
    },
    body: lines.slice(closingIndex + 1).join("\n"),
    closing_line: closingIndex + 1,
  };
}

export function validateProductSkillFile(
  filePath,
  { expectedName = null } = {}
) {
  const source = readFileSync(filePath, "utf8");
  const parsed = parseProductSkillFrontmatter(source, {
    filePath,
    expectedName,
  });
  return {
    ok: true,
    path: filePath,
    name: parsed.metadata.name,
    description: parsed.metadata.description,
  };
}
