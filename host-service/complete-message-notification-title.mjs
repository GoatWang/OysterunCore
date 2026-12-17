export function normalizeCompleteMessageNotificationTitle(sessionDisplayName) {
  if (typeof sessionDisplayName !== "string") return "";
  return sessionDisplayName.trim().replace(/\s+/g, "-");
}
