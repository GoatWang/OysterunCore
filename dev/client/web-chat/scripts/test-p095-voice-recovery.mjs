import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import { createEditor, Editor, Node, Transforms } from 'slate';
const require=createRequire(import.meta.url);
const source=readFileSync(new URL('../src/app/features/room/RoomInput.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('RoomInput.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const callbacks=new Map();
const visit=n=>{if(ts.isVariableDeclaration(n)&&['persistCurrentDraft','handleMessageSendAccepted'].includes(n.name.getText(ast))&&n.initializer)callbacks.set(n.name.getText(ast),n.initializer.getText(ast));if(ts.isVariableDeclaration(n)&&n.initializer&&ts.isCallExpression(n.initializer)&&n.initializer.expression.getText(ast)==='useCallback')callbacks.set(n.name.getText(ast),n.initializer.arguments[0].getText(ast));ts.forEachChild(n,visit)};visit(ast);
// P344: the native text commit builder (module level in RoomInput.tsx), executed as written.
const p344Module=ast.statements.filter(st=>(ts.isFunctionDeclaration(st)&&st.name?.getText(ast)==='oysterunNativeTextCommit')||(ts.isVariableStatement(st)&&st.declarationList.declarations[0]?.name.getText(ast)==='OYSTERUN_NATIVE_TEXT_SHADOW_VERSION')).map(st=>st.getText(ast)).join('\n');
const installP344=context=>{if(p344Module)Object.assign(context,vm.runInNewContext(ts.transpileModule(p344Module+'\n;({oysterunNativeTextCommit});',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText,context))};
const compile=(expression,context)=>vm.runInNewContext(ts.transpileModule(`var callback=${expression};`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText+'\ncallback;',context);
const load=(name,deps)=>{const module={exports:{}};vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/'+name,import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{module,exports:module.exports,require:deps||require});return module.exports};
const selection=load('oysterun/OysterunVoiceInputSelection.ts');
const clone=x=>JSON.parse(JSON.stringify(x));
const point=n=>({path:[0,0],offset:n});
function fixture({receipt={state:'not_received',attempt_generation:0},action='append',textFailure=false,checkpointFailure=false}={}){
 const editor=createEditor();editor.children=[{type:'paragraph',children:[{text:'hello world'}]}];Transforms.select(editor,point(5));
 const lifecycle={active:true};const events=[];let resolve,reject;const provider=new Promise((a,b)=>{resolve=a;reject=b});
 const draft={version:1,captureId:'capture',recordingId:'recording',segmentIndex:1,generation:1,state:'saved_local',action,selection:clone(editor.selection),revision:JSON.stringify(editor.children),composerRevision:0};
 const pending=new Map();const c={isVoiceRecoveryOwnedElsewhere:()=>false,recoverVoiceRef:{current:undefined},voiceAutomaticSendCaptureRef:{current:undefined},voiceDraftRevisionRef:{current:0},editor,Editor,Transforms,...selection,document:{visibilityState:'visible'},composerLifecycleRef:{current:lifecycle},voiceInputTransactionRef:{current:1},
  retainedVoiceDraftRef:{current:draft},voiceInputSelectionRef:{current:{transaction:1,lifecycle,owner:selection.captureVoiceInputSelection(editor,editor.selection)}},
  removedVoiceCapturesRef:{current:new Set()},appliedVoiceCapturesRef:{current:new Set()},unsafeVoiceCapturesRef:{current:new Set()},nativeTextDraftRef:{current:undefined},nativeAudioSaveRef:{current:Promise.resolve()},VOICE_DRAFT_UNSAFE_NOTICE:"Couldn't save this recording locally. Keep this page open and tap Retry.",OYSTERUN_TRAFFIC_LIMIT_MESSAGE:"Oysterun traffic limit reached.",
  voiceInputDraftRef:{current:{recording_id:'recording',capture_ids:[],next_segment_index:1}},routeCComposerDraftScope:{storageKey:'scope'},isMarkdown:true,
  isCurrentComposerDOMLifecycle:(a,b)=>a===b&&a.active,
  isOysterunSlateRangeValid:(e,r)=>r&&[r.anchor,r.focus].every(p=>Editor.hasPath(e,p.path)&&p.offset<=Node.get(e,p.path).text.length),
  cloneOysterunMsgDraft:clone,setMsgDraft:()=>{},getOysterunComposerPlainText:x=>x.map(Node.string).join('\n'),setRouteCComposerPlainText:()=>{},
  setRetainedVoice:d=>{c.retainedVoiceDraftRef.current=d;events.push(d?'retain':'no-recording-ui')},setVoiceInputPhase:s=>{c.phase=s},setVoiceInputNotice:s=>{c.notice=s},setVoiceInputNoticeInformational:()=>{},publishVoiceInputNotice:s=>{c.notice=s},
  getOysterunVoiceReceipt:async()=>{events.push('receipt');return receipt},
  voiceDraftStore:{audio:async()=>({}),save:async d=>{events.push(d.state==='text_ready'?'audio-release':d.textCommit?'checkpoint':'saved');if(checkpointFailure&&d.textCommit)throw new Error('Checkpoint storage failed');c.saved=d},remove:async()=>events.push('delete')},
  transcribeOysterunVoiceInput:args=>{events.push('provider');c.upload=args;return provider},
  writeRouteCVoiceInputDraft:(_scope,voice,text,strict)=>{assert.equal(strict,true);events.push('text-commit');if(textFailure)throw new Error('Text storage failed');c.persisted={voice:clone(voice),text:clone(text)}},
  isOysterunNativeVoiceRuntime:()=>false,releaseOysterunVoiceReceipt:async()=>events.push('receipt-release'),
  requestVoiceInputFocusAfterCommit:()=>events.push('focus'),voiceInputSubmitRef:{current:async()=>{events.push('send');return true}},
  getOysterunVoiceInputErrorNotice:e=>e.message,
  oysterunHostPageErrorText:e=>(e instanceof Error?e.message:String(e)),
  coalesceVoiceRecovery:(id,work)=>{if(pending.has(id))return pending.get(id);const p=work().finally(()=>pending.delete(id));pending.set(id,p);return p},
  // P767 (298bbca46): recovery releases the touch-browser keyboard stand-in; same behaviour as OysterunComposerKeyboardHandoff.
  voiceKeyboardStandIn:{current:null},releaseComposerKeyboardStandIn:owner=>{owner.current?.remove?.();owner.current=null},
  lastSubmitNotifiedErrorRef:{current:false},
 };
 installP344(c);
 c.appendVoiceInputTranscript=compile(callbacks.get('appendVoiceInputTranscript'),c);
 c.recover=compile(callbacks.get('recoverVoiceInput'),c);
 return {c,editor,events,resolve,reject,receipt,draft};
}
let cases=0;
const check=async(name,fn)=>{await fn();cases++;console.log('PASS '+name)};
await check('receipt precedes provider; cursor insertion exactly once; text commit precedes audio release',async()=>{
 const f=fixture();const run=f.c.recover();await new Promise(r=>setImmediate(r));f.resolve({transcript:'dear'});await run;
 assert.equal(Node.string(f.editor),'hello dear world');assert.ok(f.events.indexOf('receipt')<f.events.indexOf('provider'));assert.ok(f.events.indexOf('text-commit')<f.events.indexOf('audio-release'));assert.equal(f.c.retainedVoiceDraftRef.current,undefined);assert.ok(f.events.includes('focus'));assert.ok(!f.events.includes('send'));
});
await check('cached success never uploads; restoration never sends or focuses',async()=>{
 const f=fixture({receipt:{state:'succeeded',attempt_generation:1,result:{transcript:'dear'}},action:'send'});await f.c.recover(false,true);
 assert.equal(Node.string(f.editor),'hello dear world');assert.ok(!f.events.includes('provider'));assert.ok(!f.events.includes('send'));assert.ok(!f.events.includes('focus'));
});
await check('unknown outcome needs explicit Retry and exactly one new generation',async()=>{
 const f=fixture({receipt:{state:'outcome_unknown',attempt_generation:1},action:'send'});await f.c.recover(false,true);assert.ok(!f.events.includes('provider'));
 const a=f.c.recover(true,true),b=f.c.recover(true,true);await new Promise(r=>setImmediate(r));assert.equal(f.events.filter(e=>e==='provider').length,1);assert.equal(f.c.upload.attemptGeneration,2);assert.equal(f.c.upload.explicitRetry,true);f.resolve({transcript:'dear'});await Promise.all([a,b]);assert.ok(!f.events.includes('send'));
});
await check('text persistence failure keeps audio and retry does not insert twice',async()=>{
 const f=fixture({textFailure:true});const first=f.c.recover();await new Promise(r=>setImmediate(r));f.resolve({transcript:'dear'});await first;
 assert.equal(Node.string(f.editor),'hello dear world');assert.ok(!f.events.includes('audio-release'));assert.ok(f.c.retainedVoiceDraftRef.current);
 f.c.writeRouteCVoiceInputDraft=(_s,voice,text)=>{f.events.push('text-commit');f.c.persisted={voice,text}};await f.c.recover(true,true);
 assert.equal(Node.string(f.editor),'hello dear world');assert.equal(f.events.filter(e=>e==='provider').length,1);assert.ok(f.events.includes('audio-release'));
});
await check('checkpoint failure does not delete the only audio recovery source',async()=>{
 const f=fixture({checkpointFailure:true});const run=f.c.recover();await new Promise(r=>setImmediate(r));f.resolve({transcript:'dear'});await run;assert.ok(!f.events.includes('audio-release'));assert.ok(f.c.retainedVoiceDraftRef.current.textCommit);
});
await check('editing cancels delayed recording Send and preserves cursor operation tracking',async()=>{
 const f=fixture({action:'send'});const run=f.c.recover();await new Promise(r=>setImmediate(r));Transforms.insertText(f.editor,'Hey ',{at:point(0)});f.resolve({transcript:'dear'});await run;assert.equal(Node.string(f.editor),'Hey hello dear world');assert.ok(!f.events.includes('send'));
});
await check('explicit removal guard rejects late provider result',async()=>{
 const f=fixture();const run=f.c.recover();await new Promise(r=>setImmediate(r));f.c.removedVoiceCapturesRef.current.add('capture');f.c.retainedVoiceDraftRef.current=undefined;f.resolve({transcript:'late'});await run;assert.equal(Node.string(f.editor),'hello world');assert.ok(!f.events.includes('text-commit'));
});
await check('successful recording Send commits text first and sends once',async()=>{
 const f=fixture({action:'send'});const run=f.c.recover();await new Promise(r=>setImmediate(r));f.resolve({transcript:'dear'});await run;assert.equal(f.events.filter(e=>e==='send').length,1);assert.ok(f.events.indexOf('text-commit')<f.events.indexOf('send'));assert.ok(!f.events.includes('focus'));
});
const adapter=load('oysterun/OysterunSendAdapter.ts',()=>({getOysterunHostSessionId:()=> 's',getOysterunMatrixRoomId:()=> 'room',recordOysterunProof:()=>{}}));
await check('unchanged voice send retry uses stable Matrix transaction and correlation identity',async()=>{
 const committed=new Map();let calls=0;const mx={getRoom:()=>null,sendMessage:async(_r,content,txn)=>{calls++;if(!committed.has(txn))committed.set(txn,{event_id:'event',content});if(calls===1)throw new Error('Lost success response');return committed.get(txn)}};
 const opts={clientRequestId:'stable',transactionId:'stable'};
 await assert.rejects(adapter.sendOysterunMatrixMessage(mx,'room',{body:'hello'},opts));const result=await adapter.sendOysterunMatrixMessage(mx,'room',{body:'hello'},opts);assert.equal(committed.size,1);assert.equal(result.content['org.oysterun.host_correlation.v1'].client_request_id,'stable');
});


await check('fresh composer restores a text checkpoint after failed strict persistence without another provider call',async()=>{
 const f=fixture({textFailure:true});const run=f.c.recover();await new Promise(r=>setImmediate(r));f.resolve({transcript:'saved'});await run;
 const checkpoint=clone(f.c.saved);f.editor.children=[{type:'paragraph',children:[{text:'hello world'}]}];Transforms.select(f.editor,point(5));f.c.appliedVoiceCapturesRef.current.clear();f.c.voiceInputDraftRef.current={recording_id:'recording',capture_ids:[],next_segment_index:1};f.c.retainedVoiceDraftRef.current=checkpoint;
 f.c.writeRouteCVoiceInputDraft=(_s,v,text,strict)=>{assert.equal(strict,true);f.events.push('text-commit');f.c.persisted={voice:clone(v),text:clone(text)}};
 await f.c.recover(false,true);assert.equal(Node.string(f.editor),'hello saved world');assert.equal(f.events.filter(x=>x==='provider').length,1);assert.equal(f.c.retainedVoiceDraftRef.current,undefined);assert.equal(f.events.filter(x=>x==='focus').length,0);
});

await check('pagehide cannot mark an unapplied restored checkpoint as inserted',async()=>{
 const f=fixture();let atomic=0,plain=0;const checkpoint={draft:[{type:'paragraph',children:[{text:'hello saved world'}]}],voice:{recording_id:'recording',capture_ids:['capture'],next_segment_index:2}};f.c.retainedVoiceDraftRef.current={...f.draft,textCommit:checkpoint};Object.assign(f.c,{isEmptyEditor:e=>!Node.string(e),writeRouteCComposerDraft:()=>plain++,writeRouteCVoiceInputDraft:()=>atomic++,deleteRouteCComposerDraft:()=>{}});
 const persist=compile(callbacks.get('persistCurrentDraft'),f.c);persist();assert.equal(atomic,0);assert.equal(plain,1);f.c.appliedVoiceCapturesRef.current.add('capture');persist();assert.equal(atomic,1);
});

await check('voice retry resends its existing SDK event and cleans only its failed local echo after committed sync',async()=>{
 const local={status:'not_sent',getTxnId:()=> 'stable',getContent:()=>({}),getId:()=> '~room:stable'};let events=[],sends=0,resends=0,cancelled=0;const room={getPendingEvent:()=>local,getLiveTimeline:()=>({getEvents:()=>events})};const mx={getRoom:()=>room,sendMessage:async()=>{sends++;throw new Error('Should not create a second echo')},resendEvent:async(event,ownedRoom)=>{assert.equal(event,local);assert.equal(ownedRoom,room);resends++;return {event_id:'$committed'}},cancelPendingEvent:event=>{assert.equal(event,local);cancelled++}};
 const opts={clientRequestId:'stable',transactionId:'stable'};await adapter.sendOysterunMatrixMessage(mx,'room',{body:'hello'},opts);assert.equal(resends,1);assert.equal(sends,0);
 events=[{getId:()=> '$committed',getContent:()=>({'org.oysterun.host_correlation.v1':{client_request_id:'stable'}})}];const result=await adapter.sendOysterunMatrixMessage(mx,'room',{body:'hello'},opts);assert.equal(result.event_id,'$committed');assert.equal(cancelled,1);assert.equal(resends,1);assert.equal(sends,0);
});

await check('accepted voice send clears its failed-send notice without clearing another notice',async()=>{
 let notice='Failed to send message.',clears=0;const c={voiceInputCorrelation:{},optimisticClientRequestId:undefined,clearMsgDraft:()=>clears++,setVoiceInputNotice:f=>notice=f(notice)};const accept=compile(callbacks.get('handleMessageSendAccepted'),c);accept({event_id:'event'});assert.equal(notice,undefined);notice='Another current cause';accept({event_id:'event'});assert.equal(notice,'Another current cause');c.voiceInputCorrelation=undefined;notice='Failed to send message.';accept({event_id:'event'});assert.equal(notice,'Failed to send message.');assert.equal(clears,3);
});

await check('web recovery saves and retains materialized audio Blob handle across upload failure retry without attaching audio to native drafts',async()=>{
 const staleBlob=new Blob(['stale'],{type:'audio/wav'});
 const freshBlob=new Blob(['fresh'],{type:'audio/wav'});
 const f=fixture();
 f.c.Blob=Blob;
 f.c.retainedVoiceDraftRef.current={...f.draft,audio:staleBlob};
 f.c.voiceDraftStore.audio=async()=>freshBlob;
 const run=f.c.recover(false,true);
 await new Promise(r=>setImmediate(r));
 assert.equal(f.c.saved.audio,freshBlob);
 assert.equal(f.c.retainedVoiceDraftRef.current.audio,freshBlob);
 f.reject(new Error('offline'));
 await run;
 assert.equal(f.c.retainedVoiceDraftRef.current.audio,freshBlob);

 const fn=fixture();
 fn.c.Blob=Blob;
 fn.c.retainedVoiceDraftRef.current={...fn.draft,nativeFileUrl:'file:///owned/a.m4a'};
 fn.c.voiceDraftStore.audio=async()=>freshBlob;
 const runNative=fn.c.recover(false,true);
 await new Promise(r=>setImmediate(r));
 assert.equal(fn.c.saved.audio,undefined);
 assert.equal(fn.c.retainedVoiceDraftRef.current.audio,undefined);
 fn.reject(new Error('offline'));
 await runNative;
});

await check('explicit removal while uploading/status save is pending never re-shows deleted draft or fires upload',async()=>{
 for(const mode of ['resolve','reject']){
  const f=fixture();
  let finishSave,failSave;
  f.c.voiceDraftStore.save=()=>new Promise((res,rej)=>{finishSave=res;failSave=rej});
  const run=f.c.recover(false,true);
  await new Promise(r=>setImmediate(r));
  // User clicks Remove recording while voiceDraftStore.save(uploading) is still pending
  f.c.removedVoiceCapturesRef.current.add('capture');
  f.c.voiceInputTransactionRef.current+=1;
  f.c.retainedVoiceDraftRef.current=undefined;
  if(mode==='resolve') finishSave(); else failSave(new Error('late save failed'));
  await run;
  assert.equal(f.c.retainedVoiceDraftRef.current,undefined);
  assert.equal(f.c.unsafeVoiceCapturesRef.current.size,0);
  assert.equal(f.c.notice,undefined);
  assert.equal(f.events.includes('provider'),false);
 }
 // Also guard provider_failed and provider_processing save completions after removal
 for(const receiptState of ['failed_retryable','provider_started']){
  const f=fixture({receipt:{state:receiptState,attempt_generation:1}});
  let finishSave;
  f.c.voiceDraftStore.save=()=>new Promise(res=>{finishSave=res});
  const run=f.c.recover(false,true);
  await new Promise(r=>setImmediate(r));
  f.c.removedVoiceCapturesRef.current.add('capture');
  f.c.voiceInputTransactionRef.current+=1;
  f.c.retainedVoiceDraftRef.current=undefined;
  finishSave();
  await run;
  assert.equal(f.c.retainedVoiceDraftRef.current,undefined);
  assert.equal(f.c.notice,undefined);
 }
});
console.log(`P095 actual composer callback and Matrix adapter ${cases}/${cases} PASS`);
