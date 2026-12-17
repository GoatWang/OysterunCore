import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join, relative, resolve } from "node:path";

function walkPackageFiles(root) {
  const files = [];
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(path);
      } else if (entry.isFile() && !entry.name.endsWith(".tgz")) {
        files.push(path);
      }
    }
  }
  return files.sort((left, right) =>
    relative(root, left).localeCompare(relative(root, right))
  );
}

export function computePackageTreeSha256(packageRoot) {
  const resolvedRoot = resolve(packageRoot);
  if (!existsSync(resolvedRoot) || !statSync(resolvedRoot).isDirectory()) {
    throw new Error(`package root is missing: ${resolvedRoot}`);
  }
  const hash = createHash("sha256");
  const files = walkPackageFiles(resolvedRoot);
  for (const file of files) {
    hash.update(relative(resolvedRoot, file));
    hash.update("\0");
    hash.update(readFileSync(file));
    hash.update("\0");
  }
  return {
    sha256: hash.digest("hex"),
    file_count: files.length,
  };
}
