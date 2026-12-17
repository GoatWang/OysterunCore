// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { writeConfig } from './config.mjs';
import { ClaudeCodeSession } from './adapters/claude-code-adapter.mjs';
import { replayClaudeAcpRawRecords } from './replay-claude-acp-raw-events.mjs';
import { createRouteCMatrixRoomBinding } from './matrix-room-binding.mjs';
import { ensureRouteCMatrixRoomStorage, handleRouteCMatrixStorageRequest } from './routec-matrix-storage-adapter.mjs';
import { clearRouteCMatrixReadAuthorityForTests, recordRouteCMatrixReadAuthorityEvent, readRouteCMatrixReadAuthorityMessages } from './matrix-read-authority.mjs';

const source = name => readFileSync(new URL(name,import.meta.url),'utf8');
test('P387 Claude forwards repeated large tool updates without retaining per-update keys; replay agrees', () => {
 const session=Object.create(ClaudeCodeSession.prototype);EventEmitter.call(session);
 Object.assign(session,{provider:'claude',providerSessionId:'p387-provider'});
 const before=Reflect.ownKeys(session);
 const update={method:'session/update',params:{sessionId:'p387-provider',update:{sessionUpdate:'tool_call_update',toolCallId:'large',status:'completed',content:[{type:'content',content:{type:'text',text:'large synthetic output '.repeat(10000)}}]}}};
 const first=session.normalizeMessage(update);assert.ok(first.length);
 for(let i=0;i<1000;i++)assert.deepEqual(session.normalizeMessage(update),first);
 assert.deepEqual(Reflect.ownKeys(session),before);
 const replay=replayClaudeAcpRawRecords([1,2].map(sequence=>({sequence,direction:'in',message:update})),{sessionId:'p387-provider'});
 assert.equal(replay.raw_records.length,2);
 assert.equal(replay.deterministic_events.filter(e=>e.event.type.startsWith('tool.')).length,2);
 assert.doesNotMatch(source('./adapters/claude-code-adapter.mjs'),/seenUpdates|claudeAcpSessionUpdateDedupeKey/);
 assert.doesNotMatch(source('./replay-claude-acp-raw-events.mjs'),/seenUpdates|claudeAcpSessionUpdateDedupeKey/);
});

test('P387 authority does not inspect/retain bodies; durable transcript, room isolation and cursors survive clearing',async()=>{
 writeConfig({});
 const make=id=>createRouteCMatrixRoomBinding({session:{id,sessionName:id,provider:'debug-fixture'},agentId:id});
 const a=make('p387-a'),b=make('p387-b');for(const binding of [a,b])ensureRouteCMatrixRoomStorage({binding});
 const poison={binding:a,eventId:'$memory-only',get content(){throw Error('must not inspect body');}};
 const receipt=recordRouteCMatrixReadAuthorityEvent(poison);assert.equal(receipt.recorded,true);assert.equal(receipt.memory_authority_cache_write,false);
 assert.deepEqual(readRouteCMatrixReadAuthorityMessages({binding:a,limit:20}).chunk,[]);
 const write=async(binding,n)=>{
  const path=`/_matrix/client/v3/rooms/${encodeURIComponent(binding.matrix_room_id)}/send/m.room.message/txn-${n}`;
  const result=await handleRouteCMatrixStorageRequest({req:{method:'PUT'},path,url:new URL('http://fixture'+path),body:{msgtype:'m.text',body:`${binding.host_session_id}-${n}`},binding});
  assert.equal(result.status,200);return result.body.event_id;
 };
 const ids=[];for(let n=0;n<4;n++)ids.push(await write(a,n));await write(b,1);
 assert.equal(await write(a,3),ids[3],'durable txn retry is unchanged');
 const before=readRouteCMatrixReadAuthorityMessages({binding:a,limit:20,direction:'f'});
 assert.deepEqual(before.chunk.map(e=>e.event_id),ids);
 assert.equal(readRouteCMatrixReadAuthorityMessages({binding:b,limit:20}).chunk.length,1);
 for(let n=0;n<10000;n++)recordRouteCMatrixReadAuthorityEvent(poison);
 clearRouteCMatrixReadAuthorityForTests();
 const after=readRouteCMatrixReadAuthorityMessages({binding:a,limit:20,direction:'f'});
 assert.deepEqual(after,before,'receipt lifecycle has no influence on durable reads/cursors');
 assert.equal(Object.hasOwn(after,'memory_authority_cache_event_count'),false);
 assert.deepEqual(readRouteCMatrixReadAuthorityMessages({binding:a,limit:20,direction:'b'}).chunk.map(e=>e.event_id),[...ids].reverse());
 assert.doesNotMatch(source('./matrix-read-authority.mjs'),/roomsByAuthorityKey|events_by_id|event_ids|memory_authority_cache_event_count/);
 assert.doesNotMatch(source('./matrix-facade.mjs'),/memory_authority_cache_event_count/);
});

test('P387 server has no event buffer or transcript replay endpoint',()=>{
 assert.doesNotMatch(source('./server.mjs'),/messageBuffers|bufferMessage|MESSAGE_BUFFER_SIZE|TRANSCRIPT_TOOL_EVENT_LIMIT|replayMode|\/session\/history/);
});
