import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import { discoverTestFiles } from "./check_test_manifest.mjs";

const root = mkdtempSync(join(tmpdir(), "oysterun-manifest-ignore-"));
try {
  execFileSync("git", ["init", "-q", root]);
  mkdirSync(join(root, "backend/.venv"), { recursive: true });
  mkdirSync(join(root, "tool_scripts"), { recursive: true });
  writeFileSync(join(root, ".gitignore"), "backend/.venv/\n");
  writeFileSync(join(root, "backend/.venv/test_generated.py"), "raise SystemExit('must stay ignored')\n");
  writeFileSync(join(root, "backend/.venv/test_tracked.py"), "# tracked despite the ignore rule\n");
  writeFileSync(join(root, "tool_scripts/test_visible.mjs"), "// visible test\n");
  execFileSync("git", ["-C", root, "add", ".gitignore", "tool_scripts/test_visible.mjs"]);
  execFileSync("git", ["-C", root, "add", "-f", "backend/.venv/test_tracked.py"]);

  assert.deepEqual(discoverTestFiles(root, root), [
    "backend/.venv/test_tracked.py",
    "tool_scripts/test_visible.mjs",
  ]);

  const linkedRoot = join(root, "linked-entry");
  mkdirSync(linkedRoot);
  symlinkSync(dirname(fileURLToPath(import.meta.url)), join(linkedRoot, "tool_scripts"));
  const checkerOutput = execFileSync(process.execPath, [join(linkedRoot, "tool_scripts/check_test_manifest.mjs")], {
    encoding: "utf8",
  });
  assert.equal(JSON.parse(checkerOutput).status, "ok", "checker must run through a symlinked entry path");
  process.stdout.write("manifest discovery follows git ignore status\n");
} finally {
  rmSync(root, { recursive: true, force: true });
}
