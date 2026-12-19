// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VoiceInputReceiptStore, voiceInputFingerprint } from './voice-input-receipt-store.mjs';
const root=mkdtempSync(join(tmpdir(),'p095-receipts-'));
const dbPath=join(root,'host.sqlite');
let store=new VoiceInputReceiptStore({dbPath});
const fingerprint=voiceInputFingerprint({recordingId:'recording',segmentIndex:1,durationMs:100,mimeType:'audio/webm;codecs=opus',size:20,audioSha256:'a'.repeat(64)});
try {
 assert.equal(store.get('s','c').state,'not_received');
 assert.equal(store.begin('s','c',fingerprint,1,false,{recording_id:'recording',segment_index:1}).state,'received');
 assert.equal(store.get('s','c').identity.recording_id,'recording');
 assert.equal(store.start('s','c',1),true);
 assert.equal(store.start('s','c',1),false);
 assert.equal(store.begin('s','c',fingerprint).state,'provider_started');
 assert.throws(()=>store.begin('s','c','different'),/conflicts/);
 store.close(); store=new VoiceInputReceiptStore({dbPath});
 assert.equal(store.get('s','c').state,'outcome_unknown');
 assert.throws(()=>store.begin('s','c',fingerprint,2),/replayed/);
 assert.equal(store.begin('s','c',fingerprint,2,true).state,'received');
 assert.equal(store.start('s','c',2),true);
 assert.equal(store.complete('s','c',2,'succeeded',{transcript:'hello'}),true);
 assert.equal(store.begin('s','c',fingerprint,2).result.transcript,'hello');
 assert.throws(()=>store.begin('s','c',fingerprint,3,true),/replayed/);
 assert.equal(store.get('other','c').state,'not_received');
 store.release('s','c'); assert.throws(()=>store.begin('s','c',fingerprint,2),/removed/);
 store.begin('s','late',fingerprint);store.start('s','late',1);store.release('s','late');
 assert.equal(store.complete('s','late',1,'succeeded',{transcript:'late'}),false);
 store.begin('s','terminal',fingerprint);store.start('s','terminal',1);store.complete('s','terminal',1,'failed_terminal',{error:'Invalid provider request'});
 assert.throws(()=>store.begin('s','terminal',fingerprint,2),/replayed/);
 assert.equal(store.begin('s','terminal',fingerprint,2,true).state,'received');
 store.release('s','absent'); assert.throws(()=>store.begin('s','absent',fingerprint),/removed/);
 console.log('PASS durable receipt concurrency, payload conflict, restart ambiguity, explicit generation, cache and release tombstones');
} finally {store.close();rmSync(root,{recursive:true});}

// Exercise the actual authenticated receipt/release handler without starting a substitute Host.
const { readFileSync } = await import('node:fs');
const serverSource=readFileSync(new URL('./server.mjs',import.meta.url),'utf8');
const begin=serverSource.indexOf("    if ((req.method === 'GET' && path === '/session/voice-input/receipt')");
const end=serverSource.indexOf('    if (\n      req.method === "POST" &&\n      path === "/session/voice-input/transcribe"',begin);
assert.ok(begin>0&&end>begin);
const voiceMatchStart=serverSource.indexOf('function isMatchingVoiceHostIdentity(');
const voiceMatchEnd=serverSource.indexOf('\n}\n',voiceMatchStart)+3;
assert.ok(voiceMatchStart>0&&voiceMatchEnd>voiceMatchStart);
const { default: vm }=await import('node:vm');
let reads=0,releases=0;
const context={
 normalizeString:x=>typeof x==='string'?x.trim():null, readJsonBody:async req=>req.body,
 resolveLocalHostIdentity:()=>null,
 readCloudIdentity:()=>({host_id:'host'}),
 sessionManager:{getSession:id=>id==='live'?{agentId:'agent'}:null},
 getSessionHistory:()=>[{session_id:'stopped',agent_id:'agent'}],
 requireAgentCapability:(claims,id,cap,res)=>{assert.equal(cap,'can_chat');if(claims.agent===id)return true;res.status=403;return false},
 respond:(res,status,value)=>{res.status=status;res.value=value;return value},
 voiceInputReceipts:{get:()=>{reads++;return {state:'succeeded',result:{transcript:'cached'}}},release:()=>{releases++;return {state:'released'}}},
};
const handler=vm.runInNewContext(`${serverSource.slice(voiceMatchStart,voiceMatchEnd)}\n(async (req,res,url,claims)=>{const path=url.pathname;${serverSource.slice(begin,end)}})`,context);
let response={};await handler({method:'GET'},response,new URL('https://task/session/voice-input/receipt?session_id=live&capture_id=c&host_identity=host'),{agent:'other'});assert.equal(response.status,403);assert.equal(reads,0);
response={};await handler({method:'GET'},response,new URL('https://task/session/voice-input/receipt?session_id=live&capture_id=c&host_identity=wrong'),{agent:'agent'});assert.equal(response.status,409);assert.equal(reads,0);
response={};await handler({method:'GET'},response,new URL('https://task/session/voice-input/receipt?session_id=stopped&capture_id=c&host_identity=host'),{agent:'agent'});assert.equal(response.status,200);assert.equal(reads,1);
response={};await handler({method:'POST',body:{session_id:'stopped',capture_id:'c',host_identity:'host'}},response,new URL('https://task/session/voice-input/release'),{agent:'other'});assert.equal(response.status,403);assert.equal(releases,0);
response={};await handler({method:'POST',body:{session_id:'stopped',capture_id:'c',host_identity:'host'}},response,new URL('https://task/session/voice-input/release'),{agent:'agent'});assert.equal(response.status,200);assert.equal(releases,1);
console.log('PASS actual receipt/release route exact Host, live/history Session and can_chat authorization');
