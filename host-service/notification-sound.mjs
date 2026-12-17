// P407: the Host Preferences "App notification sound" switch travels with every Cloud notification candidate.
// Cloud plays the default sound when it is true and the App's silent sound when it is false; a Host config without
// the setting is ON (the config default).
export function cloudNotificationSoundEnabled(hostConfig) {
  return hostConfig?.notification_sound_app_enabled !== false;
}
