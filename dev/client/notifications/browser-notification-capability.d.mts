export type BrowserNotificationCapability = {
  supported: boolean;
  secure: boolean;
  permission: "unsupported" | "default" | "granted" | "denied";
  state: "unsupported" | "insecure" | "promptable" | "enabled" | "blocked";
  systemNotificationAvailable: boolean;
  serviceWorkerState: string;
  optionalSoundState:
    | "disabled"
    | "enabled_not_tested"
    | "played"
    | "blocked_by_browser";
  deliveryMode: string;
  origin: string;
  hostname: string;
  protocol: string;
};

export function resolveBrowserNotificationCapability(input?: {
  windowObject?: Window;
  navigatorObject?: Navigator;
  serviceWorkerState?: string;
  optionalSoundEnabled?: boolean;
  optionalSoundStatus?: string;
}): BrowserNotificationCapability;

export function recordBrowserNotificationSoundStatus(
  status: "enabled_not_tested" | "played" | "blocked_by_browser",
  options?: { storage?: Storage }
): void;

export function readBrowserNotificationSoundStatus(options?: {
  enabled?: boolean;
  storage?: Storage;
}):
  | "disabled"
  | "enabled_not_tested"
  | "played"
  | "blocked_by_browser";
