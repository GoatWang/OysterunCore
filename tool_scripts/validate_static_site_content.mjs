#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONTENT_SCHEMA,
  DEFAULT_REPO_ROOT,
  SHELL_VERSION,
  inspectBundleIdentity,
  shellContractFingerprint,
  shellSourceFingerprint,
  validateBundle
} from "./static_site_content_v2.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);

function parseArgs(argv) {
  let bundle;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--bundle") bundle = argv[++index];
    else if (argv[index] === "--help") return { help: true };
    else throw new Error(`Unknown argument: ${argv[index]}`);
  }
  return { bundle };
}

function routes(bundle) {
  const collection = bundle.contentType === "blog" ? "blog" : "tutorials";
  const publicCollection = bundle.contentType === "blog" ? "blog" : "tutorial";
  return [...bundle.languages.keys()].sort().map((language) => bundle.status === "draft"
    ? `/content/${collection}/drafts/${bundle.slug}/${language}/index.html`
    : `/${publicCollection}/${bundle.slug}/${language}/index.html`);
}

export async function validateContentBundle({ bundle: bundlePath, repoRoot = DEFAULT_REPO_ROOT }) {
  if (!bundlePath) throw new Error("--bundle is required");
  const sourceDir = path.resolve(bundlePath);
  const identity = await inspectBundleIdentity(sourceDir);
  const bundle = await validateBundle({
    sourceDir,
    contentType: identity.contentType,
    state: identity.state,
    requireSlugDirectory: false
  });
  return {
    schema: "oysterun.static_content_validation_receipt.v2",
    valid: true,
    content_schema: CONTENT_SCHEMA,
    shell_schema: SHELL_VERSION,
    shell_contract_sha256: shellContractFingerprint(),
    shell_sha256: await shellSourceFingerprint(repoRoot),
    source: sourceDir,
    type: bundle.contentType,
    state: bundle.status,
    slug: bundle.slug,
    languages: [...bundle.languages.keys()].sort(),
    content_sha256: bundle.contentSha256,
    cover: bundle.cover,
    interactive_components: [...bundle.validatedInteractiveComponents.keys()].sort(),
    rendered_routes: routes(bundle),
    canonical_examples: {
      blog: path.join(repoRoot, "docs", "routec", "dev", "examples", "static_site_content_v2", "blog"),
      tutorial: path.join(repoRoot, "docs", "routec", "dev", "examples", "static_site_content_v2", "tutorial")
    }
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(`Validate one ${CONTENT_SCHEMA} bundle with the production validator.\n\nUsage:\n  npm run site:content:validate -- --bundle <bundle-directory>`);
    return;
  }
  console.log(JSON.stringify(await validateContentBundle(options), null, 2));
}

if (process.argv[1] === SCRIPT_PATH) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
