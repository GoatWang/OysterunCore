// P218 (moved from bun:test to node:test, run by scripts/test-component-suite.mjs with the stand-ins in
// OysterunCompleteMessageNotification.test-support.ts; round 2026-12-08 base-test repair).
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import * as notificationModule from './OysterunCompleteMessageNotification';
import { supportState } from './OysterunCompleteMessageNotification.test-support';

const replaceCalls: string[] = [];

const { runtime, localNotifications, navigationDiagnostics, inPageTargets } = supportState;

const candidate = {
  source: 'matrix_committed_event' as const,
  key: '$p218-answer',
  roomId: '!p218:oysterun.local',
  eventId: '$p218-answer',
  matrixEventId: '$p218-answer',
  matrixRoomId: '!p218:oysterun.local',
  hostSessionId: 'p218-session',
  sessionId: 'p218-session',
  semanticId: 'p218-semantic',
  assistantContentHash: 'p218-hash',
  providerTurnId: 'p218-turn',
  semanticType: 'message.assistant',
  notifiableOutputType: 'message.assistant',
  title: 'Daily-Platform-Review',
  body: 'P218 body stays unchanged.',
  url: '/app/sessions/p218-session/chat?focus_event_id=%24p218-answer',
};

class RuntimeNotification {
  static permission = 'granted';
  static requestPermission = async () => 'granted';
  static instances: RuntimeNotification[] = [];
  onclick: (() => void) | null = null;
  closed = false;

  constructor(public title: string, public options: NotificationOptions) {
    RuntimeNotification.instances.push(this);
  }

  close() {
    this.closed = true;
  }
}

beforeEach(() => {
  runtime.nativeIOS = false;
  runtime.remoteRegistered = false;
  runtime.soundEnabled = true;
  runtime.inPageOpen = false;
  localNotifications.permission = 'granted';
  localNotifications.scheduled.length = 0;
  RuntimeNotification.instances.length = 0;
  navigationDiagnostics.length = 0;
  inPageTargets.length = 0;
  replaceCalls.length = 0;
  const storage = new Map<string, string>();
  // Node 22's global navigator is read-only: define both globals (test-only browser stand-ins).
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: {
      Notification: RuntimeNotification,
      isSecureContext: true,
      location: {
        origin: 'https://p218.test',
        hostname: 'p218.test',
        protocol: 'https:',
        replace: (url: string) => replaceCalls.push(url),
      },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
      setTimeout,
    } });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: {} });
});

afterEach(() => {
  delete (globalThis as any).window;
  delete (globalThis as any).navigator;
});

test('A09 browser Notification executes exact title/body/icon/badge/tag and click callback', async () => {
  let clickCount = 0;
  const displayed = await notificationModule.notifyOysterunCompleteMessage(candidate, {
    icon: '/oysterun.png',
    onClick: () => {
      clickCount += 1;
    },
  });

  assert.equal(displayed, true);
  assert.equal(RuntimeNotification.instances.length, 1);
  const notification = RuntimeNotification.instances[0];
  assert.equal(notification.title, candidate.title);
  const options = notification.options as Record<string, unknown>;
  assert.equal(options.body, candidate.body);
  assert.equal(options.icon, '/oysterun.png');
  assert.equal(options.badge, '/oysterun.png');
  assert.equal(options.tag, candidate.key);
  // bun's toMatchObject was partial: the data carries the url (and the Session/event it names).
  assert.equal((options.data as Record<string, unknown>).url, candidate.url);
  notification.onclick?.();
  assert.equal(clickCount, 1);
  assert.equal(notification.closed, true);
});

test('A09 Capacitor schedules exact payload and suppresses local delivery after APNs registration', async () => {
  runtime.nativeIOS = true;
  runtime.soundEnabled = false;
  assert.equal(
    await notificationModule.notifyOysterunCompleteMessage(candidate, {
      icon: '/unused.png',
      onClick: () => {},
    }),
    true
  );
  assert.equal(localNotifications.scheduled.length, 1);
  const scheduled = localNotifications.scheduled[0] as { notifications: Record<string, any>[] };
  assert.equal(Object.keys(scheduled).join(), 'notifications');
  assert.equal(scheduled.notifications.length, 1);
  const [entry] = scheduled.notifications;
  assert.equal(entry.title, candidate.title);
  assert.equal(entry.body, candidate.body);
  assert.equal(entry.threadIdentifier, candidate.sessionId);
  assert.equal(entry.sound, 'oysterun_silent.caf');
  assert.equal(entry.extra.host_session_id, candidate.sessionId);
  assert.equal(entry.extra.matrix_event_id, candidate.matrixEventId);
  assert.equal(entry.extra.url, candidate.url);

  runtime.remoteRegistered = true;
  assert.equal(
    await notificationModule.notifyOysterunCompleteMessage(candidate, {
      icon: '/unused.png',
      onClick: () => {},
    }),
    false
  );
  assert.equal(localNotifications.scheduled.length, 1);
});

test('A09 warm Capacitor action stays in-page and cold fallback replaces the exact route', async () => {
  runtime.nativeIOS = true;
  localNotifications.permission = 'denied';
  assert.equal(
    await notificationModule.notifyOysterunCompleteMessage(candidate, {
      icon: '/unused.png',
      onClick: () => {},
    }),
    false
  );
  assert.equal(localNotifications.scheduled.length, 0);

  await notificationModule.bindOysterunIOSLocalNotificationActions();
  const listener = localNotifications.listeners.get('localNotificationActionPerformed');
  assert.ok(listener);
  // The extra of a notification this module scheduled (fa5317e59: the event comes from matrix_event_id).
  const tappedExtra = { url: candidate.url, host_session_id: candidate.sessionId, matrix_event_id: candidate.matrixEventId };
  const documentIdentity = {};
  (window as any).__p289DocumentIdentity = documentIdentity;
  runtime.inPageOpen = true;
  listener?.({ notification: { extra: tappedExtra } });
  assert.deepEqual(inPageTargets, [
    { sessionId: candidate.sessionId, focusEventId: candidate.matrixEventId },
  ]);
  assert.deepEqual(replaceCalls, []);
  assert.equal((window as any).__p289DocumentIdentity, documentIdentity);
  assert.ok(navigationDiagnostics.some((entry) =>
    entry.kind === 'notification_navigation' &&
    entry.navigation_source === 'web_chat_capacitor_local_notification_action' &&
    entry.navigation_method === 'in_page_session_transition' &&
    entry.target === candidate.url), JSON.stringify(navigationDiagnostics));

  runtime.inPageOpen = false;
  listener?.({ notification: { extra: tappedExtra } });
  // The cold fallback replaces the page with the same route as an absolute same-origin address.
  assert.deepEqual(replaceCalls, [new URL(candidate.url, 'https://p218.test').href]);
  assert.ok(navigationDiagnostics.some((entry) =>
    entry.kind === 'notification_navigation' &&
    entry.navigation_source === 'web_chat_capacitor_local_notification_action' &&
    entry.target === candidate.url), JSON.stringify(navigationDiagnostics));
});
