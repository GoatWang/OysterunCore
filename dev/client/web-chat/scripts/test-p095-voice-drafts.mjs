import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
const source=readFileSync(new URL('../src/oysterun/OysterunVoiceDraftStore.ts',import.meta.url),'utf8');
const module={exports:{}};
vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
  module,exports:module.exports,Blob,Map,Promise,Uint8Array,TextEncoder,Error,Number,JSON,atob,globalThis,
  require:(id)=>id==='@capacitor/core'?{Capacitor:{isNativePlatform:()=>false},registerPlugin:()=>({})}:
    id==='./OysterunVoiceInput'?{readOysterunNativeVoiceRecording:()=>{throw new Error('Native reads must not run in web tests')}}:
    id==='./OysterunHostClient'?{sha256OysterunBlob:async b=>createHash('sha256').update(Buffer.from(await b.arrayBuffer())).digest('hex')}:(()=>{throw new Error(id)})(),
});
const {VoiceDraftStore,assertVoiceDraft,coalesceVoiceRecovery}=module.exports;
const store=new VoiceDraftStore(new IDBFactory());
const scope={hostIdentity:'host',sessionId:'session',roomId:'room',composerScope:'composer'};
const audio=new Blob(['real finalized bytes'],{type:'audio/webm'});
const draft={...scope,version:1,captureId:'capture',recordingId:'recording',segmentIndex:1,durationMs:100,size:audio.size,mimeType:audio.type,audioSha256:createHash('sha256').update(Buffer.from(await audio.arrayBuffer())).digest('hex'),generation:1,state:'saved_local',action:'append',revision:'[]',composerRevision:0,selection:null,createdAt:new Date().toISOString(),audio};
await store.save(draft);
assert.equal((await store.list(scope)).length,1);
assert.equal((await store.list({...scope,hostIdentity:'other'})).length,0);
assert.equal((await store.list({...scope,roomId:'other'})).length,0);
assert.equal(await (await store.audio((await store.list(scope))[0])).text(),'real finalized bytes');
await assert.rejects(store.audio({...draft,audio:new Blob(['different'],{type:audio.type})}),/verification/);
assert.throws(()=>assertVoiceDraft({...draft,segmentIndex:0}),/invalid/);
assert.throws(()=>assertVoiceDraft({...draft,durationMs:600001}),/invalid/);
await assert.rejects(store.save({...draft,size:audio.size+1}),/bytes/);
await assert.rejects(new VoiceDraftStore(undefined).save(draft));
// Budget enforcement rejects the new transaction; it never evicts an old segment.
const big=new Blob([new Uint8Array(20*1024*1024)],{type:'audio/webm'});
for(let n=0;n<4;n++) await store.save({...draft,captureId:`big${n}`,size:big.size,audio:big});
await assert.rejects(store.save({...draft,captureId:'overflow',size:big.size,audio:big}),/full/);
assert.equal((await store.list(scope)).length,5);
// Text commit and blob removal are one transaction; previous audio remains if it aborts.
await store.save({...draft,state:'text_ready',audio:undefined,textCommit:{draft:[{text:'hello'}]}});
assert.equal((await store.list(scope)).find(d=>d.captureId==='capture').audio,undefined);
await assert.rejects(store.save({...draft,state:'uploading'}),/lifecycle/);
const originalPut=IDBObjectStore.prototype.put;
IDBObjectStore.prototype.put=function(value,...args){const result=originalPut.call(this,value,...args);if(value.captureId==='aborted')this.transaction.abort();return result};
await assert.rejects(store.save({...draft,captureId:'aborted'}));
IDBObjectStore.prototype.put=originalPut;
assert.equal((await store.list(scope)).some(d=>d.captureId==='aborted'),false);
assert.equal((await store.list(scope)).some(d=>d.captureId==='big0'),true);
await store.remove('capture');assert.equal((await store.list(scope)).length,4);
let calls=0;let finish;const pending=new Promise(r=>finish=r);
const one=coalesceVoiceRecovery('c',()=>{calls++;return pending});const two=coalesceVoiceRecovery('c',()=>{calls++;return Promise.resolve('other')});
assert.equal(one,two);finish('done');assert.equal(await one,'done');assert.equal(calls,1);
assert.equal(await coalesceVoiceRecovery('c',async()=>{calls++;return 'next'}),'next');assert.equal(calls,2);
console.log('PASS IndexedDB atomic bytes/metadata, exact scope, corruption, bounds, aggregate budget/no eviction, text-before-audio and coalesced recovery');
// Execute the real scoped composer persistence module against atomic/failing storage.
const storage=new Map();let denied=false;let deniedRead=false;let wrongReadback=false;
const localStorage={getItem:k=>{if(deniedRead)throw new Error('Storage read denied');return wrongReadback?'{}':storage.get(k)??null},setItem:(k,v)=>{if(denied)throw new Error('QuotaExceededError');storage.set(k,v)}};
const draftsModule={exports:{}};
vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/app/state/room/roomInputDrafts.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module:draftsModule,exports:draftsModule.exports,window:{localStorage},console,require:id=>id==='jotai'?{atom:()=>({})}:id==='jotai/utils'?{atomFamily:()=>({})}:id==='../upload'?{createUploadAtomFamily:()=>({})}:id==='../list'?{createListAtom:()=>({})}:{} });
const d=draftsModule.exports;const own=d.createRouteCComposerDraftScope('s','r','h');const foreign=d.createRouteCComposerDraftScope('s','r','other');const text=[{type:'paragraph',children:[{text:'authored plus transcript'}]}];const voice={recording_id:'r',capture_ids:['c'],next_segment_index:2,pending_send:{key:'body',client_request_id:'txn'}};
d.writeRouteCVoiceInputDraft(own,voice,text,true);assert.equal(JSON.stringify(d.readRouteCComposerDraft(own)),JSON.stringify(text));assert.equal(d.readRouteCComposerDraft(foreign).length,0);assert.equal(d.readRouteCVoiceInputDraft(own).pending_send.client_request_id,'txn');
const prior=[...storage.values()][0];denied=true;assert.throws(()=>d.writeRouteCVoiceInputDraft(own,voice,[],true),/Quota/);assert.equal([...storage.values()][0],prior);denied=false;wrongReadback=true;assert.throws(()=>d.writeRouteCVoiceInputDraft(own,voice,text,true),/safely saved/);wrongReadback=false;
const legacy=d.createRouteCComposerDraftScope('legacy','room');d.writeRouteCComposerDraft(legacy,text);const migrated=d.createRouteCComposerDraftScope('legacy','room','h');d.writeRouteCVoiceInputDraft(migrated,voice,text,true);assert.equal(d.readRouteCComposerDraft(legacy).length,0);d.deleteRouteCComposerDraft(migrated);assert.equal(d.readRouteCComposerDraft(migrated).length,0);
console.log('PASS real composer atomic text/correlation, denied write/readback, Host scope, legacy migration and no stale resurrection');
// Native finalization returns a persisted handle without reading; subsequent
// bounded reads reject every malformed offset/length/EOF before materializing.
let reads=0;let corrupt='';let stoppedMetadata;
const bytes=Buffer.alloc(256*1024+7,3);const result={fileUrl:'file:///owned/a.m4a',filename:'a.m4a',mimeType:'audio/mp4',durationMs:1,size:bytes.length,audioSha256:'a'.repeat(64)};
const plugin={requestPermission:async()=>({permission:'granted'}),start:async()=>({started:true,mimeType:'audio/mp4'}),stop:async o=>{stoppedMetadata=JSON.parse(o.draftMetadata);return result},readChunk:async({offset,length})=>{reads++;const part=bytes.subarray(offset,offset+length);return {offset:offset+(corrupt==='offset'?1:0),byteLength:part.length+(corrupt==='length'?1:0),dataBase64:part.toString('base64'),eof:corrupt==='eof'?false:offset+length===bytes.length}},cancel:async()=>({cancelled:true})};
const adapter={exports:{}};vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/oysterun/OysterunVoiceInput.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module:adapter,exports:adapter.exports,Blob,Uint8Array,performance,window:{atob},require:(id)=>id==='./device/OysterunDevice'?{isOysterunNativeApp:()=>true}:{Capacitor:{isNativePlatform:()=>true,getPlatform:()=> 'ios',isPluginAvailable:()=>true},registerPlugin:()=>plugin}});
const recording=await adapter.exports.startOysterunVoiceRecording();const stopped=await recording.stop({captureId:'c',hostIdentity:'h'});assert.equal(reads,0);assert.equal(stopped.nativeFileUrl,result.fileUrl);assert.equal(stoppedMetadata.hostIdentity,'h');assert.equal((await adapter.exports.readOysterunNativeVoiceRecording(result)).size,bytes.length);
for(const failure of ['offset','length','eof']){corrupt=failure;await assert.rejects(adapter.exports.readOysterunNativeVoiceRecording(result),/read/)}
console.log('PASS native persisted-handle finalization and bounded offset/length/EOF corruption guards');

deniedRead=true;const beforeDeniedRead=[...storage.values()][0];assert.throws(()=>d.writeRouteCVoiceInputDraft(own,voice,text,true),/read denied/);assert.equal([...storage.values()][0],beforeDeniedRead);deniedRead=false;
assert.throws(()=>assertVoiceDraft({...draft,revision:'x'.repeat(2*1024*1024)}),/invalid/);
console.log('PASS total manifest byte bound and strict storage read failure preserve other drafts');
// Legacy IDB Blob rows remain readable, upgrade to raw bytes on state update, and never leak audioBytes.
const legacyFactory=new IDBFactory();
const legacyStore=new VoiceDraftStore(legacyFactory);
await legacyStore.save(draft);
const legacyDb=await new Promise((resolve,reject)=>{const open=legacyFactory.open('oysterun_voice_drafts_v1',1);open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error)});
await new Promise((resolve,reject)=>{const tx=legacyDb.transaction('segments','readwrite');tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);tx.onerror=()=>reject(tx.error);tx.objectStore('segments').put({...draft,captureId:'legacy_blob_row',audio})});
const listedLegacy=await legacyStore.list(scope);
const legacyDraft=listedLegacy.find(d=>d.captureId==='legacy_blob_row');
assert.ok(legacyDraft&&legacyDraft.audio instanceof Blob);
assert.equal(Object.prototype.hasOwnProperty.call(legacyDraft,'audioBytes'),false);
assert.equal(await (await legacyStore.audio(legacyDraft)).text(),'real finalized bytes');
await legacyStore.save({...legacyDraft,state:'uploading'});
const rawUpgraded=await new Promise((resolve,reject)=>{const tx=legacyDb.transaction('segments','readonly');const req=tx.objectStore('segments').get('legacy_blob_row');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)});
legacyDb.close();
assert.equal(Object.prototype.hasOwnProperty.call(rawUpgraded,'audio'),false);
assert.equal(rawUpgraded.audioBytes?.byteLength,audio.size);
assert.equal(await (await legacyStore.audio((await legacyStore.list(scope)).find(d=>d.captureId==='legacy_blob_row'))).text(),'real finalized bytes');
console.log('PASS legacy IDB Blob hydration, byte-backed upgrade and non-leaking audioBytes');
// Per-capture FIFO serialization prevents save(uploading) from resurrecting a released/removed capture,
// isolates failures, and keeps independent captures non-blocking.
const raceStore=new VoiceDraftStore(new IDBFactory());
const raceDraft={...draft,captureId:'race_cap'};
await raceStore.save(raceDraft);
let releaseBuf;
const delayedAudio=new Blob(['real finalized bytes'],{type:'audio/webm'});
Object.defineProperty(delayedAudio,'arrayBuffer',{configurable:true,value:()=>new Promise(r=>{releaseBuf=r})});
const raceOrder=[];
const pUpload=raceStore.save({...raceDraft,state:'uploading',audio:delayedAudio}).then(()=>raceOrder.push('upload'));
const pRelease=raceStore.save({...raceDraft,state:'released',audio:undefined}).then(()=>raceOrder.push('release'));
const pRemove=raceStore.remove('race_cap').then(()=>raceOrder.push('remove'));
// Independent capture must complete while race_cap is still awaiting arrayBuffer().
await raceStore.save({...draft,captureId:'other_cap'});
assert.equal((await raceStore.list(scope)).some(d=>d.captureId==='other_cap'),true);
assert.deepEqual(raceOrder,[]);
releaseBuf(await audio.arrayBuffer());
await Promise.all([pUpload,pRelease,pRemove]);
assert.deepEqual(raceOrder,['upload','release','remove']);
assert.equal((await raceStore.list(scope)).some(d=>d.captureId==='race_cap'),false);
// Failed save must not block subsequent release/remove/reuse on the same captureId.
await raceStore.save(raceDraft);
const failingAudio=new Blob(['real finalized bytes'],{type:'audio/webm'});
Object.defineProperty(failingAudio,'arrayBuffer',{configurable:true,value:()=>Promise.reject(new Error('Simulated read failure'))});
const pFail=raceStore.save({...raceDraft,state:'uploading',audio:failingAudio});
const pRecoverRelease=raceStore.save({...raceDraft,state:'released',audio:undefined});
const pRecoverRemove=raceStore.remove('race_cap');
await assert.rejects(pFail,/Simulated read failure/);
await Promise.all([pRecoverRelease,pRecoverRemove]);
assert.equal((await raceStore.list(scope)).some(d=>d.captureId==='race_cap'),false);
await raceStore.save(raceDraft);
assert.equal((await raceStore.list(scope)).some(d=>d.captureId==='race_cap'),true);
console.log('PASS per-capture FIFO save/release/remove serialization, failure isolation and independent captures');
