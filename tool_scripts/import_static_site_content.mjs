#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  DEFAULT_REPO_ROOT,
  copyDirectoryExact,
  fileManifest,
  inspectBundleIdentity,
  pathExists,
  validateBundle
} from "./static_site_content_v2.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);

function parseArgs(argv) {
  const options = { apply: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (["--bundle", "--state"].includes(arg)) options[arg.slice(2)] = argv[++index];
    else if (arg === "--apply") options.apply = true;
    else if (arg === "--dry-run") options.apply = false;
    else if (arg === "--help") options.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

function assertCleanRepository(repoRoot) {
  const result = spawnSync("git", ["status", "--porcelain=v1", "--untracked-files=all"], { cwd: repoRoot, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`Cannot inspect repository status: ${result.stderr.trim()}`);
  if (result.stdout.trim()) throw new Error(`Repository must be clean before content import:\n${result.stdout.trim()}`);
}

function destinationFor(repoRoot, contentType, state, slug) {
  const collection = contentType === "blog" ? "blog" : "tutorials";
  const stateFolder = state === "draft" ? "drafts" : "published";
  return path.join(repoRoot, "static", "site_source", "content", collection, stateFolder, slug);
}

function renderedRoutes(bundle) {
  const sourceCollection = bundle.contentType === "blog" ? "blog" : "tutorials";
  const publicCollection = bundle.contentType === "blog" ? "blog" : "tutorial";
  return [...bundle.languages.keys()].sort().map((language) => bundle.status === "draft"
    ? `/content/${sourceCollection}/drafts/${bundle.slug}/${language}/index.html`
    : `/${publicCollection}/${bundle.slug}/${language}/index.html`);
}

export async function importBundle({ bundle: bundlePath, state, apply = false, repoRoot = DEFAULT_REPO_ROOT, requireClean = true }) {
  if (!bundlePath) throw new Error("--bundle is required");
  if (!["draft", "published"].includes(state)) throw new Error("--state must be draft or published");
  const sourceDir = path.resolve(bundlePath);
  const identity = await inspectBundleIdentity(sourceDir);
  if (identity.state !== state) throw new Error(`Bundle status is ${identity.state}; import cannot implicitly change it to ${state}`);
  const bundle = await validateBundle({
    sourceDir,
    contentType: identity.contentType,
    state,
    requireSlugDirectory: false
  });
  const destination = destinationFor(repoRoot, bundle.contentType, state, bundle.slug);
  if (await pathExists(destination)) throw new Error(`Import target collision: ${destination}`);
  if (requireClean) assertCleanRepository(repoRoot);
  const receipt = {
    schema: "oysterun.static_content_import_receipt.v2",
    mode: apply ? "apply" : "dry-run",
    source: sourceDir,
    destination,
    type: bundle.contentType,
    state,
    slug: bundle.slug,
    content_sha256: bundle.contentSha256,
    cover: bundle.cover,
    interactive_components: [...bundle.validatedInteractiveComponents.keys()].sort(),
    rendered_routes: renderedRoutes(bundle),
    files: bundle.sourceManifest,
    repository_mutated: false,
    staged: false,
    committed: false,
    deployed: false
  };
  if (!apply) return receipt;
  await copyDirectoryExact(sourceDir, destination);
  const copied = await fileManifest(destination);
  if (JSON.stringify(copied) !== JSON.stringify(bundle.sourceManifest)) {
    await fs.rm(destination, { recursive: true, force: true });
    throw new Error(`Import verification failed; removed incomplete target ${destination}`);
  }
  receipt.repository_mutated = true;
  return receipt;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log("Validate and import one V2 bundle. Dry-run is the default; --apply is explicit. The command never stages, commits, promotes, or deploys.\n\nUsage:\n  npm run site:content:import -- --bundle <bundle> --state <draft|published> [--dry-run|--apply]");
    return;
  }
  console.log(JSON.stringify(await importBundle(options), null, 2));
}

if (process.argv[1] === SCRIPT_PATH) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
