// P398: the bottom bar of a stopped Session's read-only Chat (final draft
// section 3). Resume Chat goes to Session Setup and, once started, back to the
// message being read (the searched message, or the one at the top of the
// view). Sessions older than History cannot be resumed.
import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Box, Button, config, Text, toRem } from 'folds';
import type { Room } from 'matrix-js-sdk';
import { ContainerColor } from '../app/styles/ContainerColor.css';
import { ScreenSize, useScreenSizeContext } from '../app/hooks/useScreenSize';
import { stoppedLabel } from './surfaces/search/messageSearchState';
import { RoomInputPlaceholder } from '../app/features/room/RoomInputPlaceholder';
import { getOysterunCommittedMatrixBootstrap } from './OysterunHostClient';
import {
  buildOysterunResumeSetupPath,
  captureOysterunResumeAnchor,
} from './oysterunReadOnlyResume';
import {
  resumeReasonShownInFull,
  resumeUnavailableReason,
} from './surfaces/sessions/SessionsSurface';

export function OysterunReadOnlyChatBar({ sessionId }: { sessionId: string }) {
  const navigate = useNavigate();
  // The Host says whether this stopped Session is still in History and can
  // resume (the Sessions page rule); a Session older than History cannot.
  const resume = getOysterunCommittedMatrixBootstrap()?.stopped_session_resume;
  const tooOld = resume?.in_history !== true;
  const unavailable =
    resume && !resume.resume_supported
      ? resumeUnavailableReason({
          resume_unavailable_reason: resume.resume_unavailable_reason,
        } as Parameters<typeof resumeUnavailableReason>[0])
      : null;
  // R1028: this reason's explanation wraps; the button grows to show all of it.
  const fullReason = Boolean(unavailable) && resumeReasonShownInFull(resume?.resume_unavailable_reason);
  return (
    <RoomInputPlaceholder
      style={{ padding: config.space.S300 }}
      alignItems="Center"
      justifyContent="SpaceBetween"
      gap="300"
      data-oysterun-read-only-chat-bar={tooOld ? 'too-old' : 'resumable'}
    >
      <Box grow="Yes">
        <Text size="T300">
          {tooOld
            ? 'This Session is stopped and too old to resume.'
            : 'This Session is stopped. You are reading its history; nothing is sent to the agent.'}
        </Text>
      </Box>
      {!tooOld && (
        <Button
          size="300"
          variant="Primary"
          radii="300"
          disabled={Boolean(unavailable)}
          title={unavailable || 'Resume Chat'}
          style={
            fullReason
              ? { height: 'auto', paddingTop: config.space.S100, paddingBottom: config.space.S100 }
              : undefined
          }
          onClick={() =>
            navigate(
              buildOysterunResumeSetupPath(sessionId, captureOysterunResumeAnchor(sessionId))
            )
          }
          data-oysterun-read-only-resume-chat="true"
        >
          <Text size="B300">{unavailable || 'Resume Chat'}</Text>
        </Button>
      )}
    </RoomInputPlaceholder>
  );
}

const SEMANTIC = 'org.oysterun.semantic.v1';

/** "Stopped <time>" from the Chat's Stop record, else "Last active <time>". */
export function readOnlyChatStoppedLabel(room: Room): string | null {
  const events = room
    .getLiveTimeline()
    .getEvents()
    .filter((event: { isState(): boolean }) => !event.isState());
  const last = events[events.length - 1];
  if (!last) return 'Stopped';
  const semantic = (last.getContent() as Record<string, Record<string, unknown> | undefined>)[
    SEMANTIC
  ];
  const stoppedByStop =
    semantic?.semantic_type === 'control.outcome' &&
    semantic?.control_kind === 'stop' &&
    semantic?.control_outcome === 'accepted';
  return stoppedLabel(
    stoppedByStop
      ? { running: false, stopped_at_ms: last.getTs() }
      : { running: false, last_active_at_ms: last.getTs() }
  );
}

export function OysterunReadOnlyChatLabel({ room }: { room: Room }) {
  const label = readOnlyChatStoppedLabel(room);
  // P398 final draft phone screen: a short "Stopped" keeps the Session name readable; the time is the tooltip.
  const phone = useScreenSizeContext() === ScreenSize.Mobile;
  if (!label) return null;
  return (
    <Text
      title={phone ? label : undefined}
      size="L400"
      className={ContainerColor({ variant: 'Primary' })}
      style={{
        padding: `${toRem(2)} ${config.space.S200}`,
        borderRadius: config.radii.R300,
        flexShrink: 0,
      }}
      data-oysterun-read-only-chat-label="true"
    >
      {phone ? 'Stopped' : label}
    </Text>
  );
}
