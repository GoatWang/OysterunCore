// P218 component-test boundary for OysterunCompleteMessageNotification (scripts/test-component-suite.mjs): plain
// stand-ins for the notification runtime, Capacitor LocalNotifications, the Host client, the semantic renderer and the
// notification predicate. The module under test, the notification URL helpers and in-App navigation are real.
export const supportState = {
  runtime: { nativeIOS: false, nativeAndroidFCM: false, remoteRegistered: false, soundEnabled: true, inPageOpen: false },
  localNotifications: {
    permission: 'granted',
    scheduled: [] as Record<string, unknown>[],
    listeners: new Map<string, (value: any) => void>(),
  },
  navigationDiagnostics: [] as Record<string, unknown>[],
  inPageTargets: [] as Record<string, unknown>[],
};

export const isOysterunCapacitorIOSRuntime = () => supportState.runtime.nativeIOS;
export const isOysterunCapacitorAndroidFCMRuntime = () => supportState.runtime.nativeAndroidFCM;
export const isOysterunIOSNotificationSoundEnabled = () => supportState.runtime.soundEnabled;
export const isOysterunIOSRemoteAPNsRegistered = () => supportState.runtime.remoteRegistered;
export const openOysterunSessionNotificationInPage = (target: Record<string, unknown>) => {
  supportState.inPageTargets.push(target);
  return supportState.runtime.inPageOpen;
};
export const OYSTERUN_IOS_SILENT_NOTIFICATION_SOUND = 'oysterun_silent.caf';

export const LocalNotifications = {
  checkPermissions: async () => ({ display: supportState.localNotifications.permission }),
  schedule: async (payload: Record<string, unknown>) => {
    supportState.localNotifications.scheduled.push(payload);
  },
  addListener: async (name: string, listener: (value: any) => void) => {
    supportState.localNotifications.listeners.set(name, listener);
  },
};

export const getOysterunCompletedTurnProjectionBinding = () => ({ mode: 'legacy' });
export const recordOysterunRouteCNavigationDiagnostic = (kind: string, detail: Record<string, unknown>) =>
  supportState.navigationDiagnostics.push({ kind, ...detail });
export const getOysterunSemanticPayload = () => undefined;
export const normalizeOysterunCompleteMessageNotificationCandidateInput = () => ({ accepted: false });
export const normalizeOysterunCompleteMessageNotificationReleaseInput = () => ({ accepted: false });
