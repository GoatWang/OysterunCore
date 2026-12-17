#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  DEFAULT_REPO_ROOT,
  fileManifest,
  inspectBundleIdentity,
  pathExists,
  validateSlug
} from "./static_site_content_v2.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);

function parseArgs(argv) {
  const options = { apply: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (["--type", "--state", "--slug", "--confirm-slug"].includes(arg)) options[arg.slice(2).replace("-", "_")] = argv[++index];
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
  if (result.stdout.trim()) throw new Error(`Repository must be clean before bundle removal:\n${result.stdout.trim()}`);
}

async function assertNoPublishedLinks(repoRoot, slug, excludedRoot) {
  const contentRoot = path.join(repoRoot, "static", "site_source", "content");
  // Published Docs articles live at /guides/<slug>/; /docs/<slug>/ is the old redirected URL.
  const needles = [`/guides/${slug}/`, `/docs/${slug}/`];
  async function visit(folder) {
    for (const entry of await fs.readdir(folder, { withFileTypes: true }).catch((error) => error.code === "ENOENT" ? [] : Promise.reject(error))) {
      const target = path.join(folder, entry.name);
      if (target === excludedRoot) continue;
      if (entry.isDirectory()) await visit(target);
      else if (/\.(?:html|md)$/u.test(entry.name)) {
        const text = await fs.readFile(target, "utf8");
        const needle = needles.find((candidate) => text.includes(candidate));
        if (needle) throw new Error(`Published Docs removal would leave a dangling internal link to ${needle} in ${target}`);
      }
    }
  }
  await visit(contentRoot);
}

export async function removeBundle({ type, state, slug, confirm_slug: confirmSlug, apply = false, repoRoot = DEFAULT_REPO_ROOT, requireClean = true }) {
  if (!["blog", "tutorial"].includes(type)) throw new Error("--type must be blog or tutorial");
  if (!["draft", "published"].includes(state)) throw new Error("--state must be draft or published");
  validateSlug(slug, "--slug");
  const collection = type === "blog" ? "blog" : "tutorials";
  const stateFolder = state === "draft" ? "drafts" : "published";
  const target = path.join(repoRoot, "static", "site_source", "content", collection, stateFolder, slug);
  if (!(await pathExists(target))) throw new Error(`Bundle does not exist: ${target}`);
  const identity = await inspectBundleIdentity(target);
  if (identity.contentType !== type || identity.state !== state || identity.slug !== slug) throw new Error(`Bundle identity does not match removal target: ${target}`);
  const files = await fileManifest(target);
  const taxonomyPath = path.join(repoRoot, "static", "site_source", "manifests", "docs_taxonomy.json");
  let taxonomy = null;
  let taxonomyEntry = null;
  if (type === "tutorial" && state === "published") {
    taxonomy = JSON.parse(await fs.readFile(taxonomyPath, "utf8"));
    taxonomyEntry = taxonomy.documents?.find((document) => document.slug === slug) || null;
    if (!taxonomyEntry) throw new Error(`Published Docs taxonomy entry does not exist: ${slug}`);
    await assertNoPublishedLinks(repoRoot, slug, target);
  }
  if (requireClean) assertCleanRepository(repoRoot);
  const receipt = {
    schema: "oysterun.static_content_remove_receipt.v2",
    mode: apply ? "apply" : "dry-run",
    target,
    type,
    state,
    slug,
    files,
    taxonomy_entry: taxonomyEntry,
    repository_mutated: false,
    recovery_requires_preserved_source: true,
    staged: false,
    committed: false,
    deployed: false
  };
  if (!apply) return receipt;
  if (confirmSlug !== slug) throw new Error(`--apply requires --confirm-slug ${slug}`);
  await fs.rm(target, { recursive: true, force: false });
  if (taxonomy) {
    taxonomy.documents = taxonomy.documents.filter((document) => document.slug !== slug);
    taxonomy.documents.forEach((document, index) => { document.order = index + 1; });
    await fs.writeFile(taxonomyPath, `${JSON.stringify(taxonomy, null, 2)}\n`);
  }
  receipt.repository_mutated = true;
  return receipt;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log("Inspect or remove one exact canonical V2 bundle. Dry-run is the default. Apply requires an exact --confirm-slug and never stages, commits, or deploys.\n\nUsage:\n  npm run site:content:remove -- --type <blog|tutorial> --state <draft|published> --slug <slug> [--dry-run|--apply --confirm-slug <slug>]");
    return;
  }
  console.log(JSON.stringify(await removeBundle(options), null, 2));
}

if (process.argv[1] === SCRIPT_PATH) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
