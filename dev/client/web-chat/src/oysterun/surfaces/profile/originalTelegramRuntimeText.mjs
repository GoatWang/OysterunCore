// Exact original d991edc00 Profile runtime text owner and dependencies.
      function isObjectRecord(value) {
        return value && typeof value === "object" && !Array.isArray(value);
      }

      function sanitizeRouteText(value) {
        return typeof value === "string" ? value.trim() : "";
      }

      function normalizeTelegramRuntimeStatus(value = {}) {
        const source = isObjectRecord(value) ? value : {};
        const restoration = isObjectRecord(source.restoration)
          ? source.restoration
          : {};
        const listenerCount = Number.isInteger(source.listener_count)
          ? source.listener_count
          : Number.isInteger(source.listenerCount)
          ? source.listenerCount
          : 0;
        const status =
          sanitizeRouteText(source.status) ||
          (source.disabled === true
            ? "telegram_listener_disabled"
            : source.listening === true
            ? "telegram_listener_active"
            : "telegram_listener_inactive");
        return {
          status,
          listening: source.listening === true,
          disabled:
            source.disabled === true || status === "telegram_listener_disabled",
          disabled_reason:
            sanitizeRouteText(source.disabled_reason || source.disabledReason) ||
            "",
          listener_count: Math.max(listenerCount, 0),
          owner_session_id:
            sanitizeRouteText(source.owner_session_id || source.ownerSessionId) ||
            "",
          owner_kind:
            sanitizeRouteText(source.owner_kind || source.ownerKind) || "",
          pending: source.pending === true,
          start_failure: isObjectRecord(source.start_failure)
            ? source.start_failure
            : null,
          restoration: {
            status: sanitizeRouteText(restoration.status) || "",
            reason: sanitizeRouteText(restoration.reason) || "",
            listening: restoration.listening === true,
            disabled: restoration.disabled === true,
            owned_before_restart:
              restoration.owned_before_restart === true,
            persisted_config_reloaded:
              restoration.persisted_config_reloaded === true,
          },
          token_redacted: source.token_redacted !== false,
          allowed_users_redacted: source.allowed_users_redacted !== false,
        };
      }

      // P317: the listener start failure reason and its automatic retry state.
      function formatTelegramClockTime(iso) {
        const date = new Date(iso);
        return Number.isNaN(date.getTime())
          ? ""
          : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      }

      function describeTelegramStartFailure(failure) {
        const status = Number.isInteger(failure.http_status)
          ? ` (HTTP ${failure.http_status})`
          : "";
        if (failure.reason_class === "telegram_unreachable") {
          return "cannot reach Telegram (network error)";
        }
        if (failure.reason_class === "telegram_server_error") {
          return `Telegram server error${status}`;
        }
        if (failure.reason_class === "telegram_rate_limited") {
          return `Telegram rate limit${status}`;
        }
        if (failure.reason_class === "bot_token_rejected") {
          return `Telegram rejected the Bot Token${status}`;
        }
        if (failure.reason_class === "external_poll_conflict") {
          return "another Oysterun host, session, or stack is polling this bot token";
        }
        if (failure.reason_class === "bot_in_use") {
          return "this Telegram bot token is already in use by another live session";
        }
        if (failure.reason_class === "telegram_start_failed") {
          return `couldn't connect to Telegram${status}`;
        }
        return failure.reason_class ? `couldn't connect to Telegram${status}` : "";
      }

      function formatTelegramStartFailureText(failure, countText) {
        const reason = describeTelegramStartFailure(failure);
        if (!reason) return "";
        if (failure.retryable === true) {
          const at = formatTelegramClockTime(failure.next_retry_at);
          const hasSchedule = Boolean(at && Number.isInteger(failure.next_retry_number));
          const retry = hasSchedule
            ? `Retrying automatically at ${at} (attempt ${failure.next_retry_number}).`
            : failure.next_retry_at || Number.isInteger(failure.next_retry_number)
            ? "Retrying automatically."
            : "";
          return retry
            ? `Not receiving Telegram messages: ${reason}. ${retry} ${countText}`
            : `Not receiving Telegram messages: ${reason}. ${countText}`;
        }
        // P825 H19 (Owner Tweak 6a = A): only bot_token_rejected guides "Correct the Bot Token and select Save."
        if (failure.reason_class === "bot_token_rejected") {
          return `Not receiving Telegram messages: ${reason}. Not retrying. Correct the Bot Token and select Save. ${countText}`;
        }
        if (failure.reason_class === "external_poll_conflict") {
          return `Not receiving Telegram messages: ${reason}. Stop the other stack/session or use a different bot token. ${countText}`;
        }
        if (failure.reason_class === "bot_in_use") {
          return `Not receiving Telegram messages: ${reason}. Use a different bot or stop the existing owner. ${countText}`;
        }
        return `Not receiving Telegram messages: ${reason}. Check your Telegram settings and try again. ${countText}`;
      }

      // P343: another Session in the same folder uses Telegram; plain words, no listener terms.
      const TELEGRAM_FOLDER_OWNER_LEAD = "Telegram is used by another session in this folder";
      const TELEGRAM_FOLDER_OWNER_RULE =
        "Only one session per folder can receive Telegram messages. To use Telegram here, turn it off in that session or stop that session.";
      function formatTelegramFolderOwnerText(ownerName) {
        const name = sanitizeRouteText(ownerName);
        return `${TELEGRAM_FOLDER_OWNER_LEAD}${name ? `: ${name}` : ""}. ${TELEGRAM_FOLDER_OWNER_RULE}`;
      }

      function formatTelegramRuntimeStatusText(runtimeStatus = {}, options = {}) {
        const status = normalizeTelegramRuntimeStatus(runtimeStatus);
        const countText = `Active listeners: ${status.listener_count}.`;
        if (
          status.disabled_reason === "telegram_poll_conflict_other_consumer" ||
          status.disabled_reason === "external_poll_conflict" ||
          status.status === "telegram_listener_conflict"
        ) {
          return `Telegram listener conflict: another Oysterun host, session, or stack is polling this bot token. Stop the other stack/session or use a different bot token. ${countText}`;
        }
        if (
          status.disabled_reason ===
          "agent_folder_owned_by_another_session"
        ) {
          return formatTelegramFolderOwnerText(options.folderOwnerName);
        }
        if (
          status.disabled_reason === "bot_identity_owned_by_another_session" ||
          status.disabled_reason === "bot_in_use"
        ) {
          return `Listener disabled: this Telegram bot identity is owned by another live session. Use a different bot or stop the existing owner. ${countText}`;
        }
        if (status.disabled_reason === "telegram_start_failed" && !status.start_failure) {
          return `Not receiving Telegram messages: couldn't start the Telegram listener. Check your Telegram settings and try again. ${countText}`;
        }
        const startFailureText = status.start_failure && !status.listening
          ? formatTelegramStartFailureText(status.start_failure, countText)
          : "";
        if (startFailureText) return startFailureText;
        if (
          status.restoration.status ===
          "telegram_owner_reselection_required"
        ) {
          return `Telegram config was restored, but the previous listener owner was ambiguous. Explicitly Refresh the intended session. ${countText}`;
        }
        if (
          status.restoration.status ===
            "telegram_restore_config_resolution_failed" ||
          status.restoration.status === "telegram_listener_restore_failed" ||
          status.status === "telegram_bridge_refresh_failed"
        ) {
          return `Telegram config/listener restoration failed. Correct the folder config and Refresh this session. ${countText}`;
        }
        if (
          status.restoration.status ===
          "telegram_runtime_override_expired_at_restart"
        ) {
          return `The listener was not restored because its Telegram values were runtime-only. Save the intended folder config, then Refresh. ${countText}`;
        }
        if (status.pending) {
          return `Telegram listener ownership reserved; startup is in progress. ${countText}`;
        }
        if (status.disabled) {
          return `Listener disabled for this session. ${countText}`;
        }
        if (status.listening) {
          return `Listener active. ${countText}`;
        }
        if (status.listener_count > 0) {
          return `Listener inactive for this session. ${countText}`;
        }
        return "Listener inactive. Active listeners: 0.";
      }
export {
  formatTelegramRuntimeStatusText,
  formatTelegramClockTime,
  formatTelegramFolderOwnerText,
  TELEGRAM_FOLDER_OWNER_LEAD,
  TELEGRAM_FOLDER_OWNER_RULE,
};
