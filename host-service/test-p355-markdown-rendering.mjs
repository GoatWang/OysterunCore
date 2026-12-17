// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// P355: runs the web-chat Markdown display test (the three original messages, bold around inline code, bullet and
// numbered lists with sub-lists, Chat tables with copy and full screen, Owner composer output) and checks that the
// parser itself was kept: code spans are protected inside the existing inline parser, not replaced by a library.
const repoRoot = resolve(import.meta.dirname, "..");
const webRoot = resolve(repoRoot, "dev/client/web-chat");
const viteNode = resolve(webRoot, "node_modules/.bin/vite-node");
const testScript = resolve(webRoot, "scripts/test-p355-markdown-rendering.tsx");
const read = (path) => readFileSync(resolve(webRoot, path), "utf8");

const inlineParser = read("src/app/plugins/markdown/inline/parser.ts");
assert(inlineParser.includes("const parseLeveledMD: InlineMDParser"));
assert(inlineParser.includes("CodeRule.match(tokenized)"));
assert.equal(/from ['"](markdown-it|marked|remark|micromark)/.test(inlineParser), false, "the parser is not replaced");
const blockParser = read("src/app/plugins/markdown/block/parser.ts");
assert(blockParser.includes("runBlockRule(text, ListRule, parseBlockMD, parseInline)"));
const webPackage = JSON.parse(read("package.json"));
assert.equal(webPackage.dependencies["markdown-it"] !== undefined, true, "file preview keeps its own Markdown library");
// No debug switch for tables (the earlier one-line-per-cell option was dropped).
const htmlParser = read("src/app/plugins/react-custom-html-parser.tsx");
assert.equal(/debug|single[_-]?line/i.test(htmlParser.slice(htmlParser.indexOf("export function MarkdownTable"))), false);

const env = { ...process.env };
for (const inherited of [
  "OYSTERUN_HOST_ORIGIN",
  "OYSTERUN_CAPABILITY_TOKEN",
  "OYSTERUN_SESSION_ID",
  "OYSTERUN_AGENT_ID",
  "OYSTERUN_PORT",
  "OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH",
  "OYSTERUN_CONFIG_DIR",
]) {
  delete env[inherited];
}
const result = spawnSync(process.execPath, [viteNode, "--script", testScript], {
  cwd: webRoot,
  env,
  encoding: "utf8",
  timeout: 120_000,
  killSignal: "SIGKILL",
});
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
assert.equal(result.error, undefined, result.error?.message);
assert.equal(result.signal, null, `P355 web test signal ${result.signal}`);
assert.equal(result.status, 0, `P355 web test exited ${result.status}`);
console.log("PASS P355 markdown rendering wrapper");
