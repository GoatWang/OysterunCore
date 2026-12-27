import {
  isOysterunCapacitorAndroidFCMRuntime,
  isOysterunCapacitorIOSRuntime,
  isOysterunIOSNotificationSoundEnabled,
  isOysterunIOSRemoteAPNsRegistered,
  openOysterunSessionNotificationInPage,
  OYSTERUN_IOS_SILENT_NOTIFICATION_SOUND,
} from './OysterunNotificationRuntime';
import { getSessionChatUrlSessionId } from '../../../notifications/notification-open-target.mjs';
import { resolveBrowserNotificationCapability } from '../../../notifications/browser-notification-capability.mjs';
import { getOysterunSemanticPayload } from './OysterunSemanticRenderer';
import {
  normalizeOysterunCompleteMessageNotificationCandidateInput,
  normalizeOysterunCompleteMessageNotificationReleaseInput,
} from './OysterunCompleteMessageNotificationPredicate';
import {
  getOysterunCompletedTurnProjectionBinding,
  recordOysterunRouteCNavigationDiagnostic,
} from './OysterunHostClient';
import { openOysterunAppPath } from './OysterunInAppNavigation';

export type OysterunCompleteMessageNotificationCandidate = {
  source: 'matrix_committed_event';
  key: string;
  roomId: string;
  eventId: string;
  matrixEventId: string;
  matrixRoomId: string;
  hostSessionId?: string;
  sessionId: string;
  semanticId?: string;
  assistantContentHash?: string;
  providerTurnId?: string;
  semanticType?: string;
  notifiableOutputType?: string;
  title: string;
  body: string;
  url: string;
};

export type OysterunCompleteMessageNotificationRelease = {
  source: 'matrix_provider_completion_marker';
  matrixEventId: string;
  matrixRoomId: string;
  hostSessionId: string;
  sessionId: string;
  providerTurnId: string;
  status: string;
  state: string;
  expectedState: string;
  successful: boolean;
};

type OysterunCompleteMessageMatrixEvent = {
  getContent(): Record<string, unknown>;
  getType(): string;
  getId(): string | undefined;
  getUnsigned?(): Record<string, unknown>;
};

type OysterunCompleteMessageMatrixRoom = {
  roomId: string;
};

type OysterunCompletedMessageTimelineEvent = OysterunCompleteMessageMatrixEvent & {
  isSending(): boolean;
};

const handledKeys = new Set<string>();
const missingSessionNameDiagnosticKeys = new Set<string>();
let iosNotificationActionBound = false;

function normalizeString(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function reportMissingSessionNameDiagnostic(
  result: { reason?: unknown },
  payload: Record<string, unknown> | undefined,
  matrixEventId: string | undefined,
  matrixRoomId: string
): void {
  const reason = normalizeString(result.reason);
  if (!['session_display_name_missing', 'session_display_name_unresolvable'].includes(reason))
    return;
  const key = [
    reason,
    normalizeString(payload?.host_session_id),
    matrixRoomId,
    normalizeString(payload?.provider_turn_id),
    normalizeString(matrixEventId),
  ].join(':');
  if (missingSessionNameDiagnosticKeys.has(key)) return;
  missingSessionNameDiagnosticKeys.add(key);
  if (missingSessionNameDiagnosticKeys.size > 100) {
    const oldest = missingSessionNameDiagnosticKeys.values().next().value;
    if (oldest) missingSessionNameDiagnosticKeys.delete(oldest);
  }
  // eslint-disable-next-line no-console
  console.warn('Oysterun completed-message notification failed closed', {
    reason,
    projection_source: 'cinny_completed_turn_consumer',
    host_session_id: normalizeString(payload?.host_session_id),
    matrix_room_id: matrixRoomId,
    provider_turn_id: normalizeString(payload?.provider_turn_id),
    matrix_event_id: normalizeString(matrixEventId),
  });
}

export type OysterunCompletedTurnProjection = {
  schema: 'local_turn_completion.v1';
  provider_turn_id: string;
  outcome: string;
  successful: boolean;
  completion_event_id: string;
  final_notifiable_event_id: string | null;
  final_assistant_event_id: string | null;
  output_finalization_proof: string;
  conflict: boolean;
};

export function getOysterunCompletedTurnProjectionFromMatrixEvent(
  mEvent: OysterunCompleteMessageMatrixEvent
): OysterunCompletedTurnProjection | undefined {
  const unsigned = mEvent.getUnsigned?.();
  const projection = unsigned?.['org.oysterun.completed_turn.v1'];
  if (!projection || typeof projection !== 'object' || Array.isArray(projection)) return undefined;
  const value = projection as Record<string, unknown>;
  if (
    value.schema !== 'local_turn_completion.v1' ||
    !normalizeString(value.provider_turn_id) ||
    !normalizeString(value.completion_event_id) ||
    !normalizeString(value.output_finalization_proof) ||
    typeof value.successful !== 'boolean' ||
    typeof value.conflict !== 'boolean'
  ) {
    throw new Error('Host completed-turn projection is missing required fields.');
  }
  return value as OysterunCompletedTurnProjection;
}

function rememberHandledKey(key: string): boolean {
  if (!key || handledKeys.has(key)) return false;
  handledKeys.add(key);
  if (handledKeys.size > 500) {
    const oldest = handledKeys.values().next().value;
    if (oldest) handledKeys.delete(oldest);
  }
  return true;
}

export function rememberOysterunCompleteMessageNotificationKey(key: string): boolean {
  return rememberHandledKey(key);
}

export function getOysterunCompleteMessageNotificationCandidateFromMatrixEvent(
  mEvent: OysterunCompleteMessageMatrixEvent,
  room: OysterunCompleteMessageMatrixRoom,
  {
    sessionName,
    url,
  }: {
    sessionName?: string;
    url: string;
  }
): OysterunCompleteMessageNotificationCandidate | undefined {
  const content = mEvent.getContent();
  const payload = getOysterunSemanticPayload(content);
  const result = normalizeOysterunCompleteMessageNotificationCandidateInput({
    eventType: mEvent.getType(),
    matrixEventId: mEvent.getId(),
    matrixRoomId: payload?.matrix_room_id,
    hostSessionId: payload?.host_session_id,
    roomId: room.roomId,
    contentBody: normalizeString((content as { body?: unknown })?.body),
    contentDelta: (content as { delta?: unknown })?.delta === true,
    semanticPayload: payload,
    sessionName,
    url,
  });
  if (!result.accepted) {
    reportMissingSessionNameDiagnostic(result, payload, mEvent.getId(), room.roomId);
  }
  return result.accepted
    ? (result.candidate as OysterunCompleteMessageNotificationCandidate)
    : undefined;
}

export function getOysterunCompleteMessageNotificationReleaseFromMatrixEvent(
  mEvent: OysterunCompleteMessageMatrixEvent,
  room: OysterunCompleteMessageMatrixRoom
): OysterunCompleteMessageNotificationRelease | undefined {
  const content = mEvent.getContent();
  const payload = getOysterunSemanticPayload(content);
  const result = normalizeOysterunCompleteMessageNotificationReleaseInput({
    eventType: mEvent.getType(),
    matrixEventId: mEvent.getId(),
    matrixRoomId: payload?.matrix_room_id,
    hostSessionId: payload?.host_session_id,
    roomId: room.roomId,
    semanticPayload: payload,
  });
  return result.accepted
    ? (result.release as OysterunCompleteMessageNotificationRelease)
    : undefined;
}

/** Returns the newest materialized P206 final message with a successful release. */
export function getLatestOysterunCompletedFinalMessageEvent(
  events: readonly OysterunCompletedMessageTimelineEvent[],
  room: OysterunCompleteMessageMatrixRoom
): OysterunCompletedMessageTimelineEvent | undefined {
  let canonicalLatest: OysterunCompletedMessageTimelineEvent | undefined;
  events.forEach((event) => {
    if (event.isSending()) return;
    const projection = getOysterunCompletedTurnProjectionFromMatrixEvent(event);
    if (!projection?.successful || projection.conflict) return;
    const finalId = projection.final_notifiable_event_id;
    if (!finalId) return;
    const loaded = events.find(
      (candidate) => candidate.getId() === finalId && !candidate.isSending()
    );
    if (loaded) canonicalLatest = loaded;
  });
  if (canonicalLatest) return canonicalLatest;
  if (getOysterunCompletedTurnProjectionBinding().mode === 'canonical') {
    return undefined;
  }

  const candidates = new Map<
    string,
    {
      event: OysterunCompletedMessageTimelineEvent;
      candidate: OysterunCompleteMessageNotificationCandidate;
    }
  >();
  const releases = new Map<string, OysterunCompleteMessageNotificationRelease>();
  events.forEach((event) => {
    if (event.isSending()) return;
    const release = getOysterunCompleteMessageNotificationReleaseFromMatrixEvent(event, room);
    if (release?.providerTurnId) {
      releases.set(release.providerTurnId, release);
      return;
    }
    const candidate = getOysterunCompleteMessageNotificationCandidateFromMatrixEvent(event, room, {
      url: window.location.pathname + window.location.search,
    });
    if (candidate?.providerTurnId) {
      candidates.set(candidate.providerTurnId, { event, candidate });
    }
  });
  let latest: OysterunCompletedMessageTimelineEvent | undefined;
  candidates.forEach((candidate, providerTurnId) => {
    if (releases.get(providerTurnId)?.successful === true) {
      latest = candidate.event;
    }
  });
  return latest;
}

async function getReadyServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  if (!('serviceWorker' in navigator)) return undefined;
  if (!window.isSecureContext) return undefined;
  const timeout = new Promise<undefined>((resolve) => {
    window.setTimeout(() => resolve(undefined), 800);
  });
  const registration = await Promise.race([navigator.serviceWorker.ready, timeout]);
  if (registration && typeof registration.showNotification === 'function') {
    return registration;
  }
  return undefined;
}

export type OysterunBrowserNotificationInput = {
  title: string;
  body: string;
  tag: string;
  icon: string;
  // Read by the service worker click (P403 E: url, session_id, focus_event_id).
  data: { url: string; session_id?: string; focus_event_id?: string };
  onClick: () => void;
};

/** Shows one system notification; resolves true when it was shown. */
export async function showOysterunBrowserNotification({
  title,
  body,
  tag,
  icon,
  data,
  onClick,
}: OysterunBrowserNotificationInput): Promise<boolean> {
  const capability = resolveBrowserNotificationCapability({
    windowObject: window,
    navigatorObject: navigator,
  });
  if (!capability.systemNotificationAvailable) return false;

  const options: NotificationOptions = {
    icon,
    badge: icon,
    body,
    tag,
    data,
  };

  const registration = await getReadyServiceWorkerRegistration();
  if (registration) {
    try {
      await registration.showNotification(title, options);
      return true;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('Oysterun web notification service worker showNotification failed', err);
    }
  }

  try {
    const noti = new window.Notification(title, options);
    noti.onclick = () => {
      onClick();
      noti.close();
    };
    return true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('Oysterun web Notification constructor failed', err);
    return false;
  }
}

function stableIOSLocalNotificationId(key: string): number {
  let hash = 0;
  for (let index = 0; index < key.length; index += 1) {
    hash = (hash * 31 + key.charCodeAt(index)) | 0;
  }
  return ((hash >>> 0) % 2147483646) + 1;
}

async function showIOSLocalNotification(
  candidate: OysterunCompleteMessageNotificationCandidate
): Promise<boolean> {
  const { LocalNotifications } = await import('@capacitor/local-notifications');
  // Permission prompting is owned by the Host /app sessions/preferences layer.
  const permissions = await LocalNotifications.checkPermissions();
  if (permissions.display !== 'granted') return false;

  const notification = {
    id: stableIOSLocalNotificationId(candidate.key),
    title: candidate.title,
    body: candidate.body,
    threadIdentifier: candidate.sessionId || 'oysterun',
    extra: {
      oysterun_type: 'assistant_message',
      host_session_id: candidate.sessionId,
      matrix_event_id: candidate.matrixEventId,
      room_id: candidate.roomId,
      event_id: candidate.eventId,
      semantic_id: candidate.semanticId,
      assistant_content_hash: candidate.assistantContentHash,
      provider_turn_id: candidate.providerTurnId,
      semantic_type: candidate.semanticType,
      notifiable_output_type: candidate.notifiableOutputType,
      url: candidate.url,
    },
    sound: isOysterunIOSNotificationSoundEnabled()
      ? 'default'
      : OYSTERUN_IOS_SILENT_NOTIFICATION_SOUND,
  };

  await LocalNotifications.schedule({
    notifications: [notification],
  });
  return true;
}

export async function bindOysterunIOSLocalNotificationActions(): Promise<void> {
  if (iosNotificationActionBound || !isOysterunCapacitorIOSRuntime()) return;
  iosNotificationActionBound = true;
  const { LocalNotifications } = await import('@capacitor/local-notifications');
  await LocalNotifications.addListener('localNotificationActionPerformed', ({ notification }) => {
    const extra = notification?.extra || {};
    const url = typeof extra.url === 'string' ? extra.url : '';
    if (url && url.startsWith('/app')) {
      const sessionId = getSessionChatUrlSessionId(url);
      const dataSessionId = typeof extra.host_session_id === 'string' ? extra.host_session_id : '';
      if (
        sessionId &&
        (!dataSessionId || dataSessionId === sessionId) &&
        openOysterunSessionNotificationInPage({
          sessionId,
          focusEventId: typeof extra.matrix_event_id === 'string' ? extra.matrix_event_id : '',
        })
      ) {
        recordOysterunRouteCNavigationDiagnostic('notification_navigation', {
          navigation_source: 'web_chat_capacitor_local_notification_action',
          navigation_method: 'in_page_session_transition',
          target: url,
        });
        return;
      }
      recordOysterunRouteCNavigationDiagnostic('notification_navigation', {
        navigation_source: 'web_chat_capacitor_local_notification_action',
        navigation_method: 'in_app',
        target: url,
      });
      openOysterunAppPath(url, { replace: true });
    }
  });
}

export async function notifyOysterunCompleteMessage(
  candidate: OysterunCompleteMessageNotificationCandidate,
  {
    icon,
    onClick,
  }: {
    icon: string;
    onClick: () => void;
  }
): Promise<boolean> {
  // P871-B: FCM-capable Android App presents notifications natively in OysterunMessagingService;
  // never apply iOS local fallback or Web browser banner on FCM-capable Android.
  if (isOysterunCapacitorAndroidFCMRuntime()) {
    return false;
  }
  if (isOysterunCapacitorIOSRuntime()) {
    if (isOysterunIOSRemoteAPNsRegistered()) return false;
    return showIOSLocalNotification(candidate);
  }
  return showOysterunBrowserNotification({
    title: candidate.title,
    body: candidate.body,
    tag: candidate.key,
    icon,
    data: {
      url: candidate.url,
      session_id: candidate.sessionId,
      focus_event_id: candidate.matrixEventId,
    },
    onClick,
  });
}
