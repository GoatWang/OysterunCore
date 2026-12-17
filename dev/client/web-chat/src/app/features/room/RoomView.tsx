import { OysterunEntryNotices } from '../../../oysterun/OysterunEntryNotices';
import { OysterunWeeklyUpdatePrompt } from '../../../oysterun/OysterunProviderUpdates';
import { ReferenceComposerProvider } from '../../../oysterun/OysterunReferenceComposer';
import React, { useCallback, useRef, useState } from 'react';
import { Box, Text, config } from 'folds';
import { EventType } from 'matrix-js-sdk/lib/@types/event';
import { useStateEvent } from '../../hooks/useStateEvent';
import { StateEvent } from '../../../types/matrix/room';
import { usePowerLevelsContext } from '../../hooks/usePowerLevels';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { useEditor } from '../../components/editor';
import { RoomInputPlaceholder } from './RoomInputPlaceholder';
import { RoomTimeline } from './RoomTimeline';
import { RoomViewTyping } from './RoomViewTyping';
import { RoomTombstone } from './RoomTombstone';
import { RoomInput, type P222LifecycleDiagnostic } from './RoomInput';
import { RoomViewFollowing, RoomViewFollowingPlaceholder } from './RoomViewFollowing';
import { Page } from '../../components/page';
import { settingsAtom } from '../../state/settings';
import { useSetting } from '../../state/hooks/settings';
import { useRoomPermissions } from '../../hooks/useRoomPermissions';
import { useRoomCreators } from '../../hooks/useRoomCreators';
import { useRoom } from '../../hooks/useRoom';
import {
  getOysterunBootstrappedHostSessionId,
  getOysterunBootstrappedRoomId,
  isOysterunCurrentChatReadOnly,
  hasOysterunHostSessionRoute,
  isOysterunLocalDebugOrigin,
} from '../../../oysterun/OysterunHostClient';
import { useOysterunRouteCRespondingState } from '../../../oysterun/OysterunMessageLifecycle';
import { OysterunBackgroundWorkPanel } from '../../../oysterun/OysterunBackgroundWorkPanel';
import { selectClaudeBackgroundWork } from '../../../oysterun/OysterunMessageLifecycleSelectors';
import {
  interruptOysterunHostSession,
  stopOysterunClaudeBackgroundTask,
} from '../../../oysterun/OysterunHostClient';
import * as floatingCss from './RoomViewFloatingComposer.css';
import { OysterunReadOnlyChatBar } from '../../../oysterun/OysterunReadOnlyChatBar';

function shouldShowOysterunFollowingConversationBar(routeCChatShell: boolean): boolean {
  // Route C preserves provider typing/status above the composer and removes read-receipt follow text.
  return !routeCChatShell;
}

export function RoomView({ eventId }: { eventId?: string }) {
  const roomInputRef = useRef<HTMLDivElement>(null);
  const roomViewRef = useRef<HTMLDivElement>(null);
  const composerLayerRef = useRef<HTMLDivElement>(null);

  const [hideActivity] = useSetting(settingsAtom, 'hideActivity');

  const room = useRoom();
  const { roomId } = room;
  const editor = useEditor();

  const mx = useMatrixClient();

  const tombstoneEvent = useStateEvent(room, StateEvent.RoomTombstone);
  const powerLevels = usePowerLevelsContext();
  const creators = useRoomCreators(room);

  const permissions = useRoomPermissions(creators, powerLevels);
  const canMessage = permissions.event(EventType.RoomMessage, mx.getSafeUserId());
  // P398: a stopped Session's Chat is read-only; its bar replaces the composer.
  const readOnlyStoppedSessionId =
    isOysterunCurrentChatReadOnly() && getOysterunBootstrappedRoomId() === roomId
      ? getOysterunBootstrappedHostSessionId() ?? null
      : null;
  const routeCChatShell = hasOysterunHostSessionRoute();
  const p222LifecycleFixture =
    routeCChatShell &&
    isOysterunLocalDebugOrigin() &&
    new URLSearchParams(window.location.search).get('oysterun_p222_lifecycle_fixture') ===
      'detached_blur';
  const [p222ComposerMounted, setP222ComposerMounted] = useState(true);
  const [p222Diagnostic, setP222Diagnostic] = useState<P222LifecycleDiagnostic>();
  const showFollowingConversationBar = shouldShowOysterunFollowingConversationBar(routeCChatShell);
  const routeCRespondingState = useOysterunRouteCRespondingState(room);
  // P348 R4: Claude's background work panel replaces the typing row while Claude has background tasks.
  const claudeBackgroundWork = routeCChatShell
    ? selectClaudeBackgroundWork(routeCRespondingState.rawLifecycle)
    : undefined;

  // P409: in the Chat the composer, with the typing line or Claude's background work panel above it, floats over
  // the timeline.
  const floatingComposer = routeCChatShell;
  const backgroundWorkOrTyping =
    claudeBackgroundWork && claudeBackgroundWork.tasks.length > 0 ? (
      <OysterunBackgroundWorkPanel
        work={claudeBackgroundWork}
        agentName={routeCRespondingState.rawLifecycle.providerLifecycle?.display_name || 'Claude'}
        onStopAll={() =>
          interruptOysterunHostSession({ matrixRoomId: room.roomId, command: '!!' }).catch((err: unknown) => {
            console.error('[oysterun-routec] Stop all request failed', err);
            throw err;
          })
        }
        onStopTask={(taskId) => stopOysterunClaudeBackgroundTask({ taskId })}
      />
    ) : (
      <RoomViewTyping room={room} routeCRespondingState={routeCRespondingState} />
    );

  return (
    <ReferenceComposerProvider key={roomId} editor={editor}><Page
      ref={roomViewRef}
      className={floatingComposer ? floatingCss.FloatingComposerPage : undefined}
      data-testid="oysterun-routec-room-view-root"
      data-oysterun-clean-session-testid="oysterun-clean-session-room-view-root"
      data-oysterun-room-id={roomId}
    >
      {routeCChatShell && <OysterunEntryNotices><OysterunWeeklyUpdatePrompt /></OysterunEntryNotices>}
      <Box grow="Yes" direction="Column">
        <RoomTimeline
          key={roomId}
          room={room}
          eventId={eventId}
          roomInputRef={roomInputRef}
          composerLayerRef={floatingComposer ? composerLayerRef : undefined}
          editor={editor}
          routeCRespondingState={routeCRespondingState}
        />
        {!floatingComposer && backgroundWorkOrTyping}
      </Box>
      <Box
        ref={composerLayerRef}
        shrink="No"
        direction="Column"
        className={floatingComposer ? floatingCss.FloatingComposerLayer : undefined}
        data-testid={floatingComposer ? 'oysterun-routec-floating-composer' : undefined}
      >
        {floatingComposer && backgroundWorkOrTyping}
        <div
          className={floatingComposer ? floatingCss.FloatingComposerInset : undefined}
          style={floatingComposer ? undefined : { padding: `0 ${config.space.S400}` }}
        >
          {readOnlyStoppedSessionId && (
            <OysterunReadOnlyChatBar sessionId={readOnlyStoppedSessionId} />
          )}
          {!readOnlyStoppedSessionId && tombstoneEvent ? (
            <RoomTombstone
              roomId={roomId}
              body={tombstoneEvent.getContent().body}
              replacementRoomId={tombstoneEvent.getContent().replacement_room}
            />
          ) : (
            <>
              {canMessage && !readOnlyStoppedSessionId && p222ComposerMounted && (
                <RoomInput
                  room={room}
                  editor={editor}
                  roomId={roomId}
                  fileDropContainerRef={roomViewRef}
                  routeCRespondingState={routeCRespondingState}
                  p222LifecycleFixture={p222LifecycleFixture}
                  onP222LifecycleDiagnostic={
                    p222LifecycleFixture ? setP222Diagnostic : undefined
                  }
                  ref={roomInputRef}
                />
              )}
              {canMessage && !readOnlyStoppedSessionId && p222LifecycleFixture && (
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setP222ComposerMounted((mounted) => !mounted)}
                  data-testid="oysterun-p222-lifecycle-fixture-action"
                  data-oysterun-p222-event-kind={p222Diagnostic?.eventKind ?? 'not-run'}
                  data-oysterun-p222-revision={p222Diagnostic?.revision ?? 0}
                  data-oysterun-p222-focused={String(p222Diagnostic?.focused ?? false)}
                  data-oysterun-p222-connected={String(p222Diagnostic?.connected ?? false)}
                  data-oysterun-p222-blur-calls={p222Diagnostic?.blurCalls ?? 0}
                  data-oysterun-p222-cleanup-calls={p222Diagnostic?.cleanupCalls ?? 0}
                >
                  {p222ComposerMounted
                    ? 'P222: remove focused composer'
                    : 'P222: restore composer'}
                </button>
              )}
              {!canMessage && !readOnlyStoppedSessionId && (
                <RoomInputPlaceholder
                  style={{ padding: config.space.S200 }}
                  alignItems="Center"
                  justifyContent="Center"
                >
                  <Text align="Center">You do not have permission to post in this room</Text>
                </RoomInputPlaceholder>
              )}
            </>
          )}
        </div>
        {floatingComposer && (
          <div
            className={floatingCss.FloatingComposerGap}
            data-testid="oysterun-routec-floating-composer-gap"
            aria-hidden="true"
          />
        )}
        {showFollowingConversationBar &&
          (hideActivity ? <RoomViewFollowingPlaceholder /> : <RoomViewFollowing room={room} />)}
      </Box>
    </Page></ReferenceComposerProvider>
  );
}
