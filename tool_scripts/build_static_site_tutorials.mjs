#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildCollection, shellSourceFingerprint } from "./static_site_content_v2.mjs";
import { readP132PublicSiteContract } from "./static_site_p132.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const SCRIPT_DIR = path.dirname(SCRIPT_PATH);
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const SOURCE_ROOT = path.join(
  REPO_ROOT,
  "static",
  "site_source",
  "content",
  "tutorials",
  "published"
);
const OUTPUT_ROOT = path.join(REPO_ROOT, "static", "site", "guides");

export async function build({
  sourceRoot = SOURCE_ROOT,
  outputRoot = OUTPUT_ROOT,
  selectedSlug = null,
  siteContract = null,
  repoRoot = REPO_ROOT
} = {}) {
  const contract = siteContract || await readP132PublicSiteContract({ repoRoot });
  const shellSha256 = await shellSourceFingerprint(repoRoot);
  const result = await buildCollection({
    sourceRoot,
    outputRoot,
    contentType: "tutorial",
    outputName: "docs",
    manifestSchema: "oysterun.static_docs_manifest.v1",
    selectedSlug,
    state: "published",
    shellSha256,
    siteContract: contract,
    emitIndexes: false
  });
  console.log(
    `Built ${path.relative(repoRoot, outputRoot)} with ${result.bundles.length} published Docs article(s); drafts were excluded.`
  );
  return {
    ...result,
    docs: result.bundles
  };
}

if (process.argv[1] === SCRIPT_PATH) {
  build().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
