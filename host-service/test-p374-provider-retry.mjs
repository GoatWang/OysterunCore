// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { providerRetrySignal, providerRetrySuffix, updateProviderRetryState } from './provider-retry-state.mjs';
import { CodexAppServerSession } from './adapters/codex-app-server-adapter.mjs';
import { ClaudeCodeSession, CLAUDE_RAW_SDK_MESSAGE_FILTER } from './adapters/claude-code-adapter.mjs';
import { GrokAcpSession } from './adapters/grok-acp-adapter.mjs';
import { SessionManager } from './session-manager.mjs';

function fixture(provider) {
 const Class = {codex:CodexAppServerSession,claude:ClaudeCodeSession,xai:GrokAcpSession}[provider];
 const session=Object.create(Class.prototype);EventEmitter.call(session);
 Object.assign(session,{id:'host',provider,providerSessionId:'root',threadId:'root',activeTurnId:'turn',activePromptState:{},_outbox:[],_activeOutboxMessageId:'message'});
 const active={id:'message',state:'running'};session._outbox=[active];
 const events=[];session.on('event',event=>{if(event.type==='provider.retry')events.push(event);updateProviderRetryState(session,event,active);});
 const send=(payload,id='root',turn='turn')=> {
  if(provider==='codex')session.handleNotification('error',{threadId:id,turnId:turn,...payload});
  else if(provider==='claude')session.handleNotification({method:'_claude/sdkMessage',params:{sessionId:id,message:payload}});
  else session.handleNotification({method:'_x.ai/session_notification',params:{sessionId:id,update:payload}});
 };
 return {session,send,events,active};
}
const signals={codex:{willRetry:true,error:{codexErrorInfo:'rateLimitExceeded',message:'Reconnecting... 2/5'}},claude:{type:'system',subtype:'api_retry',attempt:2,max_retries:5,retry_delay_ms:1000,error_status:429,error:'rate_limit'},xai:{sessionUpdate:'retry_state',type:'retrying',attempt:2,max_retries:5,error_type:'rate_limited',reason:'Rate limited'}};
for(const provider of Object.keys(signals)) {
 test(`${provider}: real protocol retry mapping, ownership, output clearing and repeat`,()=>{
  const f=fixture(provider);f.send(signals[provider],'child');assert.equal(f.events.length,0);
  if(provider==='codex'){f.send(signals[provider],'root','stale');assert.equal(f.events.length,0);}
  f.send(signals[provider]);assert.match(f.session._providerRetry.suffix,/waiting to retry: rate limited/);
  assert.equal(f.events[0].type,'provider.retry');
  if(provider==='codex')assert.doesNotMatch(f.session._providerRetry.suffix,/attempt|delay/);
  else assert.match(f.session._providerRetry.suffix,/attempt 2\/5/);
  if(provider==='claude')assert.match(f.session._providerRetry.suffix,/retry delay 1s/);
  updateProviderRetryState(f.session,{type:'message.assistant',text:'child',provider_thread_scope:'child'},f.active);assert.ok(f.session._providerRetry);
  updateProviderRetryState(f.session,{type:'message.assistant',text:'child',claude_subagent_session:'child'},f.active);assert.ok(f.session._providerRetry);
  updateProviderRetryState(f.session,{type:'message.assistant',text:''},f.active);assert.ok(f.session._providerRetry);
  updateProviderRetryState(f.session,{type:'message.assistant',text:'resumed'},f.active);assert.equal(f.session._providerRetry,null);
  f.send(signals[provider]);assert.ok(f.session._providerRetry);
  updateProviderRetryState(f.session,{type:'turn.completed'},f.active);assert.equal(f.session._providerRetry,null);
 });
 test(`${provider}: missing optional metadata and terminal signals never promise retry`,()=>{
  const f=fixture(provider);
  const minimal={codex:{willRetry:true,error:{}},claude:{type:'system',subtype:'api_retry'},xai:{sessionUpdate:'retry_state',type:'retrying'}}[provider];f.send(minimal);assert.equal(f.session._providerRetry.suffix,' is waiting to retry…');
  if(provider==='codex')f.send({willRetry:false,error:{codexErrorInfo:'usageLimitExceeded'}});
  else if(provider==='xai')f.send({sessionUpdate:'retry_state',type:'exhausted',is_rate_limited:true});
  else updateProviderRetryState(f.session,{type:'runtime.error',error:'usage limit'},f.active);
  assert.equal(f.session._providerRetry,null);
  f.active.state='completed';f.send(minimal);assert.equal(f.session._providerRetry,null);
 });
}
test('quota metadata, warnings and status alone do not assert automatic retries',()=>{
 assert.equal(providerRetrySignal('codex',{error:{codexErrorInfo:'rateLimitExceeded'}}),null);
 assert.equal(providerRetrySignal('claude',{type:'rate_limit_event',rate_limit_info:{status:'rejected'}}),null);
 assert.equal(providerRetrySignal('xai',{code:-32003}),null);
 assert.ok(CLAUDE_RAW_SDK_MESSAGE_FILTER.some(x=>x.type==='system'&&x.subtype==='api_retry'));
 assert.equal(providerRetrySuffix({waiting:false,attempt:5,max_attempts:5}),null);
});
test('canonical lifecycle scopes retry to current active message, never next queued message or restored runtime',()=>{
 const f=fixture('codex'); f.send(signals.codex);
 const manager=Object.create(SessionManager.prototype);
 assert.match(manager.buildRouteCProviderLifecycle(f.session).retry_suffix,/waiting to retry/);
 f.active.state='completed';assert.equal(manager.buildRouteCProviderLifecycle(f.session).retry_suffix,null);
 f.session._outbox.push({id:'next',state:'queued'});f.session._activeOutboxMessageId='next';assert.equal(manager.buildRouteCProviderLifecycle(f.session).retry_suffix,null);
 delete f.session._providerRetry;assert.equal(manager.buildRouteCProviderLifecycle(f.session).retry_suffix,null);
});

test('Claude child retry and malformed metadata do not contaminate root typing',()=>{
 const f=fixture('claude');f.send({...signals.claude,parent_tool_use_id:'child-tool'});assert.equal(f.events.length,0);
 f.send({...signals.claude,attempt:-1,max_retries:'5',retry_delay_ms:NaN});assert.equal(f.session._providerRetry.suffix,' is waiting to retry: rate limited…');
});
test('Grok failed signal clears wait without a retry promise',()=>{
 const f=fixture('xai');f.send(signals.xai);f.send({sessionUpdate:'retry_state',type:'failed',error_type:'auth',message:'login required'});assert.equal(f.session._providerRetry,null);
});
