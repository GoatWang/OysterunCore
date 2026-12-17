// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { TelegramBridgeManager } from './telegram-bridge.mjs';

test('P388 hand-off waits for an in-flight Telegram scan, then scans the newly committed completion', async () => {
  const order=[]; let release;
  const state={stopped:false,flushingOutbound:false,outboundTurns:new Map(),terminalOriginRoutes:new Map(),
    promptOriginRoutes:new Map([['prompt',{}]]),latestTranscriptSeq:0};
  const manager=Object.create(TelegramBridgeManager.prototype);
  manager.listeners=new Map([['session',state]]);
  let scans=0;
  manager.readTranscriptMessagesAfter=async()=>{
    const scan=++scans;order.push(`read-${scan}`);
    if(scan===1)await new Promise(resolve=>{release=resolve;});
    return {messages:[],sync:{next_after_seq:scan}};
  };
  manager.persistSessionState=()=>order.push(`commit-${state.latestTranscriptSeq}`);
  const first=manager.flushOutboundTranscript('session');
  const handoff=manager.flushOutboundTranscript('session',{waitForIdle:true});
  assert.equal(scans,1);
  assert.equal((await manager.flushOutboundTranscript('session')).status,'telegram_outbound_flush_busy',
    'ordinary polling retains its existing busy behavior');
  release();await first;const receipt=await handoff;
  assert.equal(receipt.latest_transcript_seq,2);
  assert.deepEqual(order,['read-1','commit-1','read-2','commit-2']);
  assert.equal(state.outboundIdleWaiters.length,0);
});

test('P388 hand-off wait is released if the earlier Telegram scan fails', async () => {
  let release;let scans=0;
  const state={stopped:false,flushingOutbound:false,outboundTurns:new Map(),terminalOriginRoutes:new Map(),
    promptOriginRoutes:new Map([['prompt',{}]]),latestTranscriptSeq:0};
  const manager=Object.create(TelegramBridgeManager.prototype);manager.listeners=new Map([['session',state]]);
  manager.persistSessionState=()=>{};
  manager.readTranscriptMessagesAfter=async()=>{
    if(++scans===1){await new Promise(resolve=>{release=resolve;});throw Error('fixture read failed');}
    return {messages:[]};
  };
  const first=assert.rejects(manager.flushOutboundTranscript('session'),/fixture read failed/);
  const handoff=manager.flushOutboundTranscript('session',{waitForIdle:true});
  release();await first;assert.equal((await handoff).status,'telegram_outbound_flush_complete');
});


test('P388 queued Telegram flush retains its fixed cutoff while a send stalls and new output continues', async () => {
  let release; let scans=0;
  const state={stopped:false,flushingOutbound:false,outboundTurns:new Map(),terminalOriginRoutes:new Map(),
    promptOriginRoutes:new Map([['prompt',{}]]),latestTranscriptSeq:0,noEchoEventIds:new Set()};
  const manager=Object.create(TelegramBridgeManager.prototype);manager.listeners=new Map([['session',state]]);
  manager.persistSessionState=()=>{};
  manager.outboundTurnForMessage=()=>null;
  manager.readTranscriptMessagesAfter=async()=>{
    const scan=++scans;
    if(scan===1)await new Promise(resolve=>{release=resolve;});
    return {messages:[],sync:{next_after_seq:scan===1?1:1000+scans}};
  };
  const earlier=manager.flushOutboundTranscript('session');
  const handoff=manager.flushOutboundTranscript('session',{waitForIdle:true,throughSeq:2});
  // Enqueuing the flush returns immediately; a provider prompt need not await it.
  assert.equal(scans,1);assert.equal(state.outboundIdleWaiters.length,1);
  release();await earlier;await handoff;
  assert.equal(scans,2);assert.equal(state.latestTranscriptSeq,2);
  await manager.flushOutboundTranscript('session');
  assert.equal(state.latestTranscriptSeq,1003,'later output remains available to ordinary polling');
});


test('P388 Telegram send can remain stalled after the local hand-off completes, then finish the fixed snapshot', async () => {
  const { completeClaudeHandOff } = await import('./claude-handoff-completion.mjs');
  let release; let scans=0; const sent=[];
  const state={stopped:false,flushingOutbound:false,outboundTurns:new Map(),terminalOriginRoutes:new Map([['exec',{}]]),
    promptOriginRoutes:new Map([['prompt',{}]]),latestTranscriptSeq:0,noEchoEventIds:new Set()};
  const telegram=Object.create(TelegramBridgeManager.prototype);telegram.listeners=new Map([['session',state]]);
  telegram.persistSessionState=()=>{};
  telegram.readTranscriptMessagesAfter=async()=>{
    scans++;
    return {messages:[{seq:1,semantic_type:'terminal.command.result',terminal_exec_id:'exec',text:'earlier result'},
      {seq:1000+scans,semantic_type:'terminal.command.result',terminal_exec_id:'later',text:'continually growing output'}],
      sync:{next_after_seq:1000+scans}};
  };
  telegram.sendTelegramText=async(_state,{text})=>{
    await new Promise(resolve=>{release=resolve;});sent.push(text);return ['sent'];
  };
  const start=Date.now();
  await completeClaudeHandOff({writes:[Promise.resolve()],handoff:{effects:[],throughSeq:1},telegram,sessionId:'session'});
  assert.ok(Date.now()-start<1000);assert.equal(state.flushingOutbound,true);assert.deepEqual(sent,[]);
  const done=new Promise(resolve=>(state.outboundIdleWaiters ||= []).push(resolve));
  release();await done;
  assert.deepEqual(sent,['earlier result']);assert.equal(state.latestTranscriptSeq,1);assert.equal(scans,1);
});

test('P388 one hand-off flush pages only through its fixed cutoff', async () => {
  const state={stopped:false,flushingOutbound:false,outboundTurns:new Map(),terminalOriginRoutes:new Map(),
    promptOriginRoutes:new Map([['prompt',{}]]),latestTranscriptSeq:0,noEchoEventIds:new Set()};
  const manager=Object.create(TelegramBridgeManager.prototype);manager.listeners=new Map([['session',state]]);
  manager.persistSessionState=()=>{};manager.processUntrackedTaskReportMessage=async()=>({sent:0});
  let reads=0;
  manager.readTranscriptMessagesAfter=async({afterSeq})=>{
    reads++;return {messages:[{seq:afterSeq+1,text:'background'}],sync:{next_after_seq:afterSeq+1}};
  };
  await manager.flushOutboundTranscript('session',{waitForIdle:true,throughSeq:3});
  assert.equal(reads,3);assert.equal(state.latestTranscriptSeq,3);
});
