export type BrowserNotificationSoundStatus =
  | "disabled"
  | "enabled_not_tested"
  | "played"
  | "blocked_by_browser"
  | "media_error"
  | "timeout";

export type BrowserNotificationCapability = {
  supported: boolean;
  secure: boolean;
  permission: "unsupported" | "default" | "granted" | "denied";
  state: "unsupported" | "insecure" | "promptable" | "enabled" | "blocked";
  systemNotificationAvailable: boolean;
  serviceWorkerState: string;
  optionalSoundState: BrowserNotificationSoundStatus;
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
  status: Exclude<BrowserNotificationSoundStatus, "disabled">,
  options?: { storage?: Storage }
): void;

export function readBrowserNotificationSoundStatus(options?: {
  enabled?: boolean;
  storage?: Storage;
}): BrowserNotificationSoundStatus;
