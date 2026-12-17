import { RoomEvent, ClientEvent, type MatrixClient, type MatrixEvent } from 'matrix-js-sdk';
import { initClient } from '../../../client/initMatrix';
import {
  acquireOysterunMatrixBootstrap,
  getOysterunRouteCMatrixCacheScope,
  startOysterunMatrixClient,
} from '../../OysterunMatrixSessionProvider';
import type { ToolDetailEvent, ToolDetailGroup } from './StandaloneUtilitySurfaces';

// Match the original turn-owned group, never the currently selected global Session.
export function projectToolDetailMatrixEvent(
  event: MatrixEvent, group: ToolDetailGroup, roomId: string
): ToolDetailEvent | null {
  const p = event.getContent()?.['org.oysterun.semantic.v1'];
  if (!p || p.host_session_id !== group.sessionId || p.matrix_room_id !== roomId ||
      !group.turnId || p.provider_turn_id !== group.turnId) return null;
  const type = p.semantic_type;
  if (!['tool.call', 'tool.result', 'tool.failure', 'stderr', 'summary'].includes(type)) return null;
  return {
    type: type === 'tool.failure' ? 'tool.result' : type,
    name: p.tool_name, call_id: p.tool_call_id,
    input: type === 'tool.call' ? p.tool_input ?? null : null,
    content: p.tool_content ?? p.body ?? null,
    text: p.body || '',
    is_error: type === 'tool.failure' || p.tool_is_error === true,
    session_id: group.sessionId, matrix_room_id: roomId, matrix_event_id: event.getId(),
    detail_available: p.tool_detail_available === true || p.detail_available === true,
  };
}

export function bindToolDetailMatrixClient(
  mx: MatrixClient, roomId: string, seed: ToolDetailGroup,
  onGroup: (group: ToolDetailGroup) => void
): () => void {
  let active = true;
  const rows = [...seed.events];
  const seen = new Set(rows.map(e => e.matrix_event_id).filter(Boolean));
  const consume = (event: MatrixEvent) => {
    if (!active || event.getRoomId() !== roomId || !event.getId() || seen.has(event.getId())) return;
    const row = projectToolDetailMatrixEvent(event, seed, roomId);
    if (!row) return;
    seen.add(event.getId()); rows.push(row);
    if (rows.length > 100) rows.splice(0, rows.length - 100);
    onGroup({ ...seed, events: [...rows] });
  };
  const hydrate = () => mx.getRoom(roomId)?.getLiveTimeline().getEvents().forEach(consume);
  mx.on(RoomEvent.Timeline, consume);
  mx.on(ClientEvent.Sync, hydrate);
  hydrate();
  return () => {
    active = false;
    mx.removeListener(RoomEvent.Timeline, consume);
    mx.removeListener(ClientEvent.Sync, hydrate);
  };
}


// Original connectWs/handleMessage transport. Matrix remains the retained-history owner;
// the existing replay=off stream carries in-flight events that P311 does not retain.
export function bindOriginalToolDetailStream(seed: ToolDetailGroup,
  onGroup: (group: ToolDetailGroup) => void): () => void {
  if (!seed.turnId) return () => {};
  let active = true;
  const rows = [...seed.events];
  const identity = (e: ToolDetailEvent) => e.call_id ? `${e.type}:${e.call_id}`
    : e.matrix_event_id || JSON.stringify([e.type, e.name, e.input, e.content, e.text]);
  const seen = new Set(rows.map(identity));
  const url = new URL('/session/stream', window.location.origin);
  url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.search = new URLSearchParams({ session_id: seed.sessionId, replay: 'off' }).toString();
  let socket: WebSocket;
  let retry: number | undefined;
  let handshake: number | undefined;
  const clearTimers = () => {
    window.clearTimeout(retry); window.clearTimeout(handshake);
    retry = undefined; handshake = undefined;
  };
  const connect = () => {
    if (!active) return;
    clearTimers();
    const current = new WebSocket(url);
    socket = current;
    const scheduleRetry = () => {
      if (!active || socket !== current) return;
      clearTimers();
      // Original scheduleWsRetry delay; the mounted group is this route's selected Session.
      retry = window.setTimeout(connect, 1500);
    };
    handshake = window.setTimeout(() => {
      if (!active || socket !== current || current.readyState !== WebSocket.CONNECTING) return;
      try { current.close(); } catch { scheduleRetry(); }
    }, 8000);
    current.onopen = () => { if (active && socket === current) clearTimers(); };
    current.onclose = scheduleRetry;
    current.onmessage = message => {
    if (!active || socket !== current) return;
    let payload;
    try { payload = JSON.parse(message.data); } catch { return; }
    if (payload.type !== 'event') return;
    const e = payload.event;
    if (!e || (e.sessionId || e.session_id) !== seed.sessionId ||
        ![e.turn_id, e.turnId, e.provider_turn_id].includes(seed.turnId) ||
        !['tool.call', 'tool.result', 'stderr', 'summary'].includes(e.type)) return;
    const row: ToolDetailEvent = { type: e.type, name: e.name, call_id: e.call_id,
      input: e.input ?? null, content: e.content ?? null, text: e.text || '',
      is_error: e.is_error === true, session_id: seed.sessionId,
      matrix_room_id: e.matrix_room_id, matrix_event_id: e.matrix_event_id,
      detail_available: e.detail_available === true || e.tool_detail_available === true };
    if (seen.has(identity(row))) return;
    seen.add(identity(row)); rows.push(row);
    if (rows.length > 100) rows.splice(0, rows.length - 100);
    onGroup({ ...seed, events: [...rows] });
    };
  };
  connect();
  return () => {
    active = false; clearTimers();
    socket.onmessage = null; socket.onopen = null; socket.onclose = null; socket.close();
  };
}

export function subscribeToolDetailLiveGroup(
  seed: ToolDetailGroup, onGroup: (group: ToolDetailGroup) => void,
  onError: (error: unknown) => void
): () => void {
  // Original reload with no current client group remains unavailable.
  if (!seed.turnId) return () => {};
  const controller = new AbortController();
  let current = seed;
  const identity = (e: ToolDetailEvent) => e.call_id ? `${e.type}:${e.call_id}`
    : e.matrix_event_id || JSON.stringify([e.type, e.name, e.input, e.content, e.text]);
  const publish = (next: ToolDetailGroup) => {
    if (controller.signal.aborted) return;
    const rows = new Map(current.events.map(e => [identity(e), e]));
    next.events.forEach(e => rows.set(identity(e), e));
    current = { ...seed, events: [...rows.values()].slice(-100) };
    onGroup(current);
  };
  const closeStream = bindOriginalToolDetailStream(seed, publish);
  let client: MatrixClient | undefined;
  let unbind: (() => void) | undefined;
  void (async () => {
    try {
      const bootstrap = await acquireOysterunMatrixBootstrap(seed.sessionId, controller.signal);
      if (controller.signal.aborted) return;
      const candidate = await initClient(
        { ...bootstrap.session, fallbackSdkStores: false },
        getOysterunRouteCMatrixCacheScope(bootstrap)
      );
      if (controller.signal.aborted) { candidate.stopClient(); return; }
      client = candidate;
      unbind = bindToolDetailMatrixClient(candidate, bootstrap.binding.matrix_room_id, seed,
        publish);
      await startOysterunMatrixClient(candidate);
      if (controller.signal.aborted) candidate.stopClient();
    } catch (error) {
      unbind?.(); client?.stopClient();
      if (!controller.signal.aborted) onError(error);
    }
  })();
  return () => { controller.abort(); closeStream(); unbind?.(); client?.stopClient(); };
}

// Called by the existing Chat summary button; it leaves that button's modal behavior intact.
export function retainChatToolDetailGroup(details: {
  eventId?: string; semanticType: string; hostSessionId?: string; providerTurnId?: string;
  matrixRoomId?: string; toolName?: string; payload: unknown; fallbackBody?: string;
  toolIsError?: boolean | null; toolCallId?: string; detailAvailable?: boolean;
}[]): string | undefined {
  const first = details[0];
  if (!first?.eventId || !first.hostSessionId) return undefined;
  const group: ToolDetailGroup = {
    id: `matrix:${first.eventId}`, sessionId: first.hostSessionId, turnId: first.providerTurnId,
    events: details.slice(-100).map(d => ({
      type: d.semanticType === 'tool.call' ? 'tool.call' : 'tool.result',
      name: d.toolName, call_id: d.toolCallId, input: d.semanticType === 'tool.call' ? d.payload : null,
      content: d.semanticType === 'tool.call' ? null : d.payload,
      is_error: d.semanticType === 'tool.failure' || d.toolIsError === true,
      session_id: d.hostSessionId, matrix_room_id: d.matrixRoomId,
      matrix_event_id: d.eventId, detail_available: d.detailAvailable === true || (!details.some(e => e.detailAvailable) &&
        d.eventId === details.find(e => e.eventId && e.hostSessionId && e.matrixRoomId)?.eventId),
    })),
  };
  try {
    window.sessionStorage.setItem(
      `oysterun.tool-detail:${encodeURIComponent(group.sessionId)}:${encodeURIComponent(group.id)}`,
      JSON.stringify(group)
    );
  } catch {
    // Preserve the existing Chat modal even when a cross-document snapshot cannot be retained.
    return undefined;
  }
  return `/app/tool-detail?${new URLSearchParams({ session_id: group.sessionId, group_id: group.id })}`;
}
