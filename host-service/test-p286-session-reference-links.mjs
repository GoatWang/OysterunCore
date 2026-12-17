// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { buildLinkAnnotations } = await import(process.env.P286_LINK_MODULE || new URL('./link-annotations.mjs', import.meta.url).href);
const folder=mkdtempSync(join(tmpdir(),'oysterun-p286-links-'));
try {
  writeFileSync(join(folder,'note.md'),'fixture');
  for (const path of ['/app/sessions/b/chat','/app/sessions/b/chat/','/app/sessions/b/chat?focus_event_id=%24event']) {
    const text=`[Session B](${path})`;
    assert.deepEqual(buildLinkAnnotations({text,agentId:'fixture',agentRoot:folder}),[], 'Session Chat stays a Markdown app link, without filesystem discovery');
  }
  assert.equal(buildLinkAnnotations({text:'[file](./note.md)',agentId:'fixture',agentRoot:folder})[0].kind,'file_preview_link');
  assert.equal(buildLinkAnnotations({text:'https://other.example/app/sessions/b/chat',agentId:'fixture',agentRoot:folder})[0].kind,'external_url');
  // P662: any Host app page link stays a Markdown app link; a missing real path is still unsupported.
  assert.deepEqual(buildLinkAnnotations({text:'[missing](/app/not-a-session/chat)',agentId:'fixture',agentRoot:folder}),[]);
  assert.equal(buildLinkAnnotations({text:`[missing](${join(folder,'missing.md')})`,agentId:'fixture',agentRoot:folder})[0].kind,'unsupported_local_path');
  console.log('PASS real Host annotations: Session Chat Markdown routing preserved; local file, missing path and external URL ownership unchanged');
} finally { rmSync(folder,{recursive:true,force:true}); }
