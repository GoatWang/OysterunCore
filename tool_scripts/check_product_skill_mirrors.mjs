#!/usr/bin/env node
import { checkProductSkillMirrors, getRepoRoot } from "./product_skill_mirror_lib.mjs";

try {
  const result = checkProductSkillMirrors(getRepoRoot());
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exit(1);
} catch (err) {
  console.error(`check_product_skill_mirrors: ${err.message}`);
  process.exit(1);
}
