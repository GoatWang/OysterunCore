import { MessageActionTrailing } from './MessageActionTrailing';
import { MessageReferenceMenu } from './MessageReferenceMenu';
import { committedMessageId, formatMessageReference, classifyPromptRelation } from '../../../../oysterun/OysterunMessageReference';
import { useReferenceComposer } from '../../../../oysterun/OysterunReferenceComposer';
import { showOysterunShellNotice } from '../../../../oysterun/OysterunShellNotice';
import { OYSTERUN_SAFE_AREA_POPOUT_CLASS } from '../../../../oysterun/OysterunSafeArea';
import {
  notifyOysterunMessageMenuClosed,
  subscribeOysterunMessageMenuCloseRequest,
} from '../../../../oysterun/OysterunTimelineKeyboard';
import { isOysterunUserPromptContent } from '../../../../oysterun/OysterunMessageLifecycleSelectors';
import {
  isOysterunCurrentChatReadOnly,
  requestOysterunSourcePromptFocus,
} from '../../../../oysterun/OysterunHostClient';
import {
  Avatar,
  Box,
  Button,
  Dialog,
  Header,
  Icon,
  IconButton,
  Icons,
  Input,
  Line,
  Menu,
  MenuItem,
  Modal,
  Overlay,
  OverlayBackdrop,
  OverlayCenter,
  PopOut,
  RectCords,
  Spinner,
  Text,
  as,
  color,
  config,
} from 'folds';
import React, {
  FormEventHandler,
  MouseEventHandler,
  ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import FocusTrap from 'focus-trap-react';
import { useHover, useFocusWithin } from 'react-aria';
import { MatrixEvent, MatrixEventEvent, Room } from 'matrix-js-sdk';
import { isOysterunUnsentLocalEcho, OYSTERUN_UNSENT_MESSAGE_TEXT } from '../../../../oysterun/OysterunUnsentSend';
import { Relations } from 'matrix-js-sdk/lib/models/relations';
import classNames from 'classnames';
import { RoomPinnedEventsEventContent } from 'matrix-js-sdk/lib/types';
import {
  AvatarBase,
  BubbleLayout,
  CompactLayout,
  MessageBase,
  ModernLayout,
  Time,
  Username,
  UsernameBold,
} from '../../../components/message';
import {
  canEditEvent,
  getEventEdits,
  getMemberAvatarMxc,
  getMemberDisplayName,
  getStateEvent,
} from '../../../utils/room';
import { getMxIdLocalPart, mxcUrlToHttp } from '../../../utils/matrix';
import { MessageLayout, MessageSpacing } from '../../../state/settings';
import { useMatrixClient } from '../../../hooks/useMatrixClient';
import { useRecentEmoji } from '../../../hooks/useRecentEmoji';
import * as css from './styles.css';
import { EventReaders } from '../../../components/event-readers';
import { TextViewer } from '../../../components/text-viewer';
import { AsyncStatus, useAsyncCallback } from '../../../hooks/useAsyncCallback';
import { EmojiBoard } from '../../../components/emoji-board';
import { ReactionViewer } from '../reaction-viewer';
import { MessageEditor } from './MessageEditor';
import { UserAvatar } from '../../../components/user-avatar';
import { copyToClipboard } from '../../../utils/dom';
import { stopPropagation } from '../../../utils/keyboard';
import { getMatrixToRoomEvent } from '../../../plugins/matrix-to';
import { getViaServers } from '../../../plugins/via-servers';
import { useMediaAuthentication } from '../../../hooks/useMediaAuthentication';
import { useRoomPinnedEvents } from '../../../hooks/useRoomPinnedEvents';
import { MemberPowerTag, StateEvent } from '../../../../types/matrix/room';
import { PowerIcon } from '../../../components/power';
import colorMXID from '../../../../util/colorMXID';
import { getPowerTagIconSrc } from '../../../hooks/useMemberPowerTag';
import { buildOysterunMessageProofAttributes } from '../../../../oysterun/OysterunProofFields';
import { isMouseContextMenuEvent, isOysterunAndroidApp } from '../../../../oysterun/device/OysterunDevice';
import { oysterunActionMenuAccessibility } from '../../../../oysterun/actionMenuAccessibility';
import {
  getOysterunBootstrappedProductSkillRoot,
  getOysterunHostSessionRouteSearch,
  getOysterunRouteCComposerDraftHostSessionId,
  type OysterunHost2IntakeProof,
} from '../../../../oysterun/OysterunHostClient';
import {
  getOysterunRouteCMessageAvatarSrc,
  getProviderIconStyle,
  getOysterunProviderDisplayName,
} from '../../../../oysterun/OysterunAvatar';
import type { OysterunSemanticControlOutcome } from '../../../../oysterun/OysterunSemanticRenderer';
import { projectOysterunSchedulerVisibleAttribution } from '../../../../oysterun/OysterunCallbackSemanticHeader';
import {
  OYSTERUN_ROUTE_C_CLIPBOARD_HELPER_ID,
  OYSTERUN_ROUTE_C_CLIPBOARD_ROOT_SELECTOR,
  writeOysterunRouteCMessageTextToClipboard,
} from './oysterunClipboard';

export type ReactionHandler = (keyOrMxc: string, shortcode: string) => void;

const OYSTERUN_ROUTE_C_PHASE1_EDIT_ENABLED = false;
const OYSTERUN_PIN_MENU_MIN_VISIBLE_PENDING_MS = 500;
type MessagePinAction = 'pin' | 'unpin';

export type OysterunHost2CancelControl = {
  status: 'ready' | 'canceling' | 'accepted' | 'too_late' | 'error';
  proof: OysterunHost2IntakeProof;
  error?: string;
  onCancel: (eventId: string) => void;
};

function isOysterunRouteCUserTextEvent(mxUserId: string | undefined, mEvent: MatrixEvent): boolean {
  if (!mxUserId || mEvent.getType() !== 'm.room.message' || mEvent.getSender() !== mxUserId) {
    return false;
  }
  // P660: a message with attached files is a user prompt too (own Go To Prompt row, delivery tick).
  return isOysterunUserPromptContent(mEvent.getContent());
}

function isOysterunHost2DoubleCheckProof(
  proof: OysterunHost2IntakeProof | undefined,
  eventId: string | undefined
): boolean {
  return (
    Boolean(eventId) &&
    proof?.matrix_server_event_id === eventId &&
    proof?.host2_receipt_target_event_id === eventId &&
    proof?.host2_receipt_exact_user_event === true &&
    proof?.double_check_host2_receipt_seen === true
  );
}

function getOysterunCopyMessageText(mEvent: MatrixEvent): string {
  if (mEvent.isRedacted()) return '';
  const content = mEvent.getContent<Record<string, unknown>>();
  const body = content?.body;
  return typeof body === 'string' && body.trim() ? body : '';
}

function getOysterunServerMatrixEventId(mEvent: MatrixEvent): string | undefined {
  const eventId = mEvent.getId();
  return typeof eventId === 'string' && eventId.startsWith('$') ? eventId : undefined;
}

function getCurrentRoomPinnedEventIds(room: Room, fallbackPinnedEvents: string[]): string[] {
  const pinEvent = getStateEvent(room, StateEvent.RoomPinnedEvents);
  const content = pinEvent?.getContent<RoomPinnedEventsEventContent>();
  return Array.isArray(content?.pinned) ? content.pinned : fallbackPinnedEvents;
}

function buildMessagePinStateContent(
  room: Room,
  fallbackPinnedEvents: string[],
  eventId: string,
  action: MessagePinAction
): RoomPinnedEventsEventContent {
  const currentPinnedEvents = getCurrentRoomPinnedEventIds(room, fallbackPinnedEvents);
  if (action === 'unpin') {
    return { pinned: currentPinnedEvents.filter((id) => id !== eventId) };
  }
  if (currentPinnedEvents.includes(eventId)) {
    return { pinned: currentPinnedEvents };
  }
  return { pinned: [...currentPinnedEvents, eventId] };
}

function waitForOysterunPinMenuMinimumVisiblePending(): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, OYSTERUN_PIN_MENU_MIN_VISIBLE_PENDING_MS);
  });
}

type MessageQuickReactionsProps = {
  onReaction: ReactionHandler;
};
export const MessageQuickReactions = as<'div', MessageQuickReactionsProps>(
  ({ onReaction, ...props }, ref) => {
    const mx = useMatrixClient();
    const recentEmojis = useRecentEmoji(mx, 4);

    if (recentEmojis.length === 0) return <span />;
    return (
      <>
        <Box
          style={{ padding: config.space.S200 }}
          alignItems="Center"
          justifyContent="Center"
          gap="200"
          {...props}
          ref={ref}
        >
          {recentEmojis.map((emoji) => (
            <IconButton
              key={emoji.unicode}
              className={css.MessageQuickReaction}
              size="300"
              variant="SurfaceVariant"
              radii="Pill"
              title={emoji.shortcode}
              aria-label={emoji.shortcode}
              onClick={() => onReaction(emoji.unicode, emoji.shortcode)}
            >
              <Text size="T500">{emoji.unicode}</Text>
            </IconButton>
          ))}
        </Box>
        <Line size="300" />
      </>
    );
  }
);

export const MessageAllReactionItem = as<
  'button',
  {
    room: Room;
    relations: Relations;
    onClose?: () => void;
  }
>(({ room, relations, onClose, ...props }, ref) => {
  const [open, setOpen] = useState(false);

  const handleClose = () => {
    setOpen(false);
    onClose?.();
  };

  return (
    <>
      <Overlay
        onContextMenu={(evt: any) => {
          evt.stopPropagation();
        }}
        open={open}
        backdrop={<OverlayBackdrop />}
      >
        <OverlayCenter>
          <FocusTrap
            focusTrapOptions={{
              initialFocus: false,
              returnFocusOnDeactivate: false,
              onDeactivate: () => handleClose(),
              clickOutsideDeactivates: true,
              escapeDeactivates: stopPropagation,
            }}
          >
            <Modal variant="Surface" size="300">
              <ReactionViewer
                room={room}
                relations={relations}
                requestClose={() => setOpen(false)}
              />
            </Modal>
          </FocusTrap>
        </OverlayCenter>
      </Overlay>
      <MenuItem
        size="300"
        after={<Icon size="100" src={Icons.Smile} />}
        radii="300"
        onClick={() => setOpen(true)}
        {...props}
        ref={ref}
        aria-pressed={open}
      >
        <Text className={css.MessageMenuItemText} as="span" size="T300" truncate>
          View Reactions
        </Text>
      </MenuItem>
    </>
  );
});

export const MessageReadReceiptItem = as<
  'button',
  {
    room: Room;
    eventId: string;
    onClose?: () => void;
  }
>(({ room, eventId, onClose, ...props }, ref) => {
  const [open, setOpen] = useState(false);

  const handleClose = () => {
    setOpen(false);
    onClose?.();
  };

  return (
    <>
      <Overlay open={open} backdrop={<OverlayBackdrop />}>
        <OverlayCenter>
          <FocusTrap
            focusTrapOptions={{
              initialFocus: false,
              onDeactivate: handleClose,
              clickOutsideDeactivates: true,
              escapeDeactivates: stopPropagation,
            }}
          >
            <Modal variant="Surface" size="300">
              <EventReaders room={room} eventId={eventId} requestClose={handleClose} />
            </Modal>
          </FocusTrap>
        </OverlayCenter>
      </Overlay>
      <MenuItem
        size="300"
        after={<Icon size="100" src={Icons.CheckTwice} />}
        radii="300"
        onClick={() => setOpen(true)}
        {...props}
        ref={ref}
        aria-pressed={open}
      >
        <Text className={css.MessageMenuItemText} as="span" size="T300" truncate>
          Read Receipts
        </Text>
      </MenuItem>
    </>
  );
});

export const MessageSourceCodeItem = as<
  'button',
  {
    room: Room;
    mEvent: MatrixEvent;
    onClose?: () => void;
  }
>(({ room, mEvent, onClose, ...props }, ref) => {
  const [open, setOpen] = useState(false);

  const getContent = (evt: MatrixEvent) =>
    evt.isEncrypted()
      ? {
          [`<== DECRYPTED_EVENT ==>`]: evt.getEffectiveEvent(),
          [`<== ORIGINAL_EVENT ==>`]: evt.event,
        }
      : evt.event;

  const getText = (): string => {
    const evtId = mEvent.getId()!;
    const evtTimeline = room.getTimelineForEvent(evtId);
    const edits =
      evtTimeline &&
      getEventEdits(evtTimeline.getTimelineSet(), evtId, mEvent.getType())?.getRelations();

    if (!edits) return JSON.stringify(getContent(mEvent), null, 2);

    const content: Record<string, unknown> = {
      '<== MAIN_EVENT ==>': getContent(mEvent),
    };

    edits.forEach((editEvt, index) => {
      content[`<== REPLACEMENT_EVENT_${index + 1} ==>`] = getContent(editEvt);
    });

    return JSON.stringify(content, null, 2);
  };

  const handleClose = () => {
    setOpen(false);
    onClose?.();
  };

  return (
    <>
      <Overlay open={open} backdrop={<OverlayBackdrop />}>
        <OverlayCenter>
          <FocusTrap
            focusTrapOptions={{
              initialFocus: false,
              onDeactivate: handleClose,
              clickOutsideDeactivates: true,
              escapeDeactivates: stopPropagation,
            }}
          >
            <Modal variant="Surface" size="500">
              <TextViewer
                name="Source Code"
                langName="json"
                text={getText()}
                requestClose={handleClose}
              />
            </Modal>
          </FocusTrap>
        </OverlayCenter>
      </Overlay>
      <MenuItem
        size="300"
        after={<Icon size="100" src={Icons.BlockCode} />}
        radii="300"
        onClick={() => setOpen(true)}
        {...props}
        ref={ref}
        aria-pressed={open}
      >
        <Text className={css.MessageMenuItemText} as="span" size="T300" truncate>
          View Source
        </Text>
      </MenuItem>
    </>
  );
});

export const MessageCopyLinkItem = as<
  'button',
  {
    room: Room;
    mEvent: MatrixEvent;
    onClose?: () => void;
  }
>(({ room, mEvent, onClose, ...props }, ref) => {
  const handleCopy = () => {
    const eventId = mEvent.getId();
    if (!eventId) return;
    copyToClipboard(getMatrixToRoomEvent(room.roomId, eventId, getViaServers(room)));
    onClose?.();
  };

  return (
    <MenuItem
      size="300"
      after={<Icon size="100" src={Icons.Link} />}
      radii="300"
      onClick={handleCopy}
      {...props}
      ref={ref}
    >
      <Text className={css.MessageMenuItemText} as="span" size="T300" truncate>
        Copy Link
      </Text>
    </MenuItem>
  );
});

export const MessageCopyMessageItem = as<
  'button',
  {
    room: Room;
    mEvent: MatrixEvent;
    onClose?: () => void;
  }
>(({ room, mEvent, onClose, ...props }, ref) => {
  const eventId = mEvent.getId();
  const copyText = getOysterunCopyMessageText(mEvent);
  if (!copyText) return null;

  const handleCopy: MouseEventHandler<HTMLButtonElement> = (evt) => {
    const copyRoot = evt.currentTarget.closest<HTMLElement>(
      OYSTERUN_ROUTE_C_CLIPBOARD_ROOT_SELECTOR
    );
    void writeOysterunRouteCMessageTextToClipboard(copyText, { copyRoot })
      .then(() => {
        onClose?.();
      })
      .catch((err: unknown) => {
        console.error('[oysterun-routec] Copy Message clipboard write failed', {
          roomId: room.roomId,
          eventId,
          err,
        });
      });
  };

  return (
    <MenuItem
      size="300"
      after={<Icon size="100" src={Icons.Message} />}
      radii="300"
      onClick={handleCopy}
      data-oysterun-message-operation="copy_message"
      data-oysterun-copy-scope="whole_message"
      data-oysterun-copy-source="matrix_event_content_body"
      data-oysterun-copy-menu-label-exclusion="true"
      data-oysterun-copy-text-length={copyText.length}
      data-oysterun-copy-clipboard-helper={OYSTERUN_ROUTE_C_CLIPBOARD_HELPER_ID}
      data-oysterun-partial-text-selection-preserved="true"
      data-oysterun-room-id={room.roomId}
      data-oysterun-event-id={eventId}
      {...props}
      ref={ref}
    >
      <Text className={css.MessageMenuItemText} as="span" size="T300" truncate>
        Copy Message
      </Text>
    </MenuItem>
  );
});

export const MessagePinItem = as<
  'button',
  {
    room: Room;
    mEvent: MatrixEvent;
    onClose?: () => void;
    disabled?: boolean;
  }
>(({ room, mEvent, onClose, disabled = false, ...props }, ref) => {
  const mx = useMatrixClient();
  const pinnedEvents = useRoomPinnedEvents(room);
  const isPinned = pinnedEvents.includes(mEvent.getId() ?? '');
  const pendingRef = useRef(false);
  const [pendingPinAction, setPendingPinAction] = useState<MessagePinAction>();

  const [pinState, sendPinState] = useAsyncCallback(
    useCallback(
      async (eventId: string, action: MessagePinAction) => {
        const pinContent = buildMessagePinStateContent(room, pinnedEvents, eventId, action);
        await Promise.all([
          mx.sendStateEvent(room.roomId, StateEvent.RoomPinnedEvents as any, pinContent),
          waitForOysterunPinMenuMinimumVisiblePending(),
        ]);
      },
      [mx, room, pinnedEvents]
    )
  );

  const completePendingPin = () => {
    pendingRef.current = false;
    setPendingPinAction(undefined);
  };

  const handlePin = () => {
    const eventId = mEvent.getId();
    if (disabled || !eventId || pendingRef.current || pinState.status === AsyncStatus.Loading) return;
    const action: MessagePinAction = isPinned ? 'unpin' : 'pin';
    pendingRef.current = true;
    setPendingPinAction(action);
    void sendPinState(eventId, action)
      .then(() => {
        completePendingPin();
        onClose?.();
      })
      .catch((err: unknown) => {
        console.error('[oysterun-routec] Message pin state update failed', {
          roomId: room.roomId,
          eventId,
          action,
          err,
        });
        completePendingPin();
      });
  };

  const pinPending = pendingPinAction !== undefined || pinState.status === AsyncStatus.Loading;
  const pinFailed = pinState.status === AsyncStatus.Error;
  const pinAction: MessagePinAction = pendingPinAction ?? (isPinned ? 'unpin' : 'pin');
  useEffect(() => {
    if (pinFailed) {
      showOysterunShellNotice(`${pinAction === 'pin' ? 'Pin' : 'Unpin'} failed. Try again.`, {
        error: true,
      });
    }
  }, [pinAction, pinFailed]);
  const pinLabel = (() => {
    if (pinPending) return pinAction === 'pin' ? 'Pinning...' : 'Unpinning...';
    if (pinFailed) return pinAction === 'pin' ? 'Retry Pin Message' : 'Retry Unpin Message';
    return pinAction === 'pin' ? 'Pin Message' : 'Unpin Message';
  })();

  return (
    <>
      <MenuItem
        size="300"
        after={<MessageActionTrailing action={pinAction} busy={pinPending} secondary />}
        radii="300"
        onClick={pinPending || disabled ? undefined : handlePin}
        disabled={disabled || pinPending}
        aria-disabled={disabled || pinPending}
        data-oysterun-message-operation={pinAction}
        data-oysterun-pin-action={pinAction}
        data-oysterun-pin-pending={String(pinPending)}
        data-oysterun-pin-duplicate-clicks-suppressed={String(pinPending)}
        data-oysterun-pin-menu-retained-while-pending="true"
        data-oysterun-pin-min-visible-pending-ms={OYSTERUN_PIN_MENU_MIN_VISIBLE_PENDING_MS}
        data-oysterun-pin-payload-source="current_room_state_at_action_time"
        data-oysterun-pin-failure-retryable={String(pinFailed)}
        {...props}
        ref={ref}
      >
        <Text className={css.MessageMenuItemText} as="span" size="T300" truncate>
          {pinLabel}
        </Text>
      </MenuItem>
    </>
  );
});

function RouteCMessageActions({ room, mEvent, canPin, onClose }: { room: Room; mEvent: MatrixEvent; canPin: boolean; onClose: () => void }) {
  const mx = useMatrixClient();
  const sessionId = getOysterunRouteCComposerDraftHostSessionId() ?? '';
  const eventId = committedMessageId(mEvent.getId(), mEvent.status);
  let reference: string | undefined;
  try { if (eventId && sessionId) reference = formatMessageReference(window.location.origin, sessionId, eventId, getOysterunBootstrappedProductSkillRoot()); } catch { /* disabled in owning menu */ }
  const relation = classifyPromptRelation({ id: mEvent.getId(), status: mEvent.status, content: mEvent.getContent(), userPrompt: isOysterunRouteCUserTextEvent(mx.getUserId(), mEvent), redacted: mEvent.isRedacted(), roomId: room.roomId, sessionId });
  return <MessageReferenceMenu pin={<MessagePinItem room={room} mEvent={mEvent} onClose={onClose} disabled={!eventId || !canPin || mEvent.isRedacted()} />} readOnly={isOysterunCurrentChatReadOnly()} reference={reference} body={getOysterunCopyMessageText(mEvent)} relation={relation} onClose={onClose} onPrompt={(id) => requestOysterunSourcePromptFocus(room.roomId, id)} />;
}

export const MessageDeleteItem = as<
  'button',
  {
    room: Room;
    mEvent: MatrixEvent;
    onClose?: () => void;
  }
>(({ room, mEvent, onClose, ...props }, ref) => {
  const mx = useMatrixClient();
  const [open, setOpen] = useState(false);

  const [deleteState, deleteMessage] = useAsyncCallback(
    useCallback(
      (eventId: string, reason?: string) =>
        mx.redactEvent(room.roomId, eventId, undefined, reason ? { reason } : undefined),
      [mx, room]
    )
  );

  const handleSubmit: FormEventHandler<HTMLFormElement> = (evt) => {
    evt.preventDefault();
    const eventId = mEvent.getId();
    if (
      !eventId ||
      deleteState.status === AsyncStatus.Loading ||
      deleteState.status === AsyncStatus.Success
    )
      return;
    const target = evt.target as HTMLFormElement | undefined;
    const reasonInput = target?.reasonInput as HTMLInputElement | undefined;
    const reason = reasonInput && reasonInput.value.trim();
    deleteMessage(eventId, reason);
  };

  const handleClose = () => {
    setOpen(false);
    onClose?.();
  };
  useEffect(() => {
    if (deleteState.status === AsyncStatus.Error) {
      showOysterunShellNotice("Couldn't delete this message. Try again.", { error: true });
      setOpen(false);
      onClose?.();
    }
  }, [deleteState.status, onClose]);

  return (
    <>
      <Overlay open={open} backdrop={<OverlayBackdrop />}>
        <OverlayCenter>
          <FocusTrap
            focusTrapOptions={{
              initialFocus: false,
              onDeactivate: handleClose,
              clickOutsideDeactivates: true,
              escapeDeactivates: stopPropagation,
            }}
          >
            <Dialog variant="Surface">
              <Header
                style={{
                  padding: `0 ${config.space.S200} 0 ${config.space.S400}`,
                  borderBottomWidth: config.borderWidth.B300,
                }}
                variant="Surface"
                size="500"
              >
                <Box grow="Yes">
                  <Text size="H4">Delete Message</Text>
                </Box>
                <IconButton size="300" onClick={handleClose} radii="300">
                  <Icon src={Icons.Cross} />
                </IconButton>
              </Header>
              <Box
                as="form"
                onSubmit={handleSubmit}
                style={{ padding: config.space.S400 }}
                direction="Column"
                gap="400"
              >
                <Text priority="400">
                  This action is irreversible! Are you sure that you want to delete this message?
                </Text>
                <Box direction="Column" gap="100">
                  <Text size="L400">
                    Reason{' '}
                    <Text as="span" size="T200">
                      (optional)
                    </Text>
                  </Text>
                  <Input name="reasonInput" variant="Background" />
                </Box>
                <Button
                  type="submit"
                  variant="Critical"
                  before={
                    deleteState.status === AsyncStatus.Loading ? (
                      <Spinner fill="Solid" variant="Critical" size="200" />
                    ) : undefined
                  }
                  aria-disabled={deleteState.status === AsyncStatus.Loading}
                >
                  <Text size="B400">
                    {deleteState.status === AsyncStatus.Loading ? 'Deleting...' : 'Delete'}
                  </Text>
                </Button>
              </Box>
            </Dialog>
          </FocusTrap>
        </OverlayCenter>
      </Overlay>
      <Button
        variant="Critical"
        fill="None"
        size="300"
        after={<Icon size="100" src={Icons.Delete} />}
        radii="300"
        onClick={() => setOpen(true)}
        aria-pressed={open}
        {...props}
        ref={ref}
      >
        <Text className={css.MessageMenuItemText} as="span" size="T300" truncate>
          Delete
        </Text>
      </Button>
    </>
  );
});

export const MessageReportItem = as<
  'button',
  {
    room: Room;
    mEvent: MatrixEvent;
    onClose?: () => void;
  }
>(({ room, mEvent, onClose, ...props }, ref) => {
  const mx = useMatrixClient();
  const [open, setOpen] = useState(false);

  const [reportState, reportMessage] = useAsyncCallback(
    useCallback(
      (eventId: string, score: number, reason: string) =>
        mx.reportEvent(room.roomId, eventId, score, reason),
      [mx, room]
    )
  );

  const handleSubmit: FormEventHandler<HTMLFormElement> = (evt) => {
    evt.preventDefault();
    const eventId = mEvent.getId();
    if (
      !eventId ||
      reportState.status === AsyncStatus.Loading ||
      reportState.status === AsyncStatus.Success
    )
      return;
    const target = evt.target as HTMLFormElement | undefined;
    const reasonInput = target?.reasonInput as HTMLInputElement | undefined;
    const reason = reasonInput && reasonInput.value.trim();
    if (reasonInput) reasonInput.value = '';
    reportMessage(eventId, reason ? -100 : -50, reason || 'No reason provided');
  };

  const handleClose = () => {
    setOpen(false);
    onClose?.();
  };
  useEffect(() => {
    if (reportState.status === AsyncStatus.Error) {
      showOysterunShellNotice("Couldn't report this message. Try again.", { error: true });
      setOpen(false);
      onClose?.();
    }
  }, [onClose, reportState.status]);

  return (
    <>
      <Overlay open={open} backdrop={<OverlayBackdrop />}>
        <OverlayCenter>
          <FocusTrap
            focusTrapOptions={{
              initialFocus: false,
              onDeactivate: handleClose,
              clickOutsideDeactivates: true,
              escapeDeactivates: stopPropagation,
            }}
          >
            <Dialog variant="Surface">
              <Header
                style={{
                  padding: `0 ${config.space.S200} 0 ${config.space.S400}`,
                  borderBottomWidth: config.borderWidth.B300,
                }}
                variant="Surface"
                size="500"
              >
                <Box grow="Yes">
                  <Text size="H4">Report Message</Text>
                </Box>
                <IconButton size="300" onClick={handleClose} radii="300">
                  <Icon src={Icons.Cross} />
                </IconButton>
              </Header>
              <Box
                as="form"
                onSubmit={handleSubmit}
                style={{ padding: config.space.S400 }}
                direction="Column"
                gap="400"
              >
                <Text priority="400">
                  Report this message to server, which may then notify the appropriate people to
                  take action.
                </Text>
                <Box direction="Column" gap="100">
                  <Text size="L400">Reason</Text>
                  <Input name="reasonInput" variant="Background" required />
                  {reportState.status === AsyncStatus.Success && (
                    <Text style={{ color: color.Success.Main }} size="T300">
                      Message has been reported to server.
                    </Text>
                  )}
                </Box>
                <Button
                  type="submit"
                  variant="Critical"
                  before={
                    reportState.status === AsyncStatus.Loading ? (
                      <Spinner fill="Solid" variant="Critical" size="200" />
                    ) : undefined
                  }
                  aria-disabled={
                    reportState.status === AsyncStatus.Loading ||
                    reportState.status === AsyncStatus.Success
                  }
                >
                  <Text size="B400">
                    {reportState.status === AsyncStatus.Loading ? 'Reporting...' : 'Report'}
                  </Text>
                </Button>
              </Box>
            </Dialog>
          </FocusTrap>
        </OverlayCenter>
      </Overlay>
      <Button
        variant="Critical"
        fill="None"
        size="300"
        after={<Icon size="100" src={Icons.Warning} />}
        radii="300"
        onClick={() => setOpen(true)}
        aria-pressed={open}
        {...props}
        ref={ref}
      >
        <Text className={css.MessageMenuItemText} as="span" size="T300" truncate>
          Report
        </Text>
      </Button>
    </>
  );
});

export type MessageProps = {
  room: Room;
  mEvent: MatrixEvent;
  collapse: boolean;
  highlight: boolean;
  edit?: boolean;
  canDelete?: boolean;
  canSendReaction?: boolean;
  canPinEvent?: boolean;
  imagePackRooms?: Room[];
  relations?: Relations;
  messageLayout: MessageLayout;
  messageSpacing: MessageSpacing;
  onUserClick: MouseEventHandler<HTMLButtonElement>;
  onReplyClick: (
    ev: Parameters<MouseEventHandler<HTMLButtonElement>>[0],
    startThread?: boolean
  ) => void;
  onEditId?: (eventId?: string) => void;
  onReactionToggle: (targetEventId: string, key: string, shortcode?: string) => void;
  reply?: ReactNode;
  reactions?: ReactNode;
  hideReadReceipts?: boolean;
  showDeveloperTools?: boolean;
  memberPowerTag?: MemberPowerTag;
  accessibleTagColors?: Map<string, string>;
  legacyUsernameColor?: boolean;
  hour24Clock: boolean;
  dateFormatString: string;
  oysterunCancelControl?: OysterunHost2CancelControl;
  oysterunStoredReceiptEventId?: string;
  oysterunHost2IntakeProof?: OysterunHost2IntakeProof;
  oysterunProviderControlOutcome?: OysterunSemanticControlOutcome;
};
export const Message = as<'div', MessageProps>(
  (
    {
      className,
      room,
      mEvent,
      collapse,
      highlight,
      edit,
      canDelete,
      canSendReaction,
      canPinEvent,
      imagePackRooms,
      relations,
      messageLayout,
      messageSpacing,
      onUserClick,
      onReplyClick,
      onReactionToggle,
      onEditId,
      reply,
      reactions,
      hideReadReceipts,
      showDeveloperTools,
      memberPowerTag,
      accessibleTagColors,
      legacyUsernameColor,
      hour24Clock,
      dateFormatString,
      oysterunCancelControl,
      oysterunStoredReceiptEventId,
      oysterunHost2IntakeProof,
      oysterunProviderControlOutcome,
      children,
      ...props
    },
    ref
  ) => {
    const mx = useMatrixClient();
    const useAuthentication = useMediaAuthentication();
    const senderId = mEvent.getSender() ?? '';

    const currentEventId = mEvent.getId();
    const liveReceived = isOysterunHost2DoubleCheckProof(oysterunHost2IntakeProof, currentEventId);
    const [lastReceivedEventId, setLastReceivedEventId] = useState<string>();
    useEffect(() => {
      if (liveReceived) setLastReceivedEventId(currentEventId);
    }, [liveReceived, currentEventId]);

    const [pointerHover, setPointerHover] = useState(false);
    const [focusWithin, setFocusWithin] = useState(false);
    const hover = pointerHover || focusWithin;
    const { hoverProps } = useHover({ onHoverChange: setPointerHover });
    const { focusWithinProps } = useFocusWithin({ onFocusWithinChange: setFocusWithin });
    const referenceComposer = useReferenceComposer();
    const [menuAnchor, setMenuAnchor] = useState<RectCords>();
    const [linkToCopy, setLinkToCopy] = useState<string>();
    const lastPointerTypeRef = useRef('');
    const [emojiBoardAnchor, setEmojiBoardAnchor] = useState<RectCords>();
    // P544: the row follows its own send status (a failed send turns the spinner into the P390 wording).
    const [sendStatus, setSendStatus] = useState(mEvent.status);
    useEffect(() => {
      const update = () => setSendStatus(mEvent.status);
      update();
      mEvent.on(MatrixEventEvent.Status, update);
      return () => {
        mEvent.removeListener(MatrixEventEvent.Status, update);
      };
    }, [mEvent]);

    const senderDisplayName =
      projectOysterunSchedulerVisibleAttribution(mEvent.getContent()) ??
      getOysterunProviderDisplayName(
        mEvent.getContent(),
        (() => {
          const memberDisplayName = getMemberDisplayName(room, senderId);
          return memberDisplayName &&
            memberDisplayName !== senderId &&
            !/^@[^:]+:.+$/.test(memberDisplayName)
            ? memberDisplayName
            : getMxIdLocalPart(senderId) || 'Unknown user';
        })(),
      );
    const senderAvatarMxc = getMemberAvatarMxc(room, senderId);
    const routeCChatShell = Boolean(getOysterunHostSessionRouteSearch());
    const getAndroidMessageLink = (target: EventTarget | null) =>
      routeCChatShell && isOysterunAndroidApp() && target instanceof Element
        ? target.closest<HTMLAnchorElement>('[data-oysterun-selectable-message-content] a[href]')
        : null;
    const oysterunRouteCMessageAvatarSrc = routeCChatShell
      ? getOysterunRouteCMessageAvatarSrc({
          content: mEvent.getContent(),
          senderDisplayName,
        })
      : undefined;
    const senderAvatarSrc =
      oysterunRouteCMessageAvatarSrc ??
      (senderAvatarMxc
        ? mxcUrlToHttp(mx, senderAvatarMxc, useAuthentication, 48, 48, 'crop') ?? undefined
        : undefined);

    const tagColor = memberPowerTag?.color
      ? accessibleTagColors?.get(memberPowerTag.color)
      : undefined;
    const tagIconSrc = memberPowerTag?.icon
      ? getPowerTagIconSrc(mx, useAuthentication, memberPowerTag.icon)
      : undefined;

    const usernameColor = legacyUsernameColor ? colorMXID(senderId) : tagColor;

    const headerJSX = !collapse && (
      <Box
        gap="300"
        direction={messageLayout === MessageLayout.Compact ? 'RowReverse' : 'Row'}
        justifyContent="SpaceBetween"
        alignItems="Baseline"
        grow="Yes"
      >
        <Box alignItems="Center" gap="200">
          {/* P527 (Owner): the sender name is plain text; a click no longer inserts an @mention. */}
          <Username style={{ color: usernameColor }} data-user-id={senderId} onContextMenu={onUserClick}>
            <Text
              as="span"
              size={messageLayout === MessageLayout.Bubble ? 'T300' : 'T400'}
              truncate
            >
              <UsernameBold>{senderDisplayName}</UsernameBold>
            </Text>
          </Username>
          {tagIconSrc && <PowerIcon size="100" iconSrc={tagIconSrc} />}
        </Box>
        <Box
          shrink="No"
          gap="100"
          // P547: clear of the timeline's floating previous/next buttons (set on the timeline while shown).
          style={{ marginRight: 'var(--oysterun-timeline-float-nav-reserve, 0px)' }}
          data-oysterun-message-time-reserve="timeline-float-nav"
        >
          {messageLayout === MessageLayout.Modern && pointerHover && (
            <>
              <Text as="span" size="T200" priority="300">
                {senderId}
              </Text>
              <Text as="span" size="T200" priority="300">
                |
              </Text>
            </>
          )}
          <Time
            ts={mEvent.getTs()}
            compact={messageLayout === MessageLayout.Compact}
            hour24Clock={hour24Clock}
            dateFormatString={dateFormatString}
          />
        </Box>
      </Box>
    );

    const showAvatar = messageLayout !== MessageLayout.Compact && (!collapse || routeCChatShell);
    const providerIcon = getProviderIconStyle(oysterunRouteCMessageAvatarSrc);
    const avatarJSX = showAvatar && (
      <AvatarBase
        className={messageLayout === MessageLayout.Bubble ? css.BubbleAvatarBase : undefined}
      >
        <Avatar
          className={classNames(css.MessageAvatar, providerIcon && css.ProviderIconCircle)}
          style={providerIcon ? { background: providerIcon.background } : undefined}
          as="button"
          size="300"
          data-user-id={senderId}
          data-oysterun-routec-avatar-collapse-policy={
            routeCChatShell ? 'show_avatar_on_every_message' : undefined
          }
          data-oysterun-clean-session-avatar-collapse-policy={
            routeCChatShell ? 'show_avatar_on_every_message' : undefined
          }
          data-oysterun-routec-static-avatar-src={oysterunRouteCMessageAvatarSrc}
          data-oysterun-clean-session-static-avatar-src={oysterunRouteCMessageAvatarSrc}
          onClick={onUserClick}
        >
          <UserAvatar
            className={providerIcon ? (providerIcon.bakedRim ? css.ProviderIconRim : css.ProviderIconInset) : undefined}
            userId={senderId}
            src={senderAvatarSrc}
            alt={senderDisplayName}
            renderFallback={() => <Icon size="200" src={Icons.User} filled />}
          />
        </Avatar>
      </AvatarBase>
    );

    const cancelControlJSX = (() => {
      if (!oysterunCancelControl) return null;
      const { proof, status, onCancel } = oysterunCancelControl;
      const targetUserEventId =
        proof.host2_receipt_target_event_id ?? proof.matrix_server_event_id ?? '';
      if (!targetUserEventId) return null;
      const sourceOwnedServerTarget =
        proof.host2_receipt_exact_user_event === true &&
        proof.source_user_event_id_raw_hash_kind === 'raw_event_id_sha256';
      const queuedPreStart =
        sourceOwnedServerTarget &&
        proof.host2_intake_state === 'host2_queued' &&
        proof.cancelable === true &&
        proof.agent_turn_started === false &&
        proof.provider_delivery_claimed !== true;
      if (status === 'ready' && !queuedPreStart) return null;
      const disabled = status !== 'ready';
      const label = (() => {
        if (status === 'canceling') return 'Canceling';
        if (status === 'accepted') return 'Canceled';
        if (status === 'error') return 'Cancel failed';
        return 'Cancel';
      })();
      return (
        <Box style={{ marginTop: config.space.S200 }} alignItems="Center" gap="200">
          <Button
            type="button"
            size="300"
            variant={status === 'accepted' ? 'Success' : 'Secondary'}
            fill="Soft"
            radii="300"
            disabled={disabled}
            aria-label={`Cancel queued delivery for Matrix event ${targetUserEventId}`}
            aria-disabled={disabled}
            title="Cancel queued delivery"
            data-testid="oysterun-routec-host2-cancel-button"
            data-oysterun-clean-session-testid="oysterun-clean-session-host2-cancel-button"
            data-oysterun-cancel-control="host2-intake"
            data-oysterun-cancel-control-owner="oysterun-app"
            data-oysterun-cancel-control-visible="true"
            data-oysterun-cancel-control-interactive={String(!disabled)}
            data-oysterun-cancel-control-enabled={String(!disabled)}
            data-oysterun-cancel-control-status={status}
            data-oysterun-event-id-kind="server"
            data-oysterun-target-user-event-id={targetUserEventId}
            data-oysterun-target-user-event-id-hash={
              proof.source_user_event_id_raw_hash ?? undefined
            }
            data-oysterun-target-user-event-id-hash-kind={
              proof.source_user_event_id_raw_hash_kind ?? 'raw_event_id_sha256'
            }
            data-oysterun-source-owned-target-event={String(sourceOwnedServerTarget)}
            data-oysterun-stale-target-event-id-used="false"
            data-oysterun-dom-only-pass-state="false"
            data-oysterun-host-session-id={proof.host_session_id}
            data-oysterun-room-id={proof.matrix_room_id}
            data-oysterun-host2-intake-state={proof.host2_intake_state}
            data-oysterun-agent-turn-started={String(proof.agent_turn_started === true)}
            data-oysterun-cancelable={String(proof.cancelable === true)}
            data-oysterun-cancel-outcome={proof.cancel_outcome ?? undefined}
            data-oysterun-control-request-id={proof.control_request_id ?? undefined}
            data-oysterun-control-outcome={proof.control_outcome ?? undefined}
            data-oysterun-cancel-request-semantic-hook-present={String(
              Boolean(proof.cancel_request_semantic_event_source_hook)
            )}
            data-oysterun-cancel-outcome-semantic-hook-present={String(
              Boolean(proof.cancel_outcome_semantic_event_source_hook)
            )}
            data-oysterun-provider-delivery-claimed={String(
              proof.provider_delivery_claimed === true
            )}
            data-oysterun-provider-delivery-attempted={String(
              proof.provider_delivery_attempted === true
            )}
            data-oysterun-provider-receives-canceled-user-event={
              typeof proof.provider_receives_canceled_user_event === 'boolean'
                ? String(proof.provider_receives_canceled_user_event)
                : undefined
            }
            data-oysterun-same-event-both-canceled-and-started={String(
              proof.same_event_both_canceled_and_started === true
            )}
            data-oysterun-duplicate-user-row-count={proof.duplicate_user_row_count ?? undefined}
            data-oysterun-phase1-pass-claimed="false"
            data-oysterun-closeout-readiness-claimed="false"
            onClick={() => onCancel(targetUserEventId)}
          >
            <Text as="span" size="T300">
              {label}
            </Text>
          </Button>
        </Box>
      );
    })();

    const deliveryReceiptJSX = (() => {
      if (!routeCChatShell || !isOysterunRouteCUserTextEvent(mx.getUserId() ?? undefined, mEvent)) {
        return null;
      }
      const eventId = mEvent.getId() ?? undefined;
      const singleCheck = Boolean(eventId?.startsWith('$'));
      if (!singleCheck && isOysterunUnsentLocalEcho(sendStatus)) {
        // P544 (P390 wording): never claim "not sent"; the text is also back in the message box (RoomInput).
        return (
          <Box
            as="span"
            style={{ marginTop: config.space.S100, minHeight: '1rem' }}
            alignSelf="End"
            alignItems="Center"
            data-testid="oysterun-routec-delivery-receipt"
            data-oysterun-delivery-receipt-ui="unsent"
            data-oysterun-send-status="not_sent"
          >
            <Text as="span" size="T200" style={{ color: color.Critical.Main }}>
              {OYSTERUN_UNSENT_MESSAGE_TEXT}
            </Text>
          </Box>
        );
      }
      const doubleCheck = singleCheck && (liveReceived || lastReceivedEventId === eventId ||
        oysterunStoredReceiptEventId === eventId ||
        (mEvent.getUnsigned() as Record<string, unknown>).oysterun_received_event_id === eventId);
      let label = 'Sending';
      if (doubleCheck) {
        label = 'Agent intake received';
      } else if (singleCheck) {
        label = 'Matrix accepted';
      }
      const icon = doubleCheck ? Icons.CheckTwice : Icons.Check;

      return (
        <Box
          as="span"
          style={{ marginTop: config.space.S100, minHeight: '1rem' }}
          className={singleCheck ? css.DeliveryReceiptTicks : undefined}
          alignSelf="End"
          alignItems="Center"
          gap="100"
          title={label}
          aria-label={label}
          data-testid="oysterun-routec-delivery-receipt"
          data-oysterun-clean-session-testid="oysterun-clean-session-delivery-receipt"
          data-oysterun-delivery-receipt-ui="cinny-check"
          data-oysterun-delivery-receipt-semantics="oysterun-host2-proof"
          data-oysterun-single-check={String(singleCheck)}
          data-oysterun-single-check-source="matrix_server_event_id"
          data-oysterun-double-check={String(doubleCheck)}
          data-oysterun-double-check-source="host2_agent_intake_matrix_correlated_receipt"
          data-oysterun-matrix-server-event-id={singleCheck ? eventId : undefined}
          data-oysterun-host2-receipt-target-event-id={
            doubleCheck ? eventId : undefined
          }
          data-oysterun-host2-intake-state={
            oysterunHost2IntakeProof?.host2_intake_state ?? undefined
          }
          data-oysterun-agent-turn-started={
            typeof oysterunHost2IntakeProof?.agent_turn_started === 'boolean'
              ? String(oysterunHost2IntakeProof.agent_turn_started)
              : undefined
          }
        >
          {singleCheck ? (
            <Icon
              size="100"
              src={icon}
              style={{
                color: doubleCheck ? color.Success.Main : color.Secondary.Main,
                opacity: doubleCheck ? 1 : config.opacity.P500,
              }}
            />
          ) : (
            <Spinner size="50" variant="Secondary" fill="Soft" />
          )}
        </Box>
      );
    })();

    const msgContentJSX = (
      <Box direction="Column" alignSelf="Start" style={{ maxWidth: '100%' }}>
        {reply}
        {edit && onEditId ? (
          <MessageEditor
            style={{
              maxWidth: '100%',
              width: '100vw',
            }}
            roomId={room.roomId}
            room={room}
            mEvent={mEvent}
            imagePackRooms={imagePackRooms}
            onCancel={() => onEditId()}
          />
        ) : (
          children
        )}
        {deliveryReceiptJSX}
        {cancelControlJSX}
        {reactions}
      </Box>
    );

    const handleContextMenu: MouseEventHandler<HTMLDivElement> = (evt) => {
      if (evt.altKey || !window.getSelection()?.isCollapsed || edit) return;
      const link = getAndroidMessageLink(evt.target);
      if (link) {
        evt.preventDefault();
        setLinkToCopy(link.href);
        setMenuAnchor({ x: evt.clientX, y: evt.clientY, width: 0, height: 0 });
        return;
      }
      const tag = (evt.target as any).tagName;
      if (typeof tag === 'string' && tag.toLowerCase() === 'a') return;
      if (routeCChatShell && !isMouseContextMenuEvent(evt, lastPointerTypeRef.current)) return;
      referenceComposer?.capture();
      evt.preventDefault();
      setMenuAnchor({
        x: evt.clientX,
        y: evt.clientY,
        width: 0,
        height: 0,
      });
    };

    const handleOpenMenu: MouseEventHandler<HTMLButtonElement> = (evt) => {
      if (menuAnchor) {
        closeMenu();
        return;
      }
      referenceComposer?.capture();
      const target = evt.currentTarget.parentElement?.parentElement ?? evt.currentTarget;
      setMenuAnchor(target.getBoundingClientRect());
    };

    const closeMenu = () => {
      setMenuAnchor(undefined);
      setLinkToCopy(undefined);
      notifyOysterunMessageMenuClosed(mEvent.getId());
    };
    useEffect(
      () => (menuAnchor ? subscribeOysterunMessageMenuCloseRequest(mEvent.getId(), closeMenu) : undefined),
      [menuAnchor, closeMenu, mEvent],
    );

    const handleOpenEmojiBoard: MouseEventHandler<HTMLButtonElement> = (evt) => {
      const target = evt.currentTarget.parentElement?.parentElement ?? evt.currentTarget;
      setEmojiBoardAnchor(target.getBoundingClientRect());
    };
    const handleAddReactions: MouseEventHandler<HTMLButtonElement> = () => {
      const rect = menuAnchor;
      closeMenu();
      // open it with timeout because closeMenu
      // FocusTrap will return focus from emojiBoard

      setTimeout(() => {
        setEmojiBoardAnchor(rect);
      }, 100);
    };

    const isThreadedMessage = mEvent.threadRootId !== undefined;
    const canCopyMessage = getOysterunCopyMessageText(mEvent).length > 0;
    const canReference = Boolean(getOysterunServerMatrixEventId(mEvent));
    const routeCApprovedOperationAvailable =
      routeCChatShell || canCopyMessage || canReference || Boolean(canPinEvent);

    return (
      <MessageBase
        className={classNames(css.MessageBase, className, {
          [css.MessageBaseBubbleCollapsed]: messageLayout === MessageLayout.Bubble && collapse,
        })}
        tabIndex={0}
        space={messageSpacing}
        collapse={collapse}
        highlight={highlight}
        selected={!!menuAnchor || !!emojiBoardAnchor}
        {...props}
        {...hoverProps}
        {...focusWithinProps}
        onDragStart={(evt) => {
          if (getAndroidMessageLink(evt.target)) evt.preventDefault();
        }}
        {...buildOysterunMessageProofAttributes(mEvent, room.roomId)}
        data-oysterun-provider-control-outcome-request-id={
          oysterunProviderControlOutcome?.controlRequestId
        }
        data-oysterun-provider-control-outcome={oysterunProviderControlOutcome?.controlOutcome}
        data-oysterun-provider-control-outcome-id={oysterunProviderControlOutcome?.controlOutcomeId}
        data-oysterun-provider-control-outcome-event-id={oysterunProviderControlOutcome?.eventId}
        data-oysterun-provider-control-outcome-matrix-event-sender={
          oysterunProviderControlOutcome?.matrixEventSender
        }
        data-oysterun-provider-control-outcome-sender-actor-key={
          oysterunProviderControlOutcome?.matrixEventSenderActorKey
        }
        data-oysterun-provider-control-outcome-sender-actor-kind={
          oysterunProviderControlOutcome?.matrixEventSenderActorKind
        }
        data-oysterun-provider-control-final-truth={
          oysterunProviderControlOutcome ? 'matrix_control_outcome' : undefined
        }
        ref={ref}
      >
        {!edit &&
          (routeCChatShell || hover || !!menuAnchor || !!emojiBoardAnchor) &&
          (!routeCChatShell || routeCApprovedOperationAvailable) && (
            <div className={css.MessageOptionsBase}>
              <Menu className={css.MessageOptionsBar} variant="SurfaceVariant">
                <Box gap="100">
                  {!routeCChatShell && canSendReaction && (
                    <PopOut
                      className={OYSTERUN_SAFE_AREA_POPOUT_CLASS}
                      position="Bottom"
                      align={emojiBoardAnchor?.width === 0 ? 'Start' : 'End'}
                      offset={emojiBoardAnchor?.width === 0 ? 0 : undefined}
                      anchor={emojiBoardAnchor}
                      content={
                        <EmojiBoard
                          imagePackRooms={imagePackRooms ?? []}
                          returnFocusOnDeactivate={false}
                          allowTextCustomEmoji
                          onEmojiSelect={(key) => {
                            onReactionToggle(mEvent.getId()!, key);
                            setEmojiBoardAnchor(undefined);
                          }}
                          onCustomEmojiSelect={(mxc, shortcode) => {
                            onReactionToggle(mEvent.getId()!, mxc, shortcode);
                            setEmojiBoardAnchor(undefined);
                          }}
                          requestClose={() => {
                            setEmojiBoardAnchor(undefined);
                          }}
                        />
                      }
                    >
                      <IconButton
                        onClick={handleOpenEmojiBoard}
                        variant="SurfaceVariant"
                        size="300"
                        radii="300"
                        aria-pressed={!!emojiBoardAnchor}
                      >
                        <Icon src={Icons.SmilePlus} size="100" />
                      </IconButton>
                    </PopOut>
                  )}
                  {!routeCChatShell && (
                    <IconButton
                      onClick={onReplyClick}
                      data-event-id={mEvent.getId()}
                      variant="SurfaceVariant"
                      size="300"
                      radii="300"
                    >
                      <Icon src={Icons.ReplyArrow} size="100" />
                    </IconButton>
                  )}
                  {!routeCChatShell && !isThreadedMessage && (
                    <IconButton
                      onClick={(ev: React.MouseEvent<HTMLButtonElement>) => onReplyClick(ev, true)}
                      data-event-id={mEvent.getId()}
                      variant="SurfaceVariant"
                      size="300"
                      radii="300"
                    >
                      <Icon src={Icons.ThreadPlus} size="100" />
                    </IconButton>
                  )}
                  {!routeCChatShell &&
                    OYSTERUN_ROUTE_C_PHASE1_EDIT_ENABLED &&
                    canEditEvent(mx, mEvent) &&
                    onEditId && (
                      <IconButton
                        onClick={() => onEditId(mEvent.getId())}
                        variant="SurfaceVariant"
                        size="300"
                        radii="300"
                      >
                        <Icon src={Icons.Pencil} size="100" />
                      </IconButton>
                    )}
                  <PopOut
                    className={OYSTERUN_SAFE_AREA_POPOUT_CLASS}
                    anchor={menuAnchor}
                    position="Bottom"
                    align={menuAnchor?.width === 0 ? 'Start' : 'End'}
                    offset={menuAnchor?.width === 0 ? 0 : undefined}
                    content={
                      <FocusTrap
                        focusTrapOptions={{
                          initialFocus: false,
                          returnFocusOnDeactivate: !routeCChatShell,
                          preventScroll: routeCChatShell,
                          onDeactivate: closeMenu,
                          clickOutsideDeactivates: true,
                          isKeyForward: (evt: KeyboardEvent) => evt.key === 'ArrowDown',
                          isKeyBackward: (evt: KeyboardEvent) => evt.key === 'ArrowUp',
                          escapeDeactivates: stopPropagation,
                        }}
                      >
                        <Menu>
                          {!routeCChatShell && canSendReaction && (
                            <MessageQuickReactions
                              onReaction={(key, shortcode) => {
                                onReactionToggle(mEvent.getId()!, key, shortcode);
                                closeMenu();
                              }}
                            />
                          )}
                          <Box
                            direction="Column"
                            gap="100"
                            className={css.MessageMenuGroup}
                            data-oysterun-message-menu-open="true"
                            data-oysterun-message-menu-event-id={mEvent.getId()}
                            data-oysterun-routec-copy-root="message-menu"
                            data-oysterun-clean-session-copy-root="message-menu"
                          >
                            {linkToCopy && (
                              <MenuItem
                                size="300"
                                radii="300"
                                onClick={(evt) => {
                                  const copyRoot = evt.currentTarget.closest<HTMLElement>(OYSTERUN_ROUTE_C_CLIPBOARD_ROOT_SELECTOR);
                                  void writeOysterunRouteCMessageTextToClipboard(linkToCopy, { copyRoot })
                                    .then(closeMenu)
                                    .catch((error) => console.error('Copy link failed', error));
                                }}
                              >
                                <Text as="span" size="T300">Copy link</Text>
                              </MenuItem>
                            )}
                            {routeCChatShell && !linkToCopy && <RouteCMessageActions room={room} mEvent={mEvent} canPin={Boolean(canPinEvent)} onClose={closeMenu} />}
                            {!routeCChatShell && canSendReaction && (
                              <MenuItem
                                size="300"
                                after={<Icon size="100" src={Icons.SmilePlus} />}
                                radii="300"
                                onClick={handleAddReactions}
                              >
                                <Text
                                  className={css.MessageMenuItemText}
                                  as="span"
                                  size="T300"
                                  truncate
                                >
                                  Add Reaction
                                </Text>
                              </MenuItem>
                            )}
                            {!routeCChatShell && relations && (
                              <MessageAllReactionItem
                                room={room}
                                relations={relations}
                                onClose={closeMenu}
                              />
                            )}
                            {!routeCChatShell && (
                              <MenuItem
                                size="300"
                                after={<Icon size="100" src={Icons.ReplyArrow} />}
                                radii="300"
                                data-event-id={mEvent.getId()}
                                onClick={(evt: any) => {
                                  onReplyClick(evt);
                                  closeMenu();
                                }}
                              >
                                <Text
                                  className={css.MessageMenuItemText}
                                  as="span"
                                  size="T300"
                                  truncate
                                >
                                  Reply
                                </Text>
                              </MenuItem>
                            )}
                            {!routeCChatShell && !isThreadedMessage && (
                              <MenuItem
                                size="300"
                                after={<Icon src={Icons.ThreadPlus} size="100" />}
                                radii="300"
                                data-event-id={mEvent.getId()}
                                onClick={(evt: any) => {
                                  onReplyClick(evt, true);
                                  closeMenu();
                                }}
                              >
                                <Text
                                  className={css.MessageMenuItemText}
                                  as="span"
                                  size="T300"
                                  truncate
                                >
                                  Reply in Thread
                                </Text>
                              </MenuItem>
                            )}
                            {!routeCChatShell &&
                              OYSTERUN_ROUTE_C_PHASE1_EDIT_ENABLED &&
                              canEditEvent(mx, mEvent) &&
                              onEditId && (
                                <MenuItem
                                  size="300"
                                  after={<Icon size="100" src={Icons.Pencil} />}
                                  radii="300"
                                  data-event-id={mEvent.getId()}
                                  onClick={() => {
                                    onEditId(mEvent.getId());
                                    closeMenu();
                                  }}
                                >
                                  <Text
                                    className={css.MessageMenuItemText}
                                    as="span"
                                    size="T300"
                                    truncate
                                  >
                                    Edit Message
                                  </Text>
                                </MenuItem>
                              )}
                            {!routeCChatShell && !hideReadReceipts && (
                              <MessageReadReceiptItem
                                room={room}
                                eventId={mEvent.getId() ?? ''}
                                onClose={closeMenu}
                              />
                            )}
                            {!routeCChatShell && showDeveloperTools && (
                              <MessageSourceCodeItem
                                room={room}
                                mEvent={mEvent}
                                onClose={closeMenu}
                              />
                            )}
                            {!routeCChatShell && (
                              <MessageCopyLinkItem
                                room={room}
                                mEvent={mEvent}
                                onClose={closeMenu}
                              />
                            )}
                            {!routeCChatShell && canPinEvent && (
                              <MessagePinItem room={room} mEvent={mEvent} onClose={closeMenu} />
                            )}
                          </Box>
                          {!routeCChatShell &&
                            ((!mEvent.isRedacted() && canDelete) ||
                              mEvent.getSender() !== mx.getUserId()) && (
                              <>
                                <Line size="300" />
                                <Box direction="Column" gap="100" className={css.MessageMenuGroup}>
                                  {!mEvent.isRedacted() && canDelete && (
                                    <MessageDeleteItem
                                      room={room}
                                      mEvent={mEvent}
                                      onClose={closeMenu}
                                    />
                                  )}
                                  {mEvent.getSender() !== mx.getUserId() && (
                                    <MessageReportItem
                                      room={room}
                                      mEvent={mEvent}
                                      onClose={closeMenu}
                                    />
                                  )}
                                </Box>
                              </>
                            )}
                        </Menu>
                      </FocusTrap>
                    }
                  >
                    <IconButton
                      variant="SurfaceVariant"
                      size="300"
                      radii="300"
                      onClick={handleOpenMenu}
                      {...oysterunActionMenuAccessibility('message')}
                      aria-pressed={!!menuAnchor}
                      data-oysterun-message-menu-trigger="true"
                    >
                      <Icon src={Icons.VerticalDots} size="100" />
                    </IconButton>
                  </PopOut>
                </Box>
              </Menu>
            </div>
          )}
        {messageLayout === MessageLayout.Compact && (
          <CompactLayout before={headerJSX} onPointerDown={(evt) => { lastPointerTypeRef.current = evt.pointerType; }} onContextMenu={handleContextMenu}>
            {msgContentJSX}
          </CompactLayout>
        )}
        {messageLayout === MessageLayout.Bubble && (
          <BubbleLayout before={avatarJSX} header={headerJSX} onPointerDown={(evt) => { lastPointerTypeRef.current = evt.pointerType; }} onContextMenu={handleContextMenu}>
            {msgContentJSX}
          </BubbleLayout>
        )}
        {messageLayout !== MessageLayout.Compact && messageLayout !== MessageLayout.Bubble && (
          <ModernLayout before={avatarJSX} onPointerDown={(evt) => { lastPointerTypeRef.current = evt.pointerType; }} onContextMenu={handleContextMenu}>
            {headerJSX}
            {msgContentJSX}
          </ModernLayout>
        )}
      </MessageBase>
    );
  }
);

export type EventProps = {
  room: Room;
  mEvent: MatrixEvent;
  highlight: boolean;
  canDelete?: boolean;
  messageSpacing: MessageSpacing;
  hideReadReceipts?: boolean;
  showDeveloperTools?: boolean;
};
export const Event = as<'div', EventProps>(
  (
    {
      className,
      room,
      mEvent,
      highlight,
      canDelete,
      messageSpacing,
      hideReadReceipts,
      showDeveloperTools,
      children,
      ...props
    },
    ref
  ) => {
    const mx = useMatrixClient();
    const [hover, setHover] = useState(false);
    const { hoverProps } = useHover({ onHoverChange: setHover });
    const { focusWithinProps } = useFocusWithin({ onFocusWithinChange: setHover });
    const referenceComposer = useReferenceComposer();
    const [menuAnchor, setMenuAnchor] = useState<RectCords>();
    const lastPointerTypeRef = useRef('');
    const stateEvent = typeof mEvent.getStateKey() === 'string';
    const routeCChatShell = Boolean(getOysterunHostSessionRouteSearch());

    const handleContextMenu: MouseEventHandler<HTMLDivElement> = (evt) => {
      if (routeCChatShell && stateEvent) return;
      if (evt.altKey || !window.getSelection()?.isCollapsed) return;
      const tag = (evt.target as any).tagName;
      if (typeof tag === 'string' && tag.toLowerCase() === 'a') return;
      if (routeCChatShell && !isMouseContextMenuEvent(evt, lastPointerTypeRef.current)) return;
      referenceComposer?.capture();
      evt.preventDefault();
      setMenuAnchor({
        x: evt.clientX,
        y: evt.clientY,
        width: 0,
        height: 0,
      });
    };

    const handleOpenMenu: MouseEventHandler<HTMLButtonElement> = (evt) => {
      if (menuAnchor) {
        closeMenu();
        return;
      }
      referenceComposer?.capture();
      const target = evt.currentTarget.parentElement?.parentElement ?? evt.currentTarget;
      setMenuAnchor(target.getBoundingClientRect());
    };

    const closeMenu = () => {
      setMenuAnchor(undefined);
      notifyOysterunMessageMenuClosed(mEvent.getId());
    };
    useEffect(
      () => (menuAnchor ? subscribeOysterunMessageMenuCloseRequest(mEvent.getId(), closeMenu) : undefined),
      [menuAnchor, closeMenu, mEvent],
    );

    return (
      <MessageBase
        className={classNames(css.MessageBase, className)}
        tabIndex={0}
        space={messageSpacing}
        autoCollapse
        highlight={highlight}
        selected={!!menuAnchor}
        {...props}
        {...hoverProps}
        {...focusWithinProps}
        ref={ref}
      >
        {(routeCChatShell ? !stateEvent : hover || !!menuAnchor) && (
          <div className={css.MessageOptionsBase}>
            <Menu className={css.MessageOptionsBar} variant="SurfaceVariant">
              <Box gap="100">
                <PopOut
                  className={OYSTERUN_SAFE_AREA_POPOUT_CLASS}
                  anchor={menuAnchor}
                  position="Bottom"
                  align={menuAnchor?.width === 0 ? 'Start' : 'End'}
                  offset={menuAnchor?.width === 0 ? 0 : undefined}
                  content={
                    <FocusTrap
                      focusTrapOptions={{
                        initialFocus: false,
                        returnFocusOnDeactivate: !routeCChatShell,
                        preventScroll: routeCChatShell,
                        onDeactivate: closeMenu,
                        clickOutsideDeactivates: true,
                        isKeyForward: (evt: KeyboardEvent) => evt.key === 'ArrowDown',
                        isKeyBackward: (evt: KeyboardEvent) => evt.key === 'ArrowUp',
                        escapeDeactivates: stopPropagation,
                      }}
                    >
                      <Menu {...props} ref={ref}>
                        {routeCChatShell && !stateEvent ? <Box direction="Column" data-oysterun-message-menu-open="true" data-oysterun-message-menu-event-id={mEvent.getId()} data-oysterun-routec-copy-root="message-menu"><RouteCMessageActions room={room} mEvent={mEvent} canPin={false} onClose={closeMenu} /></Box> : <>
                        <Box direction="Column" gap="100" className={css.MessageMenuGroup}>
                          {!hideReadReceipts && (
                            <MessageReadReceiptItem
                              room={room}
                              eventId={mEvent.getId() ?? ''}
                              onClose={closeMenu}
                            />
                          )}
                          {showDeveloperTools && (
                            <MessageSourceCodeItem
                              room={room}
                              mEvent={mEvent}
                              onClose={closeMenu}
                            />
                          )}
                          <MessageCopyLinkItem room={room} mEvent={mEvent} onClose={closeMenu} />
                        </Box>
                        {((!mEvent.isRedacted() && canDelete && !stateEvent) ||
                          (mEvent.getSender() !== mx.getUserId() && !stateEvent)) && (
                          <>
                            <Line size="300" />
                            <Box direction="Column" gap="100" className={css.MessageMenuGroup}>
                              {!mEvent.isRedacted() && canDelete && (
                                <MessageDeleteItem
                                  room={room}
                                  mEvent={mEvent}
                                  onClose={closeMenu}
                                />
                              )}
                              {mEvent.getSender() !== mx.getUserId() && (
                                <MessageReportItem
                                  room={room}
                                  mEvent={mEvent}
                                  onClose={closeMenu}
                                />
                              )}
                            </Box>
                          </>
                        )}
                        </>}
                      </Menu>
                    </FocusTrap>
                  }
                >
                  <IconButton
                    variant="SurfaceVariant"
                    size="300"
                    radii="300"
                    onClick={handleOpenMenu}
                    {...oysterunActionMenuAccessibility('message')}
                    aria-pressed={!!menuAnchor}
                  >
                    <Icon src={Icons.VerticalDots} size="100" />
                  </IconButton>
                </PopOut>
              </Box>
            </Menu>
          </div>
        )}
        <div
          onPointerDown={(evt) => { lastPointerTypeRef.current = evt.pointerType; }}
          onContextMenu={handleContextMenu}
        >
          {children}
        </div>
      </MessageBase>
    );
  }
);
