// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root=mkdtempSync(join(tmpdir(),'oysterun-p302-'));
after(() => rmSync(root, {recursive:true, force:true}));
for(const key of Object.keys(process.env)) if(key.startsWith('OYSTERUN_')) delete process.env[key];
process.env.OYSTERUN_CONFIG_DIR=join(root,'host');
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH=join(root,'matrix','homeserver.db');
mkdirSync(process.env.OYSTERUN_CONFIG_DIR,{recursive:true});
writeFileSync(join(process.env.OYSTERUN_CONFIG_DIR,'config.json'),JSON.stringify({port:39142}));
const {createRouteCMatrixFacade}=await import('./matrix-facade.mjs');
const {authenticateRouteCMatrixFacadeRequest,issueRouteCMatrixFacadeCredential}=await import('./matrix-credential-issuer.mjs');
const {getRouteCMatrixRoomBinding}=await import('./matrix-room-binding.mjs');
const {handleRouteCMatrixStorageRequest}=await import('./routec-matrix-storage-adapter.mjs');
const {resolveCanonicalSessionDisplayName}=await import('./completed-turn-service.mjs');
const session={id:'p302-a',agentId:'p302-agent',sessionName:'P302 trusted A',provider:'codex'};
const facade=createRouteCMatrixFacade({sessionManager:{getSession:id=>id===session.id?session:null}});
const respond=(res,status,body)=>({status,body});
const res=()=>({setHeader(){}});
const bootstrap=await facade.handleBootstrap({req:{method:'POST',headers:{host:'p302.test'}},res:res(),claims:{_dashboardAuth:true,user_id:'p302-owner'},body:{session_id:session.id,host_session_name:'Untrusted client title'},respond});
assert.equal(bootstrap.status,200);
const credential=bootstrap.body.session;
const binding=getRouteCMatrixRoomBinding(session.id);
const reqFor=token=>Object.assign(new EventEmitter(),{method:'GET',headers:{host:'p302.test',authorization:`Bearer ${token}`}});
const tokenRecord=authenticateRouteCMatrixFacadeRequest(reqFor(credential.accessToken)).token_record;
async function write(turn,terminal='completed') {
 let final;
 for(const [kind,sem] of [['output',{semantic_type:'message.assistant',provider_completion_state:'pending_turn_completion'}],['terminal',{semantic_type:'session_lifecycle',provider_completion_state:terminal==='completed'?'turn_completed':'turn_failed',provider_completion_status:terminal,provider_completion_success:terminal==='completed',provider_completion_turn_id:turn}]]) {
  if(kind==='terminal' && terminal===null)continue;
  const path=`/_matrix/client/v3/rooms/${encodeURIComponent(binding.matrix_room_id)}/send/m.room.message/${turn}-${kind}`;
  const result=await handleRouteCMatrixStorageRequest({req:{method:'PUT'},path,url:new URL('http://p302.test'+path),binding,body:{msgtype:'m.text',body:`${turn} ${kind}`,'org.oysterun.semantic.v1':{provider_turn_id:turn,provider_completion_marker:'oysterun_provider_complete_message_notification_v1',host_session_id:session.id,matrix_room_id:binding.matrix_room_id,...sem}}});
  assert.equal(result.status,200);if(kind==='output')final=result.body.event_id;
 }return final;
}
async function read(path='/_matrix/client/v3/sync',token=credential.accessToken){return facade.handleMatrixRequest({req:reqFor(token),res:res(),url:new URL('http://p302.test'+path),path:path.split('?')[0],respond,readBody:async()=>null});}
function projection(result,turn){assert.equal(result.status,200);return result.body.rooms.join[binding.matrix_room_id].timeline.events.map(e=>e.unsigned?.['org.oysterun.completed_turn.v1']).find(p=>p?.provider_turn_id===turn);}
const final=await write('p302-success');
test('real authenticated bootstrap credential reaches token-derived sync decoration',async()=>{
 assert.equal(tokenRecord.host_session_name,'P302 trusted A');
 assert.equal(projection(await read(),'p302-success').final_notifiable_event_id,final);
});
test('pre-fix credential lacking name recovers through current trusted Host session',async()=>{
 delete tokenRecord.host_session_name;
 assert.equal(projection(await read(),'p302-success').final_notifiable_event_id,final);
});
test('existing credential after rename uses live authoritative name, not issued name',async()=>{
 tokenRecord.host_session_name='Old issued name';session.sessionName='P302 renamed A';
 const result=await read();assert.equal(projection(result,'p302-success').final_notifiable_event_id,final);
 // A stale issued name must not rescue an actually missing current name.
 session.sessionName='';assert.equal(projection(await read(),'p302-success').final_notifiable_event_id,null);
 assert.equal(resolveCanonicalSessionDisplayName(session.id,{getSession:()=>session}).reason,'session_display_name_missing');
 session.sessionName='P302 renamed A';
});
test('room/user/Agent trust boundaries cannot borrow a display name',async()=>{
 const wrongRoom=await read('/_matrix/client/v3/rooms/!other:oysterun.local/event/$other');assert.equal(wrongRoom.status,403);
 const wrongUser=await read('/_matrix/client/v3/profile/@other:oysterun.local');assert.equal(wrongUser.status,403);
 assert.throws(()=>issueRouteCMatrixFacadeCredential({binding,hostOrigin:'http://p302.test',claims:{user_id:'p302-other',client_key_id:'key',device_id:'device',agent_ids:['other']}}),/forbidden/);
 const oldAgent=session.agentId;session.agentId='other';assert.equal(projection(await read(),'p302-success').final_notifiable_event_id,null);session.agentId=oldAgent;
 assert.equal((await read('/_matrix/client/v3/sync','non-facade')).status,401);
});
test('failed/canceled/non-final outputs retain existing notification exclusion',async()=>{
 await write('p302-non-final',null);assert.equal(projection(await read(),'p302-non-final'),undefined);
 for(const outcome of ['failed','canceled']) {await write('p302-'+outcome,outcome);assert.equal(projection(await read(),'p302-'+outcome)?.final_notifiable_event_id ?? null,null);}
});
