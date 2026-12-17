import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {EventEmitter} from 'node:events';
const m={exports:{}};
const src=readFileSync(new URL('../src/oysterun/surfaces/utilities/ToolDetailLiveAdapter.ts',import.meta.url),'utf8');
const store=new Map();
let ws;
let timerId=0; const timers=new Map();
const setTimeout=(fn,ms)=>{const id=++timerId;timers.set(id,{fn,ms});return id};
const clearTimeout=id=>timers.delete(id);
class Socket {static CONNECTING=0; constructor(url){ws=this;this.url=url;this.readyState=0}close(){this.closed=true;this.onclose?.()}}
let bootstrapResolve, initialized=0, stopped=0;
const mx=new EventEmitter(); mx.getRoom=()=>({getLiveTimeline:()=>({getEvents:()=>[]})});mx.stopClient=()=>stopped++;
vm.runInNewContext(ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{
 module:m,exports:m.exports,AbortController,URLSearchParams,URL,WebSocket:Socket,window:{setTimeout,clearTimeout,location:{origin:'http://127.0.0.1:5274',protocol:'http:'},localStorage:{getItem:()=>''},sessionStorage:{setItem:(k,v)=>store.set(k,v)}},
 require:id=>id==='matrix-js-sdk'?{RoomEvent:{Timeline:'timeline'},ClientEvent:{Sync:'sync'}}:id.endsWith('/initMatrix')?{initClient:async()=>{initialized++;return mx}}:{acquireOysterunMatrixBootstrap:()=>new Promise(r=>bootstrapResolve=r),getOysterunRouteCMatrixCacheScope:()=>({}),startOysterunMatrixClient:async()=>{}},
});
const {bindToolDetailMatrixClient,bindOriginalToolDetailStream,subscribeToolDetailLiveGroup,retainChatToolDetailGroup}=m.exports;
const seed={id:'g',sessionId:'s',turnId:'t',events:[]};let updates=[];
const event=(id,session='s',turn='t',room='r')=>({getId:()=>id,getRoomId:()=>room,getContent:()=>({'org.oysterun.semantic.v1':{host_session_id:session,matrix_room_id:room,provider_turn_id:turn,semantic_type:'tool.result',tool_content:'<tag>&'}})});
const unbind=bindToolDetailMatrixClient(mx,'r',seed,g=>updates.push(g));
mx.emit('timeline',event('1'));mx.emit('timeline',event('1'));mx.emit('timeline',event('2','other'));mx.emit('timeline',event('3','s','other'));mx.emit('timeline',event('4','s','t','other'));
assert.equal(updates.length,1);assert.equal(updates[0].events[0].content,'<tag>&');
for(let n=5;n<110;n++)mx.emit('timeline',event(String(n)));
assert.equal(updates.at(-1).events.length,100);
unbind();mx.emit('timeline',event('late'));assert.equal(mx.listenerCount('timeline'),0);assert.equal(mx.listenerCount('sync'),0);assert.equal(updates.at(-1).events.at(-1).matrix_event_id,'109');
console.log('PASS actual Matrix binding identity/dedup/append/100/unsubscribe/stale update');
const cleanup=subscribeToolDetailLiveGroup(seed,()=>assert.fail('late publish'),()=>assert.fail('late error'));cleanup();bootstrapResolve({session:{},binding:{matrix_room_id:'r'}});await Promise.resolve();await Promise.resolve();assert.equal(initialized,0);
console.log('PASS actual aborted bootstrap excludes stale client');
const route=retainChatToolDetailGroup([{eventId:'$1',hostSessionId:'s',providerTurnId:'t',semanticType:'tool.call',payload:{safe:'<tag>'},matrixRoomId:'r'}]);assert.match(route,/group_id=matrix/);const group=JSON.parse([...store.values()][0]);assert.equal(group.turnId,'t');assert.equal(group.events[0].matrix_event_id,'$1');
console.log('PASS actual shared Chat handoff identity/route/escaped source');

let raw=[];
const close=bindOriginalToolDetailStream(seed,g=>raw.push(g));
assert.equal(new URL(ws.url).searchParams.has('token'),false);
const deliver=(session,turn,id,type='tool.call')=>ws.onmessage?.({data:JSON.stringify({type:'event',event:{session_id:session,turn_id:turn,call_id:id,type,content:'<result>&',input:{safe:true}}})});
deliver('other','t','wrong');deliver('s','other','wrong');deliver('s','t','one');deliver('s','t','one');deliver('s','t','one','tool.result');
assert.equal(raw.length,2);assert.equal(raw[1].events.length,2);
const late=ws.onmessage;close();late({data:JSON.stringify({type:'event',event:{session_id:'s',turn_id:'t',call_id:'late',type:'tool.call'}})});assert.equal(raw.length,2);assert.equal(ws.closed,true);
console.log('PASS original stream event/session/turn/dedup/append/close/stale handler');

const retryCleanup=bindOriginalToolDetailStream(seed,()=>{});
const oldSocket=ws, oldHandler=ws.onmessage;
ws.onopen(); assert.equal(timers.size,0);
ws.onclose(); assert.equal([...timers.values()][0].ms,1500);
[...timers.values()][0].fn(); assert.notEqual(ws,oldSocket);
oldHandler({data:JSON.stringify({type:'event',event:{session_id:'s',turn_id:'t',call_id:'stale',type:'tool.call'}})});
assert.equal([...timers.values()][0].ms,8000);
[...timers.values()][0].fn();assert.equal(ws.closed,true);assert.equal([...timers.values()][0].ms,1500);
retryCleanup();assert.equal(timers.size,0);assert.equal(ws.onclose,null);
console.log('PASS original retry/handshake timeout/replaced socket/cleanup fence');
