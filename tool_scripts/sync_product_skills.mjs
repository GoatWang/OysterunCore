#!/usr/bin/env node
// P840 T8: Single-source Product Skills synchronization entrypoint for OysterunCore.
// Syncs skills/<skill> -> skills/Oysterun/modules/<skill> and host-service/assets/product-skills/
// without ever creating or writing retired .codex/skills/ mirrors.
import { getRepoRoot, syncProductSkillMirrors } from "./product_skill_mirror_lib.mjs";

try {
  const result = syncProductSkillMirrors(getRepoRoot());
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exit(1);
} catch (err) {
  console.error(`sync_product_skills: ${err.message}`);
  process.exit(1);
}
