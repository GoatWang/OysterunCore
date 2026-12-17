#!/usr/bin/env node
// Internal read-only shell adapter, not a product CLI command.
import { resolveHostStorage } from "./storage-layout.mjs";
const [root, ...families] = process.argv.slice(2);
try {
  if (!root || !families.length)
    throw new Error("Storage root and families are required");
  const layout = resolveHostStorage(root);
  for (const family of families) console.log(layout.path(family));
} catch {
  console.error(
    "Cannot resolve the selected Host storage layout; preserve its manifest and journal."
  );
  process.exitCode = 1;
}
