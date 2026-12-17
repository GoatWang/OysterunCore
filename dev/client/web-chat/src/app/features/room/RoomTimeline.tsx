import { useOysterunIntakeReceipts } from '../../../oysterun/useOysterunIntakeReceipts';
import { App } from '@capacitor/app';
import { messageRenderKey } from '../../../oysterun/OysterunMessageReference';
import {
  OysterunChatVisitEpochContext,
  OysterunChatVisibleContext,
} from '../../../oysterun/OysterunChatVisitEpoch';
import {
  getOysterunFocusableMessages,
  getOysterunLastVisibleMessage,
  getOysterunPageScrollFocusMessage,
  getOysterunPointerFocusMessage,
  holdOysterunTimelineScrollPosition,
  getOysterunTimelinePageScrollTop,
  isOysterunMessageFocusTarget,
  isOysterunMessageMenuOpen,
  isOysterunMessageMenuOpenFor,
  requestOysterunMessageMenuClose,
  isOysterunMessagePartlyVisible,
  openOysterunFocusedMessageMenu,
  shouldContinueOysterunMessageFocusFollower,
  shouldHandleOysterunTimelinePageKey,
  OYSTERUN_MESSAGE_FOCUS_FOLLOWER_MS,
  OYSTERUN_MESSAGE_KEYBOARD_FOCUS_ATTRIBUTE,
  OYSTERUN_MESSAGE_MENU_CLOSED_EVENT,
  OYSTERUN_FOCUS_MESSAGES_EVENT,
  OYSTERUN_JUMP_TO_LATEST_EVENT,
} from '../../../oysterun/OysterunTimelineKeyboard';
import { navigateSourcePrompt, resolveSourcePromptTarget } from '../../../oysterun/OysterunSourcePromptNavigation';
/* eslint-disable react/destructuring-assignment */
import React, {
  Dispatch,
  MouseEventHandler,
  RefObject,
  SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import {
  Direction,
  EventTimeline,
  EventTimelineSet,
  EventTimelineSetHandlerMap,
  IContent,
  MatrixClient,
  MatrixEvent,
  Room,
  RoomEvent,
  RoomEventHandlerMap,
} from 'matrix-js-sdk';
import { HTMLReactParserOptions } from 'html-react-parser';
import classNames from 'classnames';
import { ReactEditor } from 'slate-react';
import { Editor } from 'slate';
import { SessionMembershipData } from 'matrix-js-sdk/lib/matrixrtc/CallMembership';
import to from 'await-to-js';
import { useAtomValue, useSetAtom } from 'jotai';
import {
  Badge,
  Box,
  Chip,
  ContainerColor,
  Icon,
  Icons,
  Line,
  Scroll,
  Text,
  as,
  color,
  config,
  toRem,
} from 'folds';
import {
  collectOysterunReplacedTerminalStarts,
  isOysterunReplacedTerminalStart,
} from '../../../oysterun/OysterunTerminalOptimistic.mjs';
import { isKeyHotkey } from 'is-hotkey';
import { Opts as LinkifyOpts } from 'linkifyjs';
import { useTranslation } from 'react-i18next';
import { createBrowserId } from '../../../oysterun/browser-id';
import { eventWithShortcode, factoryEventSentBy, getMxIdLocalPart } from '../../utils/matrix';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import {
  Direction as PaginatorDirection,
  getDropIndex,
  useVirtualPaginator,
  ItemRange,
} from '../../hooks/useVirtualPaginator';
import { useAlive } from '../../hooks/useAlive';
import { editableActiveElement, scrollToBottom } from '../../utils/dom';
import {
  DefaultPlaceholder,
  CompactPlaceholder,
  Reply,
  MessageBase,
  MessageUnsupportedContent,
  Time,
  MessageNotDecryptedContent,
  RedactedContent,
  MSticker,
  ImageContent,
  EventContent,
} from '../../components/message';
import {
  factoryRenderLinkifyWithMention,
  getReactCustomHtmlParser,
  LINKIFY_OPTS,
  makeMentionCustomProps,
  renderMatrixMention,
} from '../../plugins/react-custom-html-parser';
import {
  canEditEvent,
  getEditedEvent,
  getEventReactions,
  getLatestEditableEvt,
  getMemberDisplayName,
  getReactionContent,
  isMembershipChanged,
  reactionOrEditEvent,
} from '../../utils/room';
import { useSetting } from '../../state/hooks/settings';
import { MessageLayout, settingsAtom } from '../../state/settings';
import { useMatrixEventRenderer } from '../../hooks/useMatrixEventRenderer';
import { Reactions, Message, Event, EncryptedContent } from './message';
import { useMemberEventParser } from '../../hooks/useMemberEventParser';
import * as customHtmlCss from '../../styles/CustomHtml.css';
import { RoomIntro } from '../../components/room-intro';
import {
  getIntersectionObserverEntry,
  useIntersectionObserver,
} from '../../hooks/useIntersectionObserver';
import { markAsRead } from '../../utils/notifications';
import { useDebounce } from '../../hooks/useDebounce';
import { getResizeObserverEntry, useResizeObserver } from '../../hooks/useResizeObserver';
import * as css from './RoomTimeline.css';
import { FLOATING_COMPOSER_HEIGHT_VAR } from './RoomViewFloatingComposer.css';
import { observeOysterunContentBottomFollow } from '../../../oysterun/OysterunContentBottomFollow';
import { oysterunTimelineStartsAtBottom } from '../../../oysterun/OysterunContentBottomFollow';
import { inSameDay, minuteDifference, timeDayMonthYear, today, yesterday } from '../../utils/time';
import { isEmptyEditor } from '../../components/editor';
import { roomIdToReplyDraftAtomFamily } from '../../state/room/roomInputDrafts';
import { usePowerLevelsContext } from '../../hooks/usePowerLevels';
import { GetContentCallback, MessageEvent, StateEvent } from '../../../types/matrix/room';
import { useKeyDown } from '../../hooks/useKeyDown';
import { useDocumentFocusChange } from '../../hooks/useDocumentFocusChange';
import {
  OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT,
  isOysterunNativeWindowFocused,
  oysterunPageHasReaderFocus,
} from '../../../oysterun/OysterunNativeWindowFocus';
import { RenderMessageContent } from '../../components/RenderMessageContent';
import { Image } from '../../components/media';
import { ImageViewer } from '../../components/image-viewer';
import { roomToParentsAtom } from '../../state/room/roomToParents';
import { useRoomUnread } from '../../state/hooks/unread';
import { roomToUnreadAtom } from '../../state/room/roomToUnread';
import { useMentionClickHandler } from '../../hooks/useMentionClickHandler';
import { buildOysterunTimelineRootProofAttributes } from '../../../oysterun/OysterunProofFields';
import {
  acknowledgeOysterunVisibleCompletedMessage,
  reconcileOysterunSessionCollection,
  beginOysterunCompletedSessionChatVisit,
  getOysterunBootstrappedHostSessionId,
  getOysterunBootstrappedRoomId,
  getOysterunSessionDataSnapshot,
  isOysterunCurrentChatReadOnly,
  subscribeOysterunSessionData,
  type OysterunCompletedSessionChatVisit,
} from '../../../oysterun/OysterunHostClient';
import { evaluateCompletedMessageVisibilityAcknowledgement } from '../../../../../connectivity/completed-message-visibility.mjs';
import { createCompletedMessageNeighborClickCoordinator } from '../../../../../connectivity/completed-message-neighbor-click.mjs';
import {
  beginOysterunHostOwnerFocusGuard,
  getOysterunHostOwnerNeighborTargetEventId,
  getOysterunHostOwnerPrimaryAnchor,
  shouldPreserveOysterunHostOwnerFocusOnScroll,
} from '../../../oysterun/OysterunHostOwnerFocusGuard';
import { useOysterunRouteCChatFocusNavigation } from '../../../oysterun/useOysterunRouteCChatFocusNavigation';
import { useSpoilerClickHandler } from '../../hooks/useSpoilerClickHandler';
import { useRoomNavigate } from '../../hooks/useRoomNavigate';
import { useMediaAuthentication } from '../../hooks/useMediaAuthentication';
import { useIgnoredUsers } from '../../hooks/useIgnoredUsers';
import { useImagePackRooms } from '../../hooks/useImagePackRooms';
import { useIsDirectRoom } from '../../hooks/useRoom';
import { useOpenUserRoomProfile } from '../../state/hooks/userRoomProfile';
import { useSpaceOptionally } from '../../hooks/useSpace';
import { useRoomCreators } from '../../hooks/useRoomCreators';
import { useRoomPermissions } from '../../hooks/useRoomPermissions';
import { useAccessiblePowerTagColors, useGetMemberPowerTag } from '../../hooks/useMemberPowerTag';
import { useTheme } from '../../hooks/useTheme';
import { useRoomCreatorsTag } from '../../hooks/useRoomCreatorsTag';
import { usePowerLevelTags } from '../../hooks/usePowerLevelTags';
import {
  cancelOysterunHost2Intake,
  commitOysterunCancelSemanticSourceHooks,
  getOysterunCompletedMessageNeighbors,
  getOysterunFirstMessageEventId,
  getOysterunHostSessionChatFocusEventId,
  getOysterunHostSessionChatFocusPath,
  getOysterunHostSessionChatPath,
  getOysterunHostSessionRouteSearch,
  isOysterunRouteCViewportGeometryDiagnosticsEnabled,
  recordOysterunCancelControlProof,
  recordOysterunRouteCViewportGeometryDiagnostic,
  requestOysterunActiveRoomTimelineFocus,
  isOysterunHostSessionChatFocusNavigationNoop,
  subscribeOysterunActiveRoomTimelineFocus,
  type OysterunCompletedMessageNeighborsResponse,
} from '../../../oysterun/OysterunHostClient';
import {
  collectOysterunAcceptedCancelControls,
  isOysterunCancelControlRenderStatus,
  isOysterunHost2CancelableProof,
  isOysterunHost2CancelCandidateContent,
  rememberOysterunHost2IntakeProof,
  resolveOysterunHost2CancelClick,
  useOysterunHost2CancelControlPolling,
  type OysterunHost2CancelControlState,
  type OysterunRouteCRespondingState,
} from '../../../oysterun/OysterunMessageLifecycle';
import { isOysterunCapacitorIOSRuntime } from '../../../oysterun/OysterunNotificationRuntime';
import { showOysterunShellNotice } from '../../../oysterun/OysterunShellNotice';
import { isOysterunCancelExplicitlyUncancelable } from '../../../oysterun/OysterunMessageLifecycleSelectors';
import { oysterunHostActionErrorText } from '../../../oysterun/oysterunUserError';
import { showOysterunMessageLoadError } from '../../../oysterun/OysterunChatPresentation';
import {
  resetOysterunLocalPathLinks,
  useOysterunInlineLinkHandlers,
} from '../../../oysterun/useOysterunInlineLinkHandlers';
import {
  applyOysterunTimelinePage,
  captureOysterunTimelineAnchor,
  createOysterunTouchGestureGate,
  fetchOysterunTimelinePage,
  isOysterunTimelinePageCurrent,
  oysterunLiveArrivalRangeEnd,
  oysterunScrollLeavesBottom,
  rebuildOysterunLiveTimeline,
  restoreOysterunTimelineAnchor,
  type OysterunTimelineAnchor,
  type OysterunTouchGestureGate,
} from '../../../oysterun/OysterunTimelinePagination';
import {
  createOysterunChatVisibilityPosition,
  createOysterunForegroundReturn,
  type OysterunChatVisibilityPosition,
  readOysterunReadingPosition,
  rememberOysterunReadingPositionOnLeave,
} from '../../../oysterun/OysterunReadingPosition';
import type {
  OysterunSemanticControlOutcome,
  OysterunSemanticPayload,
} from '../../../oysterun/OysterunSemanticRenderer';
import { isOysterunProviderCompletionMarkerContent } from '../../../oysterun/OysterunSemanticRenderer';

const OYSTERUN_ROUTE_C_PHASE1_EDIT_ENABLED = false;
const OYSTERUN_SEMANTIC_NAMESPACE = 'org.oysterun.semantic.v1';
const OYSTERUN_ROUTE_C_EMPTY_COMPOSER_GUIDANCE_ROWS = [
  { key: '@', description: 'Path autocomplete' },
  { key: '/', description: 'Oysterun commands' },
  { key: '!', description: 'Run terminal command' },
  { key: '!!', description: 'Stop current task' },
] as const;

const TimelineFloat = as<'div', css.TimelineFloatVariants>(
  ({ position, className, ...props }, ref) => (
    <Box
      className={classNames(css.TimelineFloat({ position }), className)}
      justifyContent="Center"
      alignItems="Center"
      gap="200"
      {...props}
      ref={ref}
    />
  ),
);

const TimelineDivider = as<'div', { variant?: ContainerColor | 'Inherit' }>(
  ({ variant, children, ...props }, ref) => (
    <Box gap="100" justifyContent="Center" alignItems="Center" {...props} ref={ref}>
      <Line style={{ flexGrow: 1 }} variant={variant} size="300" />
      {children}
      <Line style={{ flexGrow: 1 }} variant={variant} size="300" />
    </Box>
  ),
);

type RouteCEmptyComposerGuidanceProps = {
  rawEventCount: number;
  rawEventRange: ItemRange;
  productVisibleEventCount: number;
};

function RouteCEmptyComposerGuidance({
  rawEventCount,
  rawEventRange,
  productVisibleEventCount,
}: RouteCEmptyComposerGuidanceProps) {
  return (
    <Box
      direction="Column"
      alignItems="Center"
      justifyContent="Center"
      style={{
        flexGrow: 1,
        minHeight: toRem(160),
        padding: `${config.space.S700} ${config.space.S400}`,
      }}
      data-testid="oysterun-routec-empty-composer-guidance"
      data-oysterun-clean-session-testid="oysterun-clean-session-empty-composer-guidance"
      data-oysterun-routec-empty-guidance="composer"
      data-oysterun-clean-session-empty-guidance="composer"
      data-oysterun-routec-empty-guidance-raw-events={String(rawEventCount)}
      data-oysterun-clean-session-empty-guidance-raw-events={String(rawEventCount)}
      data-oysterun-routec-empty-guidance-range={`${rawEventRange.start}-${rawEventRange.end}`}
      data-oysterun-clean-session-empty-guidance-range={`${rawEventRange.start}-${rawEventRange.end}`}
      data-oysterun-routec-empty-guidance-product-visible-events={String(productVisibleEventCount)}
      data-oysterun-clean-session-empty-guidance-product-visible-events={String(
        productVisibleEventCount,
      )}
    >
      <Box
        direction="Column"
        gap="300"
        style={{
          boxSizing: 'border-box',
          width: '100%',
          maxWidth: toRem(320),
          padding: `${config.space.S400} ${config.space.S500}`,
          border: `${config.borderWidth.B300} solid ${color.SurfaceVariant.ContainerLine}`,
          borderRadius: config.radii.R400,
          backgroundColor: color.SurfaceVariant.Container,
          color: color.SurfaceVariant.OnContainer,
        }}
      >
        <Text size="T200" priority="400">
          Use the composer below to start.
        </Text>
        <Box direction="Column" gap="100">
          {OYSTERUN_ROUTE_C_EMPTY_COMPOSER_GUIDANCE_ROWS.map((row) => (
            <Box
              key={row.key}
              alignItems="Center"
              gap="300"
              data-oysterun-routec-empty-guidance-key={row.key}
              data-oysterun-clean-session-empty-guidance-key={row.key}
            >
              <Text
                as="span"
                size="T200"
                priority="500"
                style={{
                  width: toRem(28),
                  flexShrink: 0,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                  lineHeight: toRem(18),
                }}
              >
                {row.key}
              </Text>
              <Text as="span" size="T200" priority="300">
                {row.description}
              </Text>
            </Box>
          ))}
        </Box>
      </Box>
    </Box>
  );
}

export const getLiveTimeline = (room: Room): EventTimeline =>
  room.getUnfilteredTimelineSet().getLiveTimeline();

export const getEventTimeline = (room: Room, eventId: string): EventTimeline | undefined => {
  const timelineSet = room.getUnfilteredTimelineSet();
  return timelineSet.getTimelineForEvent(eventId) ?? undefined;
};

export const getFirstLinkedTimeline = (
  timeline: EventTimeline,
  direction: Direction,
): EventTimeline => {
  const linkedTm = timeline.getNeighbouringTimeline(direction);
  if (!linkedTm) return timeline;
  return getFirstLinkedTimeline(linkedTm, direction);
};

export const getLinkedTimelines = (timeline: EventTimeline): EventTimeline[] => {
  const firstTimeline = getFirstLinkedTimeline(timeline, Direction.Backward);
  const timelines: EventTimeline[] = [];

  for (
    let nextTimeline: EventTimeline | null = firstTimeline;
    nextTimeline;
    nextTimeline = nextTimeline.getNeighbouringTimeline(Direction.Forward)
  ) {
    timelines.push(nextTimeline);
  }
  return timelines;
};

export const timelineToEventsCount = (t: EventTimeline) => t.getEvents().length;
export const getTimelinesEventsCount = (timelines: EventTimeline[]): number => {
  const timelineEventCountReducer = (count: number, tm: EventTimeline) =>
    count + timelineToEventsCount(tm);
  return timelines.reduce(timelineEventCountReducer, 0);
};

export const getTimelineAndBaseIndex = (
  timelines: EventTimeline[],
  index: number,
): [EventTimeline | undefined, number] => {
  let uptoTimelineLen = 0;
  const timeline = timelines.find((t) => {
    uptoTimelineLen += t.getEvents().length;
    if (index < uptoTimelineLen) return true;
    return false;
  });
  if (!timeline) return [undefined, 0];
  return [timeline, uptoTimelineLen - timeline.getEvents().length];
};

export const getTimelineRelativeIndex = (absoluteIndex: number, timelineBaseIndex: number) =>
  absoluteIndex - timelineBaseIndex;

export const getTimelineEvent = (timeline: EventTimeline, index: number): MatrixEvent | undefined =>
  timeline.getEvents()[index];

export const getEventIdAbsoluteIndex = (
  timelines: EventTimeline[],
  eventTimeline: EventTimeline,
  eventId: string,
): number | undefined => {
  const timelineIndex = timelines.findIndex((t) => t === eventTimeline);
  if (timelineIndex === -1) return undefined;
  const eventIndex = eventTimeline.getEvents().findIndex((evt) => evt.getId() === eventId);
  if (eventIndex === -1) return undefined;
  const baseIndex = timelines
    .slice(0, timelineIndex)
    .reduce((accValue, timeline) => timeline.getEvents().length + accValue, 0);
  return baseIndex + eventIndex;
};

type RoomTimelineProps = {
  room: Room;
  eventId?: string;
  roomInputRef: RefObject<HTMLElement>;
  composerLayerRef?: RefObject<HTMLElement>;
  editor: Editor;
  routeCRespondingState: OysterunRouteCRespondingState;
};

// P409: space kept free above the floating composer.
const FLOATING_COMPOSER_HEIGHT = `var(${FLOATING_COMPOSER_HEIGHT_VAR}, 0px)`;

const PAGINATION_LIMIT = 80;
const OYSTERUN_ROUTE_C_HOST_OWNER_FOCUS_SCROLL_GUARD_MS = 1600;
const OYSTERUN_ROUTE_C_VIEWPORT_DIAGNOSTIC_SCROLL_WINDOW_MS = 1_200;
const OYSTERUN_ROUTE_C_VIEWPORT_DIAGNOSTIC_SCROLL_THROTTLE_MS = 100;
// The bottom anchor's IntersectionObserver rootMargin: within this distance the reader is at the latest message.
// P410 (Owner 1B): 160 px, the Route C P30 value, for the follow decisions and the bottom anchor alike.
const OYSTERUN_ROUTE_C_FOLLOW_BOTTOM_PX = 160;

type RouteCLiveBottomTransaction = {
  revision: number;
  matrixEventId?: string;
  previousMaxScrollTop: number;
};

type RouteCLiveBottomTransactionDiagnostic = {
  phase: 'queued' | 'committed' | 'cancelled';
  revision: number;
  matrixEventId?: string;
  previousMaxScrollTop: number;
  currentMaxScrollTop?: number;
  behavior?: 'instant' | 'smooth';
};

type RouteCHostOwnerNeighborAnchor =
  | {
      kind: 'event';
      eventId: string;
      source: 'focus_event_id' | 'viewport_center' | 'latest_visible';
    }
  | {
      kind: 'latest';
      source: 'anchor_position_latest';
    };

type RouteCHostOwnerNeighborState = {
  loading: boolean;
  error: string | null;
  response: OysterunCompletedMessageNeighborsResponse | null;
  anchorKey: string | null;
  disabledReason: string | null;
};

type Timeline = {
  linkedTimelines: EventTimeline[];
  range: ItemRange;
};

type RouteCProductVisibleEventOptions = {
  ignoredUsersSet: Set<string>;
  showHiddenEvents: boolean;
  hideMembershipEvents: boolean;
  hideNickAvatarEvents: boolean;
};

function isRouteCProductVisibleTimelineEvent(
  mEvent: MatrixEvent,
  {
    ignoredUsersSet,
    showHiddenEvents,
    hideMembershipEvents,
    hideNickAvatarEvents,
  }: RouteCProductVisibleEventOptions,
): boolean {
  const sender = mEvent.getSender();
  if (sender && ignoredUsersSet.has(sender)) return false;
  if (isOysterunProviderCompletionMarkerContent(mEvent.getContent())) return false;
  if (mEvent.isRedacted()) return showHiddenEvents;
  if (reactionOrEditEvent(mEvent)) return false;

  const eventType = mEvent.getType();
  if (eventType === StateEvent.RoomMember) {
    return isMembershipChanged(mEvent) ? !hideMembershipEvents : !hideNickAvatarEvents;
  }
  if (
    eventType === MessageEvent.RoomMessage ||
    eventType === MessageEvent.RoomMessageEncrypted ||
    eventType === MessageEvent.Sticker ||
    eventType === StateEvent.RoomName ||
    eventType === StateEvent.RoomTopic ||
    eventType === StateEvent.RoomAvatar
  ) {
    return true;
  }
  if (eventType === StateEvent.GroupCallMemberPrefix) {
    const content = mEvent.getContent<SessionMembershipData>();
    return !(content.application && 'application' in mEvent.getPrevContent());
  }
  if (!showHiddenEvents) return false;
  if (typeof mEvent.getStateKey() === 'string') return true;
  if (Object.keys(mEvent.getContent()).length === 0) return false;
  if (mEvent.getRelation() || mEvent.isRedaction()) return false;
  return true;
}

function getRouteCProductVisibleEventCount(
  linkedTimelines: EventTimeline[],
  options: RouteCProductVisibleEventOptions,
): number {
  return linkedTimelines.reduce(
    (count, linkedTimeline) =>
      count +
      linkedTimeline
        .getEvents()
        .filter((mEvent) => isRouteCProductVisibleTimelineEvent(mEvent, options)).length,
    0,
  );
}

// P642: a queued message with attached files gets Cancel too. P660: Go To Prompt accepts the same messages.
function isOysterunCancelableUserEvent(mx: MatrixClient, mEvent: MatrixEvent): boolean {
  const eventId = mEvent.getId();
  if (!eventId || !eventId.startsWith('$')) return false;
  if (mEvent.getType() !== MessageEvent.RoomMessage) return false;
  if (mEvent.getSender() !== mx.getUserId()) return false;
  return isOysterunHost2CancelCandidateContent(mEvent.getContent());
}

function getRouteCRawTimelineEventAtIndex(
  linkedTimelines: EventTimeline[],
  index: number,
): MatrixEvent | undefined {
  const [eventTimeline, baseIndex] = getTimelineAndBaseIndex(linkedTimelines, index);
  if (!eventTimeline) return undefined;
  return getTimelineEvent(eventTimeline, getTimelineRelativeIndex(index, baseIndex));
}

function getRouteCViewportCenterEventId(
  scrollElement: HTMLElement | null,
  linkedTimelines: EventTimeline[],
): string | undefined {
  if (!scrollElement) return undefined;
  const viewportRect = scrollElement.getBoundingClientRect();
  const viewportCenter = viewportRect.top + viewportRect.height / 2;
  let closest:
    | {
        distance: number;
        eventId: string;
      }
    | undefined;

  scrollElement.querySelectorAll<HTMLElement>('[data-message-item]').forEach((element) => {
    const index = Number(element.getAttribute('data-message-item'));
    if (!Number.isSafeInteger(index) || index < 0) return;
    const eventId = getRouteCRawTimelineEventAtIndex(linkedTimelines, index)?.getId();
    if (!eventId) return;
    const rect = element.getBoundingClientRect();
    if (rect.bottom < viewportRect.top || rect.top > viewportRect.bottom) return;
    const distance = Math.abs(rect.top + rect.height / 2 - viewportCenter);
    if (!closest || distance < closest.distance) {
      closest = { distance, eventId };
    }
  });

  return closest?.eventId;
}

function getRouteCViewportVisibleEventIds(
  scrollElement: HTMLElement,
  linkedTimelines: EventTimeline[],
): {
  count: number;
  firstEventId?: string;
  centerEventId?: string;
  lastEventId?: string;
} {
  const viewportRect = scrollElement.getBoundingClientRect();
  const viewportCenter = viewportRect.top + viewportRect.height / 2;
  const visible: Array<{
    eventId: string;
    top: number;
    bottom: number;
    centerDistance: number;
  }> = [];
  scrollElement.querySelectorAll<HTMLElement>('[data-message-item]').forEach((element) => {
    const index = Number(element.getAttribute('data-message-item'));
    if (!Number.isSafeInteger(index) || index < 0) return;
    const eventId = getRouteCRawTimelineEventAtIndex(linkedTimelines, index)?.getId();
    if (!eventId) return;
    const rect = element.getBoundingClientRect();
    if (rect.bottom < viewportRect.top || rect.top > viewportRect.bottom) return;
    visible.push({
      eventId,
      top: rect.top,
      bottom: rect.bottom,
      centerDistance: Math.abs(rect.top + rect.height / 2 - viewportCenter),
    });
  });
  visible.sort((left, right) => left.top - right.top || left.bottom - right.bottom);
  const center = visible.reduce<(typeof visible)[number] | undefined>(
    (closest, current) =>
      !closest || current.centerDistance < closest.centerDistance ? current : closest,
    undefined,
  );
  return {
    count: visible.length,
    firstEventId: visible[0]?.eventId,
    centerEventId: center?.eventId,
    lastEventId: visible[visible.length - 1]?.eventId,
  };
}

function getRouteCHostOwnerNeighborAnchor({
  focusEventId,
  viewportEventId,
  linkedTimelines,
  visibleEventIndexes,
}: {
  focusEventId: string | undefined;
  viewportEventId: string | undefined;
  linkedTimelines: EventTimeline[];
  visibleEventIndexes: number[];
}): RouteCHostOwnerNeighborAnchor {
  const primaryAnchor = getOysterunHostOwnerPrimaryAnchor({
    focusedEventId: focusEventId,
    viewportEventId,
  });
  if (primaryAnchor) return primaryAnchor;

  const visibleEvents = visibleEventIndexes
    .map((index) => getRouteCRawTimelineEventAtIndex(linkedTimelines, index))
    .filter((event): event is MatrixEvent => Boolean(event));
  const centerEventId = visibleEvents[Math.floor(visibleEvents.length / 2)]?.getId();
  if (centerEventId) {
    return {
      kind: 'event',
      eventId: centerEventId,
      source: 'viewport_center',
    };
  }

  for (let index = visibleEvents.length - 1; index >= 0; index -= 1) {
    const latestVisibleEventId = visibleEvents[index]?.getId();
    if (latestVisibleEventId) {
      return {
        kind: 'event',
        eventId: latestVisibleEventId,
        source: 'latest_visible',
      };
    }
  }

  return {
    kind: 'latest',
    source: 'anchor_position_latest',
  };
}

function getRouteCHostOwnerNeighborAnchorKey(anchor: RouteCHostOwnerNeighborAnchor): string {
  return anchor.kind === 'event'
    ? `${anchor.kind}:${anchor.eventId}:${anchor.source}`
    : `${anchor.kind}:${anchor.source}`;
}

function getRouteCHostOwnerNeighborDisabledReason(
  response: OysterunCompletedMessageNeighborsResponse | null,
  direction: 'previous' | 'next',
  loading: boolean,
  fallback: string | null,
): string {
  if (loading) return 'loading';
  if (!response) return fallback ?? 'not_ready';
  const target = direction === 'previous' ? response.previous : response.next;
  if (target?.event_id) return '';
  if (response.boundaries.no_completed_turns) return 'no_completed_messages';
  if (direction === 'previous' && response.boundaries.at_first_completed_message) {
    return 'at_first_completed_message';
  }
  if (direction === 'next' && response.boundaries.at_latest_completed_message) {
    return 'at_latest_completed_message';
  }
  return `no_${direction}_completed_message`;
}

function getRouteCHostOwnerNeighborTitle({
  direction,
  disabledReason,
}: {
  direction: 'previous' | 'next';
  disabledReason: string;
}): string {
  if (!disabledReason) {
    return direction === 'previous' ? 'Previous completed message' : 'Next completed message';
  }
  if (disabledReason === 'loading') return 'Loading completed messages';
  if (disabledReason === 'at_first_completed_message') {
    return 'Already at first completed message';
  }
  if (disabledReason === 'at_latest_completed_message') {
    return 'Already at latest completed message';
  }
  if (disabledReason === 'no_completed_messages') return 'No completed messages found';
  return direction === 'previous'
    ? 'No previous completed message found'
    : 'No next completed message found';
}

function oysterunUniqueEventIds(eventIds: string[]): string[] {
  return Array.from(new Set(eventIds));
}

function isOysterunEventId(value: string | undefined): value is string {
  return typeof value === 'string' && value.length > 0;
}

function collectOysterunHost2TimelineCandidateEventIds(
  mx: MatrixClient,
  linkedTimelines: EventTimeline[],
): string[] {
  return oysterunUniqueEventIds(
    linkedTimelines.flatMap((linkedTimeline) =>
      linkedTimeline
        .getEvents()
        .filter((candidateEvent) => isOysterunCancelableUserEvent(mx, candidateEvent))
        .map((candidateEvent) => candidateEvent.getId())
        .filter(isOysterunEventId),
    ),
  );
}

function collectOysterunHost2RenderedCandidateEventIds(
  mx: MatrixClient,
  linkedTimelines: EventTimeline[],
  renderedEventIndexes: number[],
): string[] {
  return oysterunUniqueEventIds(
    renderedEventIndexes
      .map((index) => {
        const candidateEvent = getRouteCRawTimelineEventAtIndex(linkedTimelines, index);
        if (!candidateEvent || !isOysterunCancelableUserEvent(mx, candidateEvent)) {
          return undefined;
        }
        return candidateEvent.getId();
      })
      .filter(isOysterunEventId),
  );
}

function getOysterunEventSemanticPayload(mEvent: MatrixEvent): OysterunSemanticPayload | undefined {
  const content = mEvent.getContent();
  const payload = content?.[OYSTERUN_SEMANTIC_NAMESPACE];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  return payload as OysterunSemanticPayload;
}

// P511: the newest control outcome or lifecycle notice (an interrupt, a canceled
// or finished turn) marks a change in what is still queued.
const OYSTERUN_HOST2_CANCEL_WAKE_SEMANTIC_TYPES = new Set(['control.outcome', 'session_lifecycle']);
function getLatestOysterunCancelWakeEventId(linkedTimelines: EventTimeline[]): string {
  for (let timelineIndex = linkedTimelines.length - 1; timelineIndex >= 0; timelineIndex -= 1) {
    const events = linkedTimelines[timelineIndex].getEvents();
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const mEvent = events[index];
      if (mEvent.getType() !== MessageEvent.RoomMessage) continue;
      const payload = getOysterunEventSemanticPayload(mEvent);
      const semanticType = payload?.semantic_type ?? payload?.semantic_category;
      if (semanticType && OYSTERUN_HOST2_CANCEL_WAKE_SEMANTIC_TYPES.has(semanticType)) {
        return mEvent.getId() ?? '';
      }
    }
  }
  return '';
}

function collectOysterunProviderControlOutcomes(
  linkedTimelines: EventTimeline[],
): Record<string, OysterunSemanticControlOutcome> {
  const outcomes: Record<string, OysterunSemanticControlOutcome> = {};
  linkedTimelines.forEach((linkedTimeline) => {
    linkedTimeline.getEvents().forEach((mEvent) => {
      if (mEvent.getType() !== MessageEvent.RoomMessage) return;
      const payload = getOysterunEventSemanticPayload(mEvent);
      if (!payload) return;
      const semanticType = payload.semantic_type ?? payload.semantic_category;
      if (semanticType !== 'control.outcome') return;
      const controlRequestId =
        typeof payload.control_request_id === 'string' && payload.control_request_id.trim()
          ? payload.control_request_id.trim()
          : '';
      let controlOutcome = '';
      if (typeof payload.control_outcome === 'string' && payload.control_outcome.trim()) {
        controlOutcome = payload.control_outcome.trim();
      } else if (typeof payload.outcome === 'string' && payload.outcome.trim()) {
        controlOutcome = payload.outcome.trim();
      }
      if (!controlRequestId || !controlOutcome) return;
      outcomes[controlRequestId] = {
        controlRequestId,
        controlOutcome,
        controlOutcomeId:
          typeof payload.control_outcome_id === 'string' ? payload.control_outcome_id : undefined,
        semanticId: typeof payload.semantic_id === 'string' ? payload.semantic_id : undefined,
        matrixRoomId:
          typeof payload.matrix_room_id === 'string' ? payload.matrix_room_id : undefined,
        hostSessionId:
          typeof payload.host_session_id === 'string' ? payload.host_session_id : undefined,
        eventId: mEvent.getId() ?? undefined,
        actor: typeof payload.actor === 'string' ? payload.actor : undefined,
        matrixEventSender:
          typeof payload.matrix_event_sender === 'string' ? payload.matrix_event_sender : undefined,
        matrixEventSenderActorKey:
          typeof payload.matrix_event_sender_actor_key === 'string'
            ? payload.matrix_event_sender_actor_key
            : undefined,
        matrixEventSenderActorKind:
          typeof payload.matrix_event_sender_actor_kind === 'string'
            ? payload.matrix_event_sender_actor_kind
            : undefined,
        replayPolicy: typeof payload.replay_policy === 'string' ? payload.replay_policy : undefined,
        durable: typeof payload.durable === 'boolean' ? payload.durable : undefined,
      };
    });
  });
  return outcomes;
}

function getOysterunProviderControlOutcomeForEvent(
  mEvent: MatrixEvent,
  outcomes: Record<string, OysterunSemanticControlOutcome>,
): OysterunSemanticControlOutcome | undefined {
  if (mEvent.getType() !== MessageEvent.RoomMessage) return undefined;
  const payload = getOysterunEventSemanticPayload(mEvent);
  if (!payload) return undefined;
  const semanticType = payload.semantic_type ?? payload.semantic_category;
  if (semanticType !== 'control.request') return undefined;
  const controlRequestId =
    typeof payload.control_request_id === 'string' && payload.control_request_id.trim()
      ? payload.control_request_id.trim()
      : '';
  if (!controlRequestId) return undefined;
  return outcomes[controlRequestId];
}

const isEventInLiveTimelineChain = (room: Room, eventId: string): boolean => {
  const eventTimeline = getEventTimeline(room, eventId);
  return Boolean(
    eventTimeline && getFirstLinkedTimeline(eventTimeline, Direction.Forward) === getLiveTimeline(room),
  );
};

const useEventTimelineLoader = (
  mx: MatrixClient,
  room: Room,
  rebuildLiveTimeline: boolean,
  onLoad: (eventId: string, linkedTimelines: EventTimeline[], evtAbsIndex: number) => void,
  onError: (err: Error | null) => void,
) => {
  const loadEventTimeline = useCallback(
    async (eventId: string) => {
      // P330 R1-6: a target outside the live timeline is loaded against a current live timeline, so the
      // loaded window joins it in Host order instead of staying a separate piece the SDK refuses to link.
      if (rebuildLiveTimeline && !isEventInLiveTimelineChain(room, eventId)) {
        const [rebuildErr] = await to(rebuildOysterunLiveTimeline(mx, room, PAGINATION_LIMIT));
        if (rebuildErr) {
          onError(rebuildErr);
          return;
        }
      }
      const [err, replyEvtTimeline] = await to(
        mx.getEventTimeline(room.getUnfilteredTimelineSet(), eventId),
      );
      if (!replyEvtTimeline) {
        onError(err ?? null);
        return;
      }
      const linkedTimelines = getLinkedTimelines(replyEvtTimeline);
      const absIndex = getEventIdAbsoluteIndex(linkedTimelines, replyEvtTimeline, eventId);

      if (absIndex === undefined) {
        onError(err ?? null);
        return;
      }

      onLoad(eventId, linkedTimelines, absIndex);
    },
    [mx, room, rebuildLiveTimeline, onLoad, onError],
  );

  return loadEventTimeline;
};

type TimelinePaginationResult = {
  // the edge sentinel may need another page (events or a token arrived)
  recheckVisibleEnd: boolean;
  // forward pagination of a timeline that is not linked to live found no newer Host events
  headReached: boolean;
};

const useTimelinePagination = (
  mx: MatrixClient,
  room: Room,
  timeline: Timeline,
  setTimeline: Dispatch<SetStateAction<Timeline>>,
  limit: number,
  holdAnchor: () => void,
  getBelowDropEnd: (range: ItemRange) => number | undefined,
  touchGate: OysterunTouchGestureGate,
) => {
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const alive = useAlive();

  const handleTimelinePagination = useMemo(() => {
    // One request per edge at a time; the top and the bottom load independently.
    const fetching = { backward: false, forward: false };

    // P330 R2: one synchronous commit inserts the page into the SDK timeline, shifts the range by the
    // inserted count and shows the new rows; its layout phase restores the reader's message by event ID
    // (holdAnchor). No render can see the inserted events with the old range.
    // R2-5: the commit waits while a touch or its momentum is active (touchGate); the edge stays busy meanwhile, so
    // no later page can commit first. After the wait the page must still belong to the shown timelines.
    const commitPage = async (
      linkedTimelines: EventTimeline[],
      backwards: boolean,
      isCurrent: () => boolean,
      insert?: () => void,
    ): Promise<boolean> => {
      await touchGate.whenIdle();
      if (!alive() || !isCurrent()) return false;
      const timelinesEventsCount = linkedTimelines.map(timelineToEventsCount);
      holdAnchor();
      // Rows more than two viewports below the reader leave with this commit, as in local pagination, so the
      // rendered history stays bounded however far back the reader goes.
      const belowDropEnd = backwards ? getBelowDropEnd(timelineRef.current.range) : undefined;
      const topTimeline = linkedTimelines[0];
      // The top timeline's size is read right before the insert: the bottom edge may have appended to the same
      // timeline while this page was in flight.
      const topCountBefore = insert ? timelineToEventsCount(topTimeline) : timelinesEventsCount[0];
      flushSync(() => {
        insert?.();
        const newLTimelines = getLinkedTimelines(topTimeline);
        const topTmIndex = newLTimelines.findIndex((t) => t === topTimeline);
        const addedBefore =
          getTimelinesEventsCount(newLTimelines.slice(0, topTmIndex)) +
          (backwards ? timelineToEventsCount(topTimeline) - topCountBefore : 0);
        const total = getTimelinesEventsCount(newLTimelines);
        setTimeline((currentTimeline) => {
          const start = currentTimeline.range.start + addedBefore;
          const end = (belowDropEnd ?? currentTimeline.range.end) + addedBefore;
          return {
            linkedTimelines: newLTimelines,
            range: backwards
              ? { start: Math.max(start - limit, 0), end }
              : { start, end: Math.min(end + limit, total) },
          };
        });
      });
      return true;
    };

    return async (backwards: boolean): Promise<TimelinePaginationResult> => {
      const idle = { recheckVisibleEnd: false, headReached: false };
      const edge = backwards ? 'backward' : 'forward';
      if (fetching[edge]) return idle;
      const { linkedTimelines: lTimelines } = timelineRef.current;
      const timelinesEventsCount = lTimelines.map(timelineToEventsCount);

      const timelineToPaginate = backwards ? lTimelines[0] : lTimelines[lTimelines.length - 1];
      if (!timelineToPaginate) return idle;
      const direction = backwards ? Direction.Backward : Direction.Forward;
      const liveLinked = lTimelines[lTimelines.length - 1] === getLiveTimeline(room);

      const paginationToken = timelineToPaginate.getPaginationToken(direction);
      if (
        !paginationToken &&
        getTimelinesEventsCount(lTimelines) !==
          getTimelinesEventsCount(getLinkedTimelines(timelineToPaginate))
      ) {
        // The paginator can call this from a React effect; commit outside it.
        await Promise.resolve();
        if (!alive() || timelineRef.current.linkedTimelines !== lTimelines) return idle;
        fetching[edge] = true;
        try {
          await commitPage(lTimelines, backwards, () => timelineRef.current.linkedTimelines === lTimelines);
        } finally {
          fetching[edge] = false;
        }
        return { recheckVisibleEnd: true, headReached: false };
      }
      if (!paginationToken) return { recheckVisibleEnd: false, headReached: !backwards && !liveLinked };

      fetching[edge] = true;
      try {
        const [err, page] = await to(
          fetchOysterunTimelinePage(mx, timelineToPaginate, backwards, limit),
        );
        if (err || !page || !alive()) {
          // TODO: handle pagination error.
          return idle;
        }
        const pageIsCurrent = () => {
          const shown = timelineRef.current.linkedTimelines;
          const stillShown = backwards
            ? shown[0] === timelineToPaginate
            : shown[shown.length - 1] === timelineToPaginate;
          return stillShown && isOysterunTimelinePageCurrent(room, page);
        };
        // The view or the SDK timeline moved on while this page was in flight (or waited); it is not inserted.
        if (!pageIsCurrent()) return { recheckVisibleEnd: true, headReached: false };
        const committed = await commitPage(lTimelines, backwards, pageIsCurrent, () => {
          applyOysterunTimelinePage(mx, room, page);
        });
        if (!committed) return { recheckVisibleEnd: true, headReached: false };
        const nextLinkedTimelines = getLinkedTimelines(timelineToPaginate);
        const changed =
          getTimelinesEventsCount(nextLinkedTimelines) !==
            timelinesEventsCount.reduce((total, eventCount) => total + eventCount, 0) ||
          nextLinkedTimelines.length !== lTimelines.length ||
          nextLinkedTimelines.some((linkedTimeline, index) => linkedTimeline !== lTimelines[index]);
        const tokenChanged = paginationToken !== timelineToPaginate.getPaginationToken(direction);
        return {
          recheckVisibleEnd: changed || tokenChanged,
          headReached: !backwards && !liveLinked && !changed && !tokenChanged,
        };
      } finally {
        fetching[edge] = false;
      }
    };
  }, [mx, room, alive, setTimeline, limit, holdAnchor, getBelowDropEnd, touchGate]);
  return handleTimelinePagination;
};

const useLiveEventArrive = (room: Room, onArrive: (mEvent: MatrixEvent) => void) => {
  useEffect(() => {
    const handleTimelineEvent: EventTimelineSetHandlerMap[RoomEvent.Timeline] = (
      mEvent,
      eventRoom,
      toStartOfTimeline,
      removed,
      data,
    ) => {
      if (eventRoom?.roomId !== room.roomId || !data.liveEvent) return;
      onArrive(mEvent);
    };
    const handleRedaction: RoomEventHandlerMap[RoomEvent.Redaction] = (mEvent, eventRoom) => {
      if (eventRoom?.roomId !== room.roomId) return;
      onArrive(mEvent);
    };

    room.on(RoomEvent.Timeline, handleTimelineEvent);
    room.on(RoomEvent.Redaction, handleRedaction);
    return () => {
      room.removeListener(RoomEvent.Timeline, handleTimelineEvent);
      room.removeListener(RoomEvent.Redaction, handleRedaction);
    };
  }, [room, onArrive]);
};

const useLiveTimelineRefresh = (room: Room, onRefresh: () => void) => {
  useEffect(() => {
    const handleTimelineRefresh: RoomEventHandlerMap[RoomEvent.TimelineRefresh] = (r) => {
      if (r.roomId !== room.roomId) return;
      onRefresh();
    };

    room.on(RoomEvent.TimelineRefresh, handleTimelineRefresh);
    return () => {
      room.removeListener(RoomEvent.TimelineRefresh, handleTimelineRefresh);
    };
  }, [room, onRefresh]);
};

const getInitialTimeline = (room: Room) => {
  const linkedTimelines = getLinkedTimelines(getLiveTimeline(room));
  const evLength = getTimelinesEventsCount(linkedTimelines);
  return {
    linkedTimelines,
    range: {
      start: Math.max(evLength - PAGINATION_LIMIT, 0),
      end: evLength,
    },
  };
};

// P358: the reader's remembered message, when the SDK already holds it in the live timeline chain, opens in the
// same first commit as the rest of the Chat (no empty frame); anything else loads asynchronously.
const getRestoredTimeline = (room: Room, eventId: string): Timeline | undefined => {
  if (!isEventInLiveTimelineChain(room, eventId)) return undefined;
  const linkedTimelines = getLinkedTimelines(getLiveTimeline(room));
  const eventTimeline = getEventTimeline(room, eventId);
  const index = eventTimeline && getEventIdAbsoluteIndex(linkedTimelines, eventTimeline, eventId);
  if (typeof index !== 'number') return undefined;
  const count = getTimelinesEventsCount(linkedTimelines);
  return {
    linkedTimelines,
    range: { start: Math.max(index - PAGINATION_LIMIT, 0), end: Math.min(index + PAGINATION_LIMIT, count) },
  };
};

const getEmptyTimeline = () => ({
  range: { start: 0, end: 0 },
  linkedTimelines: [],
});

const getRoomUnreadInfo = (room: Room) => {
  const readUptoEventId = room.getEventReadUpTo(room.client.getUserId() ?? '');
  if (!readUptoEventId) return undefined;
  return { readUptoEventId };
};

export function RoomTimeline({
  room,
  eventId,
  roomInputRef,
  composerLayerRef,
  editor,
  routeCRespondingState,
}: RoomTimelineProps) {
  const mx = useMatrixClient();
  const routeCChatShell = Boolean(getOysterunHostSessionRouteSearch());
  const useAuthentication = useMediaAuthentication();
  const [hideActivity] = useSetting(settingsAtom, 'hideActivity');
  const [messageLayout] = useSetting(settingsAtom, 'messageLayout');
  const [messageSpacing] = useSetting(settingsAtom, 'messageSpacing');
  const [legacyUsernameColor] = useSetting(settingsAtom, 'legacyUsernameColor');
  const direct = useIsDirectRoom();
  const [hideMembershipEvents] = useSetting(settingsAtom, 'hideMembershipEvents');
  const [hideNickAvatarEvents] = useSetting(settingsAtom, 'hideNickAvatarEvents');
  const [mediaAutoLoad] = useSetting(settingsAtom, 'mediaAutoLoad');
  const [showHiddenEvents] = useSetting(settingsAtom, 'showHiddenEvents');
  const [showDeveloperTools] = useSetting(settingsAtom, 'developerTools');

  const [hour24Clock] = useSetting(settingsAtom, 'hour24Clock');
  const [dateFormatString] = useSetting(settingsAtom, 'dateFormatString');

  const ignoredUsersList = useIgnoredUsers();
  const ignoredUsersSet = useMemo(() => new Set(ignoredUsersList), [ignoredUsersList]);

  const setReplyDraft = useSetAtom(roomIdToReplyDraftAtomFamily(room.roomId));
  const powerLevels = usePowerLevelsContext();
  const creators = useRoomCreators(room);

  const creatorsTag = useRoomCreatorsTag();
  const powerLevelTags = usePowerLevelTags(room, powerLevels);
  const getMemberPowerTag = useGetMemberPowerTag(room, creators, powerLevels);

  const theme = useTheme();
  const accessiblePowerTagColors = useAccessiblePowerTagColors(
    theme.kind,
    creatorsTag,
    powerLevelTags,
  );

  const permissions = useRoomPermissions(creators, powerLevels);

  const canRedact = permissions.action('redact', mx.getSafeUserId());
  const canDeleteOwn = permissions.event(MessageEvent.RoomRedaction, mx.getSafeUserId());
  const canSendReaction = permissions.event(MessageEvent.Reaction, mx.getSafeUserId());
  const canPinEvent = permissions.stateEvent(StateEvent.RoomPinnedEvents, mx.getSafeUserId());
  const [editId, setEditId] = useState<string>();

  const roomToParents = useAtomValue(roomToParentsAtom);
  const unread = useRoomUnread(room.roomId, roomToUnreadAtom);
  const { navigateRoom } = useRoomNavigate();
  const oysterunInlineLinkHandlers = useOysterunInlineLinkHandlers();
  const mentionClickHandler = useMentionClickHandler(room.roomId);
  const spoilerClickHandler = useSpoilerClickHandler();
  const openUserRoomProfile = useOpenUserRoomProfile();
  const space = useSpaceOptionally();

  const imagePackRooms: Room[] = useImagePackRooms(room.roomId, roomToParents);

  const [unreadInfo, setUnreadInfo] = useState(() => getRoomUnreadInfo(room));
  const readUptoEventIdRef = useRef<string>();
  if (unreadInfo) {
    readUptoEventIdRef.current = unreadInfo.readUptoEventId;
  }
  const atBottomAnchorRef = useRef<HTMLElement>(null);
  // P358: a Session left while not at the bottom reopens at the message the reader was looking at; a focus link
  // (eventId) still opens its target, and no remembered message means the latest page (P330 R1).
  const [readingPositionRestore] = useState(() =>
    eventId ? undefined : readOysterunReadingPosition(room.roomId),
  );
  const [atBottom, setAtBottom] = useState<boolean>(() =>
    oysterunTimelineStartsAtBottom({
      focusEventId: eventId,
      readingPositionRestored: Boolean(readingPositionRestore),
    }),
  );
  const atBottomRef = useRef(atBottom);
  atBottomRef.current = atBottom;

  const scrollRef = useRef<HTMLDivElement>(null);
  const getScrollElement = useCallback(() => scrollRef.current, []);
  const scrollContentRef = useRef<HTMLDivElement>(null);
  const timelineRootRef = useRef<HTMLDivElement>(null);
  // P409: the floating composer layer. On the first render its ref is attached only after this timeline's layout
  // effects, so the same element is found from the Chat page.
  const getComposerLayer = useCallback((): HTMLElement | null => {
    if (!composerLayerRef) return null;
    return (
      composerLayerRef.current ??
      timelineRootRef.current
        ?.closest('[data-testid="oysterun-routec-room-view-root"]')
        ?.querySelector<HTMLElement>(
          ':scope > [data-testid="oysterun-routec-floating-composer"]'
        ) ??
      null
    );
  }, [composerLayerRef]);
  const syncFloatingComposerHeight = useCallback((): boolean => {
    const layer = getComposerLayer();
    const root = timelineRootRef.current;
    if (!layer || !root) return false;
    root.style.setProperty(
      FLOATING_COMPOSER_HEIGHT_VAR,
      `${Math.round(layer.getBoundingClientRect().height)}px`
    );
    return true;
  }, [getComposerLayer]);
  const routeCHostOwnerFocusUntilRef = useRef(0);
  const scrollToBottomRef = useRef({
    count: 0,
    smooth: true,
  });
  const routeCViewportDiagnosticWindowUntilRef = useRef(0);
  const routeCViewportDiagnosticLastScrollAtRef = useRef(0);
  const routeCViewportDiagnosticWriteErrorReportedRef = useRef(false);
  const routeCLiveBottomTransactionRevisionRef = useRef(0);
  const routeCLiveBottomTransactionRef = useRef<RouteCLiveBottomTransaction>();
  const routeCLiveBottomTransactionFrameRef = useRef<number>();
  const completedMessageAckInFlightRef = useRef<string>();
  const completedMessageAckedRef = useRef<string>();

  // P783: whether this mounted Chat is currently visible (not hidden behind another /app/* page).
  const chatVisible = useContext(OysterunChatVisibleContext);
  const chatVisibleRef = useRef(chatVisible);
  const prevChatVisibleRef = useRef(chatVisible);
  const eventIdRef = useRef(eventId);
  eventIdRef.current = eventId;
  const chatVisibilityPositionRef = useRef<OysterunChatVisibilityPosition | undefined>(undefined);
  // Capture visible geometry before React mutates the parent wrapper to display: none,
  // while chatVisibleRef.current is still true and scrollRef.current still has live layout.
  if (prevChatVisibleRef.current && !chatVisible) {
    chatVisibilityPositionRef.current?.hide();
  }
  prevChatVisibleRef.current = chatVisible;
  chatVisibleRef.current = chatVisible;

  // R1027-OW20: returning to this Chat after a Host page is a new visit (P250 R3/A12),
  // as switching rooms is; the read acknowledgement of the previous visit is forgotten.
  const chatVisitEpoch = useContext(OysterunChatVisitEpochContext);
  const completedMessageVisitIdentityRef = useRef({
    roomId: room.roomId,
    epoch: chatVisitEpoch,
    id: createBrowserId(),
  });
  if (
    completedMessageVisitIdentityRef.current.roomId !== room.roomId ||
    completedMessageVisitIdentityRef.current.epoch !== chatVisitEpoch
  ) {
    completedMessageVisitIdentityRef.current = {
      roomId: room.roomId,
      epoch: chatVisitEpoch,
      id: createBrowserId(),
    };
    completedMessageAckedRef.current = undefined;
  }

  const [focusItem, setFocusItem] = useState<
    | {
        index: number;
        scrollTo: boolean;
        highlight: boolean;
      }
    | undefined
  >();
  const [routeCHostOwnerFocusedAnchorEventId, setRouteCHostOwnerFocusedAnchorEventId] =
    useState<string>();
  const [routeCHostOwnerViewportAnchorEventId, setRouteCHostOwnerViewportAnchorEventId] =
    useState<string>();
  const routeCHostOwnerViewportMeasureFrameRef = useRef<number>();
  const alive = useAlive();

  const linkifyOpts = useMemo<LinkifyOpts>(
    () => ({
      ...LINKIFY_OPTS,
      render: factoryRenderLinkifyWithMention((href) =>
        renderMatrixMention(mx, room.roomId, href, makeMentionCustomProps(mentionClickHandler)),
      ),
    }),
    [mx, room, mentionClickHandler],
  );
  const htmlReactParserOptions = useMemo<HTMLReactParserOptions>(
    () =>
      getReactCustomHtmlParser(mx, room.roomId, {
        linkifyOpts,
        useAuthentication,
        handleSpoilerClick: spoilerClickHandler,
        handleMentionClick: mentionClickHandler,
      }),
    [mx, room, linkifyOpts, spoilerClickHandler, mentionClickHandler, useAuthentication],
  );
  const parseMemberEvent = useMemberEventParser();

  // R1: opening the Chat starts at the latest page; a focus link and (P358) a remembered reading position open
  // elsewhere.
  const [restoredTimeline] = useState(() =>
    readingPositionRestore ? getRestoredTimeline(room, readingPositionRestore.eventId) : undefined,
  );
  const [timeline, setTimeline] = useState<Timeline>(() => {
    if (eventId) return getEmptyTimeline();
    if (readingPositionRestore) return restoredTimeline ?? getEmptyTimeline();
    return getInitialTimeline(room);
  });
  const eventsLength = getTimelinesEventsCount(timeline.linkedTimelines);
  // P410, P456: the shown timeline, read when a live arrival is drawn away from the bottom.
  const shownTimelineRef = useRef(timeline);
  shownTimelineRef.current = timeline;

  // R2: the single anchor owner. A pagination commit records the reader's message (event ID and offset) just
  // before it changes the rows; the layout phase of that commit puts the message back once, before paint.
  // P358: a remembered reading position is put back through the same owner in the commit that shows it.
  const pendingAnchorRef = useRef<OysterunTimelineAnchor | undefined>(
    restoredTimeline ? readingPositionRestore : undefined,
  );
  const backPlaceholderHeightRef = useRef(0);
  // P330 (S-15): the history-start spacer keeps the loading rows' height in the commit that ends history, so nothing
  // moves; whatever part of it lies above the viewport at the restored position is removed in that same commit.
  const historyStartSpacerRef = useRef<HTMLDivElement | null>(null);
  const historyStartSpacerHeightRef = useRef<number>();
  const holdTimelineAnchor = useCallback(() => {
    if (!chatVisibleRef.current) return;
    pendingAnchorRef.current = captureOysterunTimelineAnchor(scrollRef.current);
  }, []);
  const touchGate = useMemo(createOysterunTouchGestureGate, []);
  useEffect(() => touchGate.attach(window, () => scrollRef.current), [touchGate]);
  const applyPendingAnchor = useCallback(() => {
    if (!chatVisibleRef.current) return;
    const anchor = pendingAnchorRef.current;
    if (!anchor) return;
    pendingAnchorRef.current = undefined;
    const scrollElement = scrollRef.current;
    restoreOysterunTimelineAnchor(scrollElement, anchor, (targetScrollTop) => {
      const spacer = historyStartSpacerRef.current;
      if (!spacer || !scrollElement) return 0;
      const height = spacer.getBoundingClientRect().height;
      const spacerTop =
        spacer.getBoundingClientRect().top - scrollElement.getBoundingClientRect().top + scrollElement.scrollTop;
      const hidden = Math.min(height, Math.max(0, targetScrollTop - spacerTop));
      if (hidden < 1) return 0;
      historyStartSpacerHeightRef.current = height - hidden;
      spacer.style.height = `${height - hidden}px`;
      return hidden;
    });
  }, []);
  useLayoutEffect(() => {
    applyPendingAnchor();
  }, [applyPendingAnchor, timeline]);


  useEffect(() => {
    if (!routeCChatShell) return undefined;
    let active = true;
    let frame: number | undefined;
    let eligibilityEpoch = 0;
    let dirtyWhileInFlight = false;
    let visit: OysterunCompletedSessionChatVisit | undefined;
    let visitPromise: Promise<OysterunCompletedSessionChatVisit> | undefined;
    const documentVisitId = completedMessageVisitIdentityRef.current.id;
    const readVisit = (hostSessionId: string) => {
      if (visit) return Promise.resolve(visit);
      if (visitPromise) return visitPromise;
      visitPromise = beginOysterunCompletedSessionChatVisit({
        sessionId: hostSessionId,
        matrixRoomId: room.roomId,
        documentVisitId,
      })
        .then((value) => {
          if (active) visit = value;
          return value;
        })
        .finally(() => {
          visitPromise = undefined;
        });
      return visitPromise;
    };
    // P654: the Host refuses a visit or acknowledgement made with an outdated collection revision (409/403), for
    // example when a reply completed while the App was in the background and the Session list feed was dead.
    // Re-read the collection once for that revision and reconcile again, instead of waiting for the next change.
    let staleRefreshRevision: number | undefined;
    // P683: a visit or acknowledgement that failed in transport (timeout, path closed, network) is tried again
    // after a short backoff; until now it waited for an unrelated scroll, focus or Session-list change.
    let retryTimer: number | undefined;
    let retryDelayMs = 1_000;
    const scheduleTransportRetry = () => {
      if (!active || retryTimer !== undefined) return;
      retryTimer = window.setTimeout(() => {
        retryTimer = undefined;
        // Hidden or unfocused: no retry now; the focus/visibility listeners reconcile again on return.
        if (!active || document.visibilityState !== 'visible' || !oysterunPageHasReaderFocus()) return;
        reconcile();
      }, retryDelayMs);
      retryDelayMs = Math.min(retryDelayMs * 2, 8_000);
    };
    const refreshStaleCollection = (error: unknown) => {
      const status = (error as { status?: number } | null)?.status;
      if (!active) return;
      if (status !== 409 && status !== 403) {
        if (typeof status !== 'number') scheduleTransportRetry();
        return;
      }
      const revision = getOysterunSessionDataSnapshot().collection_revision;
      if (staleRefreshRevision === revision) return;
      staleRefreshRevision = revision;
      void reconcileOysterunSessionCollection()
        .catch(() => undefined)
        .finally(() => {
          if (active) frame = window.requestAnimationFrame(reconcile);
        });
    };
    const reconcile = () => {
      const hostSessionId = getOysterunBootstrappedHostSessionId();
      const matrixRoomId = getOysterunBootstrappedRoomId();
      if (!active || !hostSessionId || matrixRoomId !== room.roomId) return;
      // P398: reading a stopped Session's history is not a visit and marks nothing read.
      if (isOysterunCurrentChatReadOnly()) return;
      const summary = getOysterunSessionDataSnapshot();
      if (!active) return;
      // P372/P250 A10: capture this Chat opening's revision even when it is
      // already read. Waiting for unread would let a later manual mark become
      // the visit's starting revision and the ACK would immediately clear it.
      // Collection readiness is sufficient; decoration and visibility gate
      // the ACK below, not the visit. A later reconcile retries a failed open.
      if (
        summary.collection_id &&
        Number.isSafeInteger(summary.collection_revision) &&
        summary.session_rows.some((entry) => entry.session_id === hostSessionId)
      ) {
        void readVisit(hostSessionId).catch(refreshStaleCollection);
      }
      if (summary.decoration_status !== 'ready') return;
      const preview = summary.previews?.find((entry) => entry.session_id === hostSessionId);
      const latestEventId = preview?.latest_completed_event_id;
      if (!latestEventId || preview?.has_unread_completed_message !== true) return;
      if (completedMessageAckInFlightRef.current) {
        dirtyWhileInFlight = true;
        return;
      }
      if (completedMessageAckedRef.current === latestEventId) return;
      frame = window.requestAnimationFrame(() => {
        if (!active) return;
        if (
          completedMessageAckInFlightRef.current === latestEventId ||
          completedMessageAckedRef.current === latestEventId
        ) return;
        const viewport = scrollRef.current;
        const latestEventTimeline = getEventTimeline(room, latestEventId);
        const latestTimelineLoaded = Boolean(
          latestEventTimeline &&
            getFirstLinkedTimeline(latestEventTimeline, Direction.Forward) === getLiveTimeline(room)
        );
        const visibleMessage = Array.from(
          viewport?.querySelectorAll<HTMLElement>('[data-message-id]') ?? []
        ).find((element) => {
          const style = window.getComputedStyle(element);
          return evaluateCompletedMessageVisibilityAcknowledgement({
            routeCChatShell,
            currentHostSessionId: hostSessionId,
            targetHostSessionId: hostSessionId,
            currentMatrixRoomId: room.roomId,
            targetMatrixRoomId: room.roomId,
            latestCompletedEventId: latestEventId,
            latestTimelineLoaded: true,
            hasUnreadCompletedMessage: true,
            documentVisibilityState: 'visible',
            documentHasFocus: true,
            visibleMessageConnected: element.isConnected,
            visibleMessageHidden:
              style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0',
            visibleMessageRect: element.getBoundingClientRect(),
            viewportRect: viewport?.getBoundingClientRect(),
          }).qualified;
        });
        const style = visibleMessage ? window.getComputedStyle(visibleMessage) : null;
        const decision = evaluateCompletedMessageVisibilityAcknowledgement({
          routeCChatShell,
          currentHostSessionId: getOysterunBootstrappedHostSessionId(),
          targetHostSessionId: hostSessionId,
          currentMatrixRoomId: getOysterunBootstrappedRoomId(),
          targetMatrixRoomId: room.roomId,
          latestCompletedEventId: latestEventId,
          latestTimelineLoaded,
          hasUnreadCompletedMessage: preview.has_unread_completed_message,
          documentVisibilityState: document.visibilityState,
          documentHasFocus: document.hasFocus() && isOysterunNativeWindowFocused(),
          visibleMessageConnected: visibleMessage?.isConnected === true,
          visibleMessageHidden:
            !visibleMessage ||
            style?.display === 'none' ||
            style?.visibility === 'hidden' ||
            style?.opacity === '0',
          visibleMessageRect: visibleMessage?.getBoundingClientRect(),
          viewportRect: viewport?.getBoundingClientRect(),
        });
        if (!decision.qualified || !active) return;
        completedMessageAckInFlightRef.current = latestEventId;
        const dispatchEpoch = eligibilityEpoch;
        void readVisit(hostSessionId)
          .then((currentVisit) => {
            if (
              !active ||
              dispatchEpoch !== eligibilityEpoch ||
              !oysterunPageHasReaderFocus()
            ) {
              return null;
            }
            return acknowledgeOysterunVisibleCompletedMessage({
              sessionId: hostSessionId,
              matrixRoomId: room.roomId,
              eventId: latestEventId,
              visit: currentVisit,
            });
          })
          .then((response) => {
            if (active && response) {
              completedMessageAckedRef.current = latestEventId;
              retryDelayMs = 1_000;
            }
          })
          .catch((error) => {
            visit = undefined;
            refreshStaleCollection(error);
          })
          .finally(() => {
            if (completedMessageAckInFlightRef.current === latestEventId) {
              completedMessageAckInFlightRef.current = undefined;
            }
            if (dirtyWhileInFlight && active) {
              dirtyWhileInFlight = false;
              frame = window.requestAnimationFrame(reconcile);
            }
          });
      });
    };
    const trigger = () => reconcile();
    const eligibilityChange = () => {
      if (!oysterunPageHasReaderFocus()) {
        eligibilityEpoch += 1;
      }
      reconcile();
    };
    const viewport = scrollRef.current;
    trigger();
    const unsubscribe = subscribeOysterunSessionData(trigger);
    viewport?.addEventListener('scroll', trigger, { passive: true });
    window.addEventListener('focus', eligibilityChange);
    window.addEventListener('blur', eligibilityChange);
    document.addEventListener('visibilitychange', eligibilityChange);
    window.addEventListener(OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT, eligibilityChange);
    return () => {
      active = false;
      unsubscribe();
      if (typeof frame === 'number') window.cancelAnimationFrame(frame);
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      viewport?.removeEventListener('scroll', trigger);
      window.removeEventListener('focus', eligibilityChange);
      window.removeEventListener('blur', eligibilityChange);
      document.removeEventListener('visibilitychange', eligibilityChange);
      window.removeEventListener(OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT, eligibilityChange);
    };
  }, [chatVisitEpoch, eventsLength, room.roomId, routeCChatShell]);

  const routeCProductVisibleEventCount = getRouteCProductVisibleEventCount(
    timeline.linkedTimelines,
    {
      ignoredUsersSet,
      showHiddenEvents,
      hideMembershipEvents,
      hideNickAvatarEvents,
    },
  );
  const [routeCHostOwnerNeighborState, setRouteCHostOwnerNeighborState] =
    useState<RouteCHostOwnerNeighborState>({
      loading: false,
      error: null,
      response: null,
      anchorKey: null,
      disabledReason: 'not_ready',
    });
  const routeCHostOwnerNeighborClickRef = useRef<
    ReturnType<typeof createCompletedMessageNeighborClickCoordinator>
  >();
  if (!routeCHostOwnerNeighborClickRef.current) {
    routeCHostOwnerNeighborClickRef.current = createCompletedMessageNeighborClickCoordinator({
      readNeighbors: getOysterunCompletedMessageNeighbors,
      selectTarget: (response: OysterunCompletedMessageNeighborsResponse, direction) =>
        getOysterunHostOwnerNeighborTargetEventId({ response, direction }),
    });
  }
  const [oysterunCancelControlsByEventId, setOysterunCancelControlsByEventId] = useState<
    Record<string, OysterunHost2CancelControlState>
  >({});
  const liveTimelineLinked =
    timeline.linkedTimelines[timeline.linkedTimelines.length - 1] === getLiveTimeline(room);
  const canPaginateBack =
    typeof timeline.linkedTimelines[0]?.getPaginationToken(Direction.Backward) === 'string';
  const rangeAtStart = timeline.range.start === 0;
  const rangeAtEnd = timeline.range.end === eventsLength;
  const atLiveEndRef = useRef(liveTimelineLinked && rangeAtEnd);
  atLiveEndRef.current = liveTimelineLinked && rangeAtEnd;
  const routeCViewportGeometryDiagnosticsEnabled =
    routeCChatShell && isOysterunRouteCViewportGeometryDiagnosticsEnabled();
  const routeCViewportGeometryStateRef = useRef({
    linkedTimelines: timeline.linkedTimelines,
    rangeStart: timeline.range.start,
    rangeEnd: timeline.range.end,
    eventsLength,
    atBottom,
    liveTimelineLinked,
    rangeAtStart,
    rangeAtEnd,
  });
  routeCViewportGeometryStateRef.current = {
    linkedTimelines: timeline.linkedTimelines,
    rangeStart: timeline.range.start,
    rangeEnd: timeline.range.end,
    eventsLength,
    atBottom,
    liveTimelineLinked,
    rangeAtStart,
    rangeAtEnd,
  };

  const recordRouteCViewportGeometry = useCallback(
    (
      trigger: string,
      matrixEvent?: MatrixEvent,
      transaction?: RouteCLiveBottomTransactionDiagnostic,
    ) => {
      if (!routeCViewportGeometryDiagnosticsEnabled) return;
      const scrollElement = scrollRef.current;
      const scrollContent = scrollContentRef.current;
      const bottomAnchor = atBottomAnchorRef.current;
      if (!scrollElement || !scrollContent || !bottomAnchor) return;
      const state = routeCViewportGeometryStateRef.current;
      const viewportRect = scrollElement.getBoundingClientRect();
      const bottomAnchorRect = bottomAnchor.getBoundingClientRect();
      const visible = getRouteCViewportVisibleEventIds(scrollElement, state.linkedTimelines);
      const maxScrollTop = Math.max(0, scrollElement.scrollHeight - scrollElement.clientHeight);
      void recordOysterunRouteCViewportGeometryDiagnostic({
        trigger,
        matrix_event_id: matrixEvent?.getId(),
        matrix_event_type: matrixEvent?.getType(),
        matrix_event_sender: matrixEvent?.getSender(),
        client_recorded_at_ms: performance.now(),
        scroll_top: scrollElement.scrollTop,
        scroll_height: scrollElement.scrollHeight,
        client_height: scrollElement.clientHeight,
        max_scroll_top: maxScrollTop,
        distance_from_bottom: maxScrollTop - scrollElement.scrollTop,
        scroll_content_height: scrollContent.getBoundingClientRect().height,
        bottom_anchor_top: bottomAnchorRect.top,
        bottom_anchor_bottom: bottomAnchorRect.bottom,
        bottom_anchor_distance_from_viewport_bottom: viewportRect.bottom - bottomAnchorRect.bottom,
        timeline_range_start: state.rangeStart,
        timeline_range_end: state.rangeEnd,
        timeline_event_count: state.eventsLength,
        visible_rendered_count: visible.count,
        viewport_first_event_id: visible.firstEventId,
        viewport_center_event_id: visible.centerEventId,
        viewport_last_event_id: visible.lastEventId,
        scroll_to_bottom_request_count: scrollToBottomRef.current.count,
        scroll_to_bottom_smooth: scrollToBottomRef.current.smooth,
        live_bottom_transaction_phase: transaction?.phase,
        live_bottom_transaction_revision: transaction?.revision,
        live_bottom_transaction_event_id: transaction?.matrixEventId,
        live_bottom_previous_max_scroll_top: transaction?.previousMaxScrollTop,
        live_bottom_current_max_scroll_top: transaction?.currentMaxScrollTop,
        live_bottom_transaction_behavior: transaction?.behavior,
        at_bottom: state.atBottom,
        live_timeline_linked: state.liveTimelineLinked,
        range_at_start: state.rangeAtStart,
        range_at_end: state.rangeAtEnd,
        backward_placeholder_present: Boolean(
          scrollElement.querySelector('[data-paginator-anchor="B"]'),
        ),
        forward_placeholder_present: Boolean(
          scrollElement.querySelector('[data-paginator-anchor="F"]'),
        ),
        document_has_focus: document.hasFocus(),
      }).catch((error) => {
        if (routeCViewportDiagnosticWriteErrorReportedRef.current) return;
        routeCViewportDiagnosticWriteErrorReportedRef.current = true;
        console.warn('[oysterun-routec] viewport geometry diagnostic write failed', error);
      });
    },
    [routeCViewportGeometryDiagnosticsEnabled],
  );

  const scheduleRouteCViewportGeometryDiagnostics = useCallback(
    (matrixEvent: MatrixEvent) => {
      if (!routeCViewportGeometryDiagnosticsEnabled) return;
      routeCViewportDiagnosticWindowUntilRef.current =
        performance.now() + OYSTERUN_ROUTE_C_VIEWPORT_DIAGNOSTIC_SCROLL_WINDOW_MS;
      recordRouteCViewportGeometry('live_event_immediate', matrixEvent);
      window.requestAnimationFrame(() => {
        if (!alive()) return;
        recordRouteCViewportGeometry('live_event_raf_1', matrixEvent);
        window.requestAnimationFrame(() => {
          if (!alive()) return;
          recordRouteCViewportGeometry('live_event_raf_2', matrixEvent);
        });
      });
      window.setTimeout(() => {
        if (alive()) recordRouteCViewportGeometry('live_event_250ms', matrixEvent);
      }, 250);
      window.setTimeout(() => {
        if (alive()) recordRouteCViewportGeometry('live_event_750ms', matrixEvent);
      }, 750);
    },
    [alive, recordRouteCViewportGeometry, routeCViewportGeometryDiagnosticsEnabled],
  );

  const handleOysterunHost2Cancel = useCallback(
    async (targetEventId: string) => {
      const currentState = oysterunCancelControlsByEventId[targetEventId];
      if (!currentState || !isOysterunHost2CancelableProof(currentState.proof, targetEventId))
        return;
      recordOysterunCancelControlProof(
        {
          target_user_event_id: targetEventId,
          target_user_event_id_hash: currentState.proof.source_user_event_id_raw_hash,
          host_session_id: currentState.proof.host_session_id,
          matrix_room_id: currentState.proof.matrix_room_id,
          host2_intake_state_before_click: currentState.proof.host2_intake_state,
          cancelable_before_click: currentState.proof.cancelable === true,
          agent_turn_started_before_click: currentState.proof.agent_turn_started === true,
          same_event_both_canceled_and_started:
            currentState.proof.same_event_both_canceled_and_started === true,
        },
        'click_requested',
      );
      setOysterunCancelControlsByEventId((current) => ({
        ...current,
        [targetEventId]: {
          ...currentState,
          status: 'canceling',
        },
      }));
      try {
        const response = await cancelOysterunHost2Intake({
          roomId: room.roomId,
          eventId: targetEventId,
        });
        rememberOysterunHost2IntakeProof({
          roomId: room.roomId,
          eventId: targetEventId,
          sessionId: response.proof.host_session_id || undefined,
          proof: response.proof,
        });
        const accepted = response.proof.cancel_outcome === 'accepted';
        // P821 H12: separate backend-confirmed cancellation from subsequent transcript write errors
        // so an already-accepted cancel never misreports "Cancel failed".
        let semanticCommits: Awaited<ReturnType<typeof commitOysterunCancelSemanticSourceHooks>> = [];
        if (accepted) {
          try {
            semanticCommits = await commitOysterunCancelSemanticSourceHooks(response.proof);
          } catch (commitErr) {
            console.warn('[oysterun-cancel] cancel accepted; semantic transcript write failed', commitErr);
          }
        }
        const requestSemanticCommit = semanticCommits.find(
          (commit) => commit.semantic_type === 'control.request',
        );
        const outcomeSemanticCommit = semanticCommits.find(
          (commit) => commit.semantic_type === 'control.outcome',
        );
        recordOysterunCancelControlProof(
          {
            target_user_event_id: targetEventId,
            target_user_event_id_hash: response.proof.source_user_event_id_raw_hash,
            host_session_id: response.proof.host_session_id,
            matrix_room_id: response.proof.matrix_room_id,
            host2_intake_state_after_click: response.proof.host2_intake_state,
            cancel_outcome: response.proof.cancel_outcome,
            control_request_id: response.proof.control_request_id,
            control_outcome: response.proof.control_outcome,
            cancel_request_semantic_event_source_hook_present: Boolean(
              response.proof.cancel_request_semantic_event_source_hook,
            ),
            cancel_outcome_semantic_event_source_hook_present: Boolean(
              response.proof.cancel_outcome_semantic_event_source_hook,
            ),
            cancel_semantic_matrix_event_commit_count: semanticCommits.length,
            cancel_request_semantic_event_committed: Boolean(requestSemanticCommit),
            cancel_request_semantic_event_id: requestSemanticCommit?.event_id ?? null,
            cancel_request_semantic_txn_id: requestSemanticCommit?.txn_id ?? null,
            cancel_outcome_semantic_event_committed: Boolean(outcomeSemanticCommit),
            cancel_outcome_semantic_event_id: outcomeSemanticCommit?.event_id ?? null,
            cancel_outcome_semantic_txn_id: outcomeSemanticCommit?.txn_id ?? null,
            provider_receives_canceled_user_event:
              response.proof.provider_receives_canceled_user_event === false ? false : null,
            provider_delivery_claimed: response.proof.provider_delivery_claimed === true,
            same_event_both_canceled_and_started:
              response.proof.same_event_both_canceled_and_started === true,
          },
          'click_resolved',
        );
        setOysterunCancelControlsByEventId((current) => ({
          ...current,
          [targetEventId]: {
            status: accepted ? 'accepted' : 'too_late',
            proof: response.proof,
          },
        }));
      } catch (err) {
        // P589: a click that lost the race to the provider hand-off is answered 409 "too late" with the proof; the
        // button then just disappears (Owner Q2), it is not a "Cancel failed".
        const resolved = resolveOysterunHost2CancelClick({ error: err });
        if (resolved.status === 'too_late') {
          rememberOysterunHost2IntakeProof({
            roomId: room.roomId,
            eventId: targetEventId,
            sessionId: resolved.proof.host_session_id || undefined,
            proof: resolved.proof,
          });
          recordOysterunCancelControlProof(
            {
              target_user_event_id: targetEventId,
              target_user_event_id_hash: resolved.proof.source_user_event_id_raw_hash,
              host_session_id: resolved.proof.host_session_id,
              matrix_room_id: resolved.proof.matrix_room_id,
              host2_intake_state_after_click: resolved.proof.host2_intake_state,
              cancel_outcome: resolved.proof.cancel_outcome,
              provider_delivery_claimed: resolved.proof.provider_delivery_claimed === true,
            },
            'click_resolved',
          );
          setOysterunCancelControlsByEventId((current) => ({
            ...current,
            [targetEventId]: { status: 'too_late', proof: resolved.proof },
          }));
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        const explicitlyUncancelable = isOysterunCancelExplicitlyUncancelable(err);
        const retryable =
          !explicitlyUncancelable &&
          currentState.proof.cancelable === true &&
          currentState.proof.host2_intake_state === 'host2_queued';
        const userMessage = explicitlyUncancelable
          ? "Couldn't cancel that message. It may have already finished."
          : oysterunHostActionErrorText("Couldn't cancel that message", err, {
              isUpload: false,
              retryable,
            });
        recordOysterunCancelControlProof(
          {
            target_user_event_id: targetEventId,
            target_user_event_id_hash: currentState.proof.source_user_event_id_raw_hash,
            host_session_id: currentState.proof.host_session_id,
            matrix_room_id: currentState.proof.matrix_room_id,
            error: message,
          },
          'click_failed',
        );
        // P821 H12: notify once directly from the click failure handler (no scroll-remount useEffect).
        showOysterunShellNotice(userMessage, { error: true });
        setOysterunCancelControlsByEventId((current) => ({
          ...current,
          [targetEventId]: retryable
            ? { ...currentState, status: 'ready', error: undefined }
            : {
                ...currentState,
                status: 'error',
                error: userMessage,
              },
        }));
      }
    },
    [oysterunCancelControlsByEventId, room.roomId],
  );

  const resetOysterunLocalPathDisclosures = useCallback(() => {
    const root = scrollContentRef.current ?? scrollRef.current;
    if (!root) return false;
    return resetOysterunLocalPathLinks(root);
  }, []);
  const routeCIOSScrollBoundaryContainmentEnabled =
    routeCChatShell && isOysterunCapacitorIOSRuntime();
  const getTimelineItemElement = useCallback(
    (index: number) =>
      (scrollRef.current?.querySelector(`[data-message-item="${index}"]`) as HTMLElement) ??
      undefined,
    [],
  );
  const getBelowDropEnd = useCallback(
    (range: ItemRange) => {
      const scrollElement = scrollRef.current;
      if (!scrollElement) return undefined;
      return getDropIndex(
        scrollElement,
        range,
        PaginatorDirection.Forward,
        getTimelineItemElement,
        2,
      );
    },
    [getTimelineItemElement],
  );
  const handleTimelinePagination = useTimelinePagination(
    mx,
    room,
    timeline,
    setTimeline,
    PAGINATION_LIMIT,
    holdTimelineAnchor,
    getBelowDropEnd,
    touchGate,
  );
  const latestTimelineRequestRef = useRef(0);
  const showLatestTimelineRef = useRef<(rebuild: boolean) => Promise<void>>();
  const handlePaginatorEnd = useCallback(
    async (backwards: boolean) => {
      const result = await handleTimelinePagination(backwards);
      // R1-6: the Host has nothing newer than this timeline, so it is the latest; show it as live.
      if (result.headReached) await showLatestTimelineRef.current?.(true);
      return { recheckVisibleEnd: result.recheckVisibleEnd };
    },
    [handleTimelinePagination],
  );

  const beginRouteCHostOwnerUserFocus = useCallback((evtId: string) => {
    const nextFocus = beginOysterunHostOwnerFocusGuard({
      eventId: evtId,
      nowMs: performance.now(),
      guardMs: OYSTERUN_ROUTE_C_HOST_OWNER_FOCUS_SCROLL_GUARD_MS,
    });
    routeCHostOwnerFocusUntilRef.current = nextFocus.focusUntilMs;
    setRouteCHostOwnerFocusedAnchorEventId(nextFocus.focusedEventId);
    setRouteCHostOwnerViewportAnchorEventId(nextFocus.viewportEventId);
  }, []);
  const refreshRouteCHostOwnerViewportAnchor = useCallback(() => {
    const viewportEventId = getRouteCViewportCenterEventId(
      getScrollElement(),
      timeline.linkedTimelines,
    );
    setRouteCHostOwnerViewportAnchorEventId((current) =>
      current === viewportEventId ? current : viewportEventId,
    );
  }, [getScrollElement, timeline.linkedTimelines]);
  const scheduleRouteCHostOwnerViewportAnchorRefresh = useCallback(() => {
    if (routeCHostOwnerViewportMeasureFrameRef.current !== undefined) {
      window.cancelAnimationFrame(routeCHostOwnerViewportMeasureFrameRef.current);
    }
    routeCHostOwnerViewportMeasureFrameRef.current = window.requestAnimationFrame(() => {
      routeCHostOwnerViewportMeasureFrameRef.current = undefined;
      refreshRouteCHostOwnerViewportAnchor();
    });
  }, [refreshRouteCHostOwnerViewportAnchor]);
  // P428: every path that can return the reader to the live end uses the same strict geometry as reading-position
  // restore. Calls are coalesced into one frame so range commits and resize follows settle before the flag changes.
  // This only restores the flag; it never scrolls the reader.
  const readerAtBottomNow = useCallback(() => {
    if (!chatVisibleRef.current) {
      const hidden = chatVisibilityPositionRef.current?.getHiddenSnapshot();
      return hidden ? hidden.atBottom : atBottomRef.current;
    }
    if (atBottomRef.current && routeCLiveBottomTransactionRef.current) return true;
    if (!atLiveEndRef.current) return false;
    const scrollElement = scrollRef.current;
    return (
      !scrollElement ||
      scrollElement.scrollHeight - scrollElement.clientHeight - scrollElement.scrollTop <=
        OYSTERUN_ROUTE_C_FOLLOW_BOTTOM_PX
    );
  }, []);
  const reconcileAtBottomFrameRef = useRef<number>();
  const reconcileAtBottom = useCallback(() => {
    if (!chatVisibleRef.current) return;
    if (typeof reconcileAtBottomFrameRef.current === 'number') return;
    reconcileAtBottomFrameRef.current = window.requestAnimationFrame(() => {
      reconcileAtBottomFrameRef.current = undefined;
      if (!chatVisibleRef.current) return;
      if (!atBottomRef.current && readerAtBottomNow()) setAtBottom(true);
    });
  }, [readerAtBottomNow]);
  useEffect(
    () => () => {
      if (typeof reconcileAtBottomFrameRef.current === 'number') {
        window.cancelAnimationFrame(reconcileAtBottomFrameRef.current);
      }
    },
    [],
  );
  const lastScrollTopRef = useRef<number | undefined>(undefined);
  const handleTimelineScroll = useCallback(() => {
    // P783: display: none collapses scrollTop/scrollHeight to 0; ignore hidden scroll events.
    if (!chatVisibleRef.current) return;
    // P330 R2-3: a scroll that leaves the bottom ends bottom-following at once (the IntersectionObserver turns
    // atBottom off only after a 1 s debounce), so a live event or a composer resize cannot pull the reader back.
    // P410 (Owner 1A): only a scroll that moves up (including momentum) leaves the bottom; a Chat area that got
    // shorter or a composer that grew keeps or raises scrollTop and is caught up by the resize follows below.
    const scrollElement = scrollRef.current;
    const previousScrollTop = lastScrollTopRef.current;
    if (scrollElement) lastScrollTopRef.current = scrollElement.scrollTop;
    if (
      scrollElement &&
      atBottomRef.current &&
      !routeCLiveBottomTransactionRef.current &&
      oysterunScrollLeavesBottom({
        previousScrollTop,
        scrollTop: scrollElement.scrollTop,
        distanceFromBottom:
          scrollElement.scrollHeight - scrollElement.clientHeight - scrollElement.scrollTop,
        followDistance: OYSTERUN_ROUTE_C_FOLLOW_BOTTOM_PX,
      })
    ) {
      setAtBottom(false);
      reconcileAtBottom();
    }
    if (
      scrollElement &&
      previousScrollTop !== undefined &&
      scrollElement.scrollTop >= previousScrollTop
    ) {
      reconcileAtBottom();
    }
    const now = performance.now();
    if (
      routeCViewportGeometryDiagnosticsEnabled &&
      now <= routeCViewportDiagnosticWindowUntilRef.current &&
      now - routeCViewportDiagnosticLastScrollAtRef.current >=
        OYSTERUN_ROUTE_C_VIEWPORT_DIAGNOSTIC_SCROLL_THROTTLE_MS
    ) {
      routeCViewportDiagnosticLastScrollAtRef.current = now;
      recordRouteCViewportGeometry('live_event_scroll');
    }
    if (
      shouldPreserveOysterunHostOwnerFocusOnScroll({
        nowMs: now,
        focusUntilMs: routeCHostOwnerFocusUntilRef.current,
      })
    ) return;
    setRouteCHostOwnerFocusedAnchorEventId(undefined);
    scheduleRouteCHostOwnerViewportAnchorRefresh();
  }, [
    reconcileAtBottom,
    recordRouteCViewportGeometry,
    routeCViewportGeometryDiagnosticsEnabled,
    scheduleRouteCHostOwnerViewportAnchorRefresh,
  ]);

  const { getItems, scrollToItem, scrollToElement, observeBackAnchor, observeFrontAnchor } =
    useVirtualPaginator({
      count: eventsLength,
      limit: PAGINATION_LIMIT,
      range: timeline.range,
      onRangeChange: useCallback(
        (r: ItemRange, preserveAnchor?: boolean) => {
          if (!preserveAnchor) {
            setTimeline((cs) => ({ ...cs, range: r }));
            return;
          }
          // Scroll pagination: record the anchor and commit the new rows in one synchronous step, so no user
          // scroll can land between the recorded position and its restore.
          queueMicrotask(() => {
            holdTimelineAnchor();
            flushSync(() => setTimeline((cs) => ({ ...cs, range: r })));
          });
        },
        [holdTimelineAnchor],
      ),
      getScrollElement,
      getItemElement: getTimelineItemElement,
      onEnd: handlePaginatorEnd,
      remoteEndTransaction: true,
      gestureGate: touchGate,
    });
  const visibleEventIndexes = getItems();
  const shouldShowRouteCEmptyComposerGuidance =
    routeCChatShell &&
    routeCProductVisibleEventCount === 0 &&
    rangeAtStart &&
    rangeAtEnd &&
    !canPaginateBack &&
    liveTimelineLinked;
  const routeCHostOwnerVisibleEventIndexesKey = visibleEventIndexes.join(',');
  const routeCHostOwnerNeighborFocusEventIdFromUrl = routeCChatShell
    ? getOysterunHostSessionChatFocusEventId()
    : undefined;
  const routeCHostOwnerSessionId = getOysterunBootstrappedHostSessionId() ?? '';
  useEffect(() => {
    routeCHostOwnerNeighborClickRef.current?.setScope(
      `${routeCHostOwnerSessionId}:${room.roomId}`,
    );
    setRouteCHostOwnerNeighborState({
      loading: false,
      error: null,
      response: null,
      anchorKey: null,
      disabledReason: 'not_ready',
    });
    setRouteCHostOwnerFocusedAnchorEventId(undefined);
    setRouteCHostOwnerViewportAnchorEventId(undefined);
  }, [room.roomId, routeCHostOwnerSessionId]);
  useEffect(() => {
    if (!routeCChatShell) {
      setRouteCHostOwnerFocusedAnchorEventId(undefined);
      return;
    }
    if (routeCHostOwnerNeighborFocusEventIdFromUrl) {
      beginRouteCHostOwnerUserFocus(routeCHostOwnerNeighborFocusEventIdFromUrl);
    }
  }, [
    beginRouteCHostOwnerUserFocus,
    routeCChatShell,
    routeCHostOwnerNeighborFocusEventIdFromUrl,
  ]);
  useLayoutEffect(() => {
    if (!routeCChatShell || routeCHostOwnerFocusedAnchorEventId) return undefined;
    scheduleRouteCHostOwnerViewportAnchorRefresh();
    return () => {
      if (routeCHostOwnerViewportMeasureFrameRef.current !== undefined) {
        window.cancelAnimationFrame(routeCHostOwnerViewportMeasureFrameRef.current);
        routeCHostOwnerViewportMeasureFrameRef.current = undefined;
      }
    };
  }, [
    routeCChatShell,
    routeCHostOwnerFocusedAnchorEventId,
    routeCHostOwnerVisibleEventIndexesKey,
    scheduleRouteCHostOwnerViewportAnchorRefresh,
    timeline.range.end,
    timeline.range.start,
  ]);
  const routeCHostOwnerNeighborAnchor = useMemo(
    () =>
      getRouteCHostOwnerNeighborAnchor({
        focusEventId: routeCHostOwnerFocusedAnchorEventId,
        viewportEventId: routeCHostOwnerViewportAnchorEventId,
        linkedTimelines: timeline.linkedTimelines,
        visibleEventIndexes,
      }),
    [
      routeCHostOwnerFocusedAnchorEventId,
      routeCHostOwnerViewportAnchorEventId,
      routeCHostOwnerVisibleEventIndexesKey,
      timeline.linkedTimelines,
    ],
  );
  const routeCHostOwnerNeighborAnchorKey = getRouteCHostOwnerNeighborAnchorKey(
    routeCHostOwnerNeighborAnchor,
  );

  const oysterunHost2TimelineCandidateEventIds = collectOysterunHost2TimelineCandidateEventIds(
    mx,
    timeline.linkedTimelines,
  );
  const oysterunHost2RenderedCandidateEventIds = collectOysterunHost2RenderedCandidateEventIds(
    mx,
    timeline.linkedTimelines,
    visibleEventIndexes,
  );
  const receivedEvents = useOysterunIntakeReceipts(
    routeCChatShell ? routeCHostOwnerSessionId : '',
    room.roomId,
    oysterunHost2RenderedCandidateEventIds,
    routeCRespondingState.relatedPollingAllowed,
  );
  const oysterunProviderControlOutcomesByRequestId = collectOysterunProviderControlOutcomes(
    timeline.linkedTimelines,
  );
  const oysterunTimelineSemanticPayloads = timeline.linkedTimelines.flatMap((linkedTimeline) =>
    linkedTimeline
      .getEvents()
      .filter((mEvent: MatrixEvent) => mEvent.getType() === MessageEvent.RoomMessage)
      .map((mEvent: MatrixEvent) => getOysterunEventSemanticPayload(mEvent))
  );
  const oysterunFinishedTerminalExecIds = collectOysterunReplacedTerminalStarts(
    oysterunTimelineSemanticPayloads
  );
  // P642: an accepted cancel stays "Canceled" after the turn ends, a reload or re-entering the Session.
  const oysterunAcceptedCancelControlsByEventId = collectOysterunAcceptedCancelControls(
    oysterunTimelineSemanticPayloads
  );
  const oysterunHost2CandidateEventIds = oysterunHost2TimelineCandidateEventIds
    .filter((eventId) => !oysterunAcceptedCancelControlsByEventId[eventId])
    .slice(-1);
  // P511: while a Cancel is shown, an interrupt, a control outcome or a turn
  // starting or ending reads every candidate again at once.
  const oysterunHost2CancelShown = Object.values(oysterunCancelControlsByEventId).some((state) =>
    isOysterunCancelControlRenderStatus(state.status),
  );
  const oysterunHost2CancelWakeKey = oysterunHost2CancelShown
    ? [
        routeCRespondingState.providerLifecycleState ?? '',
        routeCRespondingState.providerLifecycleActive === true ? 'active' : 'idle',
        getLatestOysterunCancelWakeEventId(timeline.linkedTimelines),
      ].join('|')
    : '';
  useOysterunHost2CancelControlPolling({
    roomId: room.roomId,
    candidateEventIds: oysterunHost2CandidateEventIds,
    relatedPollingAllowed: Boolean(routeCRespondingState.rawLifecycle.snapshot) && routeCRespondingState.relatedPollingAllowed,
    wakeKey: oysterunHost2CancelWakeKey,
    setCancelControlsByEventId: setOysterunCancelControlsByEventId,
  });

  const loadEventTimeline = useEventTimelineLoader(
    mx,
    room,
    routeCChatShell,
    useCallback(
      (evtId, lTimelines, evtAbsIndex) => {
        if (!alive()) return;
        const evLength = getTimelinesEventsCount(lTimelines);

        // P398: the jump to a message leaves the bottom (see oysterunTimelineStartsAtBottom).
        atBottomRef.current = false;
        setAtBottom(false);
        reconcileAtBottom();
        setFocusItem({
          index: evtAbsIndex,
          scrollTo: true,
          highlight: evtId !== readUptoEventIdRef.current,
        });
        setTimeline({
          linkedTimelines: lTimelines,
          range: {
            start: Math.max(evtAbsIndex - PAGINATION_LIMIT, 0),
            end: Math.min(evtAbsIndex + PAGINATION_LIMIT, evLength),
          },
        });
      },
      [alive, reconcileAtBottom],
    ),
    useCallback((error) => {
      if (!alive()) return;
      setTimeline(getInitialTimeline(room));
      scrollToBottomRef.current.count += 1;
      scrollToBottomRef.current.smooth = false;
      showOysterunMessageLoadError(error, showOysterunShellNotice);
    }, [alive, room]),
  );

  // P358: a remembered message outside the live timeline chain (for example after the SDK reset the live
  // timeline while this Chat was away) loads like a focus target (P330 R1-6, joined to the live timeline in Host
  // order), without highlight; the single anchor owner puts it back at its remembered offset. If it cannot be
  // loaded the Chat opens at the latest page.
  const loadReadingPositionTimeline = useEventTimelineLoader(
    mx,
    room,
    routeCChatShell,
    useCallback(
      (evtId, lTimelines, evtAbsIndex) => {
        if (!alive() || !readingPositionRestore) return;
        const evLength = getTimelinesEventsCount(lTimelines);
        pendingAnchorRef.current = readingPositionRestore;
        setAtBottom(false);
        reconcileAtBottom();
        setTimeline({
          linkedTimelines: lTimelines,
          range: {
            start: Math.max(evtAbsIndex - PAGINATION_LIMIT, 0),
            end: Math.min(evtAbsIndex + PAGINATION_LIMIT, evLength),
          },
        });
      },
      [alive, readingPositionRestore, reconcileAtBottom],
    ),
    useCallback(() => {
      if (!alive()) return;
      setAtBottom(true);
      setTimeline(getInitialTimeline(room));
      scrollToBottomRef.current.count += 1;
      scrollToBottomRef.current.smooth = false;
    }, [alive, room]),
  );
  useEffect(() => {
    if (readingPositionRestore && !restoredTimeline) {
      loadReadingPositionTimeline(readingPositionRestore.eventId);
    }
    // Mount only: the remembered position is read once when this Chat opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // P358: leaving this Chat (another Session, or the remount after the SDK resets the live timeline) remembers
  // the message the reader is looking at, unless the reader is at the bottom. The rows are still in the page
  // when this layout cleanup runs.
  useLayoutEffect(
    () => () => {
      const hiddenState = chatVisibilityPositionRef.current?.getHiddenSnapshot();
      if (hiddenState) {
        rememberOysterunReadingPositionOnLeave(room.roomId, hiddenState);
        return;
      }
      const atBottomOnLeave = readerAtBottomNow();
      rememberOysterunReadingPositionOnLeave(room.roomId, {
        atBottom: atBottomOnLeave,
        anchor: atBottomOnLeave ? undefined : captureOysterunTimelineAnchor(scrollRef.current),
      });
    },
    [room.roomId, readerAtBottomNow],
  );

  useLiveEventArrive(
    room,
    useCallback(
      (mEvt: MatrixEvent) => {
        // if user is at bottom of timeline
        // keep paginating timeline and conditionally mark as read
        // otherwise we update timeline without paginating
        // so timeline can be updated with evt like: edits, reactions etc
        // P330 R2-3: atBottom turns false only after a 1 s debounce, so a reader who has just scrolled away from
        // the bottom is decided by the current position; following would pull that reader back.
        const followElement = scrollRef.current;
        const readerLeftBottom =
          chatVisibleRef.current &&
          atBottomRef.current &&
          !routeCLiveBottomTransactionRef.current &&
          Boolean(
            followElement &&
              followElement.scrollHeight - followElement.clientHeight - followElement.scrollTop >
                OYSTERUN_ROUTE_C_FOLLOW_BOTTOM_PX,
          );
        if (readerLeftBottom) {
          setAtBottom(false);
          reconcileAtBottom();
        }
        if (atBottomRef.current && !readerLeftBottom) {
          if (chatVisibleRef.current && oysterunPageHasReaderFocus() && (!unreadInfo || mEvt.getSender() === mx.getUserId())) {
            // Check if the document is in focus (user is actively viewing the app),
            // and either there are no unread messages or the latest message is from the current user.
            // If either condition is met, trigger the markAsRead function to send a read receipt.
            requestAnimationFrame(() => markAsRead(mx, mEvt.getRoomId()!, hideActivity));
          }

          if (!oysterunPageHasReaderFocus() && !unreadInfo) {
            setUnreadInfo(getRoomUnreadInfo(room));
          }

          const scrollElement = scrollRef.current;
          const previousMaxScrollTop = scrollElement
            ? Math.max(0, scrollElement.scrollHeight - scrollElement.clientHeight)
            : 0;
          const previousTransaction = routeCLiveBottomTransactionRef.current;
          if (previousTransaction) {
            if (typeof routeCLiveBottomTransactionFrameRef.current === 'number') {
              window.cancelAnimationFrame(routeCLiveBottomTransactionFrameRef.current);
              routeCLiveBottomTransactionFrameRef.current = undefined;
            }
            recordRouteCViewportGeometry('live_bottom_transaction_cancelled', undefined, {
              phase: 'cancelled',
              revision: previousTransaction.revision,
              matrixEventId: previousTransaction.matrixEventId,
              previousMaxScrollTop: previousTransaction.previousMaxScrollTop,
              currentMaxScrollTop: previousMaxScrollTop,
            });
          }
          if (scrollElement) {
            scrollElement.scrollTo({
              top: Math.min(Math.max(0, scrollElement.scrollTop), previousMaxScrollTop),
              behavior: 'instant',
            });
          }
          const transaction: RouteCLiveBottomTransaction = {
            revision: routeCLiveBottomTransactionRevisionRef.current + 1,
            matrixEventId: mEvt.getId(),
            previousMaxScrollTop,
          };
          routeCLiveBottomTransactionRevisionRef.current = transaction.revision;
          routeCLiveBottomTransactionRef.current = transaction;
          recordRouteCViewportGeometry('live_bottom_transaction_queued', mEvt, {
            phase: 'queued',
            revision: transaction.revision,
            matrixEventId: transaction.matrixEventId,
            previousMaxScrollTop,
            currentMaxScrollTop: previousMaxScrollTop,
            behavior: 'instant',
          });
          scheduleRouteCViewportGeometryDiagnostics(mEvt);

          setTimeline((ct) => ({
            ...ct,
            range: {
              start: ct.range.start + 1,
              end: ct.range.end + 1,
            },
          }));
          return;
        }
        scheduleRouteCViewportGeometryDiagnostics(mEvt);
        setTimeline((ct) => ({ ...ct }));
        // P456 (requirement 1, widens P410): a live arrival, from this tab or anyone else, is drawn at the end of the
        // shown range at once, so the reader scrolling down finds the message itself, never a placeholder. Only the
        // range end moves, and only when the shown timeline is linked to live and at most one page short of its end;
        // the new rows lie below the reader, whose message the single anchor owner keeps in place (P330 R2). The
        // commit does not wait for the touch gate: nothing above the reader moves, so no scroll write is needed, and
        // it is synchronous with the anchor record so no scroll lands between them. A microtask decides once per
        // synchronous burst of arrivals, so a burst over one page stays on the normal downward loading.
        queueMicrotask(() => {
          const shown = shownTimelineRef.current;
          const liveRangeEnd = oysterunLiveArrivalRangeEnd({
            linkedToLive:
              shown.linkedTimelines[shown.linkedTimelines.length - 1] === getLiveTimeline(room),
            eventCount: getTimelinesEventsCount(shown.linkedTimelines),
            rangeEnd: shown.range.end,
            pageLimit: PAGINATION_LIMIT,
          });
          if (liveRangeEnd === undefined) return;
          holdTimelineAnchor();
          flushSync(() =>
            setTimeline((ct) => ({
              ...ct,
              range: { start: ct.range.start, end: getTimelinesEventsCount(ct.linkedTimelines) },
            })),
          );
        });
        if (!unreadInfo) {
          setUnreadInfo(getRoomUnreadInfo(room));
        }
      },
      [
        hideActivity,
        holdTimelineAnchor,
        mx,
        reconcileAtBottom,
        recordRouteCViewportGeometry,
        room,
        scheduleRouteCViewportGeometryDiagnostics,
        unreadInfo,
      ],
    ),
  );

  const handleOpenEvent = useCallback(
    async (
      evtId: string,
      highlight = true,
      onScroll: ((scrolled: boolean) => void) | undefined = undefined,
    ) => {
      const evtTimeline = getEventTimeline(room, evtId);
      const absoluteIndex =
        evtTimeline && getEventIdAbsoluteIndex(timeline.linkedTimelines, evtTimeline, evtId);

      if (typeof absoluteIndex === 'number') {
        // P398: the jump to a message leaves the bottom (see oysterunTimelineStartsAtBottom); P428 reconciliation
        // restores following when the message is at the live end, and a jump upward turns it off again.
        atBottomRef.current = false;
        setAtBottom(false);
        reconcileAtBottom();
        const scrolled = scrollToItem(absoluteIndex, {
          behavior: 'smooth',
          align: 'center',
          stopInView: true,
        });
        if (onScroll) onScroll(scrolled);
        setFocusItem({
          index: absoluteIndex,
          scrollTo: false,
          highlight,
        });
      } else {
        setTimeline(getEmptyTimeline());
        loadEventTimeline(evtId);
      }
    },
    [room, timeline, scrollToItem, loadEventTimeline, reconcileAtBottom],
  );

  const handleRouteCHostOwnerNeighborNavigation = useCallback(
    async (direction: 'previous' | 'next', awaitOpenEvent = false) => {
      if (!routeCChatShell) return;
      const anchor = routeCHostOwnerNeighborAnchor;
      const anchorKey = getRouteCHostOwnerNeighborAnchorKey(anchor);
      const scope = `${routeCHostOwnerSessionId}:${room.roomId}`;
      const coordinator = routeCHostOwnerNeighborClickRef.current;
      if (!coordinator || coordinator.isLoading()) return;
      coordinator.setScope(scope);
      setRouteCHostOwnerNeighborState((current) => ({
        ...current,
        loading: true,
        error: null,
        anchorKey,
        disabledReason: 'loading',
      }));
      const result = await coordinator.click({
        scope,
        roomId: room.roomId,
        direction,
        anchorEventId: anchor.kind === 'event' ? anchor.eventId : undefined,
        anchorPosition: anchor.kind === 'latest' ? 'latest' : undefined,
      });
      if (!alive() || result.status === 'stale' || result.status === 'busy') return;
      if (result.status === 'error') {
        setRouteCHostOwnerNeighborState({
          loading: false,
          error: result.error instanceof Error ? result.error.message : String(result.error),
          response: null,
          anchorKey,
          disabledReason: 'lookup_error',
        });
        return;
      }
      const response = result.response as OysterunCompletedMessageNeighborsResponse;
      const targetEventId = result.status === 'target' ? result.targetEventId : undefined;
      setRouteCHostOwnerNeighborState({
        loading: false,
        error: null,
        response,
        anchorKey,
        disabledReason: targetEventId ? null : `no_${direction}_completed_message`,
      });
      if (!targetEventId) return;
      if (isOysterunHostSessionChatFocusNavigationNoop(targetEventId)) return;

      // F1: this click owns one fixed Host response. Later timeline events
      // can affect the next click, never this transaction's target.
      beginRouteCHostOwnerUserFocus(targetEventId);
      const samePageHandled = requestOysterunActiveRoomTimelineFocus({
        roomId: room.roomId,
        eventId: targetEventId,
        source: 'completed_message_neighbor_navigation',
      });
      if (!samePageHandled) {
        if (awaitOpenEvent) await handleOpenEvent(targetEventId);
        else void handleOpenEvent(targetEventId);
        const cleanFocusPath = getOysterunHostSessionChatFocusPath(targetEventId);
        if (cleanFocusPath) {
          window.history.replaceState(window.history.state, '', cleanFocusPath);
        }
      }
      return targetEventId;
    },
    [
      alive,
      beginRouteCHostOwnerUserFocus,
      handleOpenEvent,
      room.roomId,
      routeCChatShell,
      routeCHostOwnerNeighborAnchor,
      routeCHostOwnerSessionId,
    ],
  );

  const promptNavigationVersion = useRef(0);
  useEffect(() => () => { promptNavigationVersion.current += 1; }, [room.roomId]);
  const handleSourcePrompt = useCallback(async (evtId: string) => {
    const version = ++promptNavigationVersion.current;
    const current = () => alive() && promptNavigationVersion.current === version;
    return navigateSourcePrompt({
      current,
      capture: () => ({ timeline, focusItem, atBottom: atBottomRef.current, scrollTop: scrollRef.current?.scrollTop ?? 0, bottom: { ...scrollToBottomRef.current } }),
      load: async () => {
        let linkedTimelines = timeline.linkedTimelines;
        let eventTimeline = getEventTimeline(room, evtId);
        let index = eventTimeline && getEventIdAbsoluteIndex(linkedTimelines, eventTimeline, evtId);
        if (typeof index !== 'number') {
          if (routeCChatShell && !isEventInLiveTimelineChain(room, evtId)) {
            await rebuildOysterunLiveTimeline(mx, room, PAGINATION_LIMIT);
          }
          eventTimeline = await mx.getEventTimeline(room.getUnfilteredTimelineSet(), evtId);
          if (!eventTimeline) throw new Error('Original prompt unavailable');
          linkedTimelines = getLinkedTimelines(eventTimeline);
          index = getEventIdAbsoluteIndex(linkedTimelines, eventTimeline, evtId);
        }
        // P345: exact id, same room and the menu's prompt-target rule; a callback result is a valid target.
        resolveSourcePromptTarget({ linkedTimelines, index, evtId, roomId: room.roomId, isUserText: (event: MatrixEvent) => isOysterunCancelableUserEvent(mx, event) });
        return { linkedTimelines, index: index as number };
      },
      apply: ({ linkedTimelines, index }) => {
        beginRouteCHostOwnerUserFocus(evtId);
        setAtBottom(false);
        reconcileAtBottom();
        const count = getTimelinesEventsCount(linkedTimelines);
        setTimeline({ linkedTimelines, range: { start: Math.max(index - PAGINATION_LIMIT, 0), end: Math.min(index + PAGINATION_LIMIT, count) } });
        setFocusItem({ index, scrollTo: true, highlight: true });
      },
      restore: (prior) => {
        setTimeline(prior.timeline); setFocusItem(prior.focusItem); setAtBottom(prior.atBottom);
        scrollToBottomRef.current = prior.bottom;
        requestAnimationFrame(() => { if (current() && scrollRef.current) scrollRef.current.scrollTop = prior.scrollTop; });
      },
    });
  }, [alive, beginRouteCHostOwnerUserFocus, focusItem, mx, reconcileAtBottom, room, routeCChatShell, timeline]);
  useEffect(() => {
    if (!routeCChatShell) return undefined;
    return subscribeOysterunActiveRoomTimelineFocus(room.roomId, (evtId, detail) => {
      if (detail.source === 'message_source_prompt_navigation') { detail.result = handleSourcePrompt(evtId); return; }
      // An explicit other focus command supersedes a pending prompt operation.
      promptNavigationVersion.current += 1;
      beginRouteCHostOwnerUserFocus(evtId);
      void handleOpenEvent(evtId);
    });
  }, [beginRouteCHostOwnerUserFocus, handleOpenEvent, handleSourcePrompt, room.roomId, routeCChatShell]);
  // P311: a focus_event_id reaching the retained Chat by navigation (Search
  // Open) loads through the same path as the focus command above.
  useOysterunRouteCChatFocusNavigation(routeCChatShell, (evtId) => {
    promptNavigationVersion.current += 1;
    beginRouteCHostOwnerUserFocus(evtId);
    void handleOpenEvent(evtId);
  });

  useLiveTimelineRefresh(
    room,
    useCallback(() => {
      if (liveTimelineLinked) {
        setTimeline(getInitialTimeline(room));
      }
    }, [room, liveTimelineLinked]),
  );

  useLayoutEffect(() => {
    reconcileAtBottom();
  }, [eventsLength, liveTimelineLinked, rangeAtEnd, reconcileAtBottom, timeline.range]);

  // Stay at bottom when room editor resize. P409: with the floating composer the observed element is its layer
  // (input, attachments, background work panel and the gap below), whose height is the timeline's bottom space.
  useResizeObserver(
    useMemo(() => {
      let mounted = false;
      return (entries) => {
        const floating = Boolean(composerLayerRef);
        if (!mounted) {
          // skip initial mounting call
          mounted = true;
          if (!floating) return;
        }
        const observed = floating ? getComposerLayer() : roomInputRef.current;
        if (!observed) return;
        const editorBaseEntry = getResizeObserverEntry(observed, entries);
        const scrollElement = getScrollElement();
        if (!editorBaseEntry || !scrollElement) return;
        if (!chatVisibleRef.current) return;
        if (floating) syncFloatingComposerHeight();

        if (atBottomRef.current) {
          scrollToBottom(scrollElement);
        }
        reconcileAtBottom();
      };
    }, [
      composerLayerRef,
      getComposerLayer,
      getScrollElement,
      roomInputRef,
      reconcileAtBottom,
      syncFloatingComposerHeight,
    ]),
    useCallback(
      () => (composerLayerRef ? getComposerLayer() : roomInputRef.current),
      [composerLayerRef, getComposerLayer, roomInputRef]
    ),
  );

  // P410 (Owner 1A): a reader at the bottom also stays there when the Chat area itself gets shorter (on-screen
  // keyboard, window or panel resize), as for a composer resize above.
  useResizeObserver(
    useMemo(() => {
      let mounted = false;
      return () => {
        if (!mounted) {
          // skip initial mounting call
          mounted = true;
          return;
        }
        if (!chatVisibleRef.current) return;
        const scrollElement = getScrollElement();
        if (scrollElement && atBottomRef.current) scrollToBottom(scrollElement);
        reconcileAtBottom();
      };
    }, [getScrollElement, reconcileAtBottom]),
    useCallback(() => scrollRef.current, [])
  );

  // R1025-F13: a reader at the bottom also stays there when the messages themselves get taller (the own message's
  // Cancel control, a row that grows after it is drawn, or a reply whose one-frame bottom follow did not run).
  useEffect(() => {
    const content = scrollContentRef.current;
    if (!content) return undefined;
    return observeOysterunContentBottomFollow(content, getScrollElement, () => ({
      atBottom: chatVisibleRef.current && atBottomRef.current,
      touchIdle: touchGate.isIdle(),
      focusGuardActive: shouldPreserveOysterunHostOwnerFocusOnScroll({
        nowMs: performance.now(),
        focusUntilMs: routeCHostOwnerFocusUntilRef.current,
      }),
      afterResize: reconcileAtBottom,
    }));
  }, [getScrollElement, reconcileAtBottom, touchGate]);

  // R1-3: the reader is at the latest message, so the room is read even when the old read marker is outside
  // the loaded latest page (there is no reading from the unread position any more).
  const tryAutoMarkAsRead = useCallback(() => {
    requestAnimationFrame(() => markAsRead(mx, room.roomId, hideActivity));
  }, [mx, room, hideActivity]);

  const debounceSetAtBottom = useDebounce(
    useCallback((entry: IntersectionObserverEntry) => {
      if (!chatVisibleRef.current) return;
      if (!entry.isIntersecting) {
        setAtBottom(false);
        reconcileAtBottom();
      }
    }, [reconcileAtBottom]),
    { wait: 1000 },
  );
  useIntersectionObserver(
    useCallback(
      (entries) => {
        if (!chatVisibleRef.current) return;
        const target = atBottomAnchorRef.current;
        if (!target) return;
        const targetEntry = getIntersectionObserverEntry(target, entries);
        if (targetEntry) debounceSetAtBottom(targetEntry);
        if (targetEntry?.isIntersecting && atLiveEndRef.current) {
          reconcileAtBottom();
          if (oysterunPageHasReaderFocus()) {
            tryAutoMarkAsRead();
          }
        }
      },
      [debounceSetAtBottom, reconcileAtBottom, tryAutoMarkAsRead],
    ),
    useCallback(
      () => ({
        root: getScrollElement(),
        rootMargin: `${OYSTERUN_ROUTE_C_FOLLOW_BOTTOM_PX}px`,
      }),
      [getScrollElement],
    ),
    useCallback(() => atBottomAnchorRef.current, []),
  );

  useDocumentFocusChange(
    useCallback(
      (inFocus) => {
        if (inFocus && atBottomRef.current) tryAutoMarkAsRead();
      },
      [tryAutoMarkAsRead],
    ),
  );

  useEffect(() => {
    resetOysterunLocalPathDisclosures();
    const handlePageShow = () => {
      resetOysterunLocalPathDisclosures();
    };

    window.addEventListener('pageshow', handlePageShow);
    return () => {
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [resetOysterunLocalPathDisclosures]);

  // Handle up arrow edit
  useKeyDown(
    window,
    useCallback(
      (evt) => {
        if (
          OYSTERUN_ROUTE_C_PHASE1_EDIT_ENABLED &&
          isKeyHotkey('arrowup', evt) &&
          editableActiveElement() &&
          document.activeElement?.getAttribute('data-editable-name') === 'RoomInput' &&
          isEmptyEditor(editor)
        ) {
          const editableEvt = getLatestEditableEvt(room.getLiveTimeline(), (mEvt) =>
            canEditEvent(mx, mEvt),
          );
          const editableEvtId = editableEvt?.getId();
          if (!editableEvtId) return;
          setEditId(editableEvtId);
          evt.preventDefault();
        }
      },
      [mx, room, editor],
    ),
  );

  useEffect(() => {
    if (eventId) {
      setTimeline(getEmptyTimeline());
      loadEventTimeline(eventId);
    }
  }, [eventId, loadEventTimeline]);

  // R1: every Chat entry starts at the latest message, except a remembered reading position (P358).
  useLayoutEffect(() => {
    // P409: the bottom space is known before the first scroll, so the latest message opens above the composer.
    syncFloatingComposerHeight();
    const scrollEl = scrollRef.current;
    if (scrollEl && !readingPositionRestore) {
      if (chatVisibleRef.current) scrollToBottom(scrollEl);
    }
    // Mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // scroll to focused message
  useLayoutEffect(() => {
    if (focusItem && focusItem.scrollTo) {
      scrollToItem(focusItem.index, {
        behavior: 'instant',
        align: 'center',
        stopInView: true,
      });
    }

    setTimeout(() => {
      if (!alive()) return;
      setFocusItem((currentItem) => {
        if (currentItem === focusItem) return undefined;
        return currentItem;
      });
    }, 2000);
  }, [alive, focusItem, scrollToItem]);

  // A live event can reduce the fixed raw window height when its former first row is removed.
  // Resolve bottom-follow in one transaction-owned frame after that range and DOM commit, so no
  // smooth scroll keeps an obsolete pre-commit destination on iOS WebKit.
  useLayoutEffect(() => {
    const transaction = routeCLiveBottomTransactionRef.current;
    if (!transaction) return;
    const scrollElement = scrollRef.current;
    const currentMaxScrollTop = scrollElement
      ? Math.max(0, scrollElement.scrollHeight - scrollElement.clientHeight)
      : 0;
    if (!liveTimelineLinked) {
      routeCLiveBottomTransactionRef.current = undefined;
      recordRouteCViewportGeometry('live_bottom_transaction_cancelled', undefined, {
        phase: 'cancelled',
        revision: transaction.revision,
        matrixEventId: transaction.matrixEventId,
        previousMaxScrollTop: transaction.previousMaxScrollTop,
        currentMaxScrollTop,
      });
      return;
    }
    if (!rangeAtEnd || !scrollElement) return;
    if (typeof routeCLiveBottomTransactionFrameRef.current === 'number') return;

    routeCLiveBottomTransactionFrameRef.current = window.requestAnimationFrame(() => {
      routeCLiveBottomTransactionFrameRef.current = undefined;
      if (!alive()) return;
      const activeTransaction = routeCLiveBottomTransactionRef.current;
      if (!activeTransaction || activeTransaction.revision !== transaction.revision) return;
      const state = routeCViewportGeometryStateRef.current;
      const committedScrollElement = scrollRef.current;
      if (!state.liveTimelineLinked) {
        routeCLiveBottomTransactionRef.current = undefined;
        recordRouteCViewportGeometry('live_bottom_transaction_cancelled', undefined, {
          phase: 'cancelled',
          revision: activeTransaction.revision,
          matrixEventId: activeTransaction.matrixEventId,
          previousMaxScrollTop: activeTransaction.previousMaxScrollTop,
        });
        return;
      }
      if (!state.rangeAtEnd || !committedScrollElement) return;
      if (!chatVisibleRef.current) {
        routeCLiveBottomTransactionRef.current = undefined;
        return;
      }
      const committedMaxScrollTop = Math.max(
        0,
        committedScrollElement.scrollHeight - committedScrollElement.clientHeight,
      );
      const behavior = 'instant';
      scrollToBottomRef.current.smooth = false;
      scrollToBottom(committedScrollElement, behavior);
      routeCLiveBottomTransactionRef.current = undefined;
      recordRouteCViewportGeometry('live_bottom_transaction_committed', undefined, {
        phase: 'committed',
        revision: activeTransaction.revision,
        matrixEventId: activeTransaction.matrixEventId,
        previousMaxScrollTop: activeTransaction.previousMaxScrollTop,
        currentMaxScrollTop: committedMaxScrollTop,
        behavior,
      });
    });

    return () => {
      if (typeof routeCLiveBottomTransactionFrameRef.current !== 'number') return;
      window.cancelAnimationFrame(routeCLiveBottomTransactionFrameRef.current);
      routeCLiveBottomTransactionFrameRef.current = undefined;
    };
  }, [
    alive,
    eventsLength,
    liveTimelineLinked,
    rangeAtEnd,
    recordRouteCViewportGeometry,
    timeline.range.end,
    timeline.range.start,
  ]);

  // scroll to bottom of timeline
  const scrollToBottomCount = scrollToBottomRef.current.count;
  useLayoutEffect(() => {
    if (scrollToBottomCount > 0 && chatVisibleRef.current) {
      const scrollEl = scrollRef.current;
      if (scrollEl)
        scrollToBottom(scrollEl, scrollToBottomRef.current.smooth ? 'smooth' : 'instant');
    }
  }, [scrollToBottomCount]);

  // Remove unreadInfo on mark as read
  useEffect(() => {
    if (!unread) {
      setUnreadInfo(undefined);
    }
  }, [unread]);

  // scroll out of view msg editor in view.
  useEffect(() => {
    if (editId) {
      const editMsgElement =
        (scrollRef.current?.querySelector(`[data-message-id="${editId}"]`) as HTMLElement) ??
        undefined;
      if (editMsgElement) {
        scrollToElement(editMsgElement, {
          align: 'center',
          behavior: 'smooth',
          stopInView: true,
        });
      }
    }
  }, [scrollToElement, editId]);

  // Shows the latest page at the bottom. A view that is not linked to the live timeline first rebuilds the
  // live timeline from the Host's latest page (R1-6), so "latest" is never a stale SDK live timeline.
  const showLatestTimeline = useCallback(
    async (rebuild: boolean) => {
      const request = latestTimelineRequestRef.current + 1;
      latestTimelineRequestRef.current = request;
      routeCHostOwnerFocusUntilRef.current = 0;
      setRouteCHostOwnerFocusedAnchorEventId(undefined);
      setFocusItem(undefined);
      if (eventId) {
        const routeCChatPath = routeCChatShell ? getOysterunHostSessionChatPath() : undefined;
        if (routeCChatPath) {
          window.history.replaceState(window.history.state, '', routeCChatPath);
        } else {
          navigateRoom(room.roomId, undefined, { replace: true });
        }
      }
      if (rebuild && routeCChatShell) {
        const [err] = await to(rebuildOysterunLiveTimeline(mx, room, PAGINATION_LIMIT));
        if (err) console.warn('[oysterun-routec] latest timeline rebuild failed', err);
        if (!alive() || latestTimelineRequestRef.current !== request) return;
      }
      pendingAnchorRef.current = undefined;
      setTimeline(getInitialTimeline(room));
      setAtBottom(true);
      scrollToBottomRef.current.count += 1;
      scrollToBottomRef.current.smooth = false;
    },
    [alive, eventId, mx, navigateRoom, room, routeCChatShell],
  );
  showLatestTimelineRef.current = showLatestTimeline;

  const handleJumpToLatest = useCallback(
    () => showLatestTimeline(!liveTimelineLinked),
    [liveTimelineLinked, showLatestTimeline],
  );

  // P358 (replaces the "always latest" part of P330 R1-1): returning to the foreground (another browser tab, the
  // App in the background) shows the latest page only to a reader who left at the bottom; a reader who was
  // reading earlier messages stays on them, and scrolling down continues from there.
  useEffect(() => {
    const showLatest = () => {
      if (!chatVisibleRef.current) return;
      const state = routeCViewportGeometryStateRef.current;
      const latestPageShown =
        state.liveTimelineLinked &&
        state.rangeAtEnd &&
        state.rangeEnd - state.rangeStart <= PAGINATION_LIMIT &&
        atBottomRef.current;
      if (latestPageShown) {
        const scrollEl = scrollRef.current;
        if (scrollEl) scrollToBottom(scrollEl);
        return;
      }
      void showLatestTimelineRef.current?.(!state.liveTimelineLinked);
    };
    // A Chat that reopened at a remembered position (for example remounted by a live-timeline reset while the App
    // was returning) counts as left away from the bottom until the reader leaves again.
    const { leave, back } = createOysterunForegroundReturn({
      readerAtBottom: readerAtBottomNow,
      showLatest,
      leftAwayFromBottom: Boolean(readingPositionRestore),
    });
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') back();
      else leave();
    };
    const handlePageShow = (evt: PageTransitionEvent) => {
      if (evt.persisted) back();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', handlePageShow);
    const app = App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) back();
      else leave();
    });
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', handlePageShow);
      void app.then((handle) => handle.remove());
    };
  }, [readerAtBottomNow, readingPositionRestore]);

  // P783: extend the P358 reading-position rule to in-app navigation to other /app/* pages (which hide
  // this mounted Chat with display: none). Layout cleanup runs before the parent div applies display: none,
  // capturing { atBottom, anchor } from visible geometry; re-showing restores via the single anchor owner.
  const chatVisibilityPosition = useMemo(
    () =>
      createOysterunChatVisibilityPosition({
        readerAtBottom: readerAtBottomNow,
        captureAnchor: () => captureOysterunTimelineAnchor(scrollRef.current),
        showLatest: () => {
          const state = routeCViewportGeometryStateRef.current;
          const latestPageShown =
            state.liveTimelineLinked &&
            state.rangeAtEnd &&
            state.rangeEnd - state.rangeStart <= PAGINATION_LIMIT &&
            atBottomRef.current;
          if (latestPageShown) {
            const scrollEl = scrollRef.current;
            if (scrollEl) scrollToBottom(scrollEl);
          } else {
            void showLatestTimelineRef.current?.(!state.liveTimelineLinked);
          }
          if (!atBottomRef.current) setAtBottom(true);
        },
        restoreAnchor: (anchor) => {
          pendingAnchorRef.current = anchor;
          applyPendingAnchor();
          if (scrollRef.current) lastScrollTopRef.current = scrollRef.current.scrollTop;
          if (atBottomRef.current) setAtBottom(false);
        },
      }),
    [applyPendingAnchor, readerAtBottomNow],
  );
  chatVisibilityPositionRef.current = chatVisibilityPosition;
  useLayoutEffect(() => {
    if (!chatVisible) return undefined;
    if (chatVisibilityPosition.getHiddenSnapshot()) {
      syncFloatingComposerHeight();
    }
    chatVisibilityPosition.show({ explicitJump: Boolean(eventIdRef.current) });
    return () => {
      if (!chatVisibilityPosition.getHiddenSnapshot()) {
        chatVisibilityPosition.hide();
      }
    };
  }, [chatVisible, chatVisibilityPosition, syncFloatingComposerHeight]);

  const handleOpenReply: MouseEventHandler = useCallback(
    async (evt) => {
      const targetId = evt.currentTarget.getAttribute('data-event-id');
      if (!targetId) return;
      handleOpenEvent(targetId);
    },
    [handleOpenEvent],
  );

  const handleUserClick: MouseEventHandler<HTMLButtonElement> = useCallback(
    (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      const userId = evt.currentTarget.getAttribute('data-user-id');
      if (!userId) {
        console.warn('Button should have "data-user-id" attribute!');
        return;
      }
      openUserRoomProfile(
        room.roomId,
        space?.roomId,
        userId,
        evt.currentTarget.getBoundingClientRect(),
      );
    },
    [room, space, openUserRoomProfile],
  );
  const handleReplyClick: MouseEventHandler<HTMLButtonElement> = useCallback(
    (evt, startThread = false) => {
      const replyId = evt.currentTarget.getAttribute('data-event-id');
      if (!replyId) {
        console.warn('Button should have "data-event-id" attribute!');
        return;
      }
      const replyEvt = room.findEventById(replyId);
      if (!replyEvt) return;
      const editedReply = getEditedEvent(replyId, replyEvt, room.getUnfilteredTimelineSet());
      const content: IContent = editedReply?.getContent()['m.new_content'] ?? replyEvt.getContent();
      const { body, formatted_body: formattedBody } = content;
      const { 'm.relates_to': relation } = startThread
        ? { 'm.relates_to': { rel_type: 'm.thread', event_id: replyId } }
        : replyEvt.getWireContent();
      const senderId = replyEvt.getSender();
      if (senderId && typeof body === 'string') {
        setReplyDraft({
          userId: senderId,
          eventId: replyId,
          body,
          formattedBody,
          relation,
        });
        setTimeout(() => ReactEditor.focus(editor), 100);
      }
    },
    [room, setReplyDraft, editor],
  );

  const handleReactionToggle = useCallback(
    (targetEventId: string, key: string, shortcode?: string) => {
      const relations = getEventReactions(room.getUnfilteredTimelineSet(), targetEventId);
      const allReactions = relations?.getSortedAnnotationsByKey() ?? [];
      const [, reactionsSet] = allReactions.find(([k]) => k === key) ?? [];
      const reactions = reactionsSet ? Array.from(reactionsSet) : [];
      const myReaction = reactions.find(factoryEventSentBy(mx.getUserId()!));

      if (myReaction && !!myReaction?.isRelation()) {
        mx.redactEvent(room.roomId, myReaction.getId()!);
        return;
      }
      const rShortcode =
        shortcode ||
        (reactions.find(eventWithShortcode)?.getContent().shortcode as string | undefined);
      mx.sendEvent(
        room.roomId,
        MessageEvent.Reaction as any,
        getReactionContent(targetEventId, key, rShortcode),
      );
    },
    [mx, room],
  );
  const handleEdit = useCallback(
    (editEvtId?: string) => {
      if (!OYSTERUN_ROUTE_C_PHASE1_EDIT_ENABLED) {
        setEditId(undefined);
        return;
      }
      if (editEvtId) {
        setEditId(editEvtId);
        return;
      }
      setEditId(undefined);
      ReactEditor.focus(editor);
    },
    [editor],
  );
  const { t } = useTranslation();

  const renderMatrixEvent = useMatrixEventRenderer<
    [string, MatrixEvent, number, EventTimelineSet, boolean]
  >(
    {
      [MessageEvent.RoomMessage]: (mEventId, mEvent, item, timelineSet, collapse) => {
        const reactionRelations = getEventReactions(timelineSet, mEventId);
        const reactions = reactionRelations && reactionRelations.getSortedAnnotationsByKey();
        const hasReactions = reactions && reactions.length > 0;
        const { replyEventId, threadRootId } = mEvent;
        const highlighted = focusItem?.index === item && focusItem.highlight;

        const editedEvent = getEditedEvent(mEventId, mEvent, timelineSet);
        const getContent = (() =>
          editedEvent?.getContent()['m.new_content'] ?? mEvent.getContent()) as GetContentCallback;

        const senderId = mEvent.getSender() ?? '';
        const senderDisplayName =
          getMemberDisplayName(room, senderId) ?? getMxIdLocalPart(senderId) ?? senderId;
        const oysterunCancelState =
          oysterunAcceptedCancelControlsByEventId[mEventId] ?? oysterunCancelControlsByEventId[mEventId];
        const oysterunCancelControl =
          oysterunCancelState && isOysterunCancelControlRenderStatus(oysterunCancelState.status)
            ? {
                status: oysterunCancelState.status,
                proof: oysterunCancelState.proof,
                error: oysterunCancelState.error,
                onCancel: handleOysterunHost2Cancel,
              }
            : undefined;
        const oysterunProviderControlOutcome = getOysterunProviderControlOutcomeForEvent(
          mEvent,
          oysterunProviderControlOutcomesByRequestId,
        );

        return (
          <Message
            key={messageRenderKey(mEvent, routeCChatShell)}
            data-message-item={item}
            data-message-id={mEventId}
            room={room}
            mEvent={mEvent}
            messageSpacing={messageSpacing}
            messageLayout={messageLayout}
            collapse={collapse}
            highlight={highlighted}
            edit={OYSTERUN_ROUTE_C_PHASE1_EDIT_ENABLED && editId === mEventId}
            canDelete={
              routeCChatShell
                ? false
                : canRedact || (canDeleteOwn && mEvent.getSender() === mx.getUserId())
            }
            canSendReaction={routeCChatShell ? false : canSendReaction}
            canPinEvent={canPinEvent}
            imagePackRooms={imagePackRooms}
            relations={routeCChatShell ? undefined : hasReactions ? reactionRelations : undefined}
            onUserClick={handleUserClick}
            onReplyClick={handleReplyClick}
            onReactionToggle={handleReactionToggle}
            onEditId={OYSTERUN_ROUTE_C_PHASE1_EDIT_ENABLED ? handleEdit : undefined}
            reply={
              replyEventId && (
                <Reply
                  room={room}
                  timelineSet={timelineSet}
                  replyEventId={replyEventId}
                  threadRootId={threadRootId}
                  onClick={handleOpenReply}
                  getMemberPowerTag={getMemberPowerTag}
                  accessibleTagColors={accessiblePowerTagColors}
                  legacyUsernameColor={legacyUsernameColor || direct}
                />
              )
            }
            reactions={
              !routeCChatShell &&
              reactionRelations && (
                <Reactions
                  style={{ marginTop: config.space.S200 }}
                  room={room}
                  relations={reactionRelations}
                  mEventId={mEventId}
                  canSendReaction={routeCChatShell ? false : canSendReaction}
                  onReactionToggle={handleReactionToggle}
                />
              )
            }
            hideReadReceipts={hideActivity}
            showDeveloperTools={showDeveloperTools}
            memberPowerTag={getMemberPowerTag(senderId)}
            accessibleTagColors={accessiblePowerTagColors}
            legacyUsernameColor={legacyUsernameColor || direct}
            hour24Clock={hour24Clock}
            dateFormatString={dateFormatString}
            oysterunCancelControl={oysterunCancelControl}
            oysterunStoredReceiptEventId={receivedEvents?.has(mEventId) ? mEventId : undefined}
            oysterunHost2IntakeProof={oysterunCancelState?.proof}
            oysterunProviderControlOutcome={oysterunProviderControlOutcome}
          >
            {mEvent.isRedacted() ? (
              <RedactedContent reason={mEvent.getUnsigned().redacted_because?.content.reason} />
            ) : (
              <RenderMessageContent
                displayName={senderDisplayName}
                msgType={mEvent.getContent().msgtype ?? ''}
                ts={mEvent.getTs()}
                edited={!!editedEvent}
                getContent={getContent}
                mediaAutoLoad={mediaAutoLoad}
                htmlReactParserOptions={htmlReactParserOptions}
                linkifyOpts={linkifyOpts}
                outlineAttachment={messageLayout === MessageLayout.Bubble}
                oysterunControlOutcome={oysterunProviderControlOutcome}
                oysterunSourceEventId={mEventId.startsWith('$') ? mEventId : undefined}
              />
            )}
          </Message>
        );
      },
      [MessageEvent.RoomMessageEncrypted]: (mEventId, mEvent, item, timelineSet, collapse) => {
        const reactionRelations = getEventReactions(timelineSet, mEventId);
        const reactions = reactionRelations && reactionRelations.getSortedAnnotationsByKey();
        const hasReactions = reactions && reactions.length > 0;
        const { replyEventId, threadRootId } = mEvent;
        const highlighted = focusItem?.index === item && focusItem.highlight;

        return (
          <Message
            key={mEvent.getId()}
            data-message-item={item}
            data-message-id={mEventId}
            room={room}
            mEvent={mEvent}
            messageSpacing={messageSpacing}
            messageLayout={messageLayout}
            collapse={collapse}
            highlight={highlighted}
            edit={OYSTERUN_ROUTE_C_PHASE1_EDIT_ENABLED && editId === mEventId}
            canDelete={
              routeCChatShell
                ? false
                : canRedact || (canDeleteOwn && mEvent.getSender() === mx.getUserId())
            }
            canSendReaction={routeCChatShell ? false : canSendReaction}
            canPinEvent={canPinEvent}
            imagePackRooms={imagePackRooms}
            relations={routeCChatShell ? undefined : hasReactions ? reactionRelations : undefined}
            onUserClick={handleUserClick}
            onReplyClick={handleReplyClick}
            onReactionToggle={handleReactionToggle}
            onEditId={OYSTERUN_ROUTE_C_PHASE1_EDIT_ENABLED ? handleEdit : undefined}
            reply={
              replyEventId && (
                <Reply
                  room={room}
                  timelineSet={timelineSet}
                  replyEventId={replyEventId}
                  threadRootId={threadRootId}
                  onClick={handleOpenReply}
                  getMemberPowerTag={getMemberPowerTag}
                  accessibleTagColors={accessiblePowerTagColors}
                  legacyUsernameColor={legacyUsernameColor || direct}
                />
              )
            }
            reactions={
              !routeCChatShell &&
              reactionRelations && (
                <Reactions
                  style={{ marginTop: config.space.S200 }}
                  room={room}
                  relations={reactionRelations}
                  mEventId={mEventId}
                  canSendReaction={routeCChatShell ? false : canSendReaction}
                  onReactionToggle={handleReactionToggle}
                />
              )
            }
            hideReadReceipts={hideActivity}
            showDeveloperTools={showDeveloperTools}
            memberPowerTag={getMemberPowerTag(mEvent.getSender() ?? '')}
            accessibleTagColors={accessiblePowerTagColors}
            legacyUsernameColor={legacyUsernameColor || direct}
            hour24Clock={hour24Clock}
            dateFormatString={dateFormatString}
          >
            <EncryptedContent mEvent={mEvent}>
              {() => {
                if (mEvent.isRedacted()) return <RedactedContent />;
                if (mEvent.getType() === MessageEvent.Sticker)
                  return (
                    <MSticker
                      content={mEvent.getContent()}
                      renderImageContent={(props) => (
                        <ImageContent
                          {...props}
                          autoPlay={mediaAutoLoad}
                          renderImage={(p) => <Image {...p} loading="lazy" />}
                          renderViewer={(p) => <ImageViewer {...p} />}
                        />
                      )}
                    />
                  );
                if (mEvent.getType() === MessageEvent.RoomMessage) {
                  const editedEvent = getEditedEvent(mEventId, mEvent, timelineSet);
                  const getContent = (() =>
                    editedEvent?.getContent()['m.new_content'] ??
                    mEvent.getContent()) as GetContentCallback;

                  const senderId = mEvent.getSender() ?? '';
                  const senderDisplayName =
                    getMemberDisplayName(room, senderId) ?? getMxIdLocalPart(senderId) ?? senderId;
                  const oysterunProviderControlOutcome = getOysterunProviderControlOutcomeForEvent(
                    mEvent,
                    oysterunProviderControlOutcomesByRequestId,
                  );
                  return (
                    <RenderMessageContent
                      displayName={senderDisplayName}
                      msgType={mEvent.getContent().msgtype ?? ''}
                      ts={mEvent.getTs()}
                      edited={!!editedEvent}
                      getContent={getContent}
                      mediaAutoLoad={mediaAutoLoad}
                            htmlReactParserOptions={htmlReactParserOptions}
                      linkifyOpts={linkifyOpts}
                      outlineAttachment={messageLayout === MessageLayout.Bubble}
                      oysterunControlOutcome={oysterunProviderControlOutcome}
                      oysterunSourceEventId={mEventId.startsWith('$') ? mEventId : undefined}
                    />
                  );
                }
                if (mEvent.getType() === MessageEvent.RoomMessageEncrypted)
                  return (
                    <Text>
                      <MessageNotDecryptedContent />
                    </Text>
                  );
                return (
                  <Text>
                    <MessageUnsupportedContent />
                  </Text>
                );
              }}
            </EncryptedContent>
          </Message>
        );
      },
      [MessageEvent.Sticker]: (mEventId, mEvent, item, timelineSet, collapse) => {
        const reactionRelations = getEventReactions(timelineSet, mEventId);
        const reactions = reactionRelations && reactionRelations.getSortedAnnotationsByKey();
        const hasReactions = reactions && reactions.length > 0;
        const highlighted = focusItem?.index === item && focusItem.highlight;

        return (
          <Message
            key={mEvent.getId()}
            data-message-item={item}
            data-message-id={mEventId}
            room={room}
            mEvent={mEvent}
            messageSpacing={messageSpacing}
            messageLayout={messageLayout}
            collapse={collapse}
            highlight={highlighted}
            canDelete={
              routeCChatShell
                ? false
                : canRedact || (canDeleteOwn && mEvent.getSender() === mx.getUserId())
            }
            canSendReaction={routeCChatShell ? false : canSendReaction}
            canPinEvent={canPinEvent}
            imagePackRooms={imagePackRooms}
            relations={routeCChatShell ? undefined : hasReactions ? reactionRelations : undefined}
            onUserClick={handleUserClick}
            onReplyClick={handleReplyClick}
            onReactionToggle={handleReactionToggle}
            reactions={
              !routeCChatShell &&
              reactionRelations && (
                <Reactions
                  style={{ marginTop: config.space.S200 }}
                  room={room}
                  relations={reactionRelations}
                  mEventId={mEventId}
                  canSendReaction={routeCChatShell ? false : canSendReaction}
                  onReactionToggle={handleReactionToggle}
                />
              )
            }
            hideReadReceipts={hideActivity}
            showDeveloperTools={showDeveloperTools}
            memberPowerTag={getMemberPowerTag(mEvent.getSender() ?? '')}
            accessibleTagColors={accessiblePowerTagColors}
            legacyUsernameColor={legacyUsernameColor || direct}
            hour24Clock={hour24Clock}
            dateFormatString={dateFormatString}
          >
            {mEvent.isRedacted() ? (
              <RedactedContent reason={mEvent.getUnsigned().redacted_because?.content.reason} />
            ) : (
              <MSticker
                content={mEvent.getContent()}
                renderImageContent={(props) => (
                  <ImageContent
                    {...props}
                    autoPlay={mediaAutoLoad}
                    renderImage={(p) => <Image {...p} loading="lazy" />}
                    renderViewer={(p) => <ImageViewer {...p} />}
                  />
                )}
              />
            )}
          </Message>
        );
      },
      [StateEvent.RoomMember]: (mEventId, mEvent, item) => {
        const membershipChanged = isMembershipChanged(mEvent);
        if (membershipChanged && hideMembershipEvents) return null;
        if (!membershipChanged && hideNickAvatarEvents) return null;

        const highlighted = focusItem?.index === item && focusItem.highlight;
        const parsed = parseMemberEvent(mEvent);

        const timeJSX = (
          <Time
            ts={mEvent.getTs()}
            compact={messageLayout === MessageLayout.Compact}
            hour24Clock={hour24Clock}
            dateFormatString={dateFormatString}
          />
        );

        return (
          <Event
            key={mEvent.getId()}
            data-message-item={item}
            data-message-id={mEventId}
            room={room}
            mEvent={mEvent}
            highlight={highlighted}
            messageSpacing={messageSpacing}
            canDelete={routeCChatShell ? false : canRedact || mEvent.getSender() === mx.getUserId()}
            hideReadReceipts={hideActivity}
            showDeveloperTools={showDeveloperTools}
          >
            <EventContent
              messageLayout={messageLayout}
              time={timeJSX}
              iconSrc={parsed.icon}
              content={
                <Box grow="Yes" direction="Column">
                  <Text size="T300" priority="300">
                    {parsed.body}
                  </Text>
                </Box>
              }
            />
          </Event>
        );
      },
      [StateEvent.RoomName]: (mEventId, mEvent, item) => {
        const highlighted = focusItem?.index === item && focusItem.highlight;
        const senderId = mEvent.getSender() ?? '';
        const senderName = getMemberDisplayName(room, senderId) || getMxIdLocalPart(senderId);

        const timeJSX = (
          <Time
            ts={mEvent.getTs()}
            compact={messageLayout === MessageLayout.Compact}
            hour24Clock={hour24Clock}
            dateFormatString={dateFormatString}
          />
        );

        return (
          <Event
            key={mEvent.getId()}
            data-message-item={item}
            data-message-id={mEventId}
            room={room}
            mEvent={mEvent}
            highlight={highlighted}
            messageSpacing={messageSpacing}
            canDelete={routeCChatShell ? false : canRedact || mEvent.getSender() === mx.getUserId()}
            hideReadReceipts={hideActivity}
            showDeveloperTools={showDeveloperTools}
          >
            <EventContent
              messageLayout={messageLayout}
              time={timeJSX}
              iconSrc={Icons.Hash}
              content={
                <Box grow="Yes" direction="Column">
                  <Text size="T300" priority="300">
                    <b>{senderName}</b>
                    {t('Organisms.RoomCommon.changed_room_name')}
                  </Text>
                </Box>
              }
            />
          </Event>
        );
      },
      [StateEvent.RoomTopic]: (mEventId, mEvent, item) => {
        const highlighted = focusItem?.index === item && focusItem.highlight;
        const senderId = mEvent.getSender() ?? '';
        const senderName = getMemberDisplayName(room, senderId) || getMxIdLocalPart(senderId);

        const timeJSX = (
          <Time
            ts={mEvent.getTs()}
            compact={messageLayout === MessageLayout.Compact}
            hour24Clock={hour24Clock}
            dateFormatString={dateFormatString}
          />
        );

        return (
          <Event
            key={mEvent.getId()}
            data-message-item={item}
            data-message-id={mEventId}
            room={room}
            mEvent={mEvent}
            highlight={highlighted}
            messageSpacing={messageSpacing}
            canDelete={routeCChatShell ? false : canRedact || mEvent.getSender() === mx.getUserId()}
            hideReadReceipts={hideActivity}
            showDeveloperTools={showDeveloperTools}
          >
            <EventContent
              messageLayout={messageLayout}
              time={timeJSX}
              iconSrc={Icons.Hash}
              content={
                <Box grow="Yes" direction="Column">
                  <Text size="T300" priority="300">
                    <b>{senderName}</b>
                    {' changed room topic'}
                  </Text>
                </Box>
              }
            />
          </Event>
        );
      },
      [StateEvent.RoomAvatar]: (mEventId, mEvent, item) => {
        const highlighted = focusItem?.index === item && focusItem.highlight;
        const senderId = mEvent.getSender() ?? '';
        const senderName = getMemberDisplayName(room, senderId) || getMxIdLocalPart(senderId);

        const timeJSX = (
          <Time
            ts={mEvent.getTs()}
            compact={messageLayout === MessageLayout.Compact}
            hour24Clock={hour24Clock}
            dateFormatString={dateFormatString}
          />
        );

        return (
          <Event
            key={mEvent.getId()}
            data-message-item={item}
            data-message-id={mEventId}
            room={room}
            mEvent={mEvent}
            highlight={highlighted}
            messageSpacing={messageSpacing}
            canDelete={routeCChatShell ? false : canRedact || mEvent.getSender() === mx.getUserId()}
            hideReadReceipts={hideActivity}
            showDeveloperTools={showDeveloperTools}
          >
            <EventContent
              messageLayout={messageLayout}
              time={timeJSX}
              iconSrc={Icons.Hash}
              content={
                <Box grow="Yes" direction="Column">
                  <Text size="T300" priority="300">
                    <b>{senderName}</b>
                    {' changed room avatar'}
                  </Text>
                </Box>
              }
            />
          </Event>
        );
      },
      [StateEvent.GroupCallMemberPrefix]: (mEventId, mEvent, item) => {
        const highlighted = focusItem?.index === item && focusItem.highlight;
        const senderId = mEvent.getSender() ?? '';
        const senderName = getMemberDisplayName(room, senderId) || getMxIdLocalPart(senderId);

        const content = mEvent.getContent<SessionMembershipData>();
        const prevContent = mEvent.getPrevContent();

        const callJoined = content.application;
        if (callJoined && 'application' in prevContent) {
          return null;
        }

        const timeJSX = (
          <Time
            ts={mEvent.getTs()}
            compact={messageLayout === MessageLayout.Compact}
            hour24Clock={hour24Clock}
            dateFormatString={dateFormatString}
          />
        );

        return (
          <Event
            key={mEvent.getId()}
            data-message-item={item}
            data-message-id={mEventId}
            room={room}
            mEvent={mEvent}
            highlight={highlighted}
            messageSpacing={messageSpacing}
            canDelete={routeCChatShell ? false : canRedact || mEvent.getSender() === mx.getUserId()}
            hideReadReceipts={hideActivity}
            showDeveloperTools={showDeveloperTools}
          >
            <EventContent
              messageLayout={messageLayout}
              time={timeJSX}
              iconSrc={callJoined ? Icons.Phone : Icons.PhoneDown}
              content={
                <Box grow="Yes" direction="Column">
                  <Text size="T300" priority="300">
                    <b>{senderName}</b>
                    {callJoined ? ' joined the call' : ' ended the call'}
                  </Text>
                </Box>
              }
            />
          </Event>
        );
      },
    },
    (mEventId, mEvent, item) => {
      if (!showHiddenEvents) return null;
      const highlighted = focusItem?.index === item && focusItem.highlight;
      const senderId = mEvent.getSender() ?? '';
      const senderName = getMemberDisplayName(room, senderId) || getMxIdLocalPart(senderId);

      const timeJSX = (
        <Time
          ts={mEvent.getTs()}
          compact={messageLayout === MessageLayout.Compact}
          hour24Clock={hour24Clock}
          dateFormatString={dateFormatString}
        />
      );

      return (
        <Event
          key={mEvent.getId()}
          data-message-item={item}
          data-message-id={mEventId}
          room={room}
          mEvent={mEvent}
          highlight={highlighted}
          messageSpacing={messageSpacing}
          canDelete={routeCChatShell ? false : canRedact || mEvent.getSender() === mx.getUserId()}
          hideReadReceipts={hideActivity}
          showDeveloperTools={showDeveloperTools}
        >
          <EventContent
            messageLayout={messageLayout}
            time={timeJSX}
            iconSrc={Icons.Code}
            content={
              <Box grow="Yes" direction="Column">
                <Text size="T300" priority="300">
                  <b>{senderName}</b>
                  {' sent '}
                  <code className={customHtmlCss.Code}>{mEvent.getType()}</code>
                  {' state event'}
                </Text>
              </Box>
            }
          />
        </Event>
      );
    },
    (mEventId, mEvent, item) => {
      if (!showHiddenEvents) return null;
      if (Object.keys(mEvent.getContent()).length === 0) return null;
      if (mEvent.getRelation()) return null;
      if (mEvent.isRedaction()) return null;

      const highlighted = focusItem?.index === item && focusItem.highlight;
      const senderId = mEvent.getSender() ?? '';
      const senderName = getMemberDisplayName(room, senderId) || getMxIdLocalPart(senderId);

      const timeJSX = (
        <Time
          ts={mEvent.getTs()}
          compact={messageLayout === MessageLayout.Compact}
          hour24Clock={hour24Clock}
          dateFormatString={dateFormatString}
        />
      );

      return (
        <Event
          key={mEvent.getId()}
          data-message-item={item}
          data-message-id={mEventId}
          room={room}
          mEvent={mEvent}
          highlight={highlighted}
          messageSpacing={messageSpacing}
          canDelete={routeCChatShell ? false : canRedact || mEvent.getSender() === mx.getUserId()}
          hideReadReceipts={hideActivity}
          showDeveloperTools={showDeveloperTools}
        >
          <EventContent
            messageLayout={messageLayout}
            time={timeJSX}
            iconSrc={Icons.Code}
            content={
              <Box grow="Yes" direction="Column">
                <Text size="T300" priority="300">
                  <b>{senderName}</b>
                  {' sent '}
                  <code className={customHtmlCss.Code}>{mEvent.getType()}</code>
                  {' event'}
                </Text>
              </Box>
            }
          />
        </Event>
      );
    },
  );

  let previousEvent: MatrixEvent | undefined;
  let previousEventRendered = false;
  let newMessagesDivider = false;
  let dayDivider = false;
  const renderRawTimelineEvent = (rawEventIndex: number) => {
    const [eventTimeline, baseIndex] = getTimelineAndBaseIndex(
      timeline.linkedTimelines,
      rawEventIndex,
    );
    if (!eventTimeline) return null;
    const timelineSet = eventTimeline.getTimelineSet();
    const mEvent = getTimelineEvent(
      eventTimeline,
      getTimelineRelativeIndex(rawEventIndex, baseIndex),
    );
    const mEventId = mEvent?.getId();
    if (!mEvent || !mEventId) return null;

    const eventSender = mEvent.getSender();
    if (eventSender && ignoredUsersSet.has(eventSender)) return null;
    if (mEvent.isRedacted() && !showHiddenEvents) return null;
    if (routeCChatShell && isOysterunProviderCompletionMarkerContent(mEvent.getContent())) {
      return null;
    }
    if (
      routeCChatShell &&
      mEvent.getType() === MessageEvent.RoomMessage &&
      isOysterunReplacedTerminalStart(
        getOysterunEventSemanticPayload(mEvent),
        oysterunFinishedTerminalExecIds
      )
    ) {
      return null;
    }

    if (!newMessagesDivider && readUptoEventIdRef.current) {
      newMessagesDivider = previousEvent?.getId() === readUptoEventIdRef.current;
    }
    if (!dayDivider) {
      dayDivider = previousEvent ? !inSameDay(previousEvent.getTs(), mEvent.getTs()) : false;
    }

    const collapsed =
      previousEventRendered &&
      !dayDivider &&
      (!newMessagesDivider || eventSender === mx.getUserId()) &&
      previousEvent !== undefined &&
      previousEvent.getSender() === eventSender &&
      previousEvent.getType() === mEvent.getType() &&
      minuteDifference(previousEvent.getTs(), mEvent.getTs()) < 2;

    const eventJSX = reactionOrEditEvent(mEvent)
      ? null
      : renderMatrixEvent(
          mEvent.getType(),
          typeof mEvent.getStateKey() === 'string',
          mEventId,
          mEvent,
          rawEventIndex,
          timelineSet,
          collapsed,
        );
    previousEvent = mEvent;
    previousEventRendered = Boolean(eventJSX);

    const newMessagesDividerJSX =
      newMessagesDivider && eventJSX && eventSender !== mx.getUserId() ? (
        <MessageBase space={messageSpacing}>
          <TimelineDivider style={{ color: color.Success.Main }} variant="Inherit">
            <Badge as="span" size="500" variant="Success" fill="Solid" radii="300">
              <Text size="L400">New Messages</Text>
            </Badge>
          </TimelineDivider>
        </MessageBase>
      ) : null;
    const dayDividerJSX =
      dayDivider && eventJSX ? (
        <MessageBase space={messageSpacing}>
          <TimelineDivider variant="Surface">
            <Badge as="span" size="500" variant="Secondary" fill="None" radii="300">
              <Text size="L400">
                {(() => {
                  if (today(mEvent.getTs())) return 'Today';
                  if (yesterday(mEvent.getTs())) return 'Yesterday';
                  return timeDayMonthYear(mEvent.getTs());
                })()}
              </Text>
            </Badge>
          </TimelineDivider>
        </MessageBase>
      ) : null;

    if (eventJSX && (newMessagesDividerJSX || dayDividerJSX)) {
      if (newMessagesDividerJSX) newMessagesDivider = false;
      if (dayDividerJSX) dayDivider = false;
      return (
        <React.Fragment key={messageRenderKey(mEvent, routeCChatShell && mEvent.getType() === MessageEvent.RoomMessage)}>
          {newMessagesDividerJSX}
          {dayDividerJSX}
          {eventJSX}
        </React.Fragment>
      );
    }

    return eventJSX;
  };

  const routeCHostOwnerPreviousEventId =
    routeCHostOwnerNeighborState.response?.previous?.event_id ?? '';
  const routeCHostOwnerNextEventId = routeCHostOwnerNeighborState.response?.next?.event_id ?? '';
  const routeCHostOwnerNeighborResponse = routeCHostOwnerNeighborState.response;
  const routeCHostOwnerNeighborProof = routeCHostOwnerNeighborResponse?.proof;
  const routeCHostOwnerPreviousDisabledReason = getRouteCHostOwnerNeighborDisabledReason(
    routeCHostOwnerNeighborResponse,
    'previous',
    routeCHostOwnerNeighborState.loading,
    routeCHostOwnerNeighborState.disabledReason,
  );
  const routeCHostOwnerNextDisabledReason = getRouteCHostOwnerNeighborDisabledReason(
    routeCHostOwnerNeighborResponse,
    'next',
    routeCHostOwnerNeighborState.loading,
    routeCHostOwnerNeighborState.disabledReason,
  );
  const routeCHostOwnerPreviousTitle = getRouteCHostOwnerNeighborTitle({
    direction: 'previous',
    disabledReason: routeCHostOwnerPreviousDisabledReason,
  });
  const routeCHostOwnerNextTitle = getRouteCHostOwnerNeighborTitle({
    direction: 'next',
    disabledReason: routeCHostOwnerNextDisabledReason,
  });
  const routeCHostOwnerNeighborControlsVisible = routeCChatShell && eventsLength > 0;
  const routeCHostOwnerLookupState = routeCHostOwnerNeighborState.loading
    ? 'loading'
    : routeCHostOwnerNeighborState.error
      ? 'error'
      : routeCHostOwnerNeighborState.response
        ? 'ready'
        : 'idle';
  const keyboardMenuReturnFocusRef = useRef<HTMLElement>();
  const messageFocusFollowerGenerationRef = useRef(0);
  const messageKeyboardBackfillRef = useRef(false);
  const messagePointerTypeRef = useRef('');

  const focusOysterunMessage = useCallback((message: HTMLElement | undefined, ensureVisible = true) => {
    if (!message) return false;
    message.setAttribute(OYSTERUN_MESSAGE_KEYBOARD_FOCUS_ATTRIBUTE, 'true');
    message.focus({ preventScroll: true });
    if (ensureVisible) message.scrollIntoView({ block: 'nearest' });
    return document.activeElement === message;
  }, []);

  const focusOysterunMessageWhenDrawn = useCallback(
    (
      findTarget: () => HTMLElement | undefined,
      findFallback: () => HTMLElement | undefined,
    ) => {
      const generation = ++messageFocusFollowerGenerationRef.current;
      const deadline = performance.now() + OYSTERUN_MESSAGE_FOCUS_FOLLOWER_MS;
      const followerOwnedElements = new Set<Element>();
      if (isOysterunMessageFocusTarget(document.activeElement)) {
        followerOwnedElements.add(document.activeElement);
      }
      let lastFocusedTarget: HTMLElement | undefined;
      let stableFocusedFrames = 0;
      const attempt = () => {
        if (generation !== messageFocusFollowerGenerationRef.current) return;
        if (
          !shouldContinueOysterunMessageFocusFollower(
            document.activeElement,
            document.body,
            followerOwnedElements,
          )
        ) {
          return;
        }
        const target = findTarget();
        if (target && focusOysterunMessage(target)) {
          followerOwnedElements.add(target);
          if (target === lastFocusedTarget && target.isConnected) {
            stableFocusedFrames += 1;
          } else {
            lastFocusedTarget = target;
            stableFocusedFrames = 1;
          }
          // A virtualized window can briefly draw and focus the requested message,
          // then replace that node on the next layout pass. Keep following the
          // requested event until its DOM node and focus have both settled.
          if (stableFocusedFrames >= 4) return;
        } else {
          lastFocusedTarget = undefined;
          stableFocusedFrames = 0;
        }
        if (performance.now() >= deadline) {
          if (
            shouldContinueOysterunMessageFocusFollower(
              document.activeElement,
              document.body,
              followerOwnedElements,
            )
          ) {
            focusOysterunMessage(findFallback());
          }
          return;
        }
        window.requestAnimationFrame(attempt);
      };
      attempt();
    },
    [focusOysterunMessage],
  );

  useEffect(() => {
    if (!routeCChatShell) return undefined;
    const clearOnBlur = (event: FocusEvent) => {
      // Leaving the window keeps the element active, and focus comes back to it.
      if (event.target === document.activeElement) return;
      if (event.target instanceof HTMLElement) {
        event.target.removeAttribute(OYSTERUN_MESSAGE_KEYBOARD_FOCUS_ATTRIBUTE);
      }
    };
    const leaveKeyboardFocus = (event: PointerEvent) => {
      // A click on the page background leaves focus on body, which the follower cannot tell apart.
      messagePointerTypeRef.current = event.pointerType;
      messageFocusFollowerGenerationRef.current += 1;
      document.activeElement?.removeAttribute(OYSTERUN_MESSAGE_KEYBOARD_FOCUS_ATTRIBUTE);
    };
    const focusPointerClickedMessage = (event: MouseEvent) => {
      const target = event.target;
      // WebKit reports a finger pointerdown as touch, then synthesizes its click
      // as mouse. The pointerdown is authoritative when this click has one.
      const pointerType =
        messagePointerTypeRef.current ||
        (event instanceof PointerEvent ? event.pointerType : '');
      messagePointerTypeRef.current = '';
      // Let links and buttons complete their click first, then make the message
      // the keyboard-navigation origin without changing the existing action.
      // Chrome also collapses an existing Range after click dispatch, so read
      // the selection in this deferred step rather than during capture.
      window.setTimeout(() => {
        const message = getOysterunPointerFocusMessage(
          target,
          pointerType,
          window.getSelection()?.type,
        );
        if (message?.isConnected) focusOysterunMessage(message, false);
      }, 0);
    };
    document.addEventListener('focusout', clearOnBlur, true);
    document.addEventListener('pointerdown', leaveKeyboardFocus, true);
    document.addEventListener('click', focusPointerClickedMessage, true);
    return () => {
      document.removeEventListener('focusout', clearOnBlur, true);
      document.removeEventListener('pointerdown', leaveKeyboardFocus, true);
      document.removeEventListener('click', focusPointerClickedMessage, true);
    };
  }, [focusOysterunMessage, routeCChatShell]);

  useLayoutEffect(() => {
    if (!routeCChatShell) return;
    const root = scrollRef.current;
    if (!root) return;
    root.querySelectorAll<HTMLElement>('[data-message-item]').forEach((message) => {
      message.tabIndex = -1;
      message.setAttribute('data-oysterun-message-focusable', 'true');
      message.setAttribute('role', 'group');
      if (!message.getAttribute('aria-label')) message.setAttribute('aria-label', 'Chat message');
    });
  }, [eventsLength, routeCChatShell, timeline.range.end, timeline.range.start]);

  useEffect(() => {
    if (!routeCChatShell) return undefined;
    const focusMessages = () => {
      const root = scrollRef.current;
      if (!root) return;
      const messages = getOysterunFocusableMessages(root);
      focusOysterunMessage(getOysterunLastVisibleMessage(messages, root) ?? messages.at(-1));
    };
    const jumpLatest = () => handleJumpToLatest();
    window.addEventListener(OYSTERUN_FOCUS_MESSAGES_EVENT, focusMessages);
    window.addEventListener(OYSTERUN_JUMP_TO_LATEST_EVENT, jumpLatest);
    return () => {
      window.removeEventListener(OYSTERUN_FOCUS_MESSAGES_EVENT, focusMessages);
      window.removeEventListener(OYSTERUN_JUMP_TO_LATEST_EVENT, jumpLatest);
    };
  }, [focusOysterunMessage, handleJumpToLatest, routeCChatShell]);

  useEffect(() => {
    if (!routeCChatShell) return undefined;
    const preserveKeyboardMenuScroll = (event: KeyboardEvent) => {
      if (
        event.key !== 'ArrowDown' &&
        event.key !== 'ArrowUp' &&
        event.key !== 'Home' &&
        event.key !== 'End'
      ) {
        return;
      }
      if (!isOysterunMessageMenuOpen()) return;
      const root = scrollRef.current;
      if (root) holdOysterunTimelineScrollPosition(root);
    };
    const handleMessageKey = (event: KeyboardEvent) => {
      const focused = document.activeElement;
      if (!isOysterunMessageFocusTarget(focused) || !scrollRef.current?.contains(focused)) return;
      if (shouldHandleOysterunTimelinePageKey(event)) {
        if (
          isOysterunMessageMenuOpen() ||
          document.querySelector('[data-testid="oysterun-shortcut-palette"]')
        ) {
          return;
        }
        const root = scrollRef.current;
        const direction = event.key === 'j' ? 'down' : 'up';
        const nextScrollTop = getOysterunTimelinePageScrollTop(
          root.scrollTop,
          root.scrollHeight,
          root.clientHeight,
          direction,
        );
        const reachedOlderEdge = direction === 'up' && nextScrollTop === 0 && canPaginateBack;
        if (nextScrollTop === root.scrollTop && !reachedOlderEdge) return;
        event.preventDefault();
        event.stopPropagation();
        root.scrollTo({ top: nextScrollTop, behavior: 'instant' });
        window.requestAnimationFrame(() => {
          const messages = getOysterunFocusableMessages(root);
          focusOysterunMessage(
            getOysterunPageScrollFocusMessage(messages, root, direction),
            false,
          );
        });
        if (reachedOlderEdge && !messageKeyboardBackfillRef.current) {
          messageKeyboardBackfillRef.current = true;
          void handlePaginatorEnd(true).finally(() => {
            messageKeyboardBackfillRef.current = false;
          });
        }
        return;
      }
      if (
        (event.key === 'Enter' || event.key === ' ') &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        keyboardMenuReturnFocusRef.current = focused;
        // A second Enter or Space closes this message's open menu; the focus stays on the message, without a scroll.
        const eventId = focused.getAttribute('data-message-id');
        if (eventId && isOysterunMessageMenuOpenFor(eventId)) {
          requestOysterunMessageMenuClose(eventId);
          return;
        }
        openOysterunFocusedMessageMenu(focused, scrollRef.current);
        return;
      }
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      const applePlatform = /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
      const primary = applePlatform ? event.metaKey : event.ctrlKey;
      if (primary && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'ArrowDown') {
          void handleJumpToLatest().then(() => {
            focusOysterunMessageWhenDrawn(
              () => {
                const root = scrollRef.current;
                const content = root?.querySelector<HTMLElement>(
                  '[data-oysterun-routec-range-at-end="true"]',
                );
                if (!content || !root) return undefined;
                const drawn = getOysterunFocusableMessages(root);
                return getOysterunLastVisibleMessage(drawn, root) ?? drawn.at(-1);
              },
              () => getOysterunFocusableMessages(scrollRef.current ?? document).at(-1),
            );
          });
        } else {
          void getOysterunFirstMessageEventId().then((targetEventId) => {
            if (!targetEventId) return;
            void handleOpenEvent(targetEventId).then(() => {
              focusOysterunMessageWhenDrawn(
                () =>
                  scrollRef.current?.querySelector<HTMLElement>(
                    `[data-message-id="${CSS.escape(targetEventId)}"]`,
                  ),
                () => getOysterunFocusableMessages(scrollRef.current ?? document).at(0),
              );
            });
          });
        }
        return;
      }
      if (event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      event.stopPropagation();
      const direction = event.key === 'ArrowUp' ? 'previous' : 'next';
      if (event.altKey) {
        if (routeCHostOwnerNeighborState.loading) return;
        void handleRouteCHostOwnerNeighborNavigation(direction, true).then((targetEventId) => {
          if (!targetEventId) return;
          const eventTimeline = getEventTimeline(room, targetEventId);
          const targetItem =
            eventTimeline &&
            getEventIdAbsoluteIndex(timeline.linkedTimelines, eventTimeline, targetEventId);
          focusOysterunMessageWhenDrawn(
            () =>
              scrollRef.current?.querySelector<HTMLElement>(
                `[data-message-id="${CSS.escape(targetEventId)}"]`,
              ),
            () => {
              const drawn = getOysterunFocusableMessages(scrollRef.current ?? document);
              if (typeof targetItem !== 'number') return drawn.at(direction === 'previous' ? 0 : -1);
              return drawn.reduce<HTMLElement | undefined>((nearest, message) => {
                const item = Number(message.getAttribute('data-message-item'));
                const nearestItem = Number(nearest?.getAttribute('data-message-item'));
                return !nearest || Math.abs(item - targetItem) < Math.abs(nearestItem - targetItem)
                  ? message
                  : nearest;
              }, undefined);
            },
          );
        });
        return;
      }
      const currentEventId = focused.getAttribute('data-message-id') ?? '';
      const currentEventTimeline = currentEventId ? getEventTimeline(room, currentEventId) : undefined;
      const currentItem =
        (currentEventTimeline &&
          getEventIdAbsoluteIndex(timeline.linkedTimelines, currentEventTimeline, currentEventId)) ??
        Number(focused.getAttribute('data-message-item'));
      const itemStep = direction === 'previous' ? -1 : 1;
      let targetItem = currentItem + itemStep;
      let targetEventId: string | undefined;
      while (targetItem >= 0 && targetItem < eventsLength) {
        const candidate = getRouteCRawTimelineEventAtIndex(timeline.linkedTimelines, targetItem);
        if (
          candidate &&
          (candidate.getType() === MessageEvent.RoomMessage ||
            candidate.getType() === MessageEvent.RoomMessageEncrypted) &&
          isRouteCProductVisibleTimelineEvent(candidate, {
            ignoredUsersSet,
            showHiddenEvents,
            hideMembershipEvents,
            hideNickAvatarEvents,
          })
        ) {
          targetEventId = candidate.getId();
          break;
        }
        targetItem += itemStep;
      }
      const drawnTarget = targetEventId
        ? scrollRef.current.querySelector<HTMLElement>(
            `[data-message-id="${CSS.escape(targetEventId)}"]`,
          )
        : undefined;
      if (drawnTarget) {
        focusOysterunMessage(drawnTarget);
        if (
          direction === 'previous' &&
          timeline.range.start === 0 &&
          canPaginateBack &&
          targetItem <= 10 &&
          !messageKeyboardBackfillRef.current
        ) {
          // Start the remote page before keyboard focus reaches the loaded edge.
          // The current event remains the anchor while the older page is inserted,
          // so a 120 ms key cadence never has to wait on the network at item zero.
          messageKeyboardBackfillRef.current = true;
          void handlePaginatorEnd(true).finally(() => {
            messageKeyboardBackfillRef.current = false;
          });
        }
        return;
      }
      const focusPagedNeighbor = () =>
        focusOysterunMessageWhenDrawn(
          () => {
            const root = scrollRef.current;
            if (!root) return undefined;
            if (targetEventId) {
              return root.querySelector<HTMLElement>(
                `[data-message-id="${CSS.escape(targetEventId)}"]`,
              );
            }
            const shownTimeline = shownTimelineRef.current;
            const shownCurrentTimeline = getEventTimeline(room, currentEventId);
            const shownCurrentItem =
              shownCurrentTimeline &&
              getEventIdAbsoluteIndex(
                shownTimeline.linkedTimelines,
                shownCurrentTimeline,
                currentEventId,
              );
            if (typeof shownCurrentItem !== 'number') return undefined;
            const pagedMessages = getOysterunFocusableMessages(root);
            const target = direction === 'previous'
              ? pagedMessages
                  .filter(
                    (message) =>
                      Number(message.getAttribute('data-message-item')) < shownCurrentItem,
                  )
                  .at(-1)
              : pagedMessages.find(
                  (message) =>
                    Number(message.getAttribute('data-message-item')) > shownCurrentItem,
                );
            targetEventId = target?.getAttribute('data-message-id') ?? undefined;
            return target;
          },
          () =>
            scrollRef.current?.querySelector<HTMLElement>(
              `[data-message-id="${CSS.escape(currentEventId)}"]`,
            ) ?? (focused.isConnected ? focused : undefined),
        );
      if (targetEventId && targetItem >= 0 && targetItem < eventsLength) {
        scrollToItem(targetItem, { behavior: 'instant', align: 'center' });
        focusPagedNeighbor();
        return;
      }
      void handlePaginatorEnd(direction === 'previous').then(focusPagedNeighbor);
    };
    const restoreMessageFocus = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !keyboardMenuReturnFocusRef.current) return;
      const target = keyboardMenuReturnFocusRef.current;
      keyboardMenuReturnFocusRef.current = undefined;
      window.setTimeout(() => {
        const root = scrollRef.current;
        focusOysterunMessage(target, !root || !isOysterunMessagePartlyVisible(target, root));
      }, 0);
    };
    const handleMessageMenuClosed = (event: Event) => {
      const target = keyboardMenuReturnFocusRef.current;
      if (!target) return;
      const eventId = (event as CustomEvent<{ eventId?: string }>).detail?.eventId;
      if (eventId && target.getAttribute('data-message-id') !== eventId) return;
      keyboardMenuReturnFocusRef.current = undefined;
      window.setTimeout(() => {
        const root = scrollRef.current;
        focusOysterunMessage(target, !root || !isOysterunMessagePartlyVisible(target, root));
      }, 0);
    };
    window.addEventListener('keydown', preserveKeyboardMenuScroll, true);
    document.addEventListener('keydown', handleMessageKey, true);
    document.addEventListener('keydown', restoreMessageFocus, true);
    window.addEventListener(OYSTERUN_MESSAGE_MENU_CLOSED_EVENT, handleMessageMenuClosed);
    return () => {
      window.removeEventListener('keydown', preserveKeyboardMenuScroll, true);
      document.removeEventListener('keydown', handleMessageKey, true);
      document.removeEventListener('keydown', restoreMessageFocus, true);
      window.removeEventListener(OYSTERUN_MESSAGE_MENU_CLOSED_EVENT, handleMessageMenuClosed);
    };
  }, [
    focusOysterunMessage,
    eventsLength,
    focusOysterunMessage,
    focusOysterunMessageWhenDrawn,
    handlePaginatorEnd,
    handleJumpToLatest,
    handleOpenEvent,
    handleRouteCHostOwnerNeighborNavigation,
    hideMembershipEvents,
    hideNickAvatarEvents,
    ignoredUsersSet,
    room,
    canPaginateBack,
    routeCChatShell,
    routeCHostOwnerNeighborState.loading,
    scrollToItem,
    showHiddenEvents,
    timeline.linkedTimelines,
    timeline.range.start,
  ]);

  // The loading rows above the oldest loaded message. P330 R2: when the start of history is reached they are
  // replaced by an empty block of the height they last had (their line widths are random, so a new copy can
  // differ), so the last page cannot move a reader at the top.
  // P456: keyed by the top of the range: a row drawn below must not remount them, or their random height moves the
  // reader while a finger is down.
  const renderBackPlaceholders = (anchorRef: (element: HTMLElement | null) => void) =>
    messageLayout === MessageLayout.Compact ? (
      <>
        <MessageBase>
          <CompactPlaceholder key={timeline.range.start} />
        </MessageBase>
        <MessageBase>
          <CompactPlaceholder key={timeline.range.start} />
        </MessageBase>
        <MessageBase>
          <CompactPlaceholder key={timeline.range.start} />
        </MessageBase>
        <MessageBase>
          <CompactPlaceholder key={timeline.range.start} />
        </MessageBase>
        <MessageBase ref={anchorRef}>
          <CompactPlaceholder key={timeline.range.start} />
        </MessageBase>
      </>
    ) : (
      <>
        <MessageBase>
          <DefaultPlaceholder key={timeline.range.start} />
        </MessageBase>
        <MessageBase>
          <DefaultPlaceholder key={timeline.range.start} />
        </MessageBase>
        <MessageBase ref={anchorRef}>
          <DefaultPlaceholder key={timeline.range.start} />
        </MessageBase>
      </>
    );
  const measureBackPlaceholders = (element: HTMLDivElement | null) => {
    if (element) backPlaceholderHeightRef.current = element.getBoundingClientRect().height;
  };
  const routeCHistoryStartSpacer =
    routeCChatShell &&
    !canPaginateBack &&
    rangeAtStart &&
    visibleEventIndexes.length > 0 &&
    !shouldShowRouteCEmptyComposerGuidance;
  if (!routeCHistoryStartSpacer) historyStartSpacerHeightRef.current = undefined;
  else if (historyStartSpacerHeightRef.current === undefined)
    historyStartSpacerHeightRef.current = backPlaceholderHeightRef.current;

  const floatingComposerFloatStyle = composerLayerRef
    ? { bottom: `calc(${FLOATING_COMPOSER_HEIGHT} + 12px)` }
    : undefined;

  return (
    <Box
      ref={timelineRootRef}
      grow="Yes"
      style={{
        position: 'relative',
        // P547: while the previous/next buttons float at the right edge, message times keep clear of them
        // (button 40px + gap); the buttons stay.
        ...(routeCHostOwnerNeighborControlsVisible
          ? ({ '--oysterun-timeline-float-nav-reserve': toRem(48) } as React.CSSProperties)
          : {}),
      }}
      {...buildOysterunTimelineRootProofAttributes(room.roomId)}
    >
      <Scroll
        ref={scrollRef}
        className={
          routeCIOSScrollBoundaryContainmentEnabled ? css.TimelineScrollBoundary : undefined
        }
        visibility="Hover"
        direction="Vertical"
        data-testid="oysterun-routec-timeline-scroll"
        data-oysterun-clean-session-testid="oysterun-clean-session-timeline-scroll"
        data-oysterun-routec-bottom-proof-surface="scroll_container"
        data-oysterun-clean-session-bottom-proof-surface="scroll_container"
        onScroll={handleTimelineScroll}
        data-oysterun-routec-bottom-pinned={String(atBottom)}
        data-oysterun-clean-session-bottom-pinned={String(atBottom)}
        data-oysterun-routec-at-bottom={String(atBottom)}
        data-oysterun-clean-session-at-bottom={String(atBottom)}
      >
        <Box
          ref={scrollContentRef}
          direction="Column"
          justifyContent="End"
          style={{
            minHeight: '100%',
            // P754: content wider than the screen never makes the timeline scroll sideways.
            overflowX: 'clip',
            padding: composerLayerRef
              ? `${config.space.S600} 0 calc(${FLOATING_COMPOSER_HEIGHT} + 24px)`
              : `${config.space.S600} 0`,
          }}
          data-testid="oysterun-routec-timeline-scroll-content"
          data-oysterun-clean-session-testid="oysterun-clean-session-timeline-scroll-content"
          data-oysterun-routec-bottom-proof-surface="scroll_content"
          data-oysterun-clean-session-bottom-proof-surface="scroll_content"
          data-oysterun-routec-live-timeline-linked={String(liveTimelineLinked)}
          data-oysterun-clean-session-live-timeline-linked={String(liveTimelineLinked)}
          data-oysterun-routec-range-at-end={String(rangeAtEnd)}
          data-oysterun-clean-session-range-at-end={String(rangeAtEnd)}
          data-oysterun-routec-display-range={`${timeline.range.start}-${timeline.range.end}`}
          data-oysterun-clean-session-display-range={`${timeline.range.start}-${timeline.range.end}`}
          data-oysterun-routec-display-items-length={String(eventsLength)}
          data-oysterun-clean-session-display-items-length={String(eventsLength)}
          data-oysterun-routec-raw-event-range={`${timeline.range.start}-${timeline.range.end}`}
          data-oysterun-routec-raw-event-count={String(eventsLength)}
          data-oysterun-routec-product-visible-event-count={String(routeCProductVisibleEventCount)}
          onClick={oysterunInlineLinkHandlers.onClick}
          onKeyDown={oysterunInlineLinkHandlers.onKeyDown}
        >
          {!routeCChatShell &&
            !canPaginateBack &&
            rangeAtStart &&
            visibleEventIndexes.length > 0 && (
              <div
                style={{
                  padding: `${config.space.S700} ${config.space.S400} ${config.space.S600} ${
                    messageLayout === MessageLayout.Compact ? config.space.S400 : toRem(64)
                  }`,
                }}
              >
                <RoomIntro room={room} />
              </div>
            )}
          {shouldShowRouteCEmptyComposerGuidance && (
            <RouteCEmptyComposerGuidance
              rawEventCount={eventsLength}
              rawEventRange={timeline.range}
              productVisibleEventCount={routeCProductVisibleEventCount}
            />
          )}
          {(canPaginateBack || !rangeAtStart) && (
            <div
              ref={measureBackPlaceholders}
              style={{ display: 'flex', flexDirection: 'column' }}
            >
              {renderBackPlaceholders(observeBackAnchor)}
            </div>
          )}
          {routeCHistoryStartSpacer && (
            <div
              aria-hidden
              ref={historyStartSpacerRef}
              style={{ height: historyStartSpacerHeightRef.current }}
              data-oysterun-routec-history-start-spacer="true"
            />
          )}

          {visibleEventIndexes.map(renderRawTimelineEvent)}


          {(!liveTimelineLinked || !rangeAtEnd) &&
            (messageLayout === MessageLayout.Compact ? (
              <>
                <MessageBase ref={observeFrontAnchor}>
                  <CompactPlaceholder key={visibleEventIndexes.length} />
                </MessageBase>
                <MessageBase>
                  <CompactPlaceholder key={visibleEventIndexes.length} />
                </MessageBase>
                <MessageBase>
                  <CompactPlaceholder key={visibleEventIndexes.length} />
                </MessageBase>
                <MessageBase>
                  <CompactPlaceholder key={visibleEventIndexes.length} />
                </MessageBase>
                <MessageBase>
                  <CompactPlaceholder key={visibleEventIndexes.length} />
                </MessageBase>
              </>
            ) : (
              <>
                <MessageBase ref={observeFrontAnchor}>
                  <DefaultPlaceholder key={visibleEventIndexes.length} />
                </MessageBase>
                <MessageBase>
                  <DefaultPlaceholder key={visibleEventIndexes.length} />
                </MessageBase>
                <MessageBase>
                  <DefaultPlaceholder key={visibleEventIndexes.length} />
                </MessageBase>
              </>
            ))}
          <span
            ref={atBottomAnchorRef}
            data-testid="oysterun-routec-timeline-bottom-anchor"
            data-oysterun-clean-session-testid="oysterun-clean-session-timeline-bottom-anchor"
            data-oysterun-routec-bottom-proof-surface="intersection_anchor"
            data-oysterun-clean-session-bottom-proof-surface="intersection_anchor"
            data-oysterun-routec-at-bottom={String(atBottom)}
            data-oysterun-clean-session-at-bottom={String(atBottom)}
          />
        </Box>
      </Scroll>
      {routeCHostOwnerNeighborControlsVisible && (
        <TimelineFloat
          position="BottomEnd"
          style={floatingComposerFloatStyle}
          direction="Column"
          data-testid="oysterun-routec-completed-message-neighbor-nav"
          data-oysterun-routec-completed-message-neighbor-nav="true"
          data-oysterun-routec-completed-message-neighbor-endpoint="/session/completed-message-neighbors"
          data-oysterun-routec-completed-message-neighbor-anchor-source={
            routeCHostOwnerNeighborAnchor.source
          }
          data-oysterun-routec-completed-message-neighbor-anchor-key={routeCHostOwnerNeighborAnchorKey}
          data-oysterun-routec-completed-message-neighbor-lookup-state={routeCHostOwnerLookupState}
          data-oysterun-routec-completed-message-neighbor-disabled-reason={
            routeCHostOwnerNeighborState.disabledReason ?? ''
          }
          data-oysterun-routec-completed-message-neighbor-error={
            routeCHostOwnerNeighborState.error ?? ''
          }
          data-oysterun-routec-completed-message-neighbor-truth="complete_message_notification_predicates"
          data-oysterun-routec-completed-message-neighbor-proof-schema={
            routeCHostOwnerNeighborProof?.schema_version ?? ''
          }
          data-oysterun-routec-completed-message-neighbor-lookup-strategy={
            routeCHostOwnerNeighborProof?.lookup_strategy ?? ''
          }
          data-oysterun-routec-completed-message-neighbor-index-version={
            routeCHostOwnerNeighborProof?.navigation_index_version ?? ''
          }
          data-oysterun-routec-completed-message-neighbor-previous-disabled-reason={
            routeCHostOwnerPreviousDisabledReason
          }
          data-oysterun-routec-completed-message-neighbor-next-disabled-reason={
            routeCHostOwnerNextDisabledReason
          }
          data-oysterun-routec-completed-message-neighbor-placement="right_bottom_above_composer"
          data-oysterun-routec-completed-message-neighbor-layout="vertical"
        >
          <button
            type="button"
            aria-label={routeCHostOwnerPreviousTitle}
            title={routeCHostOwnerPreviousTitle}
            disabled={routeCHostOwnerNeighborState.loading}
            onClick={() => handleRouteCHostOwnerNeighborNavigation('previous')}
            data-testid="oysterun-routec-completed-message-neighbor-previous"
            data-oysterun-routec-completed-message-neighbor-control="previous"
            data-oysterun-routec-completed-message-neighbor-target-event-id={
              routeCHostOwnerPreviousEventId
            }
            data-oysterun-routec-completed-message-neighbor-disabled-reason={
              routeCHostOwnerPreviousDisabledReason
            }
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              width: toRem(40),
              height: toRem(40),
              justifyContent: 'center',
              borderRadius: toRem(999),
              border: `1px solid ${color.SurfaceVariant.ContainerLine}`,
              background: color.SurfaceVariant.Container,
              color: color.SurfaceVariant.OnContainer,
              padding: 0,
              cursor: routeCHostOwnerNeighborState.loading ? 'not-allowed' : 'pointer',
            }}
          >
            <Icon size="50" src={Icons.ChevronTop} />
          </button>
          <button
            type="button"
            aria-label={routeCHostOwnerNextTitle}
            title={routeCHostOwnerNextTitle}
            disabled={routeCHostOwnerNeighborState.loading}
            onClick={() => handleRouteCHostOwnerNeighborNavigation('next')}
            data-testid="oysterun-routec-completed-message-neighbor-next"
            data-oysterun-routec-completed-message-neighbor-control="next"
            data-oysterun-routec-completed-message-neighbor-target-event-id={routeCHostOwnerNextEventId}
            data-oysterun-routec-completed-message-neighbor-disabled-reason={
              routeCHostOwnerNextDisabledReason
            }
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              width: toRem(40),
              height: toRem(40),
              justifyContent: 'center',
              borderRadius: toRem(999),
              border: `1px solid ${color.SurfaceVariant.ContainerLine}`,
              background: color.SurfaceVariant.Container,
              color: color.SurfaceVariant.OnContainer,
              padding: 0,
              cursor: routeCHostOwnerNeighborState.loading ? 'not-allowed' : 'pointer',
            }}
          >
            <Icon size="50" src={Icons.ChevronBottom} />
          </button>
        </TimelineFloat>
      )}
      {!atBottom && (
        <TimelineFloat position="Bottom" style={floatingComposerFloatStyle}>
          <Chip
            variant="SurfaceVariant"
            radii="Pill"
            outlined
            before={<Icon size="50" src={Icons.ArrowBottom} />}
            onClick={handleJumpToLatest}
            data-testid="oysterun-routec-jump-to-latest"
            data-oysterun-clean-session-testid="oysterun-clean-session-jump-to-latest"
            data-oysterun-routec-jump-control="latest"
            data-oysterun-clean-session-jump-control="latest"
            data-oysterun-routec-jump-visibility-gate="not_at_bottom"
            data-oysterun-clean-session-jump-visibility-gate="not_at_bottom"
            data-oysterun-routec-jump-target="timeline_bottom"
            data-oysterun-clean-session-jump-target="timeline_bottom"
            data-oysterun-routec-bottom-proof-surface="jump_to_latest_control"
            data-oysterun-clean-session-bottom-proof-surface="jump_to_latest_control"
          >
            <Text size="L400">Jump to Latest</Text>
          </Chip>
        </TimelineFloat>
      )}
    </Box>
  );
}
