// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, join } from "node:path";
import { readP132PublicSiteContract, buildPublishedPageInventory, assertRenderedPageContract } from "./static_site_p132.mjs";
import { npmRequiredPackagePaths } from "./oysterun_npm_package_manifest.mjs";
const root=fileURLToPath(new URL('..',import.meta.url));
assert.ok(npmRequiredPackagePaths.includes('host-service/complete-cli-uninstall.mjs'));
const contract=await readP132PublicSiteContract({repoRoot:root});
const pages=await buildPublishedPageInventory(contract);
for(const locale of ['en','zh']) {
 const page=pages.find(p=>p.pageId==='getting-started'&&p.locale===locale);
 const html=readFileSync(join(root,'static/site',page.route),'utf8');
 assertRenderedPageContract({html,page,contract});
 const guide=readFileSync(join(root,'static/site','getting-started','install',locale,'index.html'),'utf8');
 assert.match(guide,/oysterun uninstall --confirm DELETE/);
 assert.match(guide,/oysterun uninstall --keep-config/);
 assert.doesNotMatch(guide,/DELETE # add --keep-config|npm uninstall -g oysterun/);
}
const artifact=process.env.P231_PACKAGE_ROOT;
if(artifact) {
 const authorized=process.env.P231_FIXTURE_ROOT;
 assert.ok(authorized && resolve(artifact).startsWith(resolve(authorized,'..')+'/'));
 for(const n of ['bin/oysterun.mjs','host-service/complete-cli-uninstall.mjs','host-service/node-npm-runtime-identity.mjs']) {
  assert.ok(existsSync(join(artifact,n)));assert.equal(readFileSync(join(artifact,n),'utf8'),readFileSync(join(root,n),'utf8'));
 }
 assert.match(readFileSync(join(artifact,'bin/oysterun.mjs'),'utf8'),/preflightCompleteUninstall/);
}
console.log('PASS offline rendered en/zh contracts/guidance and canonical required-helper/package source parity; no server/native installation');
