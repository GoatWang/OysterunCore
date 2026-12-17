#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONTENT_SCHEMA,
  DEFAULT_REPO_ROOT,
  copyDirectoryExact,
  inspectBundleIdentity,
  pathExists,
  validateBundle,
  validateSlug
} from "./static_site_content_v2.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (["--type", "--slug", "--output"].includes(arg)) options[arg.slice(2)] = argv[++index];
    else if (arg === "--help") options.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

function help() {
  return `Create one Oysterun ${CONTENT_SCHEMA} draft bundle from a canonical executable example.\n\nUsage:\n  npm run site:content:init -- --type <blog|tutorial> --slug <slug> --output <agent-folder>\n\nThe exact bundle is created at <agent-folder>/<slug>.\n\nExamples:\n  tool_scripts/fixtures/static_site_content_v2/blog/\n  tool_scripts/fixtures/static_site_content_v2/tutorial/`;
}

export async function initBundle({ type, slug, output, repoRoot = DEFAULT_REPO_ROOT }) {
  if (!["blog", "tutorial"].includes(type)) throw new Error("--type must be blog or tutorial");
  validateSlug(slug, "--slug");
  if (!output) throw new Error("--output is required and names the Agent-owned parent folder");
  const outputDir = path.join(path.resolve(output), slug);
  if (await pathExists(outputDir)) throw new Error(`Output already exists: ${outputDir}`);
  const exampleDir = path.join(repoRoot, "tool_scripts", "fixtures", "static_site_content_v2", type);
  await copyDirectoryExact(exampleDir, outputDir);
  const contentPath = path.join(outputDir, "content.json");
  const content = JSON.parse(await fs.readFile(contentPath, "utf8"));
  content.slug = slug;
  content.content_id = `${type}-${slug}`;
  content.status = "draft";
  await fs.writeFile(contentPath, `${JSON.stringify(content, null, 2)}\n`);
  const identity = await inspectBundleIdentity(outputDir);
  const bundle = await validateBundle({ sourceDir: outputDir, contentType: identity.contentType, state: identity.state });
  return {
    schema: "oysterun.static_content_init_receipt.v2",
    content_schema: CONTENT_SCHEMA,
    example_source: exampleDir,
    output: outputDir,
    type,
    slug,
    state: "draft",
    content_sha256: bundle.contentSha256,
    cover: bundle.cover
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(help());
    return;
  }
  console.log(JSON.stringify(await initBundle(options), null, 2));
}

if (process.argv[1] === SCRIPT_PATH) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
