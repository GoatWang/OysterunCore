import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { Box, Line } from 'folds';
import { useParams } from 'react-router-dom';
import { isKeyHotkey } from 'is-hotkey';
import { useAtomValue } from 'jotai';
import type { Room as MatrixRoom } from 'matrix-js-sdk';
import { RoomView } from './RoomView';
import { MembersDrawer } from './MembersDrawer';
import { ScreenSize, useScreenSizeContext } from '../../hooks/useScreenSize';
import { useSetting } from '../../state/hooks/settings';
import { settingsAtom } from '../../state/settings';
import { PowerLevelsContextProvider, usePowerLevels } from '../../hooks/usePowerLevels';
import { useRoom } from '../../hooks/useRoom';
import { useKeyDown } from '../../hooks/useKeyDown';
import { markAsRead } from '../../utils/notifications';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { useRoomMembers } from '../../hooks/useRoomMembers';
import { CallView } from '../call/CallView';
import { RoomViewHeader } from './RoomViewHeader';
import { callChatAtom } from '../../state/callEmbed';
import { CallChatView } from './CallChatView';
import {
  getOysterunHostSessionChatFocusEventId,
  getOysterunHostSessionChatFocusPath,
  getOysterunHostSessionChatPath,
  hasOysterunHostSessionRoute,
  isOysterunChatAddressOwnedByAnotherPage,
} from '../../../oysterun/OysterunHostClient';
import { getOysterunHostSessionId } from '../../../oysterun/OysterunMatrixSessionProvider';
import { rememberOysterunChatOpenedFocus } from '../../../oysterun/oysterunReadOnlyResume';

function RoomMembersDrawer({ room }: { room: MatrixRoom }) {
  const mx = useMatrixClient();
  const members = useRoomMembers(mx, room.roomId);

  return (
    <>
      <Line variant="Background" direction="Vertical" size="300" />
      <MembersDrawer key={room.roomId} room={room} members={members} />
    </>
  );
}

export function Room() {
  const { eventId } = useParams();
  const routeCInitialFocusEventIdRef = useRef(getOysterunHostSessionChatFocusEventId());
  const room = useRoom();
  const mx = useMatrixClient();

  const [isDrawer] = useSetting(settingsAtom, 'isPeopleDrawer');
  const [hideActivity] = useSetting(settingsAtom, 'hideActivity');
  const screenSize = useScreenSizeContext();
  const powerLevels = usePowerLevels(room);
  const chat = useAtomValue(callChatAtom);
  const routeCChatShell = hasOysterunHostSessionRoute();
  const focusedEventId = eventId ?? routeCInitialFocusEventIdRef.current;
  useEffect(() => {
    // P398: the read-only Chat's Resume returns to this message while it is in view.
    if (routeCInitialFocusEventIdRef.current) {
      rememberOysterunChatOpenedFocus(getOysterunHostSessionId() ?? '', routeCInitialFocusEventIdRef.current);
    }
  }, []);

  useLayoutEffect(() => {
    if (!routeCChatShell) return;
    // The Room stays mounted behind the Session's Explorer, Profile, Loop and
    // file preview and behind the website view; their own URL stays in the
    // address bar (R1027-OW11, P613 F1).
    if (isOysterunChatAddressOwnedByAnotherPage(window.location.pathname)) return;
    const cleanChatPath = eventId
      ? getOysterunHostSessionChatFocusPath(eventId)
      : getOysterunHostSessionChatPath();
    if (!cleanChatPath) return;
    const currentPath = `${window.location.pathname}${window.location.search}`;
    if (currentPath !== cleanChatPath) {
      window.history.replaceState(window.history.state, '', cleanChatPath);
    }
  }, [eventId, routeCChatShell]);


  useKeyDown(
    window,
    useCallback(
      (evt) => {
        if (isKeyHotkey('escape', evt)) {
          markAsRead(mx, room.roomId, hideActivity);
        }
      },
      [mx, room.roomId, hideActivity]
    )
  );

  const callView = room.isCallRoom();

  return (
    <PowerLevelsContextProvider value={powerLevels}>
      <Box grow="Yes">
        {callView && (screenSize === ScreenSize.Desktop || !chat) && (
          <Box grow="Yes" direction="Column">
            <RoomViewHeader callView />
            <Box grow="Yes">
              <CallView />
            </Box>
          </Box>
        )}
        {!callView && (
          <Box grow="Yes" direction="Column">
            <RoomViewHeader />
            <Box grow="Yes">
              <RoomView eventId={focusedEventId} />
            </Box>
          </Box>
        )}

        {callView && chat && (
          <>
            {screenSize === ScreenSize.Desktop && (
              <Line variant="Background" direction="Vertical" size="300" />
            )}
            <CallChatView />
          </>
        )}
        {!routeCChatShell && !callView && screenSize === ScreenSize.Desktop && isDrawer && (
          <RoomMembersDrawer room={room} />
        )}
      </Box>
    </PowerLevelsContextProvider>
  );
}
