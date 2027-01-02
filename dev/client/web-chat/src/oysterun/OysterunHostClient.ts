import { translateHostErrorToUserMessage } from '../../../../../host-service/user-error-translation.mjs';
import { oysterunHostActionErrorText } from './oysterunUserError';
import {
  readOysterunHostSettingsChange,
  type OysterunHostSettingsChange,
} from './OysterunSettingsSync';
import { OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT } from './OysterunNativeWindowFocus';
import { normalizeOysterunRouteCSiteBrowserTarget } from './OysterunSiteTarget';
import type { OysterunTelegramListenerAlert } from './OysterunTelegramListenerReminder';
import type { SessionSetupProviderCheckDiagnostics } from './OysterunSessionSetupDiagnostics';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { isOysterunAndroidApp, isOysterunIOSApp } from './device/OysterunDevice';
import { sha256Hex } from '../../../connectivity/sha256.mjs';
import {
  classifyManagedHostBrowserOrigin,
  closeManagedHostBrowserConnection,
  ensureManagedHostBrowserConnectionActive,
  getManagedHostCloudIdentity,
  getManagedHostConnectionStatus,
  getManagedHostPresenceConfiguration,
  getManagedHostResponseTransportKind,
  invalidateManagedHostAvailabilityProbes,
  isTrustedManagedCloudApiOrigin,
  managedBlobDownload,
  managedBlobUpload,
  managedHostFetch,
  normalizeTrustedManagedCloudStage,
  subscribeManagedHostConnectionStatus,
  waitForManagedHostAvailability,
} from '../../../connectivity/managed-host-browser.mjs';
import { isManagedHostSuspendedHtmlResponse } from '../../../connectivity/managed-host-unavailable-response.mjs';
import { createHostNotificationFeedController } from '../../../web/src/host-notification-feed.mjs';
import { createOysterunWebsiteTargetStore } from './oysterunWebsiteTargetStore';
import {
  buildNormalizedSessionChatPath,
  classifySessionChatNavigationFromUrls,
  SESSION_CHAT_NAVIGATION_OUTCOMES,
} from '../../../connectivity/session-navigation-intent.mjs';
import { isReusableMatrixBootstrap } from '../../../connectivity/stopped-session-token.mjs';
import {
  createSessionDataController,
  runWithCurrentSessionData,
  type SessionDataSnapshot,
} from '../../../session-data/session-data-controller.mjs';
import type { Session } from '../app/state/sessions';
import {
  assertOysterunCompletedMessageNeighborsResponse,
  type OysterunCompletedMessageNeighborsResponse,
} from './OysterunCompletedMessageNeighborContract';
import { assertOysterunToolEventDetailResponseContract } from './OysterunToolDetailResponseContract';
import { openOysterunAppPath } from './OysterunInAppNavigation';
import {
  OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT,
  OYSTERUN_TRAFFIC_LIMIT_EVENT,
  beginOysterunTrafficLimitRequest,
  clearOysterunTrafficLimitActive,
  isOysterunTrafficLimitActive,
  throwIfOysterunTrafficLimit,
} from './oysterunTrafficLimit';
import {
  getOysterunTabClientId,
  nextOysterunDraftClientSeq,
} from './oysterunHostDraftSync';

export type {
  OysterunCompletedMessageNeighborEvent,
  OysterunCompletedMessageNeighborsResponse,
} from './OysterunCompletedMessageNeighborContract';

export type OysterunMatrixBootstrapResponse = {
  route: 'oysterun_matrix_bootstrap' | 'oysterun_host_scoped_cinny_session_bootstrap';
  host_identity?: string | null;
  session: Session;
  binding: {
    host_session_id: string;
    host_agent_id: string;
    host_session_name?: string | null;
    matrix_room_id: string;
    matrix_room_ready: boolean;
    matrix_user_id: string;
    routec_matrix_actor_registry?: OysterunMatrixActorRegistry;
    committed_transcript_truth: 'matrix_room_timeline';
  };
  routec_matrix_actor_registry?: OysterunMatrixActorRegistry;
  routec_facade_sender_actor_key?: 'human';
  routec_facade_sender_restriction?: 'human_actor_only';
  room: {
    roomId: string;
    ready: boolean;
  };
  /** P398: a stopped Session's Chat, opened read-only. */
  read_only?: boolean;
  stopped_session?: boolean;
  stopped_session_resume?: {
    in_history: boolean;
    resume_supported: boolean;
    resume_unavailable_reason: string | null;
  } | null;
  notification_settings?: OysterunSessionNotificationSettings | null;
  /** P353: this Session's Oysterun skill folder, relative to its AgentFolder (Host-owned). */
  product_skill_root?: string | null;
  routec_viewport_geometry_diagnostics?: {
    enabled: boolean;
    schema_version: 'routec.viewport_geometry_diagnostic.v1';
    product_behavior_mutated: false;
  };
  routec_internal_connectivity_status_bar?: {
    enabled: boolean;
    schema_version: 'routec.internal_connectivity_status.v1';
    event_driven: true;
    product_behavior_mutated: false;
  };
  artifact_root: string;
  raw_synapse_token_exposed: false;
  session_route_source?: string;
  token_kind?: 'host_scoped_matrix_facade_token';
  browser_storage_raw_synapse_token?: false;
  login_credential_typed?: false;
  api_backdoor_session_created?: false;
  matrix_intake_runtime_proof_claimed?: false;
  foundation_readiness_claimed?: false;
  pass_claimed?: false;
  completed_turn_projection?: {
    enabled: true;
    schema: 'local_turn_completion.v1';
    annotation: 'org.oysterun.completed_turn.v1';
    transport: 'matrix_unsigned';
    mode: 'canonical';
    generation: string;
  };
};

export type OysterunMatrixActor = {
  actor_key: string;
  actor_kind: string;
  provider_id?: string | null;
  matrix_user_id: string;
  display_name: string;
  membership: 'join';
  browser_send_allowed: boolean;
  sender_source: string;
};

export type OysterunMatrixActorRegistry = {
  registry_version: string;
  source_of_truth: 'host_owned_routec_matrix_room_binding';
  committed_sender_truth: 'matrix_event_sender';
  semantic_role_is_sender: false;
  actors: OysterunMatrixActor[];
};

export type OysterunRouteCPathMemory = {
  explorer_paths?: Record<string, string>;
  preview_paths?: Record<string, string>;
};

export type OysterunRouteCPathMemorySnapshot = {
  explorerPath: string;
  previewPath: string;
};

export type OysterunRouteCActiveRoomTimelineFocusSource =
  | 'message_search_open'
  | 'pinned_message_open'
  | 'completed_message_neighbor_navigation'
  | 'message_source_prompt_navigation';

export type OysterunRouteCActiveRoomTimelineFocusDetail = {
  hostSessionId: string;
  roomId: string;
  eventId: string;
  source: OysterunRouteCActiveRoomTimelineFocusSource;
  handled: boolean;
  handledBy: 'active_room_timeline' | null;
  samePageFocusCommand: true;
  primaryFocusLoader: 'RoomTimeline.handleOpenEvent/loadEventTimeline';
  cleanFocusUrlFallbackAvailable: boolean;
  appStaticShellReloadAllowed: false;
  genericHomeRouteAllowed: false;
  domOnlyFocusAllowed: false;
  jumpToBottomAllowed: false;
  result?: Promise<boolean>;
};

export type OysterunHostSessionStatus = {
  agent_id: string;
  session_id: string;
  // P682: this Session's website, the same metadata the Agent catalog carries for its Agent.
  website?: OysterunAgentWebsiteMetadata | null;
  session_name?: string | null;
  provider: string;
  cwd?: string | null;
  active: boolean;
  alive: boolean;
  ready: boolean;
  notification_settings?: OysterunSessionNotificationSettings | null;
  voice_input?: {
    enabled: boolean;
    available: boolean;
    token_configured: boolean;
    model: string;
    max_duration_seconds: number;
    max_upload_bytes: number;
  } | null;
};

export type OysterunRouteCViewportGeometryDiagnosticSample = {
  trigger: string;
  matrix_event_id?: string;
  matrix_event_type?: string;
  matrix_event_sender?: string;
  client_recorded_at_ms?: number;
  scroll_top?: number;
  scroll_height?: number;
  client_height?: number;
  max_scroll_top?: number;
  distance_from_bottom?: number;
  scroll_content_height?: number;
  bottom_anchor_top?: number;
  bottom_anchor_bottom?: number;
  bottom_anchor_distance_from_viewport_bottom?: number;
  timeline_range_start?: number;
  timeline_range_end?: number;
  timeline_event_count?: number;
  visible_rendered_count?: number;
  viewport_first_event_id?: string;
  viewport_center_event_id?: string;
  viewport_last_event_id?: string;
  scroll_to_bottom_request_count?: number;
  live_bottom_transaction_phase?: 'queued' | 'committed' | 'cancelled';
  live_bottom_transaction_revision?: number;
  live_bottom_transaction_event_id?: string;
  live_bottom_previous_max_scroll_top?: number;
  live_bottom_current_max_scroll_top?: number;
  live_bottom_transaction_behavior?: 'instant' | 'smooth';
  at_bottom?: boolean;
  live_timeline_linked?: boolean;
  range_at_end?: boolean;
  range_at_start?: boolean;
  scroll_to_bottom_smooth?: boolean;
  backward_placeholder_present?: boolean;
  forward_placeholder_present?: boolean;
  document_has_focus?: boolean;
};

export type OysterunRouteCPromptShortcut = {
  name: string;
  title?: string | null;
  provider: string;
  relative_path: string;
  insert_path: string;
  source: 'provider_prompt_file';
};

export type OysterunRouteCPromptShortcutsResponse = {
  agent_id: string;
  session_id: string;
  provider: string;
  provider_supported: boolean;
  prompt_root: string | null;
  shortcuts: OysterunRouteCPromptShortcut[];
  // P647 Q3 B: the provider's own command names (no slash); empty for Codex and before the provider lists them.
  provider_commands?: string[];
  conflicts: Array<{
    name: string;
    kept_relative_path: string;
    omitted_relative_path: string;
    reason: 'case_insensitive_name_conflict';
  }>;
  skipped: Array<{
    relative_path: string;
    reason: 'symlink';
  }>;
};

export type OysterunRouteCProviderSkillStatusResponse = {
  agent_id: string;
  agent_folder?: string | null;
  provider: string;
  provider_supported?: boolean;
  installed: boolean;
  ownership_marker_valid: boolean;
  can_install?: boolean;
  disabled?: boolean;
  reason?: string;
  skill_set_target?: string | null;
  target_root?: string | null;
};

export type OysterunSessionNotificationSettings = {
  session_id: string;
  matrix_room_id?: string | null;
  matrix_room_bound?: boolean;
  notifications_enabled: boolean;
  per_session_notification_enabled: boolean;
  is_default?: boolean;
  updated_at?: string | null;
  storage_owner?:
    | 'agent_config_notifications_enabled'
    | 'host_config_session_notification_settings'
    | string;
  policy_source?: 'notifications.enabled' | string;
  compatibility_endpoint?: boolean;
  matrix_timeline_owner?: false;
  host_transcript_db_owner?: false;
  browser_local_storage_owner?: false;
};

export type OysterunHostPathRoots = {
  home: string;
  default: string;
};

export type OysterunAgentWebsiteMetadata = {
  enabled: boolean;
  configured: boolean;
  available: boolean;
  availability: 'available' | 'unavailable' | 'unconfigured';
  reason: string | null;
  reason_message: string | null;
  entry_path: string;
  canonical_entry_path: string;
  route_prefix: '/sites/';
  root: string | null;
  access: string | null;
  password_configured: boolean;
};

export type OysterunAgentCatalogEntry = {
  agent_id: string;
  display_name?: string | null;
  website?: OysterunAgentWebsiteMetadata | null;
};

export type OysterunAgentWebsiteCatalogEntry = {
  agent_id: string;
  display_name?: string | null;
  active?: boolean;
  website?: OysterunAgentWebsiteMetadata | null;
};

export type OysterunProjectRegistrationIssue = {
  code?: string | null;
  project_id?: string | null;
  folders?: string[] | null;
};

export type OysterunAgentCatalogResponse = {
  roots: OysterunHostPathRoots;
  agents?: OysterunAgentCatalogEntry[];
  websites?: OysterunAgentWebsiteCatalogEntry[];
  project_registration_issues?: OysterunProjectRegistrationIssue[];
};

export type OysterunRouteCWebsiteTarget = {
  agentId: string;
  entryPath: string;
  access?: string;
  source: 'session_status_website';
};

export type OysterunBrowseEntry = {
  name: string;
  path: string;
  kind: 'directory' | 'file';
  has_oysterun_config?: boolean;
};

export type OysterunBrowsePage = {
  path: string;
  parent: string | null;
  query: string;
  offset: number;
  limit: number;
  entries: OysterunBrowseEntry[];
  has_more: boolean;
  next_offset: number | null;
  returned_count: number;
  matched_count: number;
  scan_truncated: boolean;
  warning: string | null;
};

export type OysterunLargeToolOutputItem = {
  schema_version: 'routec.large_tool_event.v1';
  storage_generation?: 'sqlite_continuation_v1';
  tool_event_index: number;
  semantic_type: string;
  provider_turn_id?: string | null;
  provider_turn_id_kind?: string | null;
  target_turn_id?: string | null;
  provider_runtime_event_index?: number | null;
  source_user_event_id?: string | null;
  tool_name?: string | null;
  tool_call_id?: string | null;
  tool_is_error?: boolean | null;
  payload?: unknown;
  body?: string | null;
  search_indexed?: false;
};

export type OysterunToolEventDetailItem = {
  field: string;
  source?: string | null;
  semantic_type: string;
  tool_name?: string | null;
  tool_call_id?: string | null;
  tool_is_error?: boolean | null;
  byte_count?: number | null;
  line_count?: number | null;
  original_byte_count?: number | null;
  original_line_count?: number | null;
  selected_detail_top_only?: boolean;
  selected_detail_limit_bytes?: number | null;
  selected_detail_truncated?: boolean;
  selected_detail_truncation_reason?: string | null;
  chunk_index?: number | null;
  chunk_count?: number | null;
  content?: unknown;
};

export type OysterunToolLifecycleUpdate = {
  physical_event_index: number;
  provider_runtime_event_index?: number | null;
  semantic_type: 'tool.update' | 'tool.output' | string;
  update_kind: string;
  payload?: unknown;
  late: boolean;
};

export type OysterunToolLifecycleInvocation = {
  tool_call_id: string;
  tool_name?: string | null;
  provider?: string | null;
  provider_turn_id?: string | null;
  target_turn_id?: string | null;
  first_event_sequence: number;
  last_event_sequence: number;
  physical_event_count: number;
  state: 'active' | 'succeeded' | 'failed' | 'incomplete';
  incomplete_reason?: string | null;
  call?: unknown;
  updates: OysterunToolLifecycleUpdate[];
  output?: unknown;
  result?: unknown;
  late_update_count: number;
  selected_detail_truncated: boolean;
  selected_detail_limit_bytes: number;
};

export type OysterunToolEventDetailResponse = {
  status: 'ok' | 'unavailable' | 'ambiguous' | 'forbidden' | 'missing_identity';
  session_id: string;
  matrix_room_id: string;
  matrix_event_id: string;
  schema_version?: 'routec.unified_tool_lifecycle_detail.v1' | string;
  semantic_type?: string | null;
  tool_name?: string | null;
  tool_call_id?: string | null;
  tool_is_error?: boolean | null;
  provider_turn_id?: string | null;
  target_turn_id?: string | null;
  source_user_event_id?: string | null;
  detail_storage_kind?: string | null;
  original_byte_count?: number | null;
  original_line_count?: number | null;
  page: number;
  page_size?: number;
  page_count?: number;
  page_size_bytes?: number;
  selected_detail_top_only?: boolean;
  selected_detail_limit_bytes?: number | null;
  selected_detail_truncated?: boolean;
  truncated_field_count?: number | null;
  items?: OysterunToolEventDetailItem[];
  physical_event_count?: number;
  logical_invocation_count?: number;
  invocations: OysterunToolLifecycleInvocation[];
  storage_sources?: string[];
  physical_event_order_preserved?: boolean;
  aggregation_key?: string;
  detail_identity_kind?: 'session_room_event' | string;
  debug_tool_detail_source_ui_enabled?: boolean;
  resolver_path_fields_exposed?: false;
  tool_payload_local_paths_preserved?: true;
  tool_storage_generation: 'sqlite_continuation_v1';
  continuation_storage_kind: 'host_tool_event_continuation_sqlite';
  matrix_retained_plus_sqlite_continuation: true;
};

export type OysterunToolEventDetailRequest = {
  sessionId: string;
  matrixRoomId: string;
  matrixEventId: string;
  toolStorageGeneration: 'sqlite_continuation_v1';
  page?: number;
};

export type OysterunCompletedMessageNeighborsRequest = {
  roomId: string;
  anchorEventId?: string;
  anchorPosition?: 'latest';
};

export type OysterunLargeToolOutputResponse = {
  status: 'ok' | 'unavailable' | 'ambiguous' | 'forbidden';
  storage_kind?: 'host_tool_event_continuation_sqlite' | 'host_tool_event_legacy_jsonl_read_only';
  has_continuation: boolean;
  continuation_state: string;
  page: number;
  page_size: number;
  page_count?: number;
  matrix_retained_tool_event_count?: number;
  total_tool_event_count?: number;
  total_sqlite_tool_event_count?: number;
  total_legacy_tool_event_count?: number;
  notice_sent?: boolean;
  notice_matrix_event_id?: string | null;
  tool_event_count_label?: '1' | string;
  large_tool_ref?: string | null;
  items: OysterunLargeToolOutputItem[];
  sqlite_loaded?: boolean;
  legacy_jsonl_loaded?: boolean;
  legacy_migration_pending?: boolean;
  detail_page_1_matrix_retained?: boolean;
  explicit_detail_navigation_required?: boolean;
  matrix_large_ref_written?: false;
  matrix_large_tool_ref_written?: false;
  debug_tool_detail_source_ui_enabled?: boolean;
  resolver_path_fields_exposed?: false;
  sqlite_path_exposed?: false;
  tool_payload_local_paths_preserved?: true;
  matrix_chat_search_includes_continuation?: false;
  host_local_tool_event_continuation_sqlite?: boolean;
  legacy_jsonl_read_only_migration_fallback?: boolean;
};

export type OysterunLargeToolOutputRequest = {
  sessionId: string;
  matrixRoomId: string;
  toolStorageGeneration: 'sqlite_continuation_v1';
  page?: number;
  retainedEventId?: string;
  providerTurnId?: string;
  targetTurnId?: string;
  groupingKey?: string;
};

type OysterunProofBucket = {
  matrixClientInit?: Record<string, unknown>;
  matrixClientRecovery?: Record<string, unknown>;
  matrixClientRecoveryTrigger?: Record<string, unknown>[];
  sendReconciliation?: Record<string, unknown>[];
  semanticRows?: Record<string, unknown>[];
  semanticDiagnostics?: Record<string, unknown>[];
  cancelControls?: Record<string, unknown>[];
  interruptControls?: Record<string, unknown>[];
  terminalCommands?: Record<string, unknown>[];
  schedulerCommands?: Record<string, unknown>[];
  providerControls?: Record<string, unknown>[];
  sessionTransitions?: Record<string, unknown>[];
};

export type OysterunHost2IntakeProof = {
  marker: string;
  host_session_id: string;
  matrix_room_id: string;
  matrix_server_event_id: string | null;
  host2_receipt_target_event_id: string | null;
  host2_receipt_exact_user_event: boolean;
  host2_intake_state: string;
  host2_intake_state_reason: string | null;
  agent_turn_started: boolean;
  cancelable: boolean;
  cancel_outcome: string | null;
  provider_delivery_claimed: boolean;
  provider_delivery_attempted: boolean;
  provider_delivery_permitted: boolean;
  provider_delivery_blocked_reason: string | null;
  next_user_message_delivered_to_active_provider_session: boolean;
  provider_receives_canceled_user_event?: boolean | null;
  provider_received_event?: boolean | null;
  provider_started_event?: boolean | null;
  delivery_proof_columns?: Record<string, unknown> | null;
  same_event_both_canceled_and_started?: boolean;
  control_request_id?: string | null;
  control_outcome_id?: string | null;
  control_outcome?: string | null;
  cancel_request_semantic_event_source_hook?: Record<string, unknown> | null;
  cancel_outcome_semantic_event_source_hook?: Record<string, unknown> | null;
  source_user_event_id: string | null;
  source_user_event_id_raw_hash: string | null;
  source_user_event_id_raw_hash_kind: string | null;
  target_user_event_id_hash_kind?: string | null;
  phase1_pass_claimed?: false;
  closeout_readiness_claimed?: false;
  foundation_pass_claimed?: false;
  [key: string]: unknown;
};

export type OysterunHost2IntakeResponse = {
  status: string;
  proof: OysterunHost2IntakeProof;
  foundation_pass_claimed: false;
};

export type OysterunRouteCProviderLifecycle = {
  retry_suffix?: string | null;
  schema_version: 'routec.provider_lifecycle.v1';
  source: 'host_session_outbox_pending_control' | string;
  host_owned_provider_lifecycle: boolean;
  frontend_timeline_source_event_required: false;
  raw_payload_exposed: false;
  session_id: string;
  room_id: string | null;
  provider_id: string | null;
  display_name: string;
  state:
    | 'idle'
    | 'queued'
    | 'dispatching'
    | 'running'
    | 'pending_control'
    | 'completed'
    | 'failed'
    | 'interrupted'
    | 'canceled'
    | 'ambiguous'
    | 'stalled'
    | string;
  active: boolean;
  terminal: boolean;
  heartbeat_recommended: boolean;
  related_polling_allowed: boolean;
  cancelable: boolean;
  cancelability_source: 'host_outbox_state' | string;
  message_id: string | null;
  active_message_id: string | null;
  active_message_state: string | null;
  delivery_state: string | null;
  provider_delivery_claimed: boolean;
  provider_delivery_attempted: boolean;
  provider_delivery_state: string | null;
  host2_intake_state: string | null;
  agent_turn_started: boolean;
  source_user_event_id: string | null;
  source_user_event_id_hash: string | null;
  provider_turn_id: string | null;
  pending_control_request_count: number;
  updated_at: string | null;
};

export type OysterunHostSessionOutboxEntry = {
  id?: string;
  message_id?: string;
  state: string;
  delivery_state: string;
  can_cancel?: boolean;
  can_retry?: boolean;
  can_skip?: boolean;
  routec_matrix_delivery?: {
    source_user_event_id?: string | null;
    matrix_room_id?: string | null;
    provider_delivery_claimed?: boolean | null;
    provider_delivery_attempted?: boolean | null;
    provider_delivery_state?: string | null;
    host2_intake_proof?: Record<string, unknown> | null;
  } | null;
};

// P348 R4: Claude's background work (Claude Sessions only), from bridge 0.93 messages.
export type OysterunClaudeBackgroundTaskKind = 'agent' | 'command' | 'monitor';
export type OysterunClaudeBackgroundTask = {
  task_id: string;
  kind: OysterunClaudeBackgroundTaskKind;
  description: string | null;
  started_at: string | null;
  status: 'running' | 'stopped';
  stopped_at?: string;
  detail: {
    command?: string | null;
    subagent_type?: string | null;
    tool_uses?: number | null;
    current?: string | null;
    task?: string | null;
  };
};
export type OysterunClaudeBackgroundWork = {
  schema: 'oysterun.claude_background_work.v1' | string;
  replying: boolean;
  still_working: boolean;
  blocks_next_message: boolean;
  // P423 (Owner 2026-11-09): agy has no subagent stop; its rows have no x and there is no Stop all.
  stop_mode?: 'none';
  tasks: OysterunClaudeBackgroundTask[];
};

export type OysterunHostSessionSnapshotResponse = {
  schema_version?: 'routec.session_lifecycle_snapshot.v2' | string;
  agent_id: string;
  session_id: string;
  session_name?: string | null;
  provider?: string | null;
  latest_committed_seq?: number;
  delivery?: {
    state?: string | null;
    active_message_id?: string | null;
    active_message_state?: string | null;
    queued_count?: number;
  };
  outbox?: OysterunHostSessionOutboxEntry[];
  actionable_outbox?: OysterunHostSessionOutboxEntry[];
  pending_control_requests?: unknown[];
  provider_lifecycle?: OysterunRouteCProviderLifecycle;
  claude_background_work?: OysterunClaudeBackgroundWork;
  revision?: string;
  unchanged?: boolean;
};

export type OysterunCompletedSessionUnreadSummary = {
  status: 'session_list_previews';
  unread_session_count: number;
  completed_session_unread_schema_version?: string;
  previews?: Array<{
    session_id: string;
    latest_completed_event_id?: string | null;
    has_unread_completed_message?: boolean;
  }>;
};

export type OysterunSessionSwitcherRow = {
  kind: 'running' | 'history';
  session_id: string;
  agent_id: string;
  session_name: string;
  tags: string[];
  agent_folder: string | null;
  runtime: string | null;
  model: string | null;
  started_at: string | null;
  last_active_at: string | null;
  matrix_room_id: string | null;
  running: boolean;
  provider_lifecycle_active?: boolean;
  provider_activity?: 'typing' | 'working' | null;
  resume_supported: boolean;
  resume_state?: 'supported' | 'unavailable';
  resume_identity_kind?: string | null;
  resume_unavailable_reason: string | null;
  restore_failed: boolean;
  restore_failed_reason: string | null;
  /** P591: Linux confirmed the out-of-memory kill; otherwise an out-of-memory stop reads as suspected. */
  restore_failed_oom_confirmed?: boolean;
  manual_start_supported: boolean;
  manual_start_setup_reason: string | null;
  status?: string;
  last_message_preview?: string | null;
  latest_completed_event_id?: string | null;
  latest_completed_stream_seq?: number;
  read_through_stream_seq?: number;
  has_unread_completed_message?: boolean;
  telegram_listener_alert?: OysterunTelegramListenerAlert | null;
  // P343: the live Session using this folder's Telegram while it blocks this Session.
  telegram_folder_owner_session_id?: string | null;
};

export type OysterunSessionSwitcherProjection = OysterunCompletedSessionUnreadSummary & {
  session_rows: OysterunSessionSwitcherRow[];
  session_count: number;
  session_switcher_projection_contract: 'routec.p217_live_session_switcher_projection.v1';
  session_switcher_projection_batched: true;
  session_switcher_per_row_http_requests: 0;
  session_switcher_matrix_query_count: 0;
};

export type OysterunSessionDataView = {
  session_rows: OysterunSessionSwitcherRow[];
  previews: NonNullable<OysterunCompletedSessionUnreadSummary['previews']>;
  unread_session_count: number | null;
  core_status: SessionDataSnapshot['core_status'];
  decoration_status: SessionDataSnapshot['decoration_status'];
  error: string | null;
  generation: number;
  collection_id: string | null;
  collection_revision: number | null;
  stopped_count: number | null;
};

export type OysterunRouteCOptimisticProviderRespondingEvent = {
  status: 'accepted' | 'failed';
  roomId: string;
  sessionId: string | null;
  clientRequestId: string;
  eventId?: string | null;
  reason?: string | null;
  createdAt: number;
};

export const OYSTERUN_ROUTE_C_OPTIMISTIC_PROVIDER_RESPONDING_EVENT =
  'oysterun-routec-optimistic-provider-responding';

export function createOysterunRouteCOptimisticClientRequestId(): string {
  return `routec_optimistic_${globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)}`;
}

export function notifyOysterunRouteCOptimisticProviderResponding(
  detail: Omit<OysterunRouteCOptimisticProviderRespondingEvent, 'sessionId' | 'createdAt'> & {
    sessionId?: string | null;
    createdAt?: number;
  }
): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<OysterunRouteCOptimisticProviderRespondingEvent>(
      OYSTERUN_ROUTE_C_OPTIMISTIC_PROVIDER_RESPONDING_EVENT,
      {
        detail: {
          ...detail,
          sessionId: detail.sessionId ?? getOysterunHostSessionId() ?? null,
          createdAt: detail.createdAt ?? Date.now(),
        },
      }
    )
  );
}

export function subscribeOysterunRouteCOptimisticProviderResponding(
  listener: (detail: OysterunRouteCOptimisticProviderRespondingEvent) => void
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (event: Event) => {
    listener((event as CustomEvent<OysterunRouteCOptimisticProviderRespondingEvent>).detail);
  };
  window.addEventListener(OYSTERUN_ROUTE_C_OPTIMISTIC_PROVIDER_RESPONDING_EVENT, handler);
  return () =>
    window.removeEventListener(OYSTERUN_ROUTE_C_OPTIMISTIC_PROVIDER_RESPONDING_EVENT, handler);
}

export const OYSTERUN_RAW_EVENT_ID_HASH_KIND = 'raw_event_id_sha256';
export const OYSTERUN_ROUTEC_ROOM_ENTRY_CONTRACT = 'post_bootstrap_room_entry_readiness_v1';

export type OysterunRouteCRoomEntryBindingProof = {
  contract: typeof OYSTERUN_ROUTEC_ROOM_ENTRY_CONTRACT;
  host_session_id?: string;
  matrix_room_id?: string;
  matrix_room_ready: boolean;
  binding_source:
    | 'host_scoped_bootstrap'
    | 'host_session_route_without_bootstrap'
    | 'missing_host_session_route';
  direct_api_substitute_used: false;
  stale_text_selector_required: false;
  screenshot_identity_required: false;
};

const OYSTERUN_SEMANTIC_ROW_PROOF_IDENTITY_FIELDS = [
  'source_user_event_id_hash_kind',
  'source_user_event_id_hash',
  'matrix_room_id',
  'host_session_id',
  'source_user_event_id',
  'semantic_type',
  'semantic_category',
  'semantic_id',
  'renderer',
  'renderer_scope',
  'proof_scope',
  'countable_semantic_row',
  'provider_id',
  'provider_turn_id',
] as const;

const OYSTERUN_SEMANTIC_ROW_PROOF_OPTIONAL_IDENTITY_FIELDS = [
  'target_user_event_id_hash_kind',
  'target_user_event_id_hash',
  'cancel_outcome',
  'control_request_id',
  'control_outcome_id',
  'control_outcome',
  'control_kind',
  'control_family',
  'control_origin',
  'outcome',
  'actor',
  'allowed_actions',
  'durable',
  'replay_policy',
  'body_fallback_present',
  'target_id',
  'target_turn_id',
  'target_session_id',
  'source_id',
  'source_label',
  'agent_turn_started',
  'host2_intake_state',
  'provider_receives_canceled_user_event',
  'provider_received_event',
  'provider_started_event',
  'provider_started_for_target_event',
  'same_event_both_canceled_and_started',
  'duplicate_user_row_count',
  'outbox_delivery_state',
  'ambiguous_state',
] as const;

const OYSTERUN_SEMANTIC_DIAGNOSTIC_IDENTITY_FIELDS = [
  'semantic_id',
  'semantic_type',
  'semantic_category',
  'matrix_room_id',
  'host_session_id',
  'source_user_event_id',
  'source_user_event_id_hash',
  'source_user_event_id_hash_kind',
  'provider_id',
  'provider_turn_id',
  'semantic_proof_status',
] as const;

const OYSTERUN_SEMANTIC_ROW_PROOF_KEY_SEPARATOR = '\u001f';

declare global {
  interface Window {
    Capacitor?: {
      Plugins?: Record<string, unknown>;
      isPluginAvailable?: (name: string) => boolean;
      nativePromise?: (
        pluginName: string,
        methodName: string,
        options: Record<string, unknown>
      ) => Promise<unknown>;
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
    };
    __oysterunRouteCProofs?: OysterunProofBucket;
  }
}

let cachedBootstrap: OysterunMatrixBootstrapResponse | undefined;
// P408 requirement 3: a Session's Host-scoped token (still limited to its own
// room) is acquired once per page and reused on later switches, instead of a
// new token per switch. It is forgotten when the token is rejected or the
// client is recovered, and the next entry acquires a new one.
const reusableMatrixBootstraps = new Map<string, OysterunMatrixBootstrapResponse>();
let completedTurnProjectionBinding:
  | { mode: 'canonical'; generation: string }
  | { mode: 'legacy'; generation: string } = {
  mode: 'legacy',
  generation: 'pre-bootstrap',
};

export function getOysterunCompletedTurnProjectionBinding() {
  return { ...completedTurnProjectionBinding };
}

const HOST_SCOPED_CINNY_SESSION_BOOTSTRAP_PATH =
  '/routec/matrix/host-scoped-cinny-session-bootstrap';
const HOST_SESSION_SNAPSHOT_PATH = '/session/snapshot';
const HOST_SESSION_VIEWPORT_GEOMETRY_DIAGNOSTIC_PATH =
  '/session/routec-viewport-geometry-diagnostic';
const HOST_SESSION_INTERRUPT_PATH = '/session/interrupt';
const HOST_SESSION_BACKGROUND_TASK_STOP_PATH = '/session/background-task/stop';
const HOST_SESSION_RESTART_PATH = '/session/restart';
const HOST_SESSION_TERMINAL_COMMAND_PATH = '/session/terminal-command';
const HOST2_INTAKE_PROOF_PATH = '/routec/matrix/host2-intake';
const HOST2_INTAKE_CANCEL_PATH = '/routec/matrix/host2-intake/cancel';
const HOST_SEMANTIC_EVENTS_PATH = '/routec/matrix/semantic-events';
const ROUTEC_CLIENT_AUTH_LOSS_DIAGNOSTIC_PATH = '/routec/matrix/client-auth-loss-diagnostic';
const OYSTERUN_CLEAN_SESSION_APP_PREFIX = '/app/sessions';
const OYSTERUN_CLEAN_SESSION_CHAT_FOCUS_EVENT_QUERY_PARAM = 'focus_event_id';
const OYSTERUN_ROUTE_C_ACTIVE_ROOM_TIMELINE_FOCUS_EVENT =
  'oysterun-routec-active-room-timeline-focus';
const ROUTE_C_INSERT_PATH_QUERY_PARAM = 'insert_path';
const HOST_PROVIDER_CONTROL_RESPONSE_PATH = '/routec/provider-control-response';
const ROUTE_C_PATH_MEMORY_STORAGE_KEY = 'oysterun_routec_path_context_v1';
const OYSTERUN_DASHBOARD_TOKEN_STORAGE_KEY = 'oysterun_token';
const OYSTERUN_SEMANTIC_NAMESPACE = 'org.oysterun.semantic.v1';
const ROUTEC_MATRIX_RECOVERY_PROOF_SOURCE = 'routec_matrix_sync_budget_recovery';
export const ROUTEC_MATRIX_RECOVERY_DEBUG_QUERY_PARAM = 'routec_matrix_recovery_debug';
const ROUTEC_MATRIX_RECOVERY_DEBUG_ALLOWED_VALUES = new Set(['1', 'true', 'visible']);
const OYSTERUN_CANCEL_SEMANTIC_TYPES = new Set([
  'control.request',
  'control.outcome',
  'control.cancel.request',
  'control.cancel.outcome',
]);

function normalizeString(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

export function isOysterunLocalDebugOrigin(): boolean {
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

export function isOysterunRouteCMatrixRecoveryDebugTriggerEnabled(): boolean {
  const debugValue = new URLSearchParams(window.location.search).get(
    ROUTEC_MATRIX_RECOVERY_DEBUG_QUERY_PARAM
  );
  return (
    isOysterunLocalDebugOrigin() &&
    ROUTEC_MATRIX_RECOVERY_DEBUG_ALLOWED_VALUES.has((debugValue ?? '').toLowerCase())
  );
}

export type OysterunRouteCMatrixRecoveryDebugTriggerKind =
  | 'debug_visible_notification_resume_fallback'
  | 'debug_visible_matrix_facade_recovery';

export type OysterunRouteCMatrixRecoveryDebugDetail = {
  reason: OysterunRouteCMatrixRecoveryDebugTriggerKind;
  source: 'debug_visible_fallback';
  targetUrl: string;
  sameUrl: true;
  force_recovery: true;
  debug_gate: typeof ROUTEC_MATRIX_RECOVERY_DEBUG_QUERY_PARAM;
  debug_gate_local_origin_only: true;
  real_notificationclick_claimed: false;
  synthetic_service_worker_message_used: false;
  dashboard_auth_cleared: false;
  local_storage_cleared: false;
  browser_storage_mutated: false;
  matrix_token_mutated: false;
  host_matrix_storage_mutated: false;
  raw_secret_material_exposed: false;
};

export function buildOysterunRouteCMatrixRecoveryDebugDetail(
  reason: OysterunRouteCMatrixRecoveryDebugTriggerKind
): OysterunRouteCMatrixRecoveryDebugDetail {
  return {
    reason,
    source: 'debug_visible_fallback',
    targetUrl: window.location.href,
    sameUrl: true,
    force_recovery: true,
    debug_gate: ROUTEC_MATRIX_RECOVERY_DEBUG_QUERY_PARAM,
    debug_gate_local_origin_only: true,
    real_notificationclick_claimed: false,
    synthetic_service_worker_message_used: false,
    dashboard_auth_cleared: false,
    local_storage_cleared: false,
    browser_storage_mutated: false,
    matrix_token_mutated: false,
    host_matrix_storage_mutated: false,
    raw_secret_material_exposed: false,
  };
}

export function isOysterunRouteCMatrixRecoveryDebugDetail(
  detail: unknown
): detail is OysterunRouteCMatrixRecoveryDebugDetail {
  const candidate = detail as Partial<OysterunRouteCMatrixRecoveryDebugDetail> | undefined;
  return (
    isOysterunRouteCMatrixRecoveryDebugTriggerEnabled() &&
    candidate?.source === 'debug_visible_fallback' &&
    candidate.force_recovery === true &&
    candidate.debug_gate === ROUTEC_MATRIX_RECOVERY_DEBUG_QUERY_PARAM &&
    candidate.synthetic_service_worker_message_used === false &&
    candidate.dashboard_auth_cleared === false &&
    candidate.local_storage_cleared === false &&
    candidate.browser_storage_mutated === false &&
    candidate.matrix_token_mutated === false &&
    candidate.host_matrix_storage_mutated === false &&
    candidate.raw_secret_material_exposed === false
  );
}

export function recordOysterunRouteCMatrixRecoveryTriggerProof(
  proof: Record<string, unknown>
): void {
  recordOysterunProof('matrixClientRecoveryTrigger', {
    schema_version: 'routec.matrix_recovery_debug_trigger.v1',
    source: ROUTEC_MATRIX_RECOVERY_PROOF_SOURCE,
    debug_gate: ROUTEC_MATRIX_RECOVERY_DEBUG_QUERY_PARAM,
    debug_gate_enabled: isOysterunRouteCMatrixRecoveryDebugTriggerEnabled(),
    debug_gate_local_origin_only: true,
    real_notificationclick_claimed: false,
    synthetic_service_worker_message_used: false,
    dashboard_auth_cleared: false,
    local_storage_cleared: false,
    browser_storage_mutated: false,
    matrix_token_mutated: false,
    host_matrix_storage_mutated: false,
    private_host_api_primary_proof: false,
    raw_secret_material_exposed: false,
    ...proof,
  });
}

function consumeOysterunDashboardTokenFromHash(): string | undefined {
  const rawHash = window.location.hash || '';
  if (!rawHash.includes(`${OYSTERUN_DASHBOARD_TOKEN_STORAGE_KEY}=`)) return undefined;

  const params = new URLSearchParams(rawHash.replace(/^#/, ''));
  const token = normalizeString(params.get(OYSTERUN_DASHBOARD_TOKEN_STORAGE_KEY));
  if (!token) return undefined;

  try {
    window.localStorage.setItem(OYSTERUN_DASHBOARD_TOKEN_STORAGE_KEY, token);
  } catch {
    // Storage can be unavailable in constrained WebViews; keep the token for this request.
  }

  params.delete(OYSTERUN_DASHBOARD_TOKEN_STORAGE_KEY);
  const nextHash = params.toString();
  window.history.replaceState(
    window.history.state,
    '',
    `${window.location.pathname}${window.location.search}${nextHash ? `#${nextHash}` : ''}`
  );
  return token;
}

function readOysterunDashboardTokenFromStorage(): string | undefined {
  try {
    return normalizeString(window.localStorage.getItem(OYSTERUN_DASHBOARD_TOKEN_STORAGE_KEY));
  } catch {
    return undefined;
  }
}

async function sha256HexForOysterunDiagnostic(value: string | undefined): Promise<string | null> {
  if (!value) return null;
  return sha256Hex(value);
}

function isOysterunCapacitorIOSRuntime(): boolean {
  return isOysterunIOSApp();
}

function getOysterunDashboardTokenForHostRequest(path: string): string | undefined {
  let target: URL;
  try {
    target = new URL(path, window.location.origin);
  } catch {
    return undefined;
  }
  if (target.origin !== window.location.origin) return undefined;
  return consumeOysterunDashboardTokenFromHash() ?? readOysterunDashboardTokenFromStorage();
}

const OYSTERUN_TERMINAL_STREAM_PROTOCOL = 'oysterun-terminal-v1';
const OYSTERUN_DASHBOARD_TOKEN_PROTOCOL_PREFIX = 'oysterun-dashboard-token.';

/**
 * WebSocket constructors cannot attach the Authorization header used by Host
 * requests. Present the same-origin dashboard token as a subprotocol instead;
 * unlike a query parameter, it never enters URLs, history, or access logs.
 */
export function getOysterunTerminalStreamProtocols(path: string): string[] {
  let target: URL;
  try {
    target = new URL(path, window.location.origin);
  } catch {
    return [OYSTERUN_TERMINAL_STREAM_PROTOCOL];
  }
  const expectedWebSocketProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  if (target.protocol !== expectedWebSocketProtocol || target.host !== window.location.host) {
    return [OYSTERUN_TERMINAL_STREAM_PROTOCOL];
  }
  const token = getOysterunDashboardTokenForHostRequest(`${target.pathname}${target.search}`);
  return token
    ? [OYSTERUN_TERMINAL_STREAM_PROTOCOL, `${OYSTERUN_DASHBOARD_TOKEN_PROTOCOL_PREFIX}${token}`]
    : [OYSTERUN_TERMINAL_STREAM_PROTOCOL];
}

function buildOysterunHostJsonHeaders(path: string, initHeaders?: HeadersInit): Headers {
  const headers = new Headers({
    'Content-Type': 'application/json',
    'X-Oysterun-RouteC': 'foundation',
  });
  new Headers(initHeaders).forEach((value, key) => headers.set(key, value));
  const token = getOysterunDashboardTokenForHostRequest(path);
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return headers;
}

function canonicalOysterunControlSemanticType(semanticType: string): string {
  if (semanticType === 'control.cancel.request') return 'control.request';
  if (semanticType === 'control.cancel.outcome') return 'control.outcome';
  return semanticType;
}

function canonicalOysterunControlOutcome(outcome: string | null | undefined): string | null {
  if (!outcome) return null;
  if (outcome === 'too_late_to_cancel') return 'too_late';
  if (
    outcome === 'internal_error' ||
    outcome === 'host2_intake_not_cancelable' ||
    outcome === 'matrix_event_not_stable_for_cancel'
  ) {
    return 'failed';
  }
  if (outcome === 'host2_intake_not_found') return 'not_found';
  return outcome;
}

type OysterunCancelSemanticCommitResponse = {
  status: 'semantic_matrix_event_committed' | 'semantic_matrix_event_not_committed';
  matrix_room_id: string;
  event_type: 'm.room.message';
  txn_id: string;
  event_id: string | null;
  semantic_type: string;
  content: Record<string, unknown>;
  committed_by: string;
  foundation_pass_claimed: false;
  [key: string]: unknown;
};

export type OysterunCancelSemanticCommitProof = {
  semantic_type: string;
  txn_id: string;
  event_id: string;
  matrix_room_id: string;
  target_user_event_id: string;
  control_request_id: string;
  committed_by: string;
};

type HostSessionRouteSource = 'query_session_id' | 'query_host_session_id' | 'clean_session_path';

type HostSessionRoute = {
  sessionId: string;
  source: HostSessionRouteSource;
  initialSource: HostSessionRouteSource;
};

function proofBucket(): OysterunProofBucket {
  window.__oysterunRouteCProofs ??= {
    sendReconciliation: [],
    semanticRows: [],
    semanticDiagnostics: [],
    cancelControls: [],
  };
  return window.__oysterunRouteCProofs;
}

export function getOysterunSemanticRowProofIdentityFields(): readonly string[] {
  return OYSTERUN_SEMANTIC_ROW_PROOF_IDENTITY_FIELDS;
}

function requiredSemanticRowProofIdentityValue(
  proof: Record<string, unknown>,
  field: typeof OYSTERUN_SEMANTIC_ROW_PROOF_IDENTITY_FIELDS[number]
): string {
  const value = proof[field];
  if (field === 'countable_semantic_row') {
    if (value !== false) {
      throw new Error('Oysterun semantic renderer proof requires countable_semantic_row=false.');
    }
    return 'false';
  }
  if (typeof value === 'string' && value.trim()) {
    if (field === 'source_user_event_id_hash_kind' && value !== OYSTERUN_RAW_EVENT_ID_HASH_KIND) {
      throw new Error(
        'Oysterun semantic renderer proof requires raw_event_id_sha256 source binding.'
      );
    }
    if (field === 'proof_scope' && value !== 'semantic-detail-readout') {
      throw new Error('Oysterun semantic renderer proof requires semantic-detail-readout scope.');
    }
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  throw new Error(`Oysterun semantic renderer proof missing required identity field: ${field}.`);
}

function optionalSemanticRowProofIdentityValue(
  proof: Record<string, unknown>,
  field: typeof OYSTERUN_SEMANTIC_ROW_PROOF_OPTIONAL_IDENTITY_FIELDS[number]
): string {
  const value = proof[field];
  if (value === undefined || value === null || value === '') return '';
  if (field === 'allowed_actions' && Array.isArray(value)) {
    return value
      .map((entry) => {
        if (typeof entry !== 'string') {
          throw new Error('Oysterun semantic renderer proof has invalid allowed_actions entry.');
        }
        return entry.trim();
      })
      .filter((entry) => entry.length > 0)
      .join(',');
  }
  if (typeof value === 'string') {
    if (field === 'target_user_event_id_hash_kind' && value !== OYSTERUN_RAW_EVENT_ID_HASH_KIND) {
      throw new Error(
        'Oysterun semantic renderer proof requires raw_event_id_sha256 target binding when present.'
      );
    }
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  throw new Error(`Oysterun semantic renderer proof has invalid identity field: ${field}.`);
}

export function buildOysterunSemanticRowProofIdentityKey(proof: Record<string, unknown>): string {
  return [
    ...OYSTERUN_SEMANTIC_ROW_PROOF_IDENTITY_FIELDS.map((field) =>
      requiredSemanticRowProofIdentityValue(proof, field)
    ),
    ...OYSTERUN_SEMANTIC_ROW_PROOF_OPTIONAL_IDENTITY_FIELDS.map((field) =>
      optionalSemanticRowProofIdentityValue(proof, field)
    ),
  ].join(OYSTERUN_SEMANTIC_ROW_PROOF_KEY_SEPARATOR);
}

export type OysterunSemanticReadoutProofClassification = {
  current_source_proof_eligible: boolean;
  semantic_success_countable: boolean;
  semantic_proof_status:
    | 'current_source_raw_event_id_hash_kind_ready'
    | 'diagnostic_non_countable_pre_source_or_stale_readout'
    | 'blocked_current_source_missing_raw_event_id_hash_kind'
    | 'blocked_current_source_invalid_raw_event_id_hash_kind'
    | 'diagnostic_non_countable_incomplete_identity';
  proof_surface_mode: 'canonical_current_readout_by_identity' | 'diagnostic_non_countable_readout';
  missing_identity_fields: string[];
  invalid_identity_fields: string[];
};

function semanticProofStringValue(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function semanticProofFieldHasValue(value: unknown): boolean {
  if (value === false) return true;
  if (typeof value === 'number') return Number.isFinite(value);
  return semanticProofStringValue(value) !== undefined;
}

function collectSemanticRowIdentityIssues(proof: Record<string, unknown>): {
  missing_identity_fields: string[];
  invalid_identity_fields: string[];
} {
  const missing_identity_fields: string[] = [];
  const invalid_identity_fields: string[] = [];
  for (const field of OYSTERUN_SEMANTIC_ROW_PROOF_IDENTITY_FIELDS) {
    const value = proof[field];
    if (field === 'countable_semantic_row') {
      if (value !== false) invalid_identity_fields.push(field);
      continue;
    }
    if (field === 'source_user_event_id_hash_kind') {
      const hashKind = semanticProofStringValue(value);
      if (!hashKind) {
        missing_identity_fields.push(field);
      } else if (hashKind !== OYSTERUN_RAW_EVENT_ID_HASH_KIND) {
        invalid_identity_fields.push(field);
      }
      continue;
    }
    if (field === 'proof_scope') {
      const proofScope = semanticProofStringValue(value);
      if (!proofScope) {
        missing_identity_fields.push(field);
      } else if (proofScope !== 'semantic-detail-readout') {
        invalid_identity_fields.push(field);
      }
      continue;
    }
    if (!semanticProofFieldHasValue(value)) {
      missing_identity_fields.push(field);
    }
  }
  return { missing_identity_fields, invalid_identity_fields };
}

export function classifyOysterunSemanticRowReadout(
  proof: Record<string, unknown>
): OysterunSemanticReadoutProofClassification {
  const { missing_identity_fields, invalid_identity_fields } =
    collectSemanticRowIdentityIssues(proof);
  if (missing_identity_fields.length === 0 && invalid_identity_fields.length === 0) {
    return {
      current_source_proof_eligible: true,
      semantic_success_countable: true,
      semantic_proof_status: 'current_source_raw_event_id_hash_kind_ready',
      proof_surface_mode: 'canonical_current_readout_by_identity',
      missing_identity_fields,
      invalid_identity_fields,
    };
  }

  const hasSourceEventId = semanticProofStringValue(proof.source_user_event_id) !== undefined;
  const hasSourceEventHash =
    semanticProofStringValue(proof.source_user_event_id_hash) !== undefined;
  const sourceHashKind = semanticProofStringValue(proof.source_user_event_id_hash_kind);
  const hasSourceBinding = hasSourceEventId || hasSourceEventHash || sourceHashKind !== undefined;
  const missingHashKind = missing_identity_fields.includes('source_user_event_id_hash_kind');
  const invalidHashKind = invalid_identity_fields.includes('source_user_event_id_hash_kind');

  if (invalidHashKind && hasSourceBinding) {
    return {
      current_source_proof_eligible: false,
      semantic_success_countable: false,
      semantic_proof_status: 'blocked_current_source_invalid_raw_event_id_hash_kind',
      proof_surface_mode: 'diagnostic_non_countable_readout',
      missing_identity_fields,
      invalid_identity_fields,
    };
  }

  if (missingHashKind && hasSourceBinding) {
    return {
      current_source_proof_eligible: false,
      semantic_success_countable: false,
      semantic_proof_status: 'blocked_current_source_missing_raw_event_id_hash_kind',
      proof_surface_mode: 'diagnostic_non_countable_readout',
      missing_identity_fields,
      invalid_identity_fields,
    };
  }

  return {
    current_source_proof_eligible: false,
    semantic_success_countable: false,
    semantic_proof_status: hasSourceBinding
      ? 'diagnostic_non_countable_incomplete_identity'
      : 'diagnostic_non_countable_pre_source_or_stale_readout',
    proof_surface_mode: 'diagnostic_non_countable_readout',
    missing_identity_fields,
    invalid_identity_fields,
  };
}

function semanticDiagnosticIdentityValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function buildOysterunSemanticDiagnosticIdentityKey(proof: Record<string, unknown>): string {
  return OYSTERUN_SEMANTIC_DIAGNOSTIC_IDENTITY_FIELDS.map((field) =>
    semanticDiagnosticIdentityValue(proof[field])
  ).join(OYSTERUN_SEMANTIC_ROW_PROOF_KEY_SEPARATOR);
}

export function recordOysterunSemanticDiagnostic(proof: Record<string, unknown>) {
  const proofs = proofBucket();
  const now = new Date().toISOString();
  const diagnostic = {
    ...proof,
    at: now,
    proof_surface_mode: 'diagnostic_non_countable_readout',
    current_source_proof_eligible: false,
    semantic_success_countable: false,
    countable_semantic_row: false,
  };
  const identityKey = buildOysterunSemanticDiagnosticIdentityKey(diagnostic);
  const list = proofs.semanticDiagnostics ?? [];
  const existingIndex = list.findIndex(
    (item) => buildOysterunSemanticDiagnosticIdentityKey(item) === identityKey
  );
  if (existingIndex >= 0) {
    const existing = list[existingIndex];
    if (!existing) {
      throw new Error('Oysterun semantic diagnostic proof identity lookup failed.');
    }
    const existingObservationCount =
      typeof existing.proof_observation_count === 'number' ? existing.proof_observation_count : 1;
    list[existingIndex] = {
      ...existing,
      ...diagnostic,
      first_observed_at:
        typeof existing.first_observed_at === 'string'
          ? existing.first_observed_at
          : typeof existing.at === 'string'
          ? existing.at
          : now,
      last_observed_at: now,
      proof_observation_count: existingObservationCount + 1,
    };
  } else {
    list.push({
      ...diagnostic,
      first_observed_at: now,
      last_observed_at: now,
      proof_observation_count: 1,
    });
  }
  proofs.semanticDiagnostics = list;
}

function buildOysterunCleanSessionAppPath(
  sessionId: string,
  page: 'chat' | 'profile' | 'loop' | 'explorer' | 'file-preview',
  params?: URLSearchParams
): string {
  const normalizedSessionId = sessionId.trim();
  if (!normalizedSessionId) {
    throw new Error('Oysterun clean session route requires a Host session id.');
  }
  const cleanPath = `${OYSTERUN_CLEAN_SESSION_APP_PREFIX}/${encodeURIComponent(
    normalizedSessionId
  )}/${page}`;
  const query = params?.toString();
  return `${cleanPath}${query ? `?${query}` : ''}`;
}

function buildOysterunCleanSessionChatFocusPath(sessionId: string, eventId: string): string {
  const normalizedEventId = eventId.trim();
  if (!normalizedEventId) {
    throw new Error('Oysterun clean session chat focus requires a Matrix event id.');
  }
  return buildNormalizedSessionChatPath(sessionId, { focusEventId: normalizedEventId });
}

export type OysterunCleanSessionSurface = 'chat' | 'profile' | 'loop' | 'explorer' | 'file-preview';

export function getOysterunCleanSessionSurfaceFromPathname(
  pathname = window.location.pathname
): OysterunCleanSessionSurface | undefined {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length !== 4 || parts[0] !== 'app' || parts[1] !== 'sessions') return undefined;
  const surface = parts[3];
  if (
    surface === 'chat' ||
    surface === 'profile' ||
    surface === 'loop' ||
    surface === 'explorer' ||
    surface === 'file-preview'
  ) {
    return surface;
  }
  return undefined;
}

function readCleanSessionRouteFromPathname(
  pathname = window.location.pathname
): HostSessionRoute | undefined {
  const parts = pathname.split('/').filter(Boolean);
  if (getOysterunCleanSessionSurfaceFromPathname(pathname)) {
    const sessionId = decodeURIComponent(parts[2] ?? '').trim();
    if (sessionId) {
      return {
        sessionId,
        source: 'clean_session_path',
        initialSource: 'clean_session_path',
      };
    }
  }
  return undefined;
}

export function getOysterunHostSessionIdFromPathname(pathname: string): string | undefined {
  return readCleanSessionRouteFromPathname(pathname)?.sessionId;
}

export function isOysterunCleanSessionChatPath(pathname = window.location.pathname): boolean {
  return getOysterunCleanSessionSurfaceFromPathname(pathname) === 'chat';
}

export function isOysterunCleanSessionAppPath(pathname = window.location.pathname): boolean {
  return readCleanSessionRouteFromPathname(pathname) !== undefined;
}

// The Chat stays mounted behind App pages; it may set the address only when no
// other page owns it. A Session's Explorer, Profile, Loop and file preview keep
// their URL (R1027-OW11), and so does the website view, whose session_id can
// make another Session current behind it (P613 F1: a /sites link in a Search
// result opened while the Chat showed a different Session).
export function isOysterunChatAddressOwnedByAnotherPage(pathname: string): boolean {
  if (pathname === '/app/browser') return true;
  return readCleanSessionRouteFromPathname(pathname) !== undefined && getOysterunCleanSessionSurfaceFromPathname(pathname) !== 'chat';
}

function readHostSessionRoute(): HostSessionRoute | undefined {
  const cleanSessionRoute = readCleanSessionRouteFromPathname();
  if (cleanSessionRoute) return cleanSessionRoute;
  const params = new URLSearchParams(window.location.search);
  const fromSessionIdQuery = params.get('session_id');
  if (fromSessionIdQuery?.trim()) {
    return {
      sessionId: fromSessionIdQuery.trim(),
      source: 'query_session_id',
      initialSource: 'query_session_id',
    };
  }
  const fromHostSessionIdQuery = params.get('host_session_id');
  if (fromHostSessionIdQuery?.trim()) {
    return {
      sessionId: fromHostSessionIdQuery.trim(),
      source: 'query_host_session_id',
      initialSource: 'query_host_session_id',
    };
  }
  return undefined;
}

function readOysterunRouteCPathMemoryStorage(): OysterunRouteCPathMemory {
  try {
    const rawValue = window.localStorage.getItem(ROUTE_C_PATH_MEMORY_STORAGE_KEY);
    if (!rawValue) {
      return {};
    }
    const parsed = JSON.parse(rawValue) as OysterunRouteCPathMemory;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return parsed;
  } catch (err) {
    console.warn('[oysterun-routec] failed to read path helper memory', err);
    return {};
  }
}

function getOysterunRouteCPathMemorySessionId(): string | undefined {
  return getOysterunHostSessionId() ?? readHostSessionRoute()?.sessionId;
}

function getOysterunActiveTimelineFocusHostSessionId(): string | undefined {
  return getOysterunHostSessionId() ?? readHostSessionRoute()?.sessionId;
}

export function isOysterunHostSessionChatFocusNavigationNoop(eventId: string): boolean {
  const hostSessionId = getOysterunActiveTimelineFocusHostSessionId();
  const targetPath = hostSessionId
    ? buildOysterunCleanSessionChatFocusPath(hostSessionId, eventId)
    : '';
  if (!hostSessionId || !targetPath || typeof window === 'undefined') return false;
  return (
    classifySessionChatNavigationFromUrls({
      committedSessionId: hostSessionId,
      currentUrl: `${window.location.pathname}${window.location.search}`,
      targetUrl: targetPath,
      source: 'focus_event_link',
      historyPolicy: 'push',
    }) === SESSION_CHAT_NAVIGATION_OUTCOMES.NOOP_EQUIVALENT
  );
}

function isOysterunActiveRoomTimelineFocusDetail(
  value: unknown
): value is OysterunRouteCActiveRoomTimelineFocusDetail {
  const detail = value as Partial<OysterunRouteCActiveRoomTimelineFocusDetail> | undefined;
  return (
    typeof detail?.hostSessionId === 'string' &&
    detail.hostSessionId.trim().length > 0 &&
    typeof detail.roomId === 'string' &&
    detail.roomId.trim().length > 0 &&
    typeof detail.eventId === 'string' &&
    detail.eventId.trim().length > 0 &&
    (detail.source === 'message_search_open' ||
      detail.source === 'pinned_message_open' ||
      detail.source === 'completed_message_neighbor_navigation' ||
      detail.source === 'message_source_prompt_navigation') &&
    detail.samePageFocusCommand === true &&
    detail.primaryFocusLoader === 'RoomTimeline.handleOpenEvent/loadEventTimeline'
  );
}

export function requestOysterunActiveRoomTimelineFocus({
  roomId,
  eventId,
  source,
}: {
  roomId: string;
  eventId: string;
  source: OysterunRouteCActiveRoomTimelineFocusSource;
}): boolean {
  const hostSessionId = getOysterunActiveTimelineFocusHostSessionId();
  if (!hostSessionId || typeof window === 'undefined') return false;
  const normalizedRoomId = roomId.trim();
  const normalizedEventId = eventId.trim();
  if (!normalizedRoomId || !normalizedEventId) return false;
  if (isOysterunHostSessionChatFocusNavigationNoop(normalizedEventId)) return true;

  const detail: OysterunRouteCActiveRoomTimelineFocusDetail = {
    hostSessionId,
    roomId: normalizedRoomId,
    eventId: normalizedEventId,
    source,
    handled: false,
    handledBy: null,
    samePageFocusCommand: true,
    primaryFocusLoader: 'RoomTimeline.handleOpenEvent/loadEventTimeline',
    cleanFocusUrlFallbackAvailable: Boolean(getOysterunHostSessionChatFocusPath(normalizedEventId)),
    appStaticShellReloadAllowed: false,
    genericHomeRouteAllowed: false,
    domOnlyFocusAllowed: false,
    jumpToBottomAllowed: false,
  };

  window.dispatchEvent(
    new CustomEvent<OysterunRouteCActiveRoomTimelineFocusDetail>(
      OYSTERUN_ROUTE_C_ACTIVE_ROOM_TIMELINE_FOCUS_EVENT,
      { detail }
    )
  );
  return detail.handled === true;
}

export function requestOysterunSourcePromptFocus(
  roomId: string,
  eventId: string
): Promise<boolean> {
  const hostSessionId = getOysterunActiveTimelineFocusHostSessionId();
  if (!hostSessionId || !roomId || !eventId.startsWith('$')) return Promise.resolve(false);
  const detail: OysterunRouteCActiveRoomTimelineFocusDetail = {
    hostSessionId,
    roomId,
    eventId,
    source: 'message_source_prompt_navigation',
    handled: false,
    handledBy: null,
    samePageFocusCommand: true,
    primaryFocusLoader: 'RoomTimeline.handleOpenEvent/loadEventTimeline',
    cleanFocusUrlFallbackAvailable: false,
    appStaticShellReloadAllowed: false,
    genericHomeRouteAllowed: false,
    domOnlyFocusAllowed: false,
    jumpToBottomAllowed: false,
  };
  window.dispatchEvent(
    new CustomEvent(OYSTERUN_ROUTE_C_ACTIVE_ROOM_TIMELINE_FOCUS_EVENT, { detail })
  );
  return detail.handled && detail.result ? detail.result : Promise.resolve(false);
}

export function subscribeOysterunActiveRoomTimelineFocus(
  roomId: string,
  onFocus: (eventId: string, detail: OysterunRouteCActiveRoomTimelineFocusDetail) => void
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const normalizedRoomId = roomId.trim();
  const handler = (event: Event) => {
    const detail = event instanceof CustomEvent ? event.detail : undefined;
    if (!isOysterunActiveRoomTimelineFocusDetail(detail)) return;
    const activeHostSessionId = getOysterunActiveTimelineFocusHostSessionId();
    if (!activeHostSessionId) return;
    if (detail.hostSessionId !== activeHostSessionId || detail.roomId !== normalizedRoomId) return;

    onFocus(detail.eventId, detail);
    detail.handled = true;
    detail.handledBy = 'active_room_timeline';
  };

  window.addEventListener(OYSTERUN_ROUTE_C_ACTIVE_ROOM_TIMELINE_FOCUS_EVENT, handler);
  return () =>
    window.removeEventListener(OYSTERUN_ROUTE_C_ACTIVE_ROOM_TIMELINE_FOCUS_EVENT, handler);
}

export function getOysterunRouteCPathMemory(): OysterunRouteCPathMemorySnapshot {
  const sessionId = getOysterunRouteCPathMemorySessionId();
  const memory = readOysterunRouteCPathMemoryStorage();
  return {
    explorerPath: sessionId ? memory.explorer_paths?.[sessionId] ?? '' : '',
    previewPath: sessionId ? memory.preview_paths?.[sessionId] ?? '' : '',
  };
}

export function rememberOysterunRouteCExplorerPath(path: string): void {
  const sessionId = getOysterunRouteCPathMemorySessionId();
  const normalizedPath = path.trim();
  if (!sessionId || !normalizedPath) return;
  const memory = readOysterunRouteCPathMemoryStorage();
  const nextMemory: OysterunRouteCPathMemory = {
    ...memory,
    explorer_paths: {
      ...(memory.explorer_paths ?? {}),
      [sessionId]: normalizedPath,
    },
  };
  window.localStorage.setItem(ROUTE_C_PATH_MEMORY_STORAGE_KEY, JSON.stringify(nextMemory));
}

export function getOysterunRouteCMatrixActorRegistry(): OysterunMatrixActorRegistry | undefined {
  return (
    cachedBootstrap?.routec_matrix_actor_registry ??
    cachedBootstrap?.binding.routec_matrix_actor_registry
  );
}

export function getOysterunHostSessionRouteSearch(): string | undefined {
  const route = readHostSessionRoute();
  if (!route) return undefined;
  const params = new URLSearchParams();
  params.set(
    route.source === 'query_host_session_id' ? 'host_session_id' : 'session_id',
    route.sessionId
  );
  return `?${params.toString()}`;
}

export function getOysterunHostSessionsPath(): string | undefined {
  const route = readHostSessionRoute();
  if (!route) return undefined;
  return '/app/sessions';
}

export function getOysterunHostSessionChatPath(): string | undefined {
  const route = readHostSessionRoute();
  if (!route) return undefined;
  return buildOysterunCleanSessionAppPath(route.sessionId, 'chat');
}

export function getOysterunHostSessionChatPathForSession(sessionId: string): string {
  return buildNormalizedSessionChatPath(sessionId);
}

export function getOysterunHostSessionChatFocusPath(eventId: string): string | undefined {
  const route = readHostSessionRoute();
  if (!route) return undefined;
  return buildOysterunCleanSessionChatFocusPath(route.sessionId, eventId);
}

export { normalizeOysterunRouteCSiteBrowserTarget };

export function getOysterunHostSessionBrowserPath(target: string): string | undefined {
  const route = readHostSessionRoute();
  if (!route) return undefined;
  const normalizedTarget = normalizeOysterunRouteCSiteBrowserTarget(target);
  if (!normalizedTarget) return undefined;
  const params = new URLSearchParams();
  params.set('target', normalizedTarget);
  params.set('session_id', route.sessionId);
  params.set('source', 'chat');
  params.set('return_path', buildOysterunCleanSessionAppPath(route.sessionId, 'chat'));
  return `/app/browser?${params.toString()}`;
}

export function getOysterunHostBrowserPath(
  target: string,
  options: { source?: 'chat' | 'mail' | 'preview' | 'web'; returnPath?: string } = {}
): string | undefined {
  const normalizedTarget = normalizeOysterunRouteCSiteBrowserTarget(target);
  if (!normalizedTarget) return undefined;
  const params = new URLSearchParams();
  params.set('target', normalizedTarget);
  if (options.source) params.set('source', options.source);
  if (options.returnPath) params.set('return_path', options.returnPath);
  return `/app/browser?${params.toString()}`;
}

export async function validateOysterunHostBrowserTarget(
  target: string
): Promise<{ available: boolean; message?: string }> {
  const normalizedTarget = normalizeOysterunRouteCSiteBrowserTarget(target);
  if (!normalizedTarget) {
    return {
      available: false,
      message: "This website isn't available in the built-in browser.",
    };
  }
  try {
    // P744: the website is on its own address, which this page cannot read; the Host checks it for the Owner.
    const status = await hostJson<{ available?: unknown; status?: unknown }>('/api/browser/site-status', {
      method: 'POST',
      body: JSON.stringify({ target: normalizedTarget }),
    });
    if (status.available !== true) {
      return {
        available: false,
        message:
          typeof status.status === 'number' && status.status >= 400
            ? `This website isn't available right now (HTTP ${status.status}).`
            : "This website isn't available right now.",
      };
    }
    return { available: true };
  } catch (cause) {
    const message = oysterunHostActionErrorText("Couldn't open this website", cause, {
      isUpload: false,
    });
    return {
      available: false,
      message: message === "Couldn't open this website. Try again." ? "Couldn't open this website." : message,
    };
  }
}

export const OYSTERUN_BROWSER_HANDOFF_TIMEOUT_MS = 10_000;

export type OysterunBrowserHandoffLaunch = {
  launchUrl: string;
  siteOrigin: string;
  targetPath: string;
};

export async function createOysterunHostBrowserHandoffLaunch(
  target: string
): Promise<OysterunBrowserHandoffLaunch> {
  const normalizedTarget = normalizeOysterunRouteCSiteBrowserTarget(target);
  if (!normalizedTarget) {
    throw new Error("This website isn't available in the built-in browser.");
  }
  // P673 (Owner 2026-11-24): the handoff goes over ordinary HTTPS (the Bootstrap path the website itself also uses),
  // never the WebRTC data channel, with a short limit and a clear error instead of waiting up to 30 s.
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), OYSTERUN_BROWSER_HANDOFF_TIMEOUT_MS);
  let payload: unknown;
  try {
    payload = await hostJson<unknown>(
      '/api/browser/handoff',
      {
        method: 'POST',
        body: JSON.stringify({ target: normalizedTarget }),
        signal: controller.signal,
      },
      { bootstrapOnly: true }
    );
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(
        `Couldn't open this website. Oysterun didn't answer within ${OYSTERUN_BROWSER_HANDOFF_TIMEOUT_MS / 1000} seconds. Try again.`
      );
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
  const data = payload as Record<string, unknown>;
  const rawLaunchUrl = typeof data.launch_url === 'string' ? data.launch_url.trim() : '';
  if (!rawLaunchUrl) {
    throw new Error("Couldn't open this website.");
  }
  // P744: the launch is on this Host's websites address (its own origin), never this page's origin.
  let launchUrl: URL;
  try {
    launchUrl = new URL(rawLaunchUrl);
  } catch {
    throw new Error("Couldn't open this website.");
  }
  if (
    (launchUrl.protocol !== 'https:' && launchUrl.protocol !== 'http:') ||
    launchUrl.origin === window.location.origin ||
    !launchUrl.pathname.startsWith('/browser-handoff/')
  ) {
    throw new Error("Couldn't open this website.");
  }
  const rawTargetPath = typeof data.target_path === 'string' ? data.target_path : normalizedTarget;
  return {
    launchUrl: launchUrl.href,
    siteOrigin: launchUrl.origin,
    targetPath: normalizeOysterunRouteCSiteBrowserTarget(rawTargetPath) ?? normalizedTarget,
  };
}

export function getOysterunHostSessionBrowserPathOrTargetFallback(
  target: string
): string | undefined {
  return getOysterunHostSessionBrowserPath(target) ?? getOysterunHostBrowserPath(target);
}

function readSameOriginAppTarget(target: string, pathname: string): URL | undefined {
  let parsedTarget: URL;
  try {
    parsedTarget = new URL(target.trim(), window.location.origin);
  } catch {
    return undefined;
  }
  if (parsedTarget.origin !== window.location.origin) return undefined;
  if (parsedTarget.pathname !== pathname) return undefined;
  return parsedTarget;
}

export function getOysterunHostSessionFilePreviewPath(target: string): string | undefined {
  const route = readHostSessionRoute();
  if (!route) return undefined;
  const parsedTarget = readSameOriginAppTarget(target, '/app/file-preview');
  if (!parsedTarget) return undefined;
  const path = parsedTarget.searchParams.get('path')?.trim();
  if (!path) return undefined;
  const params = new URLSearchParams();
  params.set('path', path);
  params.set('mode', parsedTarget.searchParams.get('mode') || 'rendered');
  params.set('return_path', buildOysterunCleanSessionAppPath(route.sessionId, 'chat'));
  return buildOysterunCleanSessionAppPath(route.sessionId, 'file-preview', params);
}

export function getOysterunHostSessionExplorerPathFromTarget(target: string): string | undefined {
  const route = readHostSessionRoute();
  if (!route) return undefined;
  const parsedTarget = readSameOriginAppTarget(target, '/app/explorer');
  if (!parsedTarget) return undefined;
  const path = parsedTarget.searchParams.get('path')?.trim();
  if (!path) return undefined;
  const params = new URLSearchParams();
  params.set('path', path);
  const query = parsedTarget.searchParams.get('q') || '';
  if (query) params.set('q', query);
  return buildOysterunCleanSessionAppPath(route.sessionId, 'explorer', params);
}

export function getOysterunHostSessionChatFocusEventId(): string | undefined {
  if (!readHostSessionRoute()) return undefined;
  const params = new URLSearchParams(window.location.search);
  const eventId = params.get(OYSTERUN_CLEAN_SESSION_CHAT_FOCUS_EVENT_QUERY_PARAM)?.trim();
  return eventId || undefined;
}

export function getOysterunHostSessionProfilePath(roomId: string): string | undefined {
  const route = readHostSessionRoute();
  if (!route) return undefined;
  const matrixRoomId = roomId.trim();
  if (!matrixRoomId) {
    throw new Error('Route C Session Profile requires the bound Matrix room id.');
  }
  return buildOysterunCleanSessionAppPath(route.sessionId, 'profile');
}

export function getOysterunHostSessionLoopPath(roomId: string): string | undefined {
  const route = readHostSessionRoute();
  if (!route) return undefined;
  const matrixRoomId = roomId.trim();
  if (!matrixRoomId) {
    throw new Error('Route C Loop requires the bound Matrix room id.');
  }
  return buildOysterunCleanSessionAppPath(route.sessionId, 'loop');
}

export function getOysterunHostExplorerPath(roomId: string): string | undefined {
  const route = readHostSessionRoute();
  if (!route) return undefined;
  const matrixRoomId = roomId.trim();
  if (!matrixRoomId) {
    throw new Error('Route C Explorer requires the bound Matrix room id.');
  }
  return buildOysterunCleanSessionAppPath(route.sessionId, 'explorer');
}

export function consumeOysterunRouteCInsertPathQuery(): string | undefined {
  if (!readHostSessionRoute()) return undefined;
  const params = new URLSearchParams(window.location.search);
  const insertPath = params.get(ROUTE_C_INSERT_PATH_QUERY_PARAM);
  if (!insertPath?.trim()) return undefined;
  params.delete(ROUTE_C_INSERT_PATH_QUERY_PARAM);
  const nextSearch = params.toString();
  const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${
    window.location.hash
  }`;
  window.history.replaceState(window.history.state, '', nextUrl);
  return insertPath;
}

function requiredHostSessionRoute(): HostSessionRoute {
  const route = readHostSessionRoute();
  if (route) return route;
  throw new Error('Route C requires a Host session id before MatrixClient initialization.');
}

export function hasOysterunHostSessionRoute(): boolean {
  return readHostSessionRoute() !== undefined;
}

// P682: readers of one Session's status at the same time (chat entry: Session bootstrap, composer, path
// autocomplete, Explorer folder, model switch, Website target) share one request instead of sending one each.
// Only the Website target also reuses an answer that settled moments ago (reuseSettledMs): it needs only the
// website field, which rarely changes. Every other reader still gets a fresh answer.
const sessionStatusInFlight = new Map<string, Promise<OysterunHostSessionStatus>>();
const sessionStatusSettled = new Map<string, { at: number; status: OysterunHostSessionStatus }>();

function sharedOysterunSessionStatus(
  sessionId: string,
  { reuseSettledMs = 0 }: { reuseSettledMs?: number } = {}
): Promise<OysterunHostSessionStatus> {
  const settled = sessionStatusSettled.get(sessionId);
  if (reuseSettledMs > 0 && settled && Date.now() - settled.at <= reuseSettledMs) {
    return Promise.resolve(settled.status);
  }
  const existing = sessionStatusInFlight.get(sessionId);
  if (existing) return existing;
  const params = new URLSearchParams();
  params.set('session_id', sessionId);
  const request = hostJson<OysterunHostSessionStatus>(`/session/status?${params.toString()}`, {
    method: 'GET',
  })
    .then((status) => {
      sessionStatusSettled.set(sessionId, { at: Date.now(), status });
      return status;
    })
    .finally(() => {
      if (sessionStatusInFlight.get(sessionId) === request) sessionStatusInFlight.delete(sessionId);
    });
  sessionStatusInFlight.set(sessionId, request);
  return request;
}

export async function getOysterunRouteCHostSessionStatus(): Promise<OysterunHostSessionStatus> {
  return sharedOysterunSessionStatus(requiredHostSessionRoute().sessionId);
}

export type OysterunVoiceInputTranscriptionResponse = {
  status: 'voice_input_transcribed';
  session_id: string;
  capture_id: string;
  audio_sha256: string;
  transcript: string;
  model: string;
  prompt_version: string;
  prompt_sha256: string;
  provider_status: number;
  provider_request_id: string | null;
  duration_ms: number;
};

export async function sha256OysterunBlob(blob: Blob): Promise<string> {
  return sha256Hex(await blob.arrayBuffer());
}

export async function transcribeOysterunVoiceInput({
  audio,
  captureId,
  recordingId,
  segmentIndex,
  durationMs,
  audioSha256,
  attemptGeneration = 1,
  explicitRetry = false,
  expectedSessionId,
  expectedHostIdentity,
}: {
  audio: Blob;
  captureId: string;
  recordingId: string;
  segmentIndex: number;
  durationMs: number;
  audioSha256?: string;
  attemptGeneration?: number;
  explicitRetry?: boolean;
  expectedSessionId?: string;
  expectedHostIdentity?: string;
}): Promise<OysterunVoiceInputTranscriptionResponse> {
  const sessionId = assertOysterunVoiceScope(expectedSessionId, expectedHostIdentity);
  let extension = 'webm';
  if (audio.type.includes('mp4')) {
    extension = 'm4a';
  } else if (audio.type.includes('wav')) {
    extension = 'wav';
  }
  const form = new FormData();
  form.set('session_id', sessionId);
  form.set('capture_id', captureId);
  form.set('attempt_generation', String(attemptGeneration));
  form.set('explicit_retry', String(explicitRetry));
  if (expectedHostIdentity) form.set('host_identity', expectedHostIdentity);
  form.set('recording_id', recordingId);
  form.set('segment_index', String(segmentIndex));
  form.set('duration_ms', String(Math.max(1, Math.round(durationMs))));
  form.set('recorded_mime', audio.type || 'application/octet-stream');
  const normalizedAudioSha256 = audioSha256?.trim().toLowerCase();
  if (normalizedAudioSha256 && !/^[a-f0-9]{64}$/.test(normalizedAudioSha256)) {
    throw new Error('Voice Input native audio SHA-256 is invalid.');
  }
  form.set('audio_sha256', normalizedAudioSha256 || (await sha256OysterunBlob(audio)));
  form.set('audio', audio, `voice-${captureId}.${extension}`);
  const result = await hostMultipart<OysterunVoiceInputTranscriptionResponse>(
    '/session/voice-input/transcribe',
    form
  );
  if (result.session_id !== sessionId || result.capture_id !== captureId) {
    throw new Error('Voice Input transcription response does not match the active transaction.');
  }
  if (typeof result.transcript !== 'string' || !result.transcript.trim()) {
    throw new Error('Voice Input transcription response is empty.');
  }
  return result;
}

export function isOysterunRouteCCompactProvider(provider: unknown): boolean {
  return typeof provider === 'string' && provider.trim().toLocaleLowerCase() === 'codex';
}

export async function listOysterunRouteCPromptShortcuts(): Promise<OysterunRouteCPromptShortcutsResponse> {
  const route = requiredHostSessionRoute();
  const status = await getOysterunRouteCHostSessionStatus();
  const agentId = status.agent_id.trim();
  if (!agentId) {
    throw new Error('Route C prompt shortcut discovery requires a Host agent id.');
  }
  if (status.session_id !== route.sessionId) {
    throw new Error('Route C prompt shortcut discovery returned mismatched session_id.');
  }
  const params = new URLSearchParams();
  params.set('agent_id', agentId);
  params.set('session_id', route.sessionId);
  const response = await hostJson<OysterunRouteCPromptShortcutsResponse>(
    `/agent/prompt-shortcuts?${params.toString()}`,
    {
      method: 'GET',
    }
  );
  if (response.agent_id !== agentId) {
    throw new Error('Route C prompt shortcut discovery returned mismatched agent_id.');
  }
  if (response.session_id !== route.sessionId) {
    throw new Error('Route C prompt shortcut discovery returned mismatched session_id.');
  }
  if (!Array.isArray(response.shortcuts)) {
    throw new Error('Route C prompt shortcut discovery returned invalid shortcuts.');
  }
  return response;
}

export async function getOysterunRouteCProviderSkillStatus(
  provider?: string | null
): Promise<OysterunRouteCProviderSkillStatusResponse> {
  const route = requiredHostSessionRoute();
  const status = await getOysterunRouteCHostSessionStatus();
  const agentId = status.agent_id.trim();
  if (!agentId) {
    throw new Error('Route C provider skill status requires a Host agent id.');
  }
  const params = new URLSearchParams();
  params.set('agent_id', agentId);
  params.set('session_id', route.sessionId);
  const normalizedProvider =
    typeof provider === 'string' && provider.trim() ? provider.trim() : status.provider.trim();
  if (normalizedProvider) params.set('provider', normalizedProvider);
  const response = await hostJson<OysterunRouteCProviderSkillStatusResponse>(
    `/agent/provider-skill-status?${params.toString()}`,
    {
      method: 'GET',
    }
  );
  if (response.agent_id !== agentId) {
    throw new Error('Route C provider skill status returned mismatched agent_id.');
  }
  return response;
}

/** P353 (Owner Q5a): the Host decides the skill folder per provider; the web keeps no table. */
export function getOysterunBootstrappedProductSkillRoot(): string | undefined {
  const root = cachedBootstrap?.product_skill_root;
  return typeof root === 'string' && root.trim() ? root.trim() : undefined;
}

export function getOysterunBootstrappedSessionNotificationSettings():
  | OysterunSessionNotificationSettings
  | undefined {
  return cachedBootstrap?.notification_settings ?? undefined;
}

export function isOysterunRouteCViewportGeometryDiagnosticsEnabled(): boolean {
  return cachedBootstrap?.routec_viewport_geometry_diagnostics?.enabled === true;
}

export function isOysterunRouteCInternalConnectivityStatusBarEnabled(): boolean {
  return cachedBootstrap?.routec_internal_connectivity_status_bar?.enabled === true;
}

export async function recordOysterunRouteCViewportGeometryDiagnostic(
  sample: OysterunRouteCViewportGeometryDiagnosticSample
): Promise<void> {
  if (!isOysterunRouteCViewportGeometryDiagnosticsEnabled()) return;
  const hostSessionId = cachedBootstrap?.binding.host_session_id;
  const matrixRoomId = cachedBootstrap?.binding.matrix_room_id;
  if (!hostSessionId || !matrixRoomId) return;
  await hostJson<{ diagnostic_written: boolean }>(HOST_SESSION_VIEWPORT_GEOMETRY_DIAGNOSTIC_PATH, {
    method: 'POST',
    body: JSON.stringify({
      session_id: hostSessionId,
      matrix_room_id: matrixRoomId,
      sample,
    }),
  });
}

export async function getOysterunSessionNotificationSettings({
  sessionId,
  matrixRoomId,
}: {
  sessionId: string;
  matrixRoomId?: string;
}): Promise<OysterunSessionNotificationSettings> {
  const params = new URLSearchParams();
  params.set('session_id', sessionId);
  if (matrixRoomId) params.set('matrix_room_id', matrixRoomId);
  const response = await hostJson<{
    status: 'ok';
    session_id: string;
    notification_settings: OysterunSessionNotificationSettings;
  }>(`/session/notification-settings?${params.toString()}`, {
    method: 'GET',
  });
  if (
    cachedBootstrap?.binding.host_session_id === response.session_id ||
    cachedBootstrap?.binding.host_session_id === response.notification_settings.session_id
  ) {
    cachedBootstrap = {
      ...cachedBootstrap,
      notification_settings: response.notification_settings,
    };
  }
  return response.notification_settings;
}

export async function isOysterunCompleteMessageNotificationPolicyEnabled(candidate: {
  sessionId?: string;
  hostSessionId?: string;
  matrixRoomId?: string;
  roomId?: string;
}): Promise<boolean> {
  const session_id =
    normalizeString(candidate.sessionId) || normalizeString(candidate.hostSessionId);
  const matrix_room_id =
    normalizeString(candidate.matrixRoomId) || normalizeString(candidate.roomId);
  if (!session_id) return false;
  try {
    const notification_settings = await getOysterunSessionNotificationSettings({
      sessionId: session_id,
      matrixRoomId: matrix_room_id,
    });
    return notification_settings.per_session_notification_enabled !== false;
  } catch (err) {
    console.warn('Oysterun per-session notification policy check failed closed', err);
    return false;
  }
}

export async function getOysterunRouteCHostPathRoots(): Promise<OysterunHostPathRoots> {
  const response = await hostJson<OysterunAgentCatalogResponse>('/agents/catalog', {
    method: 'GET',
  });
  return response.roots;
}

function buildOysterunRouteCAgentSitePrefix(agentId: string): string {
  const normalizedAgentId = agentId.trim();
  if (!normalizedAgentId) {
    throw new Error('Route C website target requires a Host agent id.');
  }
  return `/sites/${encodeURIComponent(normalizedAgentId)}/`;
}

function normalizeOysterunRouteCWebsiteEntryPath(
  agentId: string,
  website: OysterunAgentWebsiteMetadata
): string | undefined {
  const rawEntryPath = (website.canonical_entry_path || website.entry_path).trim();
  if (!rawEntryPath.startsWith('/sites/')) return undefined;
  const agentSitePrefix = buildOysterunRouteCAgentSitePrefix(agentId);
  const target = new URL(rawEntryPath, window.location.origin);
  if (target.origin !== window.location.origin) return undefined;
  const targetPath = `${target.pathname}${target.search}${target.hash}`;
  if (targetPath !== agentSitePrefix && !targetPath.startsWith(agentSitePrefix)) {
    return undefined;
  }
  return targetPath;
}

// P682 (Owner 2026-11-26 "It take 40 secs to show the website option"): /session/status already carries this
// Session's website (buildSessionWebsiteMetadataForClaims, the same buildAgentWebsiteMetadata the Agent catalog
// uses), so the target needs one request and never the whole-Host /agents/catalog.
export function oysterunRouteCWebsiteTargetFromStatus(
  status: Pick<OysterunHostSessionStatus, 'agent_id'> & { website?: OysterunAgentWebsiteMetadata | null }
): OysterunRouteCWebsiteTarget | undefined {
  const agentId = status.agent_id.trim();
  if (!agentId) {
    throw new Error('Route C website target requires a current Host session agent id.');
  }
  const website = status.website;
  if (!website || website.available !== true) return undefined;
  const entryPath = normalizeOysterunRouteCWebsiteEntryPath(agentId, website);
  if (!entryPath) {
    throw new Error('Route C website target requires a canonical /sites/<agent_id>/ path.');
  }
  return {
    agentId,
    entryPath,
    access: website.access ?? undefined,
    source: 'session_status_website',
  };
}

export async function getOysterunRouteCHostCurrentWebsiteTarget(): Promise<
  OysterunRouteCWebsiteTarget | undefined
> {
  return oysterunRouteCWebsiteTargetFromStatus(await getOysterunRouteCHostSessionStatus());
}

// P682: one per-Session Website target store, shared by the Session menu and the "Open Website" shortcut
// (oysterunWebsiteTargetStore.ts). It re-queries a never-found target when the Host connection comes back or
// moves to WebRTC.
const websiteTargetStore = createOysterunWebsiteTargetStore<OysterunRouteCWebsiteTarget>({
  // The answer is kept only for the Session it describes (the page may have switched Session meanwhile).
  query: async (sessionId) => {
    const status = await sharedOysterunSessionStatus(sessionId, { reuseSettledMs: 3_000 });
    if (status.session_id !== sessionId) throw new Error('Website target answer is for another Session.');
    return oysterunRouteCWebsiteTargetFromStatus(status);
  },
  currentSessionId: () => readHostSessionRoute()?.sessionId,
  subscribeConnection: (listener) => subscribeManagedHostConnectionStatus(listener),
});
export const getKnownOysterunRouteCWebsiteTarget = websiteTargetStore.getKnown;
export const subscribeOysterunRouteCWebsiteTarget = websiteTargetStore.subscribe;
export const refreshOysterunRouteCWebsiteTarget = websiteTargetStore.refresh;

export async function recordOysterunHostTelemetryFeature(feature: string): Promise<boolean> {
  const normalized = feature.trim();
  if (!normalized) return false;
  try {
    const response = await requestOysterunSessionSurface<{ recorded?: boolean }>(
      '/telemetry/feature',
      {
        method: 'POST',
        body: JSON.stringify({ feature: normalized }),
      }
    );
    return response?.recorded === true;
  } catch {
    // Telemetry is strictly best-effort and must never surface errors to product UI.
    return false;
  }
}

export async function listOysterunRouteCBrowseEntries({
  path,
  query,
  limit,
  consumer = 'unknown',
}: {
  path: string;
  query?: string;
  limit?: number;
  consumer?: 'explorer' | 'folder-picker' | 'autocomplete' | 'unknown';
}): Promise<OysterunBrowsePage> {
  const params = new URLSearchParams();
  params.set('path', path);
  params.set('offset', '0');
  params.set('limit', String(limit ?? 40));
  params.set('consumer', consumer);
  if (query?.trim()) {
    params.set('q', query.trim());
  }
  return hostJson<OysterunBrowsePage>(`/dev/folders?${params.toString()}`, {
    method: 'GET',
  });
}

export async function getOysterunLargeToolOutput({
  sessionId,
  matrixRoomId,
  toolStorageGeneration,
  page = 1,
  retainedEventId,
  providerTurnId,
  targetTurnId,
  groupingKey,
}: OysterunLargeToolOutputRequest): Promise<OysterunLargeToolOutputResponse> {
  const params = new URLSearchParams();
  params.set('session_id', sessionId);
  params.set('matrix_room_id', matrixRoomId);
  params.set('tool_storage_generation', toolStorageGeneration);
  params.set('page', String(page));
  if (retainedEventId) params.set('retained_event_id', retainedEventId);
  if (providerTurnId) params.set('provider_turn_id', providerTurnId);
  if (targetTurnId) params.set('target_turn_id', targetTurnId);
  if (groupingKey) params.set('grouping_key', groupingKey);
  return hostJson<OysterunLargeToolOutputResponse>(
    `/session/large-tool-output?${params.toString()}`,
    {
      method: 'GET',
    }
  );
}

export async function getOysterunToolEventDetail({
  sessionId,
  matrixRoomId,
  matrixEventId,
  toolStorageGeneration,
  page = 1,
}: OysterunToolEventDetailRequest): Promise<OysterunToolEventDetailResponse> {
  const params = new URLSearchParams();
  params.set('session_id', sessionId);
  params.set('matrix_room_id', matrixRoomId);
  params.set('matrix_event_id', matrixEventId);
  params.set('tool_storage_generation', toolStorageGeneration);
  params.set('page', String(page));
  const payload = await hostJson<unknown>(`/session/tool-event-detail?${params.toString()}`, {
    method: 'GET',
  });
  return assertOysterunToolEventDetailResponseContract<OysterunToolEventDetailResponse>(payload, {
    toolStorageGeneration,
    page,
  });
}

export async function getOysterunCompletedMessageNeighbors({
  roomId,
  anchorEventId,
  anchorPosition,
}: OysterunCompletedMessageNeighborsRequest): Promise<OysterunCompletedMessageNeighborsResponse> {
  const route = readHostSessionRoute();
  if (!route) {
    throw new Error('Completed-message navigation requires a Host session route.');
  }
  const normalizedRoomId = roomId.trim();
  const normalizedAnchorEventId = anchorEventId?.trim();
  if (!normalizedRoomId) {
    throw new Error('Completed-message navigation requires a Matrix room id.');
  }
  if (!normalizedAnchorEventId && anchorPosition !== 'latest') {
    throw new Error('Completed-message navigation requires an anchor event id or latest anchor.');
  }

  const params = new URLSearchParams();
  params.set('session_id', route.sessionId);
  params.set('matrix_room_id', normalizedRoomId);
  if (normalizedAnchorEventId) {
    params.set('anchor_event_id', normalizedAnchorEventId);
  } else {
    params.set('anchor_position', 'latest');
  }
  const payload = await hostJson<unknown>(
    `/session/completed-message-neighbors?${params.toString()}`,
    {
      method: 'GET',
    }
  );
  return assertOysterunCompletedMessageNeighborsResponse(payload, {
    sessionId: route.sessionId,
    matrixRoomId: normalizedRoomId,
    anchorEventId: normalizedAnchorEventId || null,
    anchorPosition: normalizedAnchorEventId ? null : 'latest',
  });
}

export async function getOysterunFirstMessageEventId(): Promise<string | undefined> {
  const route = readHostSessionRoute();
  if (!route) throw new Error('Oldest-message navigation requires a Host session route.');
  const params = new URLSearchParams({
    session_id: route.sessionId,
    after_seq: '0',
    limit: '1',
  });
  const payload = await hostJson<{
    messages?: Array<{ matrix_event_id?: unknown; message_id?: unknown }>;
  }>(`/session/messages?${params.toString()}`, { method: 'GET' });
  const first = payload.messages?.[0];
  return normalizeString(first?.matrix_event_id) || normalizeString(first?.message_id) || undefined;
}

export type OysterunSessionLoopSchedule = {
  id: string;
  interval_token: string;
  command_text: string;
  start_at?: string | null;
  end_at?: string | null;
  enabled: boolean;
  last_run_at?: string | null;
  next_run_at?: string | null;
  suspension_reason?: string | null;
  storage_owner?: string;
  runtime_state_owner?: string;
};

export type OysterunSessionLoopDraftPayload = {
  interval: string;
  command_text: string;
  start_at: string | null;
  end_at: string | null;
  enabled: boolean;
};

type OysterunSessionLoopListResponse = {
  status: 'session_loop_schedules';
  session_id: string;
  schedules: OysterunSessionLoopSchedule[];
};

type OysterunSessionLoopMutationResponse = {
  session_id?: string;
  schedule?: OysterunSessionLoopSchedule;
  status?: string;
};

export async function listOysterunSessionLoops(): Promise<OysterunSessionLoopSchedule[]> {
  const route = requiredHostSessionRoute();
  const params = new URLSearchParams({ session_id: route.sessionId });
  const response = await hostJson<OysterunSessionLoopListResponse>(
    `/session/loops?${params.toString()}`,
    { method: 'GET' }
  );
  if (response.session_id !== route.sessionId) {
    throw new Error('Loop rows returned mismatched session_id');
  }
  return Array.isArray(response.schedules) ? response.schedules : [];
}

export async function createOysterunSessionLoop(
  draft: OysterunSessionLoopDraftPayload
): Promise<OysterunSessionLoopMutationResponse> {
  const route = requiredHostSessionRoute();
  return hostJson<OysterunSessionLoopMutationResponse>('/session/loops', {
    method: 'POST',
    body: JSON.stringify({ session_id: route.sessionId, ...draft }),
  });
}

export async function updateOysterunSessionLoop(
  scheduleId: string,
  draft: Partial<OysterunSessionLoopDraftPayload>
): Promise<OysterunSessionLoopMutationResponse> {
  const route = requiredHostSessionRoute();
  return hostJson<OysterunSessionLoopMutationResponse>(
    `/session/loops/${encodeURIComponent(scheduleId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ session_id: route.sessionId, ...draft }),
    }
  );
}

export async function setOysterunSessionLoopEnabled(
  scheduleId: string,
  enabled: boolean
): Promise<OysterunSessionLoopSchedule> {
  const route = requiredHostSessionRoute();
  const response = await hostJson<OysterunSessionLoopMutationResponse>(
    `/session/loops/${encodeURIComponent(scheduleId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        session_id: route.sessionId,
        desired_enabled: enabled,
        enabled,
        runtime_only: true,
      }),
    }
  );
  if (response.schedule?.id !== scheduleId || response.schedule.enabled !== enabled) {
    throw new Error('Loop toggle response did not contain committed backend truth');
  }
  return response.schedule;
}

export async function deleteOysterunSessionLoop(scheduleId: string): Promise<void> {
  const route = requiredHostSessionRoute();
  await hostJson<OysterunSessionLoopMutationResponse>(
    `/session/loops/${encodeURIComponent(scheduleId)}`,
    {
      method: 'DELETE',
      body: JSON.stringify({ session_id: route.sessionId }),
    }
  );
}

export async function requestOysterunSessionSurface<T>(
  path: string,
  init: RequestInit = { method: 'GET' },
  diagnostics: SessionSetupProviderCheckDiagnostics | null = null
): Promise<T> {
  if (!path.startsWith('/')) {
    throw new Error('Oysterun Session surface requests require a Host-root path.');
  }
  if (diagnostics) {
    return diagnostics.track(path, (onDispatch) => hostJson<T>(path, init, { onDispatch }));
  }
  return hostJson<T>(path, init);
}

type OysterunHostRequestError = Error & {
  status?: number;
  code?: string;
  data?: unknown;
  path?: string;
  method?: string;
  nonJsonResponse?: boolean;
};

function isAbortException(reason: unknown): boolean {
  return Boolean(reason && typeof reason === 'object' && (reason as { name?: unknown }).name === 'AbortError');
}

function extractHostPayloadErrorText(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return '';
  const data = payload as Record<string, unknown>;
  for (const field of [data.error, data.errcode, data.code, data.error_code, data.message]) {
    if (typeof field === 'string' && field.trim()) return field.trim();
  }
  return '';
}

function buildHostRequestError(
  status: number,
  path: string,
  method: string,
  payload: unknown,
  options: { nonJsonResponse?: boolean; code?: string; message?: string } = {}
): OysterunHostRequestError {
  const detail = options.message
    || extractHostPayloadErrorText(payload)
    || (options.nonJsonResponse ? 'non-JSON response' : `HTTP ${status}`);
  const error = new Error(
    options.message || `Route C Host request failed ${status}: ${detail}`
  ) as OysterunHostRequestError;
  error.status = status;
  if (options.code) error.code = options.code;
  error.data = payload && typeof payload === 'object' ? payload : {};
  error.path = path;
  error.method = method;
  if (options.nonJsonResponse) error.nonJsonResponse = true;
  return error;
}

/**
 * P809 (Owner Q3 = Option A) / P821 H1: translate raw Host errors, snake_case codes, and
 * technical internals into plain English for OysterunNotice while logging raw
 * diagnostics to console.warn.
 */
export function oysterunHostPageErrorText(
  reason: unknown,
  options?: { isUpload?: boolean; fallback?: string }
): string {
  return translateHostErrorToUserMessage(reason, {
    ...(options?.isUpload !== undefined ? { isUpload: options.isUpload } : {}),
    ...(options?.fallback !== undefined ? { fallback: options.fallback } : {}),
    logDiagnostic: (info: unknown) => {
      console.warn('[oysterun-user-error] raw host error', info);
    },
  });
}

export async function requestOysterunSessionSurfaceDownload(
  path: string,
  init: RequestInit = { method: 'GET' }
): Promise<{ blob: Blob; contentType: string }> {
  if (!path.startsWith('/')) {
    throw new Error('Oysterun Session surface requests require a Host-root path.');
  }
  const method = String(init.method || 'GET').toUpperCase();
  const signInEpochAtStart = oysterunHostSignInEpoch;
  const trafficLimitRequest =
    typeof beginOysterunTrafficLimitRequest === 'function'
      ? beginOysterunTrafficLimitRequest(path)
      : undefined;
  const response = await managedHostFetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: buildOysterunHostJsonHeaders(path, init.headers),
  });
  const responseTransportKind =
    typeof getManagedHostResponseTransportKind === 'function'
      ? getManagedHostResponseTransportKind(response)
      : null;
  trafficLimitRequest?.bindResponse(response, {
    transportKind: responseTransportKind,
    staleScope: oysterunHostSignedOut || oysterunHostSignInEpoch !== signInEpochAtStart,
  });
  throwIfOysterunTrafficLimit(response, path);
  if (!response.ok) {
    let payload: unknown = {};
    let nonJsonResponse = false;
    try {
      payload = await response.json();
    } catch (parseError) {
      if (isAbortException(parseError)) throw parseError;
      nonJsonResponse = true;
    }
    const error = buildHostRequestError(response.status, path, method, payload, { nonJsonResponse });
    announceRejectedHostRequest(error);
    throw error;
  }
  return {
    blob: await response.blob(),
    contentType: response.headers.get('content-type') || 'application/octet-stream',
  };
}

export function buildOysterunDevFsContentUrl(rootPath: string, relativePath: string): string {
  if (!rootPath.trim() || !relativePath.trim()) return '';
  const encodedRelativePath = relativePath
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `/dev/fs/${encodeURIComponent(rootPath)}/${encodedRelativePath}`;
}

export async function getOysterunCurrentSessionFolder(): Promise<string> {
  const route = requiredHostSessionRoute();
  const response: { session_id?: string; cwd?: string | null } = await sharedOysterunSessionStatus(route.sessionId);
  if (response.session_id !== route.sessionId || !response.cwd?.trim()) {
    throw new Error('Explorer requires the current Session folder.');
  }
  return response.cwd.trim();
}

// P539: a Host page request refused with 401/403 is announced, so the sign-in boundary can ask the Host once whether
// the sign-in ended (P481) and open the login on every page, not only on pages that check it themselves.
export const OYSTERUN_HOST_REQUEST_REJECTED_EVENT = 'oysterun-host-request-rejected';
export const OYSTERUN_REMOTE_REVOKED_EVENT = 'oysterun-host-remote-revoked';

const HOST_CLIENT_REVOCATION_CODES = new Set([
  'account_required_for_managed_tunnel',
  'verified_account_binding_required',
  'account_suspended',
  'account_not_active',
  'account_deleted',
  'host_abuse_suspended',
  'connectivity_route_suspended',
  'connectivity_credential_revoked',
]);

function extractClientRevocationCode(
  response: Response | null | undefined,
  payload: Record<string, unknown> | null | undefined
): string | null {
  const headerCode = response?.headers?.get?.('X-Oysterun-Error-Code')?.trim() || '';
  if (headerCode && !/^http_\d{3}$/i.test(headerCode) && HOST_CLIENT_REVOCATION_CODES.has(headerCode)) {
    return headerCode;
  }
  const bodyCode =
    typeof payload?.code === 'string'
      ? payload.code.trim()
      : typeof payload?.error_code === 'string'
        ? payload.error_code.trim()
        : '';
  if (bodyCode && HOST_CLIENT_REVOCATION_CODES.has(bodyCode)) return bodyCode;
  const detail = payload?.detail as { code?: unknown; error_code?: unknown } | string | undefined;
  if (typeof detail === 'string' && HOST_CLIENT_REVOCATION_CODES.has(detail.trim())) {
    return detail.trim();
  }
  if (detail && typeof detail === 'object') {
    const nested =
      typeof detail.code === 'string'
        ? detail.code.trim()
        : typeof detail.error_code === 'string'
          ? detail.error_code.trim()
          : '';
    if (nested && HOST_CLIENT_REVOCATION_CODES.has(nested)) return nested;
  }
  return null;
}

function announceRemoteRevoked(code?: string, source = 'host_client'): void {
  oysterunHostSignInEpoch += 1;
  oysterunSessionCollectionFeed.disconnect();
  void closeManagedHostBrowserConnection();
  notifyOysterunHostAuthEpochChange();
  window.dispatchEvent(
    new CustomEvent(OYSTERUN_REMOTE_REVOKED_EVENT, {
      detail: { code: code || 'connectivity_credential_revoked', source },
    })
  );
}

const CLOUD_HOST_PRIOR_PAIRING_STORAGE_PREFIX = 'oysterun.cloud-host-paired.v1:';
const knownPriorCloudHostPairings = new Set<string>();

function buildCloudHostPairingKey(
  cloudApiUrl: string,
  cloudApiStage: string | null | undefined,
  installationId: string,
  hostId: string
): string {
  const base = cloudApiUrl.replace(/\/+$/, '').toLowerCase();
  const stage = normalizeOysterunCloudStage(cloudApiStage);
  return `${CLOUD_HOST_PRIOR_PAIRING_STORAGE_PREFIX}${base}|${stage}|${installationId}|${hostId}`;
}

export function recordOysterunCloudHostPaired({
  cloudApiUrl,
  cloudApiStage,
  installationId,
  hostId,
}: {
  cloudApiUrl: string;
  cloudApiStage?: string | null;
  installationId: string;
  hostId: string;
}): void {
  if (!cloudApiUrl || !installationId || !hostId) return;
  const key = buildCloudHostPairingKey(cloudApiUrl, cloudApiStage, installationId, hostId);
  knownPriorCloudHostPairings.add(key);
  try {
    window.sessionStorage.setItem(key, '1');
  } catch {
    // Keep in-memory pairing evidence when sessionStorage is unavailable.
  }
}

export function hasOysterunCloudHostPriorPairing({
  cloudApiUrl,
  cloudApiStage,
  installationId,
  hostId,
}: {
  cloudApiUrl: string;
  cloudApiStage?: string | null;
  installationId: string;
  hostId: string;
}): boolean {
  if (!cloudApiUrl || !installationId || !hostId) return false;
  const key = buildCloudHostPairingKey(cloudApiUrl, cloudApiStage, installationId, hostId);
  if (knownPriorCloudHostPairings.has(key)) return true;
  try {
    if (window.sessionStorage.getItem(key) === '1') {
      knownPriorCloudHostPairings.add(key);
      return true;
    }
  } catch {
    // Ignore storage read failure.
  }
  return false;
}

export function clearOysterunCloudHostPriorPairing({
  cloudApiUrl,
  cloudApiStage,
  installationId,
  hostId,
}: {
  cloudApiUrl: string;
  cloudApiStage?: string | null;
  installationId: string;
  hostId: string;
}): void {
  if (!cloudApiUrl || !installationId || !hostId) return;
  const key = buildCloudHostPairingKey(cloudApiUrl, cloudApiStage, installationId, hostId);
  knownPriorCloudHostPairings.delete(key);
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Ignore storage delete failure.
  }
}

export type ManagedFeedReconnectRevocationDecision =
  | { action: 'reconnect'; pairingObserved?: boolean }
  | { action: 'revoked'; code: string; source: 'feed_reconnect_probe' | 'cloud_pairing_probe' }
  | { action: 'auth_rejected'; status: number };

export async function evaluateManagedFeedReconnectRevocation({
  fetchImpl = globalThis.fetch,
  token,
  managedTransportEnabled,
  presenceConfig,
  installationIdentity,
  hadPriorPairing = false,
  timeoutMs = 4000,
}: {
  fetchImpl?: typeof globalThis.fetch;
  token?: string | null;
  managedTransportEnabled: boolean;
  presenceConfig?: {
    host_id: string;
    cloud_api_url: string;
    cloud_api_stage?: string | null;
  } | null;
  installationIdentity?: {
    installation_id?: string;
    installation_credential?: string;
  } | null;
  hadPriorPairing?: boolean;
  timeoutMs?: number;
}): Promise<ManagedFeedReconnectRevocationDecision> {
  let sawAmbiguousManagedBlockHtml = false;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timeout = controller ? globalThis.setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetchImpl('/auth/status', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (response.ok) return { action: 'reconnect' };
    const rawText = typeof response.text === 'function' ? await response.text().catch(() => '') : '';
    let payload: Record<string, unknown> = {};
    try {
      payload = rawText
        ? (JSON.parse(rawText) as Record<string, unknown>)
        : typeof response.json === 'function'
          ? ((await response.json().catch(() => ({}))) as Record<string, unknown>)
          : {};
    } catch {
      payload = {};
    }
    if (response.status === 403) {
      // Explicit authoritative reason codes always take priority over generic edge HTML.
      const revokedCode = extractClientRevocationCode(response, payload);
      if (revokedCode) {
        return {
          action: 'revoked',
          code: revokedCode,
          source: 'feed_reconnect_probe',
        };
      }
      // HAProxy returns the same 403 abuse-suspended.html for unbind, delete, mandatory
      // cutover, and suspension: record the block so we still exit immediately with 0
      // reconnects, but check Cloud below for any authoritative suspension reason and
      // otherwise use neutral revocation instead of mislabeling unbind/delete as suspension.
      if (await isManagedHostSuspendedHtmlResponse(response, rawText)) {
        sawAmbiguousManagedBlockHtml = true;
      }
    }
    if (
      (response.status === 401 || response.status === 403) &&
      (payload.error === 'Authentication required' ||
        payload.code === 'dashboard_session_inactivity_expired')
    ) {
      return { action: 'auth_rejected', status: response.status };
    }
  } catch {
    // Transport unreachable: fall through to Cloud pairing check on Managed origins only.
  } finally {
    if (timeout !== null) globalThis.clearTimeout(timeout);
  }

  // Managed-only fallback when Host is unreachable or edge returned ambiguous 403 HTML
  // without an authoritative reason code: check Cloud only for explicit 403 revocation/suspension
  // signals (e.g. account_suspended, account_deleted).
  // P867: APNs push pairing is single-phone-per-Host and independent of WebRTC/account access;
  // missing push pairing in GET /api/host-installations alone MUST NEVER be treated as unbind.
  void hadPriorPairing;
  const validatedCloudStage = normalizeTrustedManagedCloudStage(
    presenceConfig?.cloud_api_stage
  );
  if (
    managedTransportEnabled &&
    presenceConfig?.host_id &&
    presenceConfig?.cloud_api_url &&
    validatedCloudStage &&
    isTrustedManagedCloudApiOrigin(presenceConfig.cloud_api_url) &&
    installationIdentity?.installation_credential &&
    installationIdentity?.installation_id
  ) {
    const base = presenceConfig.cloud_api_url.replace(/\/+$/, '');
    const url = new URL('/api/host-installations', `${base}/`);
    if (validatedCloudStage !== 'prod') url.searchParams.set('oysterun_stage', validatedCloudStage);
    const cloudController = typeof AbortController === 'function' ? new AbortController() : null;
    const cloudTimeout = cloudController
      ? globalThis.setTimeout(() => cloudController.abort(), timeoutMs)
      : null;
    try {
      const pairRes = await fetchImpl(url.toString(), {
        method: 'GET',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${installationIdentity.installation_credential}`,
        },
        ...(cloudController ? { signal: cloudController.signal } : {}),
      });
      const pairPayload = await pairRes.json().catch(() => null);
      if (pairRes.status === 403) {
        const revokedCode = extractClientRevocationCode(
          pairRes,
          pairPayload && typeof pairPayload === 'object'
            ? (pairPayload as Record<string, unknown>)
            : null
        );
        if (revokedCode) {
          return { action: 'revoked', code: revokedCode, source: 'cloud_pairing_probe' };
        }
      }
      if (pairRes.ok && Array.isArray(pairPayload)) {
        const stillPaired = pairPayload.some(
          (item) =>
            item &&
            typeof item === 'object' &&
            (item as { host_id?: unknown }).host_id === presenceConfig.host_id &&
            (item as { status?: unknown }).status === 'paired' &&
            (item as { managed_access_authorized?: unknown }).managed_access_authorized !== false &&
            (!(item as { installation_id?: unknown }).installation_id ||
              (item as { installation_id?: unknown }).installation_id ===
                installationIdentity.installation_id)
        );
        if (sawAmbiguousManagedBlockHtml) {
          return {
            action: 'revoked',
            code: 'connectivity_credential_revoked',
            source: 'feed_reconnect_probe',
          };
        }
        return { action: 'reconnect', pairingObserved: stillPaired };
      }
    } catch {
      // Cloud unreachable: fall through below (preserve offline recovery unless edge returned 403 HTML).
    } finally {
      if (cloudTimeout !== null) globalThis.clearTimeout(cloudTimeout);
    }
  }
  if (sawAmbiguousManagedBlockHtml) {
    return {
      action: 'revoked',
      code: 'connectivity_credential_revoked',
      source: 'feed_reconnect_probe',
    };
  }
  return { action: 'reconnect', pairingObserved: false };
}

function announceRejectedHostRequest(error: Error & { status?: number; path?: string }): void {
  if (![401, 403].includes(error.status || 0) || error.path?.startsWith('/auth/')) return;
  window.dispatchEvent(new CustomEvent(OYSTERUN_HOST_REQUEST_REJECTED_EVENT, { detail: error }));
}

async function hostJson<T>(
  path: string,
  init: RequestInit,
  transportOptions?: { onDispatch?: (pathKind: string) => void; bootstrapOnly?: boolean }
): Promise<T> {
  const method = String(init.method || 'GET').toUpperCase();
  const signInEpochAtStart = oysterunHostSignInEpoch;
  const trafficLimitRequest =
    typeof beginOysterunTrafficLimitRequest === 'function'
      ? beginOysterunTrafficLimitRequest(path)
      : undefined;
  const response = await managedHostFetch(
    path,
    {
      credentials: 'same-origin',
      ...init,
      headers: buildOysterunHostJsonHeaders(path, init.headers),
    },
    transportOptions
  );
  const responseTransportKind =
    typeof getManagedHostResponseTransportKind === 'function'
      ? getManagedHostResponseTransportKind(response)
      : null;
  // P781: the Relay's marked Oysterun-limit 429 carries an HTML page; recognise it before parsing JSON.
  trafficLimitRequest?.bindResponse(response, {
    transportKind: responseTransportKind,
    staleScope: oysterunHostSignedOut || oysterunHostSignInEpoch !== signInEpochAtStart,
  });
  throwIfOysterunTrafficLimit(response, path);
  let payload: unknown;
  let nonJsonResponse = false;
  try {
    payload = await response.json();
  } catch (parseError) {
    if (isAbortException(parseError)) throw parseError;
    nonJsonResponse = true;
    payload = {};
  }
  if (!response.ok) {
    const error = buildHostRequestError(response.status, path, method, payload, { nonJsonResponse }) as Error & {
      retryAfterSeconds?: number;
    };
    const retryAfterHeader = response.headers?.get?.('retry-after');
    const parsedHeader = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : NaN;
    const payloadRetry =
      payload && typeof payload === 'object' && 'retry_after_seconds' in payload
        ? Number((payload as { retry_after_seconds?: unknown }).retry_after_seconds)
        : NaN;
    if (Number.isFinite(parsedHeader) && parsedHeader > 0) {
      error.retryAfterSeconds = parsedHeader;
    } else if (Number.isFinite(payloadRetry) && payloadRetry > 0) {
      error.retryAfterSeconds = Math.ceil(payloadRetry);
    }
    announceRejectedHostRequest(error);
    throw error;
  }
  if (nonJsonResponse) {
    throw buildHostRequestError(response.status, path, method, {}, {
      nonJsonResponse: true,
      code: 'host_non_json_response',
      message: 'The Host returned an unexpected response. Try again.',
    });
  }
  return payload as T;
}

export function oysterunSessionDataScope(): string {
  const token = getOysterunDashboardTokenForHostRequest('/sessions/previews') ?? 'cookie';
  return `${window.location.origin}:${token}`;
}

async function readOysterunSessionDataBatch(path: string): Promise<unknown> {
  const controller = new AbortController();
  let timedOut = false;
  const timeout = window.setTimeout(() => {
    timedOut = true;
    const reason = Object.assign(new Error('Session data refresh timed out.'), {
      name: 'AbortError',
      code: 'session_data_refresh_timeout',
    });
    controller.abort(reason);
  }, 5_000);
  try {
    return await hostJson<unknown>(path, { method: 'GET', signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      if (timedOut) {
        throw Object.assign(new Error('Session data refresh timed out. Retry.'), {
          name: 'AbortError',
          code: 'session_data_refresh_timeout',
        });
      }
      throw new Error('Session data refresh was cancelled.');
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

// P236 R2/U1/U2/U3: this document owns one controller instance. Metadata and
// decoration are two bounded batches; Dashboard imports the same controller
// source but has a separate browser-document instance and cadence.
let oysterunSessionDataController = createSessionDataController({
  scope: oysterunSessionDataScope(),
  readCollectionSnapshot: () => readOysterunSessionDataBatch('/sessions/collection?view=running'),
  readCollectionDelta: ({ collectionId, sinceRevision }) =>
    readOysterunSessionDataBatch(
      `/sessions/collection?view=running&collection_id=${encodeURIComponent(
        collectionId
      )}&since_revision=${sinceRevision}`
    ),
  readDecoration: () =>
    readOysterunSessionDataBatch('/sessions/previews?include_session_switcher=1&unread_scope=live'),
});
const oysterunSessionCollectionChangeListeners = new Set<() => void>();

// P506 G7: the Host announces a change to Loops, the Scheduler, Host Preferences
// or a Session Profile on the Sessions list stream ("settings_changed"; the rows
// are unchanged). A reopened stream (connection restored, Host back) may have
// missed some, so it reports every scope.
const oysterunHostSettingsChangeListeners = new Set<(change: OysterunHostSettingsChange) => void>();

export function subscribeOysterunHostSettingsChange(
  listener: (change: OysterunHostSettingsChange) => void
): () => void {
  oysterunHostSettingsChangeListeners.add(listener);
  return () => oysterunHostSettingsChangeListeners.delete(listener);
}

function emitOysterunHostSettingsChange(change: OysterunHostSettingsChange): void {
  for (const listener of [...oysterunHostSettingsChangeListeners]) listener(change);
}

let oysterunSessionDataScopeKey = oysterunSessionDataScope();
let collectionFeedOpened = false;
let metadataReadAt = -Infinity;
let decorationReadAt = -Infinity;
const sessionPollIntervalMs = 5000;

function reuseSessionRead(readAt: number): boolean {
  return oysterunSessionCollectionFeed.status().connected === true ||
    performance.now() - readAt < sessionPollIntervalMs;
}
export type ManagedFeedReconnectGuardContext = {
  generation: number;
  isCurrent: () => boolean;
};

export type ManagedFeedPairingTarget = {
  cloudApiUrl: string;
  cloudApiStage?: string | null;
  installationId: string;
  hostId: string;
};

export type ManagedFeedReconnectGuardOutcome =
  | { action: 'stale' }
  | {
      action: 'reconnect';
      pairingObserved: boolean;
      capturedSignInEpoch: number;
      capturedScope: string;
      pairingTarget: ManagedFeedPairingTarget | null;
    }
  | {
      action: 'revoked';
      code: string;
      source: 'feed_reconnect_probe' | 'cloud_pairing_probe';
      capturedSignInEpoch: number;
      capturedScope: string;
      pairingTarget: ManagedFeedPairingTarget | null;
    }
  | {
      action: 'auth_rejected';
      status: number;
      capturedSignInEpoch: number;
      capturedScope: string;
    };

export function createManagedFeedRevocationGuard({
  isSignedOut,
  getSignInEpoch,
  getScope,
  getToken,
  isManagedTransportEnabled,
  getPresenceConfig,
  loadInstallationIdentity,
  hasPriorPairing,
  recordPriorPairing,
  clearPriorPairing,
  announceRevoked,
  announceAuthRejected,
  evaluateRevocation = evaluateManagedFeedReconnectRevocation,
}: {
  isSignedOut: () => boolean;
  getSignInEpoch: () => number;
  getScope: () => string;
  getToken: () => string | undefined;
  isManagedTransportEnabled: () => boolean;
  getPresenceConfig: () => {
    host_id: string;
    cloud_api_url: string;
    cloud_api_stage?: string | null;
  } | null;
  loadInstallationIdentity: (
    cloudApiUrl: string,
    cloudApiStage?: string | null
  ) => Promise<{
    installation_id?: string;
    installation_credential?: string;
  } | null>;
  hasPriorPairing: (target: ManagedFeedPairingTarget) => boolean;
  recordPriorPairing: (target: ManagedFeedPairingTarget) => void;
  clearPriorPairing: (target: ManagedFeedPairingTarget) => void;
  announceRevoked: (code: string, source: string) => void;
  announceAuthRejected: (status: number) => void;
  evaluateRevocation?: typeof evaluateManagedFeedReconnectRevocation;
}) {
  const isContextAndSessionCurrent = (
    context: ManagedFeedReconnectGuardContext | undefined,
    capturedSignInEpoch: number,
    capturedScope: string
  ): boolean => {
    if (isSignedOut()) return false;
    if (context && context.isCurrent() !== true) return false;
    if (getSignInEpoch() !== capturedSignInEpoch) return false;
    if (getScope() !== capturedScope) return false;
    return true;
  };

  // Deduplicate concurrent reconnect checks across all Host feeds (collection +
  // Web/Android notification feeds) per (signInEpoch, scope) to prevent parallel
  // Cloud storms, and ensure revocation announcements fire at most once per epoch.
  let inFlightProbe: {
    key: string;
    promise: Promise<ManagedFeedReconnectGuardOutcome>;
  } | null = null;
  let announcedRevocationKey: string | null = null;

  // Pure async probe: performs ZERO side effects (no pairing write/clear, no logout/disconnect)
  // so a stale response arriving after disconnect/re-login can never mutate the newer session.
  const onBeforeReconnect = async (
    context?: ManagedFeedReconnectGuardContext
  ): Promise<ManagedFeedReconnectGuardOutcome> => {
    const capturedSignInEpoch = getSignInEpoch();
    const capturedScope = getScope();
    if (!isContextAndSessionCurrent(context, capturedSignInEpoch, capturedScope)) {
      return { action: 'stale' };
    }
    const probeKey = `${capturedSignInEpoch}|${capturedScope}`;
    let sharedPromise: Promise<ManagedFeedReconnectGuardOutcome>;
    if (inFlightProbe && inFlightProbe.key === probeKey) {
      sharedPromise = inFlightProbe.promise;
    } else {
      const runProbe = async (): Promise<ManagedFeedReconnectGuardOutcome> => {
        const token = getToken();
        const managedTransportEnabled = isManagedTransportEnabled();
        const rawPresenceConfig = managedTransportEnabled ? getPresenceConfig() : null;
        const validatedCloudStage = normalizeTrustedManagedCloudStage(
          rawPresenceConfig?.cloud_api_stage
        );
        const presenceConfig =
          rawPresenceConfig?.host_id &&
          rawPresenceConfig?.cloud_api_url &&
          validatedCloudStage &&
          isTrustedManagedCloudApiOrigin(rawPresenceConfig.cloud_api_url)
            ? {
                ...rawPresenceConfig,
                cloud_api_stage: validatedCloudStage,
              }
            : null;
        let installationIdentity: {
          installation_id?: string;
          installation_credential?: string;
        } | null = null;
        if (presenceConfig) {
          try {
            installationIdentity = await loadInstallationIdentity(
              presenceConfig.cloud_api_url,
              presenceConfig.cloud_api_stage
            );
          } catch {
            installationIdentity = null;
          }
        }
        if (
          isSignedOut() ||
          getSignInEpoch() !== capturedSignInEpoch ||
          getScope() !== capturedScope
        ) {
          return { action: 'stale' };
        }
        const pairingTarget: ManagedFeedPairingTarget | null =
          presenceConfig?.host_id &&
          presenceConfig?.cloud_api_url &&
          installationIdentity?.installation_id
            ? {
                cloudApiUrl: presenceConfig.cloud_api_url,
                cloudApiStage: presenceConfig.cloud_api_stage,
                installationId: installationIdentity.installation_id,
                hostId: presenceConfig.host_id,
              }
            : null;
        const hadPriorPairing = Boolean(pairingTarget && hasPriorPairing(pairingTarget));
        const decision = await evaluateRevocation({
          token,
          managedTransportEnabled,
          presenceConfig,
          installationIdentity,
          hadPriorPairing,
        });
        if (
          isSignedOut() ||
          getSignInEpoch() !== capturedSignInEpoch ||
          getScope() !== capturedScope
        ) {
          return { action: 'stale' };
        }
        if (decision.action === 'revoked') {
          return {
            action: 'revoked',
            code: decision.code,
            source: decision.source,
            capturedSignInEpoch,
            capturedScope,
            pairingTarget,
          };
        }
        if (decision.action === 'auth_rejected') {
          return {
            action: 'auth_rejected',
            status: decision.status,
            capturedSignInEpoch,
            capturedScope,
          };
        }
        return {
          action: 'reconnect',
          pairingObserved: decision.pairingObserved === true,
          capturedSignInEpoch,
          capturedScope,
          pairingTarget,
        };
      };
      const entry = {
        key: probeKey,
        promise: runProbe().finally(() => {
          if (inFlightProbe === entry) inFlightProbe = null;
        }),
      };
      inFlightProbe = entry;
      sharedPromise = entry.promise;
    }
    const outcome = await sharedPromise;
    if (!isContextAndSessionCurrent(context, capturedSignInEpoch, capturedScope)) {
      return { action: 'stale' };
    }
    return outcome;
  };

  // Side effects apply ONLY here, after host-notification-feed verified guardGeneration/enabled/closed
  // AND after re-verifying current sign-in epoch & scope (including cookie-only re-logins).
  const onBeforeReconnectDecision = (
    decision: unknown,
    context?: ManagedFeedReconnectGuardContext
  ): void => {
    if (!decision || typeof decision !== 'object') return;
    const typed = decision as ManagedFeedReconnectGuardOutcome;
    if (typed.action === 'stale') return;
    if (!isContextAndSessionCurrent(context, typed.capturedSignInEpoch, typed.capturedScope)) {
      return;
    }
    if (typed.action === 'reconnect') {
      if (typed.pairingObserved && typed.pairingTarget) {
        recordPriorPairing(typed.pairingTarget);
      }
      return;
    }
    const announceKey = `${typed.capturedSignInEpoch}|${typed.capturedScope}`;
    if (typed.action === 'revoked') {
      if (announcedRevocationKey === announceKey) return;
      announcedRevocationKey = announceKey;
      if (typed.pairingTarget) {
        clearPriorPairing(typed.pairingTarget);
      }
      announceRevoked(typed.code, typed.source);
      return;
    }
    if (typed.action === 'auth_rejected') {
      if (announcedRevocationKey === announceKey) return;
      announcedRevocationKey = announceKey;
      announceAuthRejected(typed.status);
    }
  };

  return { onBeforeReconnect, onBeforeReconnectDecision };
}

const managedCollectionFeedRevocationGuard = createManagedFeedRevocationGuard({
  isSignedOut: () => oysterunHostSignedOut,
  getSignInEpoch: () => oysterunHostSignInEpoch,
  getScope: () => oysterunSessionDataScope(),
  getToken: () => getOysterunDashboardTokenForHostRequest('/auth/status'),
  isManagedTransportEnabled: () =>
    classifyManagedHostBrowserOrigin().managed_transport_enabled === true,
  getPresenceConfig: () => getManagedHostPresenceConfiguration() || getManagedHostCloudIdentity(),
  loadInstallationIdentity: async (cloudApiUrl, cloudApiStage) =>
    (await loadOysterunCloudInstallationIdentityFromNative(cloudApiUrl, cloudApiStage)) ||
    loadOysterunCloudInstallationIdentity(cloudApiUrl, cloudApiStage),
  hasPriorPairing: (target) => hasOysterunCloudHostPriorPairing(target),
  recordPriorPairing: (target) => recordOysterunCloudHostPaired(target),
  clearPriorPairing: (target) => clearOysterunCloudHostPriorPairing(target),
  announceRevoked: (code, source) => announceRemoteRevoked(code, source),
  announceAuthRejected: (status) =>
    announceRejectedHostRequest(
      Object.assign(new Error('Host sign-in ended'), {
        status,
        path: '/sessions/collection/stream',
      })
    ),
});

export function getSharedOysterunManagedFeedRevocationGuard() {
  return managedCollectionFeedRevocationGuard;
}

const oysterunSessionCollectionFeed = createHostNotificationFeedController({
  pathname: '/sessions/collection/stream',
  payloadType: 'sessions.collection.changed',
  getToken: () => getOysterunDashboardTokenForHostRequest('/sessions/collection/stream'),
  getManagedHostStatus: getManagedHostConnectionStatus,
  waitForManagedHostAvailability,
  onBeforeReconnect: managedCollectionFeedRevocationGuard.onBeforeReconnect,
  onBeforeReconnectDecision: managedCollectionFeedRevocationGuard.onBeforeReconnectDecision,
  onOpen: () => {
    const before = oysterunSessionDataController.getSnapshot();
    const decorationFailed = before.decoration_status === 'failed';
    if (collectionFeedOpened || before.core_status === 'ready' || decorationFailed) {
      const reconnect = collectionFeedOpened;
      void reconcileOysterunSessionCollection()
        .then((after) => {
          if (reconnect || decorationFailed || before.collection_id !== after.collection_id ||
              before.collection_revision !== after.collection_revision) {
            return invalidateOysterunSessionDecoration();
          }
          return undefined;
        })
        .catch(() => undefined);
    }
    collectionFeedOpened = true;
    for (const listener of oysterunSessionCollectionChangeListeners) listener();
    emitOysterunHostSettingsChange({ scope: 'all', sessionId: null });
  },
  onPayload: (payload: unknown) => {
    const changeKinds = (payload as { change_kinds?: unknown } | null)?.change_kinds;
    // P849/Case 1: Host proactively broadcasts remote_revoked right before tearing down FRP.
    // On Managed origins exit immediately with 0 retries; on direct/local origins ask /auth/status
    // so local password sessions stay uninterrupted while account-derived sessions exit cleanly.
    if (Array.isArray(changeKinds) && changeKinds.includes('remote_revoked')) {
      const rawCode = (payload as { revocation_code?: unknown } | null)?.revocation_code;
      const revocationCode =
        typeof rawCode === 'string' && rawCode.trim()
          ? rawCode.trim()
          : 'account_required_for_managed_tunnel';
      if (classifyManagedHostBrowserOrigin().managed_transport_enabled === true) {
        announceRemoteRevoked(revocationCode, 'host_feed');
        return;
      }
      announceRejectedHostRequest(
        Object.assign(new Error('Host remote access revoked'), {
          status: 401,
          path: '/sessions/collection/stream',
        })
      );
      return;
    }
    // P539 (P506 G4): the Host password changed; this page asks the Host whether its sign-in ended.
    if (Array.isArray(changeKinds) && changeKinds.includes('sign_in_ended')) {
      announceRejectedHostRequest(
        Object.assign(new Error('Host sign-in ended'), { status: 401, path: '/sessions/collection/stream' })
      );
      return;
    }
    const settingsChange = readOysterunHostSettingsChange(payload);
    if (settingsChange) {
      emitOysterunHostSettingsChange(settingsChange);
      return;
    }
    if (Array.isArray(changeKinds)) {
      const event = parseOysterunBugReportDraftEvent(payload);
      if (event) {
        for (const listener of oysterunBugReportDraftListeners) {
          listener(event);
        }
        return;
      }
    }
    void reconcileOysterunSessionCollection()
      .then(() => invalidateOysterunSessionDecoration())
      .catch(() => undefined);
    for (const listener of oysterunSessionCollectionChangeListeners) listener();
  },
});

export function subscribeOysterunSessionCollectionChange(listener: () => void): () => void {
  oysterunSessionCollectionChangeListeners.add(listener);
  return () => oysterunSessionCollectionChangeListeners.delete(listener);
}

export type OysterunBugReportAttachment = {
  upload_id: string;
  filename: string;
  mime_type: string;
  kind: 'image' | 'video' | 'text';
  size_bytes: number;
  sha256: string;
  uploaded_by: 'user' | 'agent';
  created_at: string;
};

export type OysterunBugReportDraft = {
  title: string;
  affected_surface: string;
  what_happened: string;
  steps_to_reproduce: string;
  expected_behavior: string;
  contact_email: string;
  environment_notes: string;
  include_diagnostics: boolean;
  attachments: OysterunBugReportAttachment[];
  source: 'manual' | 'agent';
  drafted_by_session_name: string | null;
  drafted_by_session_id: string | null;
  revision?: number;
  updated_at: string;
};

export type OysterunBugReportDraftEvent = {
  kind: 'bug_report.draft_ready' | 'bug_report.draft_cleared' | 'bug_report.submitted';
  open: boolean;
  has_draft: boolean;
  draft_source: 'manual' | 'agent' | null;
  actor: 'user' | 'agent' | null;
  drafted_by_session_name: string | null;
  report_id: string | null;
  revision: number | null;
  origin_client_id: string | null;
  updated_fields: string[];
  is_self: boolean;
};

export function parseOysterunBugReportDraftEvent(payload: unknown): OysterunBugReportDraftEvent | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  const changeKinds = Array.isArray(record.change_kinds) ? record.change_kinds : [];
  const bugEventKind = changeKinds.find(
    (k): k is OysterunBugReportDraftEvent['kind'] =>
      k === 'bug_report.draft_ready' ||
      k === 'bug_report.draft_cleared' ||
      k === 'bug_report.submitted'
  );
  if (!bugEventKind) return null;
  const originClientId =
    typeof record.origin_client_id === 'string' && record.origin_client_id.trim()
      ? record.origin_client_id.trim()
      : null;
  const revision =
    typeof record.revision === 'number' && Number.isFinite(record.revision)
      ? record.revision
      : null;
  const actor = record.actor === 'agent' ? 'agent' : record.actor === 'user' ? 'user' : null;
  const updatedFields = Array.isArray(record.updated_fields)
    ? record.updated_fields.filter((f): f is string => typeof f === 'string')
    : [];
  return {
    kind: bugEventKind,
    open: record.open === true,
    has_draft: record.has_draft === true,
    draft_source:
      record.draft_source === 'agent' ? 'agent' : record.draft_source === 'manual' ? 'manual' : null,
    actor,
    drafted_by_session_name:
      typeof record.drafted_by_session_name === 'string' ? record.drafted_by_session_name : null,
    report_id: typeof record.report_id === 'string' ? record.report_id : null,
    revision,
    origin_client_id: originClientId,
    updated_fields: updatedFields,
    is_self: Boolean(originClientId && originClientId === getOysterunTabClientId()),
  };
}

const oysterunBugReportDraftListeners = new Set<(event: OysterunBugReportDraftEvent) => void>();

export function subscribeOysterunBugReportDraftEvent(
  listener: (event: OysterunBugReportDraftEvent) => void
): () => void {
  oysterunBugReportDraftListeners.add(listener);
  return () => oysterunBugReportDraftListeners.delete(listener);
}

export async function fetchOysterunBugReportDraftWithMeta(): Promise<{
  draft: OysterunBugReportDraft | null;
  revision: number;
}> {
  const response = await requestOysterunSessionSurface<{
    draft?: OysterunBugReportDraft | null;
    revision?: number;
  }>('/bug-reports/draft', { method: 'GET' });
  const draft = response?.draft ?? null;
  const revision =
    typeof response?.revision === 'number' && Number.isFinite(response.revision)
      ? response.revision
      : typeof draft?.revision === 'number' && Number.isFinite(draft.revision)
        ? draft.revision
        : 0;
  return { draft, revision };
}

export async function fetchOysterunBugReportDraft(): Promise<OysterunBugReportDraft | null> {
  const { draft } = await fetchOysterunBugReportDraftWithMeta();
  return draft;
}

export async function saveOysterunBugReportDraftWithMeta(
  payload: Partial<Omit<OysterunBugReportDraft, 'attachments' | 'updated_at'>> & {
    attachments?: string[];
    replace?: boolean;
  },
  options?: { signal?: AbortSignal }
): Promise<{ draft: OysterunBugReportDraft | null; revision: number; stale: boolean }> {
  const body = {
    ...payload,
    client_id: getOysterunTabClientId(),
    client_seq: nextOysterunDraftClientSeq(),
  };
  const response = await requestOysterunSessionSurface<{
    draft?: OysterunBugReportDraft | null;
    revision?: number;
    stale?: boolean;
  }>('/bug-reports/draft', {
    method: 'PUT',
    body: JSON.stringify(body),
    ...(options?.signal ? { signal: options.signal } : {}),
  });
  const draft = response?.draft ?? null;
  const revision =
    typeof response?.revision === 'number' && Number.isFinite(response.revision)
      ? response.revision
      : typeof draft?.revision === 'number' && Number.isFinite(draft.revision)
        ? draft.revision
        : 0;
  return { draft, revision, stale: response?.stale === true };
}

export async function saveOysterunBugReportDraft(
  payload: Partial<Omit<OysterunBugReportDraft, 'attachments' | 'updated_at'>> & {
    attachments?: string[];
    replace?: boolean;
  },
  options?: { signal?: AbortSignal }
): Promise<OysterunBugReportDraft | null> {
  const { draft } = await saveOysterunBugReportDraftWithMeta(payload, options);
  return draft;
}

export async function clearOysterunBugReportDraft(): Promise<{
  cleared: boolean;
  removed_attachments: number;
  revision: number;
}> {
  const qs = new URLSearchParams({
    client_id: getOysterunTabClientId(),
    client_seq: String(nextOysterunDraftClientSeq()),
  });
  const response = await requestOysterunSessionSurface<{
    cleared?: boolean;
    removed_attachments?: number;
    revision?: number;
  }>(`/bug-reports/draft?${qs.toString()}`, { method: 'DELETE' });
  return {
    cleared: Boolean(response?.cleared),
    removed_attachments: Number(response?.removed_attachments || 0),
    revision:
      typeof response?.revision === 'number' && Number.isFinite(response.revision)
        ? response.revision
        : 0,
  };
}

export async function uploadOysterunBugReportFile(
  file: File,
  options: {
    onProgress?: (progress: { loaded: number; total: number }) => void;
    signal?: AbortSignal;
  } = {}
): Promise<OysterunBugReportAttachment> {
  const path = '/bug-reports/uploads';
  const form = new FormData();
  form.append('filename', file.name || 'attachment');
  form.append('file', file, file.name || 'attachment');
  const headers = new Headers({
    'X-Oysterun-RouteC': 'foundation',
  });
  const token = getOysterunDashboardTokenForHostRequest(path);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const signInEpochAtStart = oysterunHostSignInEpoch;
  const trafficLimitRequest =
    typeof beginOysterunTrafficLimitRequest === 'function'
      ? beginOysterunTrafficLimitRequest(path)
      : undefined;
  const response = await managedBlobUpload(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: form,
    onProgress: options.onProgress ?? null,
    signal: options.signal,
  });
  const responseTransportKind =
    typeof getManagedHostResponseTransportKind === 'function'
      ? getManagedHostResponseTransportKind(response)
      : null;
  trafficLimitRequest?.bindResponse(response, {
    transportKind: responseTransportKind,
    staleScope: oysterunHostSignedOut || oysterunHostSignInEpoch !== signInEpochAtStart,
  });
  throwIfOysterunTrafficLimit(response, path);
  let payload: Record<string, unknown> = {};
  try {
    payload = (await response.json()) as Record<string, unknown>;
  } catch (parseError) {
    if (isAbortException(parseError)) throw parseError;
    payload = {};
  }
  if (!response.ok) {
    const error = buildHostRequestError(response.status, path, 'POST', payload);
    announceRejectedHostRequest(error);
    throw error;
  }
  return payload.upload as OysterunBugReportAttachment;
}

export async function deleteOysterunBugReportUpload(
  uploadId: string
): Promise<{ deleted: boolean; draft: OysterunBugReportDraft | null; revision: number }> {
  const qs = new URLSearchParams({
    client_id: getOysterunTabClientId(),
    client_seq: String(nextOysterunDraftClientSeq()),
  });
  const response = await requestOysterunSessionSurface<{
    deleted?: boolean;
    draft?: OysterunBugReportDraft | null;
    revision?: number;
  }>(`/bug-reports/uploads/${encodeURIComponent(uploadId)}?${qs.toString()}`, { method: 'DELETE' });
  const draft = response?.draft ?? null;
  const revision =
    typeof response?.revision === 'number' && Number.isFinite(response.revision)
      ? response.revision
      : typeof draft?.revision === 'number' && Number.isFinite(draft.revision)
        ? draft.revision
        : 0;
  return {
    deleted: Boolean(response?.deleted),
    draft,
    revision,
  };
}

export async function fetchOysterunBugReportUploadBlob(uploadId: string): Promise<Blob> {
  const path = `/bug-reports/uploads/${encodeURIComponent(uploadId)}/content`;
  const headers = new Headers({
    'X-Oysterun-RouteC': 'foundation',
  });
  const token = getOysterunDashboardTokenForHostRequest(path);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const signInEpochAtStart = oysterunHostSignInEpoch;
  const trafficLimitRequest =
    typeof beginOysterunTrafficLimitRequest === 'function'
      ? beginOysterunTrafficLimitRequest(path)
      : undefined;
  const response = await managedBlobDownload(path, {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });
  const responseTransportKind =
    typeof getManagedHostResponseTransportKind === 'function'
      ? getManagedHostResponseTransportKind(response)
      : null;
  trafficLimitRequest?.bindResponse(response, {
    transportKind: responseTransportKind,
    staleScope: oysterunHostSignedOut || oysterunHostSignInEpoch !== signInEpochAtStart,
  });
  throwIfOysterunTrafficLimit(response, path);
  if (!response.ok) {
    let payload: unknown = {};
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    const error = buildHostRequestError(response.status, path, 'GET', payload);
    announceRejectedHostRequest(error);
    throw error;
  }
  return response.blob();
}

export type OysterunBugReportContext = {
  bound: boolean;
  bound_provider: 'apple' | 'google' | null;
  bound_email_display: string | null;
};

export async function fetchOysterunBugReportContext(): Promise<OysterunBugReportContext> {
  const response = await requestOysterunSessionSurface<{
    bound?: boolean;
    bound_provider?: string | null;
    bound_email_display?: string | null;
  }>('/bug-reports/context', { method: 'GET' });
  const provider =
    response?.bound_provider === 'apple' || response?.bound_provider === 'google'
      ? response.bound_provider
      : null;
  const email =
    typeof response?.bound_email_display === 'string' && response.bound_email_display.trim()
      ? response.bound_email_display.trim()
      : null;
  return {
    bound: response?.bound === true,
    bound_provider: provider,
    bound_email_display: email,
  };
}

export async function fetchOysterunBugReportDiagnosticsPreview(params: {
  surface: string;
  viewport: string;
  platform: string;
  sidebar_state: string;
  connectivity_path?: string;
}): Promise<{ diagnostics: Record<string, unknown>; size_bytes: number }> {
  const search = new URLSearchParams({
    surface: params.surface,
    viewport: params.viewport,
    platform: params.platform,
    sidebar_state: params.sidebar_state,
  });
  if (params.connectivity_path) search.set('connectivity_path', params.connectivity_path);
  const response = await requestOysterunSessionSurface<{
    diagnostics: Record<string, unknown>;
    size_bytes: number;
  }>(`/bug-reports/diagnostics-preview?${search.toString()}`, { method: 'GET' });
  return {
    diagnostics: response?.diagnostics || {},
    size_bytes: Number(response?.size_bytes || 0),
  };
}

export async function submitOysterunBugReport(payload: {
  title: string;
  affected_surface: string;
  what_happened: string;
  steps_to_reproduce: string;
  expected_behavior: string;
  contact_email: string;
  environment_notes?: string;
  include_diagnostics: boolean;
  attachments: string[];
  source: 'manual' | 'agent';
  connectivity_path?: string;
  client_diagnostics?: {
    surface: string;
    viewport: string;
    platform: string;
    sidebar_state: string;
  };
}): Promise<{ report_id: string; reference_id: string; revision?: number; created_at: string }> {
  const response = await requestOysterunSessionSurface<{
    report_id: string;
    reference_id: string;
    revision?: number;
    created_at: string;
  }>('/bug-reports/submit', {
    method: 'POST',
    body: JSON.stringify({
      ...payload,
      client_id: getOysterunTabClientId(),
      client_seq: nextOysterunDraftClientSeq(),
    }),
  });
  return response;
}
// P336: like the Chat Mail feed and the Dashboard feeds, reopen on Managed
// Host recovery (unless confirmed Oysterun monthly quota is currently active).
subscribeManagedHostConnectionStatus((status: Record<string, unknown>) => {
  if (
    typeof isOysterunTrafficLimitActive === 'function' &&
    isOysterunTrafficLimitActive() &&
    status?.managed_host_unavailable !== true
  ) {
    return;
  }
  oysterunSessionCollectionFeed.handleManagedHostStatus(status);
});
oysterunSessionCollectionFeed.connect();
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener(OYSTERUN_TRAFFIC_LIMIT_EVENT || 'oysterun-traffic-limit', () => {
    oysterunSessionCollectionFeed.disconnect();
  });
  window.addEventListener(
    OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT || 'oysterun-traffic-limit-cleared',
    () => {
      if (!oysterunHostSignedOut) oysterunSessionCollectionFeed.connect();
    }
  );
}

// P793: set by the sign-in boundary. Signed out, the Session list feed is closed and the Session list and unread reads
// (the Sessions entry, the tab's unread icon every 5 s) answer from memory without asking the Host, which refused each
// of them (about 38 refusals a minute with two tabs); signed in again, the feed opens and the reads ask again.
let oysterunHostSignedOut = false;
let oysterunHostSignInEpoch = 0;
const oysterunHostSignInStateListeners = new Set<(signedIn: boolean) => void>();
const oysterunHostAuthEpochListeners = new Set<(epoch: number) => void>();
function notifyOysterunHostAuthEpochChange(): void {
  for (const listener of [...oysterunHostAuthEpochListeners]) {
    listener(oysterunHostSignInEpoch);
  }
}
export function getOysterunHostSignInEpoch(): number {
  return oysterunHostSignInEpoch;
}
export function subscribeOysterunHostAuthEpochChange(
  listener: (epoch: number) => void
): () => void {
  oysterunHostAuthEpochListeners.add(listener);
  return () => oysterunHostAuthEpochListeners.delete(listener);
}
export function subscribeOysterunHostSignInState(
  listener: (signedIn: boolean) => void
): () => void {
  oysterunHostSignInStateListeners.add(listener);
  return () => oysterunHostSignInStateListeners.delete(listener);
}
export function setOysterunHostSignedIn(signedIn: boolean): void {
  if (oysterunHostSignedOut === !signedIn) return;
  oysterunHostSignedOut = !signedIn;
  oysterunHostSignInEpoch += 1;
  notifyOysterunHostAuthEpochChange();
  if (!signedIn) {
    void clearOysterunAndroidActiveHostContext();
  }
  if (typeof invalidateManagedHostAvailabilityProbes === 'function') {
    invalidateManagedHostAvailabilityProbes();
  }
  if (signedIn) {
    if (typeof clearOysterunTrafficLimitActive === 'function') {
      clearOysterunTrafficLimitActive('signed_in');
    }
    if (typeof ensureManagedHostBrowserConnectionActive === 'function') {
      ensureManagedHostBrowserConnectionActive();
    }
    oysterunSessionCollectionFeed.connect();
  } else {
    oysterunSessionCollectionFeed.disconnect();
  }
  if (typeof oysterunHostSignInStateListeners !== 'undefined') {
    for (const listener of [...oysterunHostSignInStateListeners]) listener(signedIn);
  }
}

// P654: coming back to the page checks the Session list feed at once (a silent socket after a background
// network loss is replaced instead of waiting for its liveness timer and reconnect backoff).
const resumeOysterunSessionCollectionFeed = () => {
  if (
    oysterunHostSignedOut ||
    (typeof isOysterunTrafficLimitActive === 'function' && isOysterunTrafficLimitActive())
  ) {
    return;
  }
  if (document.visibilityState === 'visible') oysterunSessionCollectionFeed.resume();
};
document.addEventListener('visibilitychange', resumeOysterunSessionCollectionFeed);
window.addEventListener('focus', resumeOysterunSessionCollectionFeed);
window.addEventListener('pageshow', resumeOysterunSessionCollectionFeed);
window.addEventListener('online', resumeOysterunSessionCollectionFeed);
// P654 + P635: in the App a long stay in the App Switcher or under the notification shade keeps the page visible;
// the window regaining its focus is the App's way back, so it checks the feed as well.
window.addEventListener(OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT, (event) => {
  if ((event as CustomEvent<{ focused?: boolean }>).detail?.focused === true) {
    resumeOysterunSessionCollectionFeed();
  }
});

function ensureOysterunSessionDataScope(): void {
  const nextScope = oysterunSessionDataScope();
  if (nextScope === oysterunSessionDataScopeKey) return;
  oysterunSessionDataScopeKey = nextScope;
  oysterunHostSignInEpoch += 1;
  notifyOysterunHostAuthEpochChange();
  if (typeof clearOysterunTrafficLimitActive === 'function') {
    clearOysterunTrafficLimitActive('scope_changed');
  }
  invalidateManagedHostAvailabilityProbes();
  metadataReadAt = -Infinity;
  decorationReadAt = -Infinity;
  oysterunSessionDataController.replaceScope(nextScope);
  oysterunSessionCollectionFeed.disconnect();
  oysterunSessionCollectionFeed.connect();
}

function oysterunSessionDataView(snapshot: SessionDataSnapshot): OysterunSessionDataView {
  return {
    session_rows: snapshot.rows as OysterunSessionSwitcherRow[],
    previews: snapshot.previews as NonNullable<OysterunCompletedSessionUnreadSummary['previews']>,
    unread_session_count: snapshot.unread_session_count,
    core_status: snapshot.core_status,
    decoration_status: snapshot.decoration_status,
    error: snapshot.error,
    generation: snapshot.generation,
    collection_id: snapshot.collection_id,
    collection_revision: snapshot.collection_revision,
    stopped_count: snapshot.stopped_count,
  };
}

export function getOysterunSessionDataSnapshot(): OysterunSessionDataView {
  ensureOysterunSessionDataScope();
  return oysterunSessionDataView(oysterunSessionDataController.getSnapshot());
}

export function subscribeOysterunSessionData(
  listener: (view: OysterunSessionDataView) => void
): () => void {
  ensureOysterunSessionDataScope();
  return oysterunSessionDataController.subscribe((snapshot) =>
    listener(oysterunSessionDataView(snapshot))
  );
}

// P654: re-read the Session collection (delta) after the Host refused a read visit or acknowledgement for an
// outdated collection revision.
export async function reconcileOysterunSessionCollection(): Promise<OysterunSessionDataView> {
  ensureOysterunSessionDataScope();
  if (oysterunHostSignedOut) return oysterunSessionDataView(oysterunSessionDataController.getSnapshot());
  return oysterunSessionDataView(
    await oysterunSessionDataController.reconcileCollection({ changed: true })
  );
}

export async function refreshOysterunSessionMetadata(force = false): Promise<OysterunSessionDataView> {
  ensureOysterunSessionDataScope();
  const current = oysterunSessionDataController.getSnapshot();
  if (oysterunHostSignedOut) return oysterunSessionDataView(current);
  if (
    !force &&
    typeof isOysterunTrafficLimitActive === 'function' &&
    isOysterunTrafficLimitActive()
  ) {
    return oysterunSessionDataView(current);
  }
  if (!force && current.core_status === 'ready' && reuseSessionRead(metadataReadAt)) {
    return oysterunSessionDataView(current);
  }
  const updated = await oysterunSessionDataController.refreshMetadata();
  if (updated.generation === current.generation) metadataReadAt = performance.now();
  return oysterunSessionDataView(updated);
}

export async function refreshOysterunSessionDecoration(
  options: {
    changed?: boolean;
  } = {}
): Promise<OysterunSessionDataView> {
  ensureOysterunSessionDataScope();
  if (
    !options.changed &&
    typeof isOysterunTrafficLimitActive === 'function' &&
    isOysterunTrafficLimitActive()
  ) {
    return oysterunSessionDataView(oysterunSessionDataController.getSnapshot());
  }
  await refreshOysterunSessionMetadata();
  const current = oysterunSessionDataController.getSnapshot();
  if (oysterunHostSignedOut) return oysterunSessionDataView(current);
  if (!options.changed && current.decoration_status === 'ready' && reuseSessionRead(decorationReadAt)) {
    return oysterunSessionDataView(current);
  }
  const updated = await oysterunSessionDataController.refreshDecoration(options);
  if (updated.generation === current.generation) decorationReadAt = performance.now();
  return oysterunSessionDataView(updated);
}

export function invalidateOysterunSessionDecoration(): Promise<OysterunSessionDataView> {
  return refreshOysterunSessionDecoration({ changed: true });
}

export async function getOysterunCompletedSessionUnreadSummary(): Promise<OysterunCompletedSessionUnreadSummary> {
  const view = await refreshOysterunSessionDecoration();
  if (view.decoration_status !== 'ready' || view.unread_session_count === null) {
    throw new Error('Completed Session unread truth is unavailable.');
  }
  return {
    status: 'session_list_previews',
    unread_session_count: view.unread_session_count,
    previews: view.previews,
  };
}

export function subscribeOysterunCompletedSessionUnreadSummary(
  listener: (summary: OysterunCompletedSessionUnreadSummary) => void
): () => void {
  return subscribeOysterunSessionData((view) => {
    if (view.decoration_status !== 'ready' || view.unread_session_count === null) return;
    listener({
      status: 'session_list_previews',
      unread_session_count: view.unread_session_count,
      previews: view.previews,
    });
  });
}

// P683: the read visit and the read acknowledgement are small and idempotent. Bound them like the Session data
// reads (same timeout reason, so the connection judges the carrying path the same way) instead of the 120 s POST
// limit, so a request lost on a path that still answers other requests does not hold the read for minutes.
async function hostJsonReadMarker<T>(path: string, init: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => {
    controller.abort(
      Object.assign(new Error('Read acknowledgement timed out.'), {
        name: 'AbortError',
        code: 'session_data_refresh_timeout',
      })
    );
  }, 5_000);
  try {
    return await hostJson<T>(path, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timeout);
  }
}

export type OysterunCompletedSessionChatVisit = {
  visit_proof: string;
  document_visit_id: string;
  host_generation: string;
  binding_generation: string;
  opened_unread_state_revision: number;
  unread_state_revision: number;
  collection_id: string;
  collection_revision: number;
  visit_contract: 'routec.p250_chat_visit.v1';
};

export async function beginOysterunCompletedSessionChatVisit({
  sessionId,
  matrixRoomId,
  documentVisitId,
}: {
  sessionId: string;
  matrixRoomId: string;
  documentVisitId: string;
}): Promise<OysterunCompletedSessionChatVisit> {
  ensureOysterunSessionDataScope();
  const snapshot = oysterunSessionDataController.getSnapshot();
  if (!snapshot.collection_id || !Number.isSafeInteger(snapshot.collection_revision)) {
    throw new Error('P250 Chat visit requires a ready Session collection.');
  }
  return hostJsonReadMarker<OysterunCompletedSessionChatVisit>('/sessions/completed-message-read-visit', {
    method: 'POST',
    body: JSON.stringify({
      session_id: sessionId,
      matrix_room_id: matrixRoomId,
      document_visit_id: documentVisitId,
      collection_id: snapshot.collection_id,
      collection_revision: snapshot.collection_revision,
    }),
  });
}

export async function acknowledgeOysterunVisibleCompletedMessage({
  sessionId,
  matrixRoomId,
  eventId,
  visit,
}: {
  sessionId: string;
  matrixRoomId: string;
  eventId: string;
  visit: OysterunCompletedSessionChatVisit;
}): Promise<{ advanced: boolean; unread_session_count: number }> {
  ensureOysterunSessionDataScope();
  const requestGeneration = oysterunSessionDataController.getSnapshot().generation;
  const response = await hostJsonReadMarker<{
    advanced: boolean;
    unread_session_count: number;
    unread_scope?: string;
    unread_projection_contract?: string;
    unread_sessions?: unknown[];
  }>('/sessions/completed-message-read-ack', {
    method: 'POST',
    body: JSON.stringify({
      session_id: sessionId,
      matrix_room_id: matrixRoomId,
      event_id: eventId,
      acknowledgement_contract: 'routec.p250_latest_timeline_read_ack.v1',
      visit_proof: visit.visit_proof,
      host_generation: visit.host_generation,
      binding_generation: visit.binding_generation,
      collection_id: visit.collection_id,
      collection_revision: visit.collection_revision,
      unread_scope: 'live',
      include_unread_projection: true,
      materially_rendered: true,
      latest_timeline_loaded: true,
      document_visible: true,
      document_focused: true,
    }),
  });
  let accepted = null;
  if (
    response.unread_scope === 'live' &&
    response.unread_projection_contract ===
      'routec.p236_live_completed_session_unread_projection.v1'
  ) {
    try {
      accepted = oysterunSessionDataController.acceptUnreadProjection(response, {
        generation: requestGeneration,
      });
    } catch {
      accepted = null;
    }
  }
  // Old Hosts and scope/roster transitions keep one compatibility read. The
  // already-successful cursor mutation is never sent twice.
  if (!accepted) await invalidateOysterunSessionDecoration();
  return response;
}

export type OysterunMarkSessionUnreadResult = {
  changed: boolean;
  disabled_reason: 'already_unread' | 'no_successful_completed_reply' | null;
  unread_session_count: number;
};

export async function markOysterunSessionUnread({
  sessionId,
  matrixRoomId,
}: {
  sessionId: string;
  matrixRoomId: string;
}): Promise<OysterunMarkSessionUnreadResult> {
  ensureOysterunSessionDataScope();
  let requestGeneration = 0;
  // P669: a Session list read that just timed out does not refuse Mark as unread.
  const response = await runWithCurrentSessionData(
    oysterunSessionDataController,
    (snapshot) => {
      requestGeneration = snapshot.generation;
      return hostJson<
        OysterunMarkSessionUnreadResult & {
          unread_scope?: string;
          unread_projection_contract?: string;
          unread_sessions?: unknown[];
          collection_id?: string;
          collection_revision?: number;
        }
      >('/sessions/completed-message-mark-unread', {
        method: 'POST',
        body: JSON.stringify({
          session_id: sessionId,
          matrix_room_id: matrixRoomId,
          collection_id: snapshot.collection_id,
          collection_revision: snapshot.collection_revision,
        }),
      });
    },
    {
      isStaleRefusal: (error) =>
        (error as { status?: number; data?: { code?: string } } | null)?.status === 409 &&
        (error as { data?: { code?: string } }).data?.code ===
          'completed_session_mark_unread_generation_mismatch',
      unavailableMessage: 'Session unread status is unavailable.',
    }
  );
  let accepted = null;
  if (
    response.unread_scope === 'live' &&
    response.unread_projection_contract ===
      'routec.p236_live_completed_session_unread_projection.v1'
  ) {
    try {
      accepted = oysterunSessionDataController.acceptUnreadProjection(response, {
        generation: requestGeneration,
      });
    } catch {
      accepted = null;
    }
  }
  if (!accepted) await refreshOysterunSessionDecoration({ changed: true });
  return response;
}

export async function getOysterunSessionSwitcherProjection(
  options: { force?: boolean } = {}
): Promise<OysterunSessionSwitcherProjection> {
  await refreshOysterunSessionMetadata();
  const view = await refreshOysterunSessionDecoration({ changed: options.force === true });
  if (view.decoration_status !== 'ready' || view.unread_session_count === null) {
    throw new Error('Session switcher decoration is unavailable.');
  }
  return {
    status: 'session_list_previews',
    session_rows: view.session_rows,
    session_count: view.session_rows.length,
    unread_session_count: view.unread_session_count,
    previews: view.previews,
    session_switcher_projection_contract: 'routec.p217_live_session_switcher_projection.v1',
    session_switcher_projection_batched: true,
    session_switcher_per_row_http_requests: 0,
    session_switcher_matrix_query_count: 0,
  };
}

export function cancelOysterunSessionSwitcherProjectionRequest(): void {
  // Consumer unmount is a waiter removal. R2 forbids cancelling a shared read
  // still needed by favicon or timeline consumers in this document.
}

export function resetOysterunSessionSwitcherProjectionForTests(): void {
  metadataReadAt = -Infinity;
  decorationReadAt = -Infinity;
  oysterunSessionDataController.dispose();
  oysterunSessionDataController = createSessionDataController({
    scope: oysterunSessionDataScope(),
    readCollectionSnapshot: () => readOysterunSessionDataBatch('/sessions/collection?view=running'),
    readCollectionDelta: ({ collectionId, sinceRevision }) =>
      readOysterunSessionDataBatch(
        `/sessions/collection?view=running&collection_id=${encodeURIComponent(
          collectionId
        )}&since_revision=${sinceRevision}`
      ),
    readDecoration: () =>
      readOysterunSessionDataBatch(
        '/sessions/previews?include_session_switcher=1&unread_scope=live'
      ),
  });
  oysterunSessionDataScopeKey = oysterunSessionDataScope();
}

export async function resumeOysterunHistorySession(
  row: OysterunSessionSwitcherRow
): Promise<{ session_id: string; matrix_room_id?: string | null }> {
  if (row.kind !== 'history' || row.resume_supported !== true) {
    throw new Error('This History Session cannot be resumed.');
  }
  const response = await hostJson<{
    success?: boolean;
    session_id?: string;
    matrix_room_id?: string | null;
  }>('/session/resume', {
    method: 'POST',
    body: JSON.stringify({
      session_id: row.session_id,
      source_session_id: row.session_id,
      agent_id: row.agent_id,
      agent_folder: row.agent_folder,
      session_name: row.session_name,
      provider: row.runtime,
      model: row.model,
    }),
  });
  if (response.success !== true || response.session_id !== row.session_id) {
    throw new Error('History Session resume returned a different identity.');
  }
  void refreshOysterunSessionMetadata(true);
  return {
    session_id: response.session_id,
    matrix_room_id: response.matrix_room_id,
  };
}

async function hostMultipart<T>(path: string, form: FormData): Promise<T> {
  const headers = new Headers({
    'X-Oysterun-RouteC': 'foundation',
  });
  const token = getOysterunDashboardTokenForHostRequest(path);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const signInEpochAtStart = oysterunHostSignInEpoch;
  const trafficLimitRequest =
    typeof beginOysterunTrafficLimitRequest === 'function'
      ? beginOysterunTrafficLimitRequest(path)
      : undefined;
  const response = await managedBlobUpload(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: form,
  });
  const responseTransportKind =
    typeof getManagedHostResponseTransportKind === 'function'
      ? getManagedHostResponseTransportKind(response)
      : null;
  trafficLimitRequest?.bindResponse(response, {
    transportKind: responseTransportKind,
    staleScope: oysterunHostSignedOut || oysterunHostSignInEpoch !== signInEpochAtStart,
  });
  throwIfOysterunTrafficLimit(response, path);
  let payload: unknown;
  let nonJsonResponse = false;
  try {
    payload = await response.json();
  } catch (parseError) {
    if (isAbortException(parseError)) throw parseError;
    nonJsonResponse = true;
    payload = {};
  }
  if (!response.ok) {
    const error = buildHostRequestError(response.status, path, 'POST', payload, { nonJsonResponse });
    announceRejectedHostRequest(error);
    throw error;
  }
  if (nonJsonResponse) {
    throw buildHostRequestError(response.status, path, 'POST', {}, {
      nonJsonResponse: true,
      code: 'host_non_json_response',
      message: 'The Host returned an unexpected response. Try again.',
    });
  }
  return payload as T;
}

export type OysterunPushTransport = 'apns' | 'fcm';

export type OysterunPushRegisterBody = {
  transport?: OysterunPushTransport;
  apns_token?: string;
  fcm_token?: string;
  topic?: string;
  environment?: string;
  permission_state?: 'authorized' | 'denied' | 'provisional';
};

export type OysterunPushRegistrationStatus = {
  platform?: 'ios' | 'android';
  transport?: OysterunPushTransport;
  installation_id?: string | null;
  status: 'registered' | 'missing' | 'invalid' | 'permission_denied' | 'pairing_required';
  reason?: string | null;
  invalidated_at?: string | null;
  registered_at?: string | null;
  topic?: string | null;
  environment?: string | null;
  token_hash_prefix?: string | null;
};

export type OysterunPushTestResponse = {
  status?: string;
  results?: Array<{
    ok?: boolean;
    delivery?: string;
    status_code?: number | null;
    selected_token_count?: number | null;
    reason?: string | null;
  }>;
  push?: unknown;
};

type OysterunCloudNotificationBootstrapResponse = {
  status: 'notification_bootstrap_created';
  host_id: string;
  cloud_api_url: string;
  cloud_api_stage?: string | null;
  notification_registration_token: string;
  expires_at?: string | null;
  ttl_seconds?: number | null;
};

type OysterunCloudInstallationIdentity = {
  installation_id: string;
  installation_credential: string;
};

type OysterunHostPushStatusResponse = {
  config?: {
    enabled?: boolean;
    error?: string | null;
    cloud_delivery?: boolean;
    cloud_api_url?: string | null;
    cloud_api_stage?: string | null;
    host_id?: string | null;
  } | null;
};

type OysterunCloudChallengeResponse = {
  challenge_id: string;
  challenge: string;
};

type OysterunAppAttestProof = {
  app_attest_key_id: string;
  attestation_object: string;
};

type OysterunNativeIsolatedPushPlugin = {
  ensureInstallation?: (options: {
    cloudStage: string;
    bundleId?: string;
    teamId?: string | null;
  }) => Promise<{ installation_id: string; cloud_stage: string; registered?: boolean }>;
  getPushStatus?: (options: {
    hostId: string;
    cloudStage: string;
  }) => Promise<OysterunPushRegistrationStatus>;
  registerPushToken?: (options: {
    hostId: string;
    cloudStage: string;
    transport: 'apns' | 'fcm';
    token?: string;
    topic: string;
    environment: string;
    permissionState: 'authorized' | 'denied' | 'provisional';
  }) => Promise<unknown>;
  issueHostScopedPushProof?: (options: {
    hostId: string;
    cloudStage: string;
    purpose?: string;
  }) => Promise<{
    host_id: string;
    cloud_stage: string;
    installation_id: string;
    proof_token: string;
    short_code: string;
    expires_at: string;
  }>;
  pairHostPush?: (options: {
    hostId: string;
    cloudStage: string;
    notificationRegistrationToken: string;
    purpose?: 'managed' | 'push_only';
    allowUpgradeFromPushOnly?: boolean;
  }) => Promise<unknown>;
  syncTrustedHostPushMetadata?: (options: {
    hostId: string;
    cloudStage?: string | null;
    registrationEpoch?: string | null;
  }) => Promise<unknown>;
};

type OysterunAppAttestPlugin = OysterunNativeIsolatedPushPlugin & {
  attest: (options: { challenge: string }) => Promise<OysterunAppAttestProof>;
  loadIdentity: (options: { key: string }) => Promise<{ identity?: string | null }>;
  saveIdentity: (options: { key: string; identity: string }) => Promise<unknown>;
  clearIdentity?: (options: { key: string }) => Promise<unknown>;
};

export type OysterunAndroidPushCapabilities = {
  supported: boolean;
  operational?: boolean;
  platform: 'android';
  transport: 'fcm';
  firebaseConfigured: boolean;
  playIntegritySupported: boolean;
  applicationId: string;
};

type OysterunAndroidIntegrityProof = {
  integrity_token: string;
  request_hash: string;
  package_name: string;
};

type OysterunAndroidPushPlugin = OysterunNativeIsolatedPushPlugin & {
  getCapabilities: () => Promise<OysterunAndroidPushCapabilities>;
  setActiveHostContext: (options: {
    hostId?: string;
    clearHost?: boolean;
    currentUrl?: string;
  }) => Promise<unknown>;
  loadIdentity: (options: { key: string }) => Promise<{ identity?: string | null }>;
  saveIdentity: (options: { key: string; identity: string }) => Promise<unknown>;
  clearIdentity?: (options: { key: string }) => Promise<unknown>;
  requestIntegrityToken: (options: {
    challengeId: string;
    challenge: string;
    cloudStage: string;
    purpose?: string;
  }) => Promise<OysterunAndroidIntegrityProof>;
};

let cachedAndroidPushCapabilities: OysterunAndroidPushCapabilities | null = null;
let pendingAndroidPushCapabilitiesPromise: Promise<OysterunAndroidPushCapabilities | null> | null =
  null;
const androidPushCapabilityListeners = new Set<(capable: boolean) => void>();
let activeAndroidHostId = '';
let activeVerifiedHostId = '';
let activeVerifiedCloudStage: 'prod' | 'beta' | 'dev' = 'prod';
let activeVerifiedCloudStageKnown = false;
let activeVerifiedRegistrationEpoch: string | null = null;
let androidRouteSyncBindCount = 0;

const OYSTERUN_VALID_EPOCH_RE = /^[^\s\x00-\x1f\x7f]{1,64}$/;

function normalizeVerifiedHostCloudStage(rawStage: unknown): 'prod' | 'beta' | 'dev' | null {
  const s = typeof rawStage === 'string' ? rawStage.trim().toLowerCase() : '';
  return s === 'prod' || s === 'beta' || s === 'dev' ? s : null;
}

function normalizeVerifiedHostEpoch(rawEpoch: unknown): string | null {
  if (typeof rawEpoch !== 'string') return null;
  const trimmed = rawEpoch.trim();
  return OYSTERUN_VALID_EPOCH_RE.test(trimmed) ? trimmed : null;
}

export function getActiveOysterunHostId(): string {
  return oysterunHostSignedOut ? '' : activeVerifiedHostId || activeAndroidHostId;
}

export function getActiveOysterunCloudStage(): 'prod' | 'beta' | 'dev' {
  return activeVerifiedCloudStage;
}

export function getActiveOysterunVerifiedCloudStage(): 'prod' | 'beta' | 'dev' | null {
  return activeVerifiedCloudStageKnown ? activeVerifiedCloudStage : null;
}

export function getActiveOysterunRegistrationEpoch(): string | null {
  return oysterunHostSignedOut ? null : activeVerifiedRegistrationEpoch;
}

export function isOysterunHostSignedOut(): boolean {
  return oysterunHostSignedOut;
}

function syncActiveHostPushMetadataToNative(
  hostId: string,
  cloudStage: 'prod' | 'beta' | 'dev' | null,
  registrationEpoch: string | null
): void {
  if (!hostId || (!cloudStage && !registrationEpoch)) return;
  try {
    const platform = window.Capacitor?.getPlatform?.();
    const plugin =
      platform === 'android' || isOysterunAndroidApp()
        ? getOysterunAndroidPushPlugin()
        : platform === 'ios' || isOysterunIOSApp()
          ? getOysterunAppAttestPlugin()
          : null;
    if (plugin && typeof plugin.syncTrustedHostPushMetadata === 'function') {
      void plugin
        .syncTrustedHostPushMetadata({
          hostId,
          ...(cloudStage ? { cloudStage } : {}),
          ...(registrationEpoch ? { registrationEpoch } : {}),
        })
        .catch(() => undefined);
    }
  } catch {
    /* ignore native sync errors in non-Capacitor runtimes */
  }
}

export function setActiveOysterunHostIdentity(
  hostId: string,
  cloudStage?: string | null,
  registrationEpoch?: string | null
): void {
  const cleanHost = String(hostId || '').trim();
  if (cleanHost) {
    if (activeVerifiedHostId && activeVerifiedHostId !== cleanHost) {
      activeVerifiedCloudStageKnown = false;
      activeVerifiedRegistrationEpoch = null;
    }
    activeVerifiedHostId = cleanHost;
  }
  let syncedStage: 'prod' | 'beta' | 'dev' | null = null;
  if (cloudStage !== undefined) {
    const parsedStage = normalizeVerifiedHostCloudStage(cloudStage);
    if (parsedStage) {
      activeVerifiedCloudStage = parsedStage;
      activeVerifiedCloudStageKnown = true;
      syncedStage = parsedStage;
    }
  }
  let syncedEpoch: string | null = null;
  if (registrationEpoch !== undefined) {
    const parsedEpoch = normalizeVerifiedHostEpoch(registrationEpoch);
    if (parsedEpoch) {
      activeVerifiedRegistrationEpoch = parsedEpoch;
      syncedEpoch = parsedEpoch;
    }
  }
  const effectiveHost = activeVerifiedHostId || activeAndroidHostId;
  if (effectiveHost && (syncedStage || syncedEpoch)) {
    syncActiveHostPushMetadataToNative(
      effectiveHost,
      syncedStage || (activeVerifiedCloudStageKnown ? activeVerifiedCloudStage : null),
      syncedEpoch || activeVerifiedRegistrationEpoch
    );
  }
}

export async function ensureActiveOysterunHostPushMetadata(options: {
  forceRefresh?: boolean;
} = {}): Promise<{
  hostId: string;
  cloudStage: 'prod' | 'beta' | 'dev';
  registrationEpoch: string;
} | null> {
  const forceRefresh = options.forceRefresh === true;
  const cachedHostId = getActiveOysterunHostId();
  const cachedStage = getActiveOysterunVerifiedCloudStage();
  const cachedEpoch = getActiveOysterunRegistrationEpoch();
  if (!forceRefresh && cachedHostId && cachedStage && cachedEpoch) {
    return {
      hostId: cachedHostId,
      cloudStage: cachedStage,
      registrationEpoch: cachedEpoch,
    };
  }
  try {
    const path = forceRefresh
      ? '/auth/login-options?refresh_push_metadata=1'
      : '/auth/login-options';
    const res = await fetch(path, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown> | null;
    if (!data || typeof data !== 'object') return null;
    // J01d strict fail-closed: on forceRefresh (refresh_push_metadata=1), require explicit
    // push_metadata_verified === true AND non-empty host_id matching active hostId (never backfill
    // missing host_id from cache), plus non-empty cloud_stage & registration_epoch.
    if (forceRefresh && data.push_metadata_verified !== true) return null;
    const rawRespHostId = typeof data.host_id === 'string' ? data.host_id.trim() : '';
    if (forceRefresh && !rawRespHostId) return null;
    const responseHostId = rawRespHostId || cachedHostId;
    if (!responseHostId) return null;
    if (cachedHostId && responseHostId !== cachedHostId) return null;
    const verifiedStage = normalizeVerifiedHostCloudStage(data.cloud_stage);
    const verifiedEpoch = normalizeVerifiedHostEpoch(data.registration_epoch);
    if (!verifiedStage || !verifiedEpoch) return null;
    setActiveOysterunHostIdentity(responseHostId, verifiedStage, verifiedEpoch);
    return {
      hostId: responseHostId,
      cloudStage: verifiedStage,
      registrationEpoch: verifiedEpoch,
    };
  } catch {
    return null;
  }
}
let unbindAndroidRouteSyncImpl: (() => void) | null = null;

function isOperationalAndroidPushCapabilities(
  caps: OysterunAndroidPushCapabilities | null | undefined
): boolean {
  if (!caps) return false;
  return (
    caps.supported === true &&
    caps.transport === 'fcm' &&
    caps.firebaseConfigured === true &&
    caps.playIntegritySupported === true &&
    caps.operational !== false
  );
}

function notifyAndroidPushCapabilityListeners(capable: boolean): void {
  for (const listener of Array.from(androidPushCapabilityListeners)) {
    try {
      listener(capable);
    } catch {
      /* ignore listener error */
    }
  }
}

type OysterunCapacitorPluginHeader = {
  name?: string;
  methods?: Array<{ name?: string; rtype?: string }>;
};

type OysterunCapacitorBridgeRuntime = {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  isPluginAvailable?: (name: string) => boolean;
  nativePromise?: (
    pluginName: string,
    methodName: string,
    options: Record<string, unknown>
  ) => Promise<unknown>;
  PluginHeaders?: OysterunCapacitorPluginHeader[];
  Plugins?: Record<string, Record<string, unknown> | undefined>;
};

export type OysterunNativeBridgeMethodSource = 'plugin' | 'nativePromise' | 'missing';

export type OysterunNativePushBridgeDiagnostics = {
  platform: 'ios' | 'android' | 'web';
  pluginName: 'OysterunAppAttest' | 'OysterunAndroidPush' | null;
  pluginObjectPresent: boolean;
  isPluginAvailable: boolean;
  hasNativePromise: boolean;
  appBuildSource: OysterunNativeBridgeMethodSource;
  isolatedPushReady: boolean;
  methods: Record<string, OysterunNativeBridgeMethodSource>;
};

function getCapacitorBridgeRuntime(): OysterunCapacitorBridgeRuntime | null {
  return (window.Capacitor as unknown as OysterunCapacitorBridgeRuntime | undefined) ?? null;
}

function getDeclaredPluginHeaderMethods(
  capacitor: OysterunCapacitorBridgeRuntime,
  pluginName: string
): Set<string> | null {
  if (!Array.isArray(capacitor.PluginHeaders)) return null;
  const header = capacitor.PluginHeaders.find((entry) => entry?.name === pluginName);
  if (!header || !Array.isArray(header.methods)) return null;
  const names = new Set<string>();
  for (const method of header.methods) {
    if (typeof method?.name === 'string' && method.name) {
      names.add(method.name);
    }
  }
  return names;
}

function resolveCapacitorBoundMethod(
  plugin: Record<string, unknown> | undefined,
  methodName: string,
  pluginName: string,
  capacitor: OysterunCapacitorBridgeRuntime,
  allowNativePromiseFallback: boolean
): { fn?: (...args: unknown[]) => Promise<unknown>; source: OysterunNativeBridgeMethodSource } {
  if (plugin && typeof plugin[methodName] === 'function') {
    const rawFn = plugin[methodName] as (...args: unknown[]) => Promise<unknown>;
    return {
      fn: (...args: unknown[]) => rawFn.apply(plugin, args),
      source: 'plugin',
    };
  }
  if (
    allowNativePromiseFallback &&
    typeof capacitor.isPluginAvailable === 'function' &&
    capacitor.isPluginAvailable(pluginName) &&
    typeof capacitor.nativePromise === 'function'
  ) {
    const declaredMethods = getDeclaredPluginHeaderMethods(capacitor, pluginName);
    if (!declaredMethods || declaredMethods.has(methodName)) {
      const nativePromise = capacitor.nativePromise.bind(capacitor);
      return {
        fn: (options?: unknown) =>
          nativePromise(
            pluginName,
            methodName,
            (options && typeof options === 'object'
              ? (options as Record<string, unknown>)
              : {}) as Record<string, unknown>
          ),
        source: 'nativePromise',
      };
    }
  }
  return { source: 'missing' };
}

const OYSTERUN_ISOLATED_PUSH_METHOD_NAMES = [
  'ensureInstallation',
  'getPushStatus',
  'registerPushToken',
  'issueHostScopedPushProof',
  'syncTrustedHostPushMetadata',
] as const;

function shouldAllowIsolatedNativeFallback(
  plugin: Record<string, unknown> | undefined,
  pluginName: 'OysterunAppAttest' | 'OysterunAndroidPush',
  capacitor: OysterunCapacitorBridgeRuntime
): boolean {
  if (!plugin) return true;
  if (
    OYSTERUN_ISOLATED_PUSH_METHOD_NAMES.some((methodName) => typeof plugin[methodName] === 'function')
  ) {
    return true;
  }
  const declaredMethods = getDeclaredPluginHeaderMethods(capacitor, pluginName);
  if (
    declaredMethods &&
    OYSTERUN_ISOLATED_PUSH_METHOD_NAMES.some((methodName) => declaredMethods.has(methodName))
  ) {
    return true;
  }
  const isCompleteLegacyShell =
    pluginName === 'OysterunAppAttest'
      ? typeof plugin.attest === 'function' &&
        typeof plugin.loadIdentity === 'function' &&
        typeof plugin.saveIdentity === 'function'
      : typeof plugin.getCapabilities === 'function' &&
        typeof plugin.requestIntegrityToken === 'function' &&
        typeof plugin.loadIdentity === 'function' &&
        typeof plugin.saveIdentity === 'function';
  return !isCompleteLegacyShell;
}

function hasAnyIsolatedPushCapabilityDeclaration(
  plugin: Record<string, unknown> | undefined,
  pluginName: 'OysterunAppAttest' | 'OysterunAndroidPush',
  capacitor: OysterunCapacitorBridgeRuntime
): boolean {
  if (
    plugin &&
    OYSTERUN_ISOLATED_PUSH_METHOD_NAMES.some((methodName) => typeof plugin[methodName] === 'function')
  ) {
    return true;
  }
  const declaredMethods = getDeclaredPluginHeaderMethods(capacitor, pluginName);
  return Boolean(
    declaredMethods &&
      OYSTERUN_ISOLATED_PUSH_METHOD_NAMES.some((methodName) => declaredMethods.has(methodName))
  );
}

function getOysterunAndroidPushPlugin(): OysterunAndroidPushPlugin | null {
  const capacitor = getCapacitorBridgeRuntime();
  if (!capacitor) return null;
  const plugin = capacitor.Plugins?.OysterunAndroidPush;
  const allowIsolatedFallback = shouldAllowIsolatedNativeFallback(
    plugin,
    'OysterunAndroidPush',
    capacitor
  );
  const canUseNativePromise =
    typeof capacitor.isPluginAvailable === 'function' &&
    capacitor.isPluginAvailable('OysterunAndroidPush') &&
    typeof capacitor.nativePromise === 'function';
  if (!plugin && !canUseNativePromise) return null;

  const merged: Partial<OysterunAndroidPushPlugin> = {};
  const legacyMethods = [
    'getCapabilities',
    'setActiveHostContext',
    'loadIdentity',
    'saveIdentity',
    'clearIdentity',
    'requestIntegrityToken',
  ] as const;
  for (const methodName of legacyMethods) {
    const resolved = resolveCapacitorBoundMethod(
      plugin,
      methodName,
      'OysterunAndroidPush',
      capacitor,
      true
    );
    if (resolved.fn) {
      (merged as Record<string, unknown>)[methodName] = resolved.fn;
    }
  }
  for (const methodName of OYSTERUN_ISOLATED_PUSH_METHOD_NAMES) {
    const resolved = resolveCapacitorBoundMethod(
      plugin,
      methodName,
      'OysterunAndroidPush',
      capacitor,
      allowIsolatedFallback
    );
    if (resolved.fn) {
      (merged as Record<string, unknown>)[methodName] = resolved.fn;
    }
  }
  return Object.keys(merged).length > 0 ? (merged as OysterunAndroidPushPlugin) : null;
}

/**
 * P871-B / fix-r2: returns true ONLY when Android native FCM capability has been
 * positively confirmed operational (supported + transport='fcm' + firebaseConfigured +
 * playIntegritySupported). Never suppresses Web delivery merely from plugin presence
 * or when Firebase/Play Integrity is unconfigured.
 */
export function isOysterunAndroidNativePushCapable(): boolean {
  if (!isOysterunAndroidApp()) return false;
  return isOperationalAndroidPushCapabilities(cachedAndroidPushCapabilities);
}

export function subscribeOysterunAndroidNativePushCapability(
  listener: (capable: boolean) => void
): () => void {
  androidPushCapabilityListeners.add(listener);
  return () => {
    androidPushCapabilityListeners.delete(listener);
  };
}

const OYSTERUN_ANDROID_CAPABILITIES_TIMEOUT_MS = 10_000;
let androidPushCapabilitiesGeneration = 0;

export function resetOysterunAndroidPushCapabilitiesForTesting(): void {
  androidPushCapabilitiesGeneration += 1;
  cachedAndroidPushCapabilities = null;
  pendingAndroidPushCapabilitiesPromise = null;
  activeAndroidHostId = '';
  if (unbindAndroidRouteSyncImpl) {
    unbindAndroidRouteSyncImpl();
    unbindAndroidRouteSyncImpl = null;
  }
  androidRouteSyncBindCount = 0;
  notifyAndroidPushCapabilityListeners(false);
}

export async function refreshOysterunAndroidPushCapabilities(): Promise<OysterunAndroidPushCapabilities | null> {
  if (!isOysterunAndroidApp()) return null;
  const plugin = getOysterunAndroidPushPlugin();
  if (!plugin) {
    const prevCapable = isOperationalAndroidPushCapabilities(cachedAndroidPushCapabilities);
    cachedAndroidPushCapabilities = null;
    if (prevCapable) notifyAndroidPushCapabilityListeners(false);
    return null;
  }
  if (pendingAndroidPushCapabilitiesPromise) {
    return await pendingAndroidPushCapabilitiesPromise;
  }
  const generation = ++androidPushCapabilitiesGeneration;
  const prevCapable = isOperationalAndroidPushCapabilities(cachedAndroidPushCapabilities);
  // B5: Bound Android getCapabilities() with a 10s timeout + generation guard so a hung
  // native plugin call clears pendingAndroidPushCapabilitiesPromise on timeout (unblocking
  // subsequent Re-check calls) and late resolutions from timed-out calls never overwrite state.
  let promiseRef: Promise<OysterunAndroidPushCapabilities | null> | null = null;
  promiseRef = new Promise<OysterunAndroidPushCapabilities | null>((resolve) => {
    let settled = false;
    const clearPendingIfMine = () => {
      if (pendingAndroidPushCapabilitiesPromise === promiseRef) {
        pendingAndroidPushCapabilitiesPromise = null;
      }
    };
    const timerId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      if (androidPushCapabilitiesGeneration === generation) {
        androidPushCapabilitiesGeneration += 1;
      }
      clearPendingIfMine();
      resolve(null);
    }, OYSTERUN_ANDROID_CAPABILITIES_TIMEOUT_MS);

    Promise.resolve()
      .then(() => plugin.getCapabilities())
      .then(
        (caps) => {
          window.clearTimeout(timerId);
          if (settled || androidPushCapabilitiesGeneration !== generation) {
            return;
          }
          settled = true;
          clearPendingIfMine();
          if (caps && typeof caps === 'object') {
            cachedAndroidPushCapabilities = caps;
          } else {
            cachedAndroidPushCapabilities = {
              supported: false,
              operational: false,
              platform: 'android',
              transport: 'fcm',
              firebaseConfigured: false,
              playIntegritySupported: false,
              applicationId: '',
            };
          }
          const nextCapable = isOperationalAndroidPushCapabilities(cachedAndroidPushCapabilities);
          if (nextCapable !== prevCapable) {
            notifyAndroidPushCapabilityListeners(nextCapable);
          }
          resolve(cachedAndroidPushCapabilities);
        },
        () => {
          window.clearTimeout(timerId);
          if (settled || androidPushCapabilitiesGeneration !== generation) {
            return;
          }
          settled = true;
          clearPendingIfMine();
          cachedAndroidPushCapabilities = {
            supported: false,
            operational: false,
            platform: 'android',
            transport: 'fcm',
            firebaseConfigured: false,
            playIntegritySupported: false,
            applicationId: '',
          };
          const nextCapable = isOperationalAndroidPushCapabilities(cachedAndroidPushCapabilities);
          if (nextCapable !== prevCapable) {
            notifyAndroidPushCapabilityListeners(nextCapable);
          }
          resolve(cachedAndroidPushCapabilities);
        }
      );
  });
  pendingAndroidPushCapabilitiesPromise = promiseRef;
  return await promiseRef;
}

export async function syncOysterunAndroidActiveHostContext(
  hostId: string,
  currentUrl?: string,
  expectedAuthEpoch?: number
): Promise<void> {
  if (!isOysterunAndroidApp()) return;
  if (oysterunHostSignedOut) return;
  if (
    typeof expectedAuthEpoch === 'number' &&
    oysterunHostSignInEpoch !== expectedAuthEpoch
  ) {
    return;
  }
  const plugin = getOysterunAndroidPushPlugin();
  if (!plugin || typeof plugin.setActiveHostContext !== 'function') return;
  const cleanHostId = String(hostId || '').trim();
  if (!cleanHostId) return;
  activeAndroidHostId = cleanHostId;
  await plugin
    .setActiveHostContext({
      hostId: cleanHostId,
      currentUrl: currentUrl ?? window.location.href,
    })
    .catch(() => undefined);
}

export async function syncOysterunAndroidForegroundRoute(currentUrl?: string): Promise<void> {
  if (!isOysterunAndroidApp()) return;
  const plugin = getOysterunAndroidPushPlugin();
  if (!plugin || typeof plugin.setActiveHostContext !== 'function') return;
  const resolvedUrl = currentUrl ?? window.location.href;
  const effectiveHostId = oysterunHostSignedOut ? '' : activeAndroidHostId;
  await plugin
    .setActiveHostContext(
      effectiveHostId
        ? { hostId: effectiveHostId, currentUrl: resolvedUrl }
        : { currentUrl: resolvedUrl }
    )
    .catch(() => undefined);
}

export async function clearOysterunAndroidActiveHostContext(currentUrl?: string): Promise<void> {
  activeAndroidHostId = '';
  if (!isOysterunAndroidApp()) return;
  const plugin = getOysterunAndroidPushPlugin();
  if (!plugin || typeof plugin.setActiveHostContext !== 'function') return;
  await plugin
    .setActiveHostContext({
      hostId: '',
      clearHost: true,
      currentUrl: currentUrl ?? (typeof window !== 'undefined' ? window.location.href : ''),
    })
    .catch(() => undefined);
}

export function bindOysterunAndroidForegroundRouteSync(): () => void {
  if (!isOysterunAndroidApp() || typeof window === 'undefined') return () => undefined;
  const plugin = getOysterunAndroidPushPlugin();
  if (!plugin || typeof plugin.setActiveHostContext !== 'function') return () => undefined;

  androidRouteSyncBindCount += 1;
  if (!unbindAndroidRouteSyncImpl) {
    const syncNow = () => {
      void syncOysterunAndroidForegroundRoute(window.location.href);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncNow();
    };
    const onPageHide = () => {
      void clearOysterunAndroidActiveHostContext('');
    };
    const origPushState = window.history.pushState.bind(window.history);
    const origReplaceState = window.history.replaceState.bind(window.history);
    window.history.pushState = function patchedPushState(
      data: unknown,
      unused: string,
      url?: string | URL | null
    ) {
      origPushState(data, unused, url);
      syncNow();
    };
    window.history.replaceState = function patchedReplaceState(
      data: unknown,
      unused: string,
      url?: string | URL | null
    ) {
      origReplaceState(data, unused, url);
      syncNow();
    };
    window.addEventListener('popstate', syncNow);
    window.addEventListener('hashchange', syncNow);
    window.addEventListener('focus', syncNow);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibility);
    syncNow();

    unbindAndroidRouteSyncImpl = () => {
      window.history.pushState = origPushState;
      window.history.replaceState = origReplaceState;
      window.removeEventListener('popstate', syncNow);
      window.removeEventListener('hashchange', syncNow);
      window.removeEventListener('focus', syncNow);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }

  return () => {
    androidRouteSyncBindCount = Math.max(0, androidRouteSyncBindCount - 1);
    if (androidRouteSyncBindCount === 0 && unbindAndroidRouteSyncImpl) {
      unbindAndroidRouteSyncImpl();
      unbindAndroidRouteSyncImpl = null;
    }
  };
}

const OYSTERUN_CLOUD_INSTALLATION_IDENTITY_KEY_PREFIX = 'oysterun-cloud-installation-identity-v1';
const OYSTERUN_CLOUD_FALLBACK_BUNDLE_ID = 'com.example.oysteruncore.dev';

function normalizeOysterunCloudBundleId(bundleId?: string | null): string | null {
  const normalized = String(bundleId || '').trim();
  return normalized || null;
}

// P839: normalize an Apple Developer Team ID reported by the native build;
// reject empty values, unresolved Xcode variables, and public placeholders.
export function normalizeOysterunAppleTeamId(teamId?: string | null): string | null {
  const normalized = String(teamId || '')
    .trim()
    .replace(/\.$/, '')
    .toUpperCase();
  if (!normalized || normalized.includes('$(') || normalized === 'TEAMID1234') {
    return null;
  }
  return /^[A-Z0-9]{10}$/.test(normalized) ? normalized : null;
}

// Native builds before P661 have no OysterunAppBuild plugin; any .dev/.beta
// bundle ID maps to sandbox APNs while other non-empty production bundle IDs
// map to production APNs (without hardcoding private bundle IDs).
export function getOysterunIOSAPNsEnvironmentForBundleId(
  bundleId: string
): 'sandbox' | 'production' {
  const normalized = String(bundleId || '')
    .trim()
    .toLowerCase();
  if (!normalized || normalized.endsWith('.dev') || normalized.endsWith('.beta')) {
    return 'sandbox';
  }
  return 'production';
}

type OysterunNativeAppBuildInfo = {
  apsEnvironment?: string;
  teamId?: string | null;
};

function resolveOysterunAppBuildMethod(): {
  fn?: () => Promise<OysterunNativeAppBuildInfo>;
  source: OysterunNativeBridgeMethodSource;
} {
  const capacitor = getCapacitorBridgeRuntime();
  if (!capacitor) return { source: 'missing' };
  const resolved = resolveCapacitorBoundMethod(
    capacitor.Plugins?.OysterunAppBuild,
    'getBuildInfo',
    'OysterunAppBuild',
    capacitor,
    true
  );
  if (!resolved.fn) return { source: 'missing' };
  return {
    fn: () => resolved.fn!({}) as Promise<OysterunNativeAppBuildInfo>,
    source: resolved.source,
  };
}

async function getOysterunNativeAppBuildInfo(): Promise<{
  present: boolean;
  info: OysterunNativeAppBuildInfo | null;
}> {
  const method = resolveOysterunAppBuildMethod();
  if (!method.fn) return { present: false, info: null };
  const info = await method.fn();
  return { present: true, info: info ?? null };
}

// P661 + Wave 1 B6: the build reports the APNs environment it was signed for, because
// OysterunCoreBeta exists both as an Xcode development and a TestFlight build.
// If OysterunAppBuild IS present and returns null/empty/malformed, fail closed instead
// of falling back to bundle-ID heuristics.
async function getOysterunNativeAPNsEnvironment(): Promise<'sandbox' | 'production' | null> {
  const result = await getOysterunNativeAppBuildInfo();
  if (!result.present) return null;
  if (!result.info || typeof result.info !== 'object') {
    const err = new Error(
      `Unexpected native APNs environment: ${String(result.info)}`
    ) as Error & { code?: string };
    err.code = 'app_build_env_unavailable';
    throw err;
  }
  if (result.info.apsEnvironment === 'production') return 'production';
  if (result.info.apsEnvironment === 'development') return 'sandbox';
  const err = new Error(
    `Unexpected native APNs environment: ${String(result.info.apsEnvironment)}`
  ) as Error & { code?: string };
  err.code = 'app_build_env_unavailable';
  throw err;
}

// P839: read the signed Apple Team ID reported by the native build when available;
// pre-P661 Apps (or builds without a valid non-placeholder Team ID) return null so
// registration omits team_id and Cloud verifies against settings.app_attest_team_id.
export async function resolveOysterunIOSAppAttestTeamId(): Promise<string | null> {
  try {
    const result = await getOysterunNativeAppBuildInfo();
    return normalizeOysterunAppleTeamId(result.info?.teamId);
  } catch {
    return null;
  }
}

async function resolveOysterunIOSAPNsEnvironment(bundleId: string): Promise<'sandbox' | 'production'> {
  const nativeEnvironment = await getOysterunNativeAPNsEnvironment();
  if (nativeEnvironment) return nativeEnvironment;
  // P661 + Wave 1 (Neon Note #2 / B6): keep pre-P661 bundle rule ONLY for legacy shells
  // where OysterunAppBuild is completely absent AND the shell is not a P903 isolated build.
  // On a P903 isolated iOS Beta build (.beta exists in both Xcode dev and TestFlight prod),
  // missing OysterunAppBuild must fail closed instead of guessing sandbox vs production.
  const normalizedBundle = String(bundleId || '').trim().toLowerCase();
  const hasIsolatedPushShell = Boolean(getOysterunNativeIsolatedPushPlugin());
  if (isOysterunIOSApp() && hasIsolatedPushShell && normalizedBundle.endsWith('.beta')) {
    const err = new Error(
      'Native APNs build environment (OysterunAppBuild.getBuildInfo) is unavailable for this Beta iOS build.'
    ) as Error & { code?: string };
    err.code = 'app_build_env_unavailable';
    throw err;
  }
  return getOysterunIOSAPNsEnvironmentForBundleId(bundleId);
}

export async function resolveOysterunIOSPushRegistrationIdentity(): Promise<{
  topic: string;
  environment: 'sandbox' | 'production';
}> {
  const topic = await resolveOysterunCloudBundleId({ body: {} });
  return {
    topic,
    environment: await resolveOysterunIOSAPNsEnvironment(topic),
  };
}

export async function resolveOysterunNativePushRegistrationIdentity(
  transport: OysterunPushTransport
): Promise<{
  topic: string;
  environment: 'sandbox' | 'production' | 'fcm';
}> {
  if (transport === 'fcm') {
    const topic = await resolveOysterunCloudBundleId({ body: {} });
    return {
      topic,
      environment: 'fcm',
    };
  }
  return resolveOysterunIOSPushRegistrationIdentity();
}

async function getOysterunNativeBundleId(): Promise<string | null> {
  if (!isOysterunIOSApp() && !isOysterunAndroidApp()) {
    return null;
  }
  if (isOysterunAndroidApp()) {
    const caps = await refreshOysterunAndroidPushCapabilities();
    const pkg = normalizeOysterunCloudBundleId(caps?.applicationId);
    if (pkg) return pkg;
  }
  try {
    const appInfo = await App.getInfo();
    return normalizeOysterunCloudBundleId(appInfo.id);
  } catch {
    // eslint-disable-next-line no-console
    console.warn('[oysterun-push] native app bundle id unavailable', 'app_info_unavailable');
    return null;
  }
}

async function resolveOysterunCloudBundleId({
  body,
}: {
  body: OysterunPushRegisterBody;
}): Promise<string> {
  const nativeBundleId = await getOysterunNativeBundleId();
  if (nativeBundleId) return nativeBundleId;
  if (isOysterunIOSApp()) {
    throw new Error(
      'Oysterun iOS bundle id is unavailable; App Attest registration requires App.getInfo().id from the native @capacitor/app plugin.'
    );
  }
  if (isOysterunAndroidApp()) {
    throw new Error(
      'Oysterun Android package name is unavailable; Play Integrity registration requires native applicationId.'
    );
  }
  const explicitTopic = normalizeOysterunCloudBundleId(body.topic);
  if (explicitTopic) return explicitTopic;
  return OYSTERUN_CLOUD_FALLBACK_BUNDLE_ID;
}

export function normalizeOysterunCloudStage(
  cloudApiStage?: string | null
): 'prod' | 'beta' | 'dev' {
  const stage = String(cloudApiStage || '')
    .trim()
    .toLowerCase();
  return stage === 'beta' || stage === 'dev' ? stage : 'prod';
}

export function normalizeOysterunCloudApiOrigin(cloudApiUrl: string): string {
  const trimmed = String(cloudApiUrl || '').trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed).origin;
  } catch {
    return trimmed.replace(/\/+$/, '').toLowerCase();
  }
}

export function getOysterunCloudInstallationIdentityKey(
  cloudApiUrl: string,
  cloudApiStage?: string | null
): string {
  return `${OYSTERUN_CLOUD_INSTALLATION_IDENTITY_KEY_PREFIX}:${normalizeOysterunCloudStage(
    cloudApiStage
  )}:${normalizeOysterunCloudApiOrigin(cloudApiUrl)}`;
}

function loadOysterunCloudInstallationIdentity(
  cloudApiUrl: string,
  cloudApiStage?: string | null
): OysterunCloudInstallationIdentity | null {
  try {
    const raw = window.localStorage.getItem(
      getOysterunCloudInstallationIdentityKey(cloudApiUrl, cloudApiStage)
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OysterunCloudInstallationIdentity>;
    if (
      typeof parsed.installation_id === 'string' &&
      parsed.installation_id &&
      typeof parsed.installation_credential === 'string' &&
      parsed.installation_credential
    ) {
      return {
        installation_id: parsed.installation_id,
        installation_credential: parsed.installation_credential,
      };
    }
  } catch {
    /* ignore unreadable local identity */
  }
  return null;
}

function saveOysterunCloudInstallationIdentity(
  cloudApiUrl: string,
  cloudApiStage: string | null | undefined,
  identity: OysterunCloudInstallationIdentity
): void {
  try {
    window.localStorage.setItem(
      getOysterunCloudInstallationIdentityKey(cloudApiUrl, cloudApiStage),
      JSON.stringify(identity)
    );
  } catch {
    /* local identity persistence is best-effort */
  }
}

function parseOysterunCloudInstallationIdentity(
  raw: string | null | undefined
): OysterunCloudInstallationIdentity | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<OysterunCloudInstallationIdentity>;
    if (
      typeof parsed.installation_id === 'string' &&
      parsed.installation_id &&
      typeof parsed.installation_credential === 'string' &&
      parsed.installation_credential
    ) {
      return {
        installation_id: parsed.installation_id,
        installation_credential: parsed.installation_credential,
      };
    }
  } catch {
    /* ignore unreadable identity */
  }
  return null;
}

function getOysterunAppAttestPlugin(): OysterunAppAttestPlugin | null {
  const capacitor = getCapacitorBridgeRuntime();
  if (!capacitor) return null;
  const plugin = capacitor.Plugins?.OysterunAppAttest;
  const allowIsolatedFallback = shouldAllowIsolatedNativeFallback(
    plugin,
    'OysterunAppAttest',
    capacitor
  );
  const canUseNativePromise =
    typeof capacitor.isPluginAvailable === 'function' &&
    capacitor.isPluginAvailable('OysterunAppAttest') &&
    typeof capacitor.nativePromise === 'function';
  if (!plugin && !canUseNativePromise) return null;

  const merged: Partial<OysterunAppAttestPlugin> = {};
  const legacyMethods = ['attest', 'loadIdentity', 'saveIdentity', 'clearIdentity'] as const;
  for (const methodName of legacyMethods) {
    const resolved = resolveCapacitorBoundMethod(
      plugin,
      methodName,
      'OysterunAppAttest',
      capacitor,
      true
    );
    if (resolved.fn) {
      (merged as Record<string, unknown>)[methodName] = resolved.fn;
    }
  }
  for (const methodName of OYSTERUN_ISOLATED_PUSH_METHOD_NAMES) {
    const resolved = resolveCapacitorBoundMethod(
      plugin,
      methodName,
      'OysterunAppAttest',
      capacitor,
      allowIsolatedFallback
    );
    if (resolved.fn) {
      (merged as Record<string, unknown>)[methodName] = resolved.fn;
    }
  }
  return Object.keys(merged).length > 0 ? (merged as OysterunAppAttestPlugin) : null;
}

export function inspectOysterunNativePushBridgeDiagnostics(): OysterunNativePushBridgeDiagnostics {
  const capacitor = getCapacitorBridgeRuntime();
  const isAndroid = isOysterunAndroidApp();
  const isIos = isOysterunIOSApp();
  const platform: 'ios' | 'android' | 'web' = isAndroid ? 'android' : isIos ? 'ios' : 'web';
  const pluginName: 'OysterunAppAttest' | 'OysterunAndroidPush' | null = isAndroid
    ? 'OysterunAndroidPush'
    : isIos
      ? 'OysterunAppAttest'
      : null;
  const appBuildSource = resolveOysterunAppBuildMethod().source;
  if (!capacitor || !pluginName) {
    return {
      platform,
      pluginName,
      pluginObjectPresent: false,
      isPluginAvailable: false,
      hasNativePromise: false,
      appBuildSource,
      isolatedPushReady: false,
      methods: {},
    };
  }
  const plugin = capacitor.Plugins?.[pluginName];
  const allowIsolatedFallback = shouldAllowIsolatedNativeFallback(plugin, pluginName, capacitor);
  const methods: Record<string, OysterunNativeBridgeMethodSource> = {};
  const inspectedNames =
    pluginName === 'OysterunAndroidPush'
      ? (['getCapabilities', 'setActiveHostContext', ...OYSTERUN_ISOLATED_PUSH_METHOD_NAMES] as const)
      : OYSTERUN_ISOLATED_PUSH_METHOD_NAMES;
  for (const methodName of inspectedNames) {
    const allowFallback = (OYSTERUN_ISOLATED_PUSH_METHOD_NAMES as readonly string[]).includes(
      methodName
    )
      ? allowIsolatedFallback
      : true;
    methods[methodName] = resolveCapacitorBoundMethod(
      plugin,
      methodName,
      pluginName,
      capacitor,
      allowFallback
    ).source;
  }
  return {
    platform,
    pluginName,
    pluginObjectPresent: Boolean(plugin),
    isPluginAvailable:
      typeof capacitor.isPluginAvailable === 'function' && capacitor.isPluginAvailable(pluginName),
    hasNativePromise: typeof capacitor.nativePromise === 'function',
    appBuildSource,
    isolatedPushReady:
      methods.getPushStatus !== 'missing' && methods.registerPushToken !== 'missing',
    methods,
  };
}

export function getOysterunPushAuthEpoch(): number {
  return oysterunHostSignInEpoch;
}

export async function loadOysterunCloudInstallationIdentityFromNative(
  cloudApiUrl: string,
  cloudApiStage?: string | null
): Promise<OysterunCloudInstallationIdentity | null> {
  const key = getOysterunCloudInstallationIdentityKey(cloudApiUrl, cloudApiStage);
  if (isOysterunAndroidApp()) {
    const androidPlugin = getOysterunAndroidPushPlugin();
    if (!androidPlugin) return null;
    const result = await androidPlugin.loadIdentity({ key });
    return parseOysterunCloudInstallationIdentity(result.identity);
  }
  const plugin = getOysterunAppAttestPlugin();
  if (!plugin) return null;
  const result = await plugin.loadIdentity({ key });
  return parseOysterunCloudInstallationIdentity(result.identity);
}

export async function saveOysterunCloudInstallationIdentityToNative(
  cloudApiUrl: string,
  cloudApiStage: string | null | undefined,
  identity: OysterunCloudInstallationIdentity
): Promise<boolean> {
  const key = getOysterunCloudInstallationIdentityKey(cloudApiUrl, cloudApiStage);
  if (isOysterunAndroidApp()) {
    const androidPlugin = getOysterunAndroidPushPlugin();
    if (!androidPlugin) return false;
    await androidPlugin.saveIdentity({ key, identity: JSON.stringify(identity) });
    return true;
  }
  const plugin = getOysterunAppAttestPlugin();
  if (!plugin) return false;
  await plugin.saveIdentity({ key, identity: JSON.stringify(identity) });
  return true;
}

async function cloudJson<T>(
  cloudApiUrl: string,
  cloudApiStage: string | null | undefined,
  path: string,
  init: RequestInit
): Promise<T> {
  const base = cloudApiUrl.replace(/\/+$/, '');
  const url = new URL(path, `${base}/`);
  const stage = normalizeOysterunCloudStage(cloudApiStage);
  if (stage !== 'prod') url.searchParams.set('oysterun_stage', stage);
  const { headers: initHeaders = {}, ...requestInit } = init;
  const response = await fetch(url.toString(), {
    ...requestInit,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(initHeaders as Record<string, string>),
    },
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(
      `Oysterun Cloud request failed ${response.status}: ${payload.detail ?? payload.error ?? path}`
    ) as Error & {
      status?: number;
      data?: unknown;
      path?: string;
      errorCode?: string;
      retryAfterSeconds?: number;
    };
    error.status = response.status;
    error.data = payload;
    error.path = path;
    const errCode =
      response.headers?.get?.('x-oysterun-error-code') ||
      (typeof payload?.detail === 'string' ? payload.detail : '');
    if (errCode) {
      error.errorCode = errCode;
    }
    const retryAfterHeader = response.headers?.get?.('retry-after');
    if (retryAfterHeader) {
      const parsed = Number.parseInt(retryAfterHeader, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        error.retryAfterSeconds = parsed;
      }
    }
    throw error;
  }
  return payload as T;
}

async function createOysterunCloudNotificationBootstrap(): Promise<OysterunCloudNotificationBootstrapResponse> {
  return hostJson<OysterunCloudNotificationBootstrapResponse>('/cloud/notification-bootstrap', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

type OysterunManagedWebRtcConfiguration = {
  host_id: string;
  cloud_api_url: string;
  cloud_api_stage?: string | null;
};

function createStalePushAuthEpochError(): Error & {
  code?: string;
  staleAuthEpoch?: boolean;
} {
  const err = new Error(
    'Authentication state changed while reading Host push configuration; discarding stale response.'
  ) as Error & { code?: string; staleAuthEpoch?: boolean };
  err.code = 'oysterun_push_auth_epoch_changed';
  err.staleAuthEpoch = true;
  return err;
}

export type OysterunPushScopeExpectation = {
  expectedAuthEpoch?: number;
  expectedHostId?: string | null;
  expectedCloudStage?: string | null;
  expectedRegistrationEpoch?: string | null;
};

function assertPushAuthEpochCurrent(capturedEpoch: number): void {
  if (oysterunHostSignedOut || oysterunHostSignInEpoch !== capturedEpoch) {
    throw createStalePushAuthEpochError();
  }
}

function assertPushScopeCurrent(
  capturedEpoch: number,
  scopeExpectation?: OysterunPushScopeExpectation,
  observed?: { hostId?: string; cloudStage?: string }
): void {
  assertPushAuthEpochCurrent(capturedEpoch);
  const expHost =
    typeof scopeExpectation?.expectedHostId === 'string' && scopeExpectation.expectedHostId.trim()
      ? scopeExpectation.expectedHostId.trim()
      : '';
  const expStageRaw =
    typeof scopeExpectation?.expectedCloudStage === 'string'
      ? scopeExpectation.expectedCloudStage.trim()
      : '';
  const expStage = expStageRaw ? normalizeVerifiedHostCloudStage(expStageRaw) : null;
  if (expStageRaw && !expStage) {
    throw createStalePushAuthEpochError();
  }
  const expRegEpoch =
    typeof scopeExpectation?.expectedRegistrationEpoch === 'string'
      ? scopeExpectation.expectedRegistrationEpoch.trim()
      : '';
  const effectiveExpectedHost = expHost || activeVerifiedHostId;
  const effectiveExpectedStage =
    expStage || (activeVerifiedCloudStageKnown ? activeVerifiedCloudStage : null);
  const observedStage =
    typeof observed?.cloudStage === 'string' && observed.cloudStage.trim()
      ? normalizeVerifiedHostCloudStage(observed.cloudStage)
      : null;

  if (expHost && activeVerifiedHostId && activeVerifiedHostId !== expHost) {
    throw createStalePushAuthEpochError();
  }
  if (effectiveExpectedHost && observed?.hostId && observed.hostId !== effectiveExpectedHost) {
    throw createStalePushAuthEpochError();
  }
  if (expStage && activeVerifiedCloudStageKnown && activeVerifiedCloudStage !== expStage) {
    throw createStalePushAuthEpochError();
  }
  if (effectiveExpectedStage && observedStage && observedStage !== effectiveExpectedStage) {
    throw createStalePushAuthEpochError();
  }
  if (
    expRegEpoch &&
    activeVerifiedRegistrationEpoch &&
    activeVerifiedRegistrationEpoch !== expRegEpoch
  ) {
    throw createStalePushAuthEpochError();
  }
}

async function readOysterunHostPushConfiguration(
  expectedAuthEpoch?: number,
  scopeExpectation?: OysterunPushScopeExpectation
): Promise<OysterunManagedWebRtcConfiguration> {
  const authEpoch =
    typeof scopeExpectation?.expectedAuthEpoch === 'number'
      ? scopeExpectation.expectedAuthEpoch
      : typeof expectedAuthEpoch === 'number'
        ? expectedAuthEpoch
        : oysterunHostSignInEpoch;
  assertPushScopeCurrent(authEpoch, scopeExpectation);
  const status = await hostJson<OysterunHostPushStatusResponse>('/devices/push/status', {
    method: 'GET',
  });
  assertPushScopeCurrent(authEpoch, scopeExpectation);
  const { config } = status;
  const hostId = String(config?.host_id || '').trim();
  const cloudApiUrl = String(config?.cloud_api_url || '').trim();
  if (config?.enabled !== true || config.cloud_delivery !== true || !hostId || !cloudApiUrl) {
    throw new Error(config?.error || 'Cloud APNs registration is not available for this Host.');
  }
  // B4.3: Require an explicit verified cloud_api_stage ('prod'|'beta'|'dev'); NEVER silently
  // guess 'prod' as verified when the Host response omits or invalidates cloud_api_stage.
  const verifiedStage = normalizeVerifiedHostCloudStage(config.cloud_api_stage);
  if (!verifiedStage) {
    throw new Error('Could not verify the Host cloud stage for push registration.');
  }
  // B4.1 / B4.3: Validate returned Host & stage against BOTH scopeExpectation AND already-verified
  // global state BEFORE mutating activeVerifiedHostId / activeVerifiedCloudStage or calling any plugin!
  assertPushScopeCurrent(authEpoch, scopeExpectation, {
    hostId,
    cloudStage: verifiedStage,
  });
  activeVerifiedHostId = hostId;
  activeVerifiedCloudStage = verifiedStage;
  activeVerifiedCloudStageKnown = true;
  return {
    host_id: hostId,
    cloud_api_url: cloudApiUrl,
    cloud_api_stage: verifiedStage,
  };
}

function getOysterunNativeIsolatedPushPlugin(): OysterunNativeIsolatedPushPlugin | null {
  const isAndroid = isOysterunAndroidApp();
  const isIos = isOysterunIOSApp();
  const plugin = isAndroid
    ? getOysterunAndroidPushPlugin()
    : getOysterunAppAttestPlugin();
  if (
    plugin &&
    typeof plugin.getPushStatus === 'function' &&
    typeof plugin.registerPushToken === 'function'
  ) {
    return plugin;
  }
  // Wave 1 (P17): If a P903 isolated native shell exposes only a broken subset of isolated
  // push methods (missing getPushStatus or registerPushToken), fail closed instead of falling
  // back to Host-JS loadIdentity / installation_credential access.
  if (isAndroid || isIos) {
    const capacitor = getCapacitorBridgeRuntime();
    const pluginName = isAndroid ? 'OysterunAndroidPush' : 'OysterunAppAttest';
    if (
      capacitor &&
      hasAnyIsolatedPushCapabilityDeclaration(capacitor.Plugins?.[pluginName], pluginName, capacitor)
    ) {
      const err = new Error(
        `Native isolated push bridge (${pluginName}) is incomplete on this App build.`
      ) as Error & { code?: string };
      err.code = 'native_push_bridge_incomplete';
      throw err;
    }
  }
  return null;
}

export async function issueOysterunHostScopedPushProof(
  purpose = 'push_register'
): Promise<{
  host_id: string;
  cloud_stage: string;
  installation_id: string;
  proof_token: string;
  short_code: string;
  expires_at: string;
} | null> {
  const authEpoch = oysterunHostSignInEpoch;
  assertPushAuthEpochCurrent(authEpoch);
  const plugin = getOysterunNativeIsolatedPushPlugin();
  if (!plugin || typeof plugin.issueHostScopedPushProof !== 'function') return null;
  const configuration = await readOysterunHostPushConfiguration(authEpoch);
  assertPushAuthEpochCurrent(authEpoch);
  return plugin.issueHostScopedPushProof({
    hostId: configuration.host_id,
    cloudStage: normalizeOysterunCloudStage(configuration.cloud_api_stage),
    purpose,
  });
}

async function ensureOysterunCloudInstallationIdentity({
  cloudApiUrl,
  cloudApiStage,
  bundleId,
  authEpoch,
}: {
  cloudApiUrl: string;
  cloudApiStage?: string | null;
  bundleId: string;
  authEpoch?: number;
}): Promise<OysterunCloudInstallationIdentity> {
  const effectiveEpoch =
    typeof authEpoch === 'number' ? authEpoch : oysterunHostSignInEpoch;
  assertPushAuthEpochCurrent(effectiveEpoch);
  const nativeIdentity = await loadOysterunCloudInstallationIdentityFromNative(
    cloudApiUrl,
    cloudApiStage
  );
  assertPushAuthEpochCurrent(effectiveEpoch);
  if (nativeIdentity) return nativeIdentity;
  const hasNativeIdentityStore = isOysterunAndroidApp()
    ? Boolean(getOysterunAndroidPushPlugin())
    : Boolean(getOysterunAppAttestPlugin());
  if (!hasNativeIdentityStore) {
    const existing = loadOysterunCloudInstallationIdentity(cloudApiUrl, cloudApiStage);
    if (existing) return existing;
  }
  assertPushAuthEpochCurrent(effectiveEpoch);
  const challenge = await cloudJson<OysterunCloudChallengeResponse>(
    cloudApiUrl,
    cloudApiStage,
    '/api/app-installations/challenge',
    {
      method: 'POST',
      body: JSON.stringify({}),
    }
  );
  assertPushAuthEpochCurrent(effectiveEpoch);

  let registerBody: Record<string, unknown>;
  if (isOysterunAndroidApp()) {
    const androidPlugin = getOysterunAndroidPushPlugin();
    if (!androidPlugin) {
      throw new Error('Android Play Integrity plugin is not available in this app build.');
    }
    const proof = await androidPlugin.requestIntegrityToken({
      challengeId: challenge.challenge_id,
      challenge: challenge.challenge,
      cloudStage: normalizeOysterunCloudStage(cloudApiStage),
      purpose: 'app_installation_register',
    });
    assertPushAuthEpochCurrent(effectiveEpoch);
    registerBody = {
      challenge_id: challenge.challenge_id,
      challenge: challenge.challenge,
      platform: 'android',
      bundle_id: proof.package_name || bundleId,
      integrity_token: proof.integrity_token,
    };
  } else {
    const appAttestPlugin = getOysterunAppAttestPlugin();
    if (!appAttestPlugin) {
      throw new Error('Apple App Attest plugin is not available in this app build.');
    }
    const appAttest = await appAttestPlugin.attest({ challenge: challenge.challenge });
    assertPushAuthEpochCurrent(effectiveEpoch);
    const nativeTeamId = await resolveOysterunIOSAppAttestTeamId();
    assertPushAuthEpochCurrent(effectiveEpoch);
    registerBody = {
      challenge_id: challenge.challenge_id,
      challenge: challenge.challenge,
      platform: 'ios',
      bundle_id: bundleId,
      app_attest_key_id: appAttest.app_attest_key_id,
      attestation_object: appAttest.attestation_object,
    };
    if (nativeTeamId) {
      registerBody.team_id = nativeTeamId;
    }
  }
  assertPushAuthEpochCurrent(effectiveEpoch);
  const identity = await cloudJson<OysterunCloudInstallationIdentity>(
    cloudApiUrl,
    cloudApiStage,
    '/api/app-installations/register',
    {
      method: 'POST',
      body: JSON.stringify(registerBody),
    }
  );
  assertPushAuthEpochCurrent(effectiveEpoch);
  const savedNative = await saveOysterunCloudInstallationIdentityToNative(
    cloudApiUrl,
    cloudApiStage,
    identity
  );
  assertPushAuthEpochCurrent(effectiveEpoch);
  if (!savedNative) {
    saveOysterunCloudInstallationIdentity(cloudApiUrl, cloudApiStage, identity);
  }
  return identity;
}

export type OysterunCloudHostPairRequestBody = {
  host_id: string;
  notification_registration_token: string;
  purpose?: 'managed' | 'push_only';
  allow_upgrade_from_push_only?: boolean;
};

export function buildOysterunCloudHostPairRequestBody({
  hostId,
  notificationRegistrationToken,
  purpose = 'managed',
  allowUpgradeFromPushOnly = false,
}: {
  hostId: string;
  notificationRegistrationToken: string;
  purpose?: 'managed' | 'push_only';
  allowUpgradeFromPushOnly?: boolean;
}): OysterunCloudHostPairRequestBody {
  const body: OysterunCloudHostPairRequestBody = {
    host_id: String(hostId || '').trim(),
    notification_registration_token: String(notificationRegistrationToken || '').trim(),
    purpose,
  };
  if (purpose === 'managed' && allowUpgradeFromPushOnly === true) {
    body.allow_upgrade_from_push_only = true;
  }
  return body;
}

export async function ensureOysterunCloudHostPairing({
  configuration,
  identity,
  authEpoch,
  allowUpgradeFromPushOnly = false,
}: {
  configuration: OysterunManagedWebRtcConfiguration;
  identity: OysterunCloudInstallationIdentity;
  authEpoch?: number;
  allowUpgradeFromPushOnly?: boolean;
}): Promise<void> {
  const effectiveEpoch =
    typeof authEpoch === 'number' ? authEpoch : oysterunHostSignInEpoch;
  assertPushAuthEpochCurrent(effectiveEpoch);
  const authorization = `Bearer ${identity.installation_credential}`;
  const pairs = await cloudJson<
    Array<{ host_id?: string; status?: string; managed_access_authorized?: boolean }>
  >(
    configuration.cloud_api_url,
    configuration.cloud_api_stage,
    '/api/host-installations',
    {
      method: 'GET',
      headers: { Authorization: authorization },
    }
  );
  assertPushAuthEpochCurrent(effectiveEpoch);
  const existingPair = pairs.find((pair) => pair.host_id === configuration.host_id);
  if (existingPair?.status === 'paired' && existingPair?.managed_access_authorized !== false) {
    assertPushAuthEpochCurrent(effectiveEpoch);
    recordOysterunCloudHostPaired({
      cloudApiUrl: configuration.cloud_api_url,
      cloudApiStage: configuration.cloud_api_stage,
      installationId: identity.installation_id,
      hostId: configuration.host_id,
    });
    return;
  }
  assertPushAuthEpochCurrent(effectiveEpoch);
  // P852: Do NOT silently upgrade an existing push-only pairing to Managed unless the
  // caller explicitly passed allowUpgradeFromPushOnly=true from a verified, user-initiated
  // same-phone Managed upgrade flow.
  const isExistingPushOnly =
    existingPair?.status === 'paired_push_only' &&
    existingPair?.managed_access_authorized !== true;
  const explicitSamePhoneUpgrade = isExistingPushOnly && allowUpgradeFromPushOnly === true;
  if (isExistingPushOnly && !explicitSamePhoneUpgrade) {
    return;
  }
  const bootstrap = await createOysterunCloudNotificationBootstrap();
  assertPushAuthEpochCurrent(effectiveEpoch);
  if (bootstrap.host_id !== configuration.host_id) {
    throw new Error('Managed WebRTC Host pairing bootstrap targeted a different Host.');
  }
  assertPushAuthEpochCurrent(effectiveEpoch);
  const pairBody = buildOysterunCloudHostPairRequestBody({
    hostId: configuration.host_id,
    notificationRegistrationToken: bootstrap.notification_registration_token,
    purpose: 'managed',
    allowUpgradeFromPushOnly: explicitSamePhoneUpgrade,
  });
  await cloudJson(
    configuration.cloud_api_url,
    configuration.cloud_api_stage,
    '/api/host-installations/pair',
    {
      method: 'POST',
      headers: { Authorization: authorization },
      body: JSON.stringify(pairBody),
    }
  );
  assertPushAuthEpochCurrent(effectiveEpoch);
  recordOysterunCloudHostPaired({
    cloudApiUrl: configuration.cloud_api_url,
    cloudApiStage: configuration.cloud_api_stage,
    installationId: identity.installation_id,
    hostId: configuration.host_id,
  });
}

function isCloudPairingRevokedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { status?: number; errorCode?: string; data?: { detail?: unknown }; message?: string };
  if (e.status !== 403) return false;
  const detail = typeof e.data?.detail === 'string' ? e.data.detail : '';
  return (
    e.errorCode === 'host_pairing_revoked' ||
    detail === 'host_pairing_revoked' ||
    String(e.message || '').includes('host_pairing_revoked')
  );
}

function isCloudHostUnpairedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { status?: number; errorCode?: string; data?: { detail?: unknown }; message?: string };
  if (e.status !== 403 || isCloudPairingRevokedError(err)) return false;
  const detail = typeof e.data?.detail === 'string' ? e.data.detail.trim() : '';
  const message = String(e.message || '');
  return (
    e.errorCode === 'host_not_paired' ||
    detail === 'host_not_paired' ||
    /not paired with this host/i.test(detail) ||
    /not paired with this host/i.test(message)
  );
}

async function resolveOysterunPushCloudIdentity(
  body: OysterunPushRegisterBody = {},
  expectedAuthEpoch?: number
): Promise<{
  configuration: OysterunManagedWebRtcConfiguration;
  identity: OysterunCloudInstallationIdentity;
  bundleId: string;
  authEpoch: number;
}> {
  const authEpoch =
    typeof expectedAuthEpoch === 'number' ? expectedAuthEpoch : oysterunHostSignInEpoch;
  assertPushAuthEpochCurrent(authEpoch);
  const configuration = await readOysterunHostPushConfiguration(authEpoch);
  assertPushAuthEpochCurrent(authEpoch);
  void syncOysterunAndroidActiveHostContext(configuration.host_id, undefined, authEpoch);
  const bundleId = await resolveOysterunCloudBundleId({ body });
  assertPushAuthEpochCurrent(authEpoch);
  const identity = await ensureOysterunCloudInstallationIdentity({
    cloudApiUrl: configuration.cloud_api_url,
    cloudApiStage: configuration.cloud_api_stage,
    bundleId,
    authEpoch,
  });
  assertPushAuthEpochCurrent(authEpoch);
  return { configuration, identity, bundleId, authEpoch };
}

export async function upgradeOysterunSamePhoneManagedPairing(): Promise<void> {
  const authEpoch = oysterunHostSignInEpoch;
  assertPushAuthEpochCurrent(authEpoch);
  const configuration = await readOysterunHostPushConfiguration(authEpoch);
  assertPushAuthEpochCurrent(authEpoch);
  const bundleId = await resolveOysterunCloudBundleId({ body: {} });
  assertPushAuthEpochCurrent(authEpoch);
  const identity = await ensureOysterunCloudInstallationIdentity({
    cloudApiUrl: configuration.cloud_api_url,
    cloudApiStage: configuration.cloud_api_stage,
    bundleId,
    authEpoch,
  });
  assertPushAuthEpochCurrent(authEpoch);
  await ensureOysterunCloudHostPairing({
    configuration,
    identity,
    authEpoch,
    allowUpgradeFromPushOnly: true,
  });
}

async function readCloudPushStatusRaw(
  configuration: OysterunManagedWebRtcConfiguration,
  identity: OysterunCloudInstallationIdentity
): Promise<OysterunPushRegistrationStatus> {
  return cloudJson<OysterunPushRegistrationStatus>(
    configuration.cloud_api_url,
    configuration.cloud_api_stage,
    `/api/push/status?host_id=${encodeURIComponent(configuration.host_id)}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${identity.installation_credential}`,
      },
    }
  );
}

// P867: iOS App, Android App, and desktop/mobile browsers all use the unified Host
// /connectivity/webrtc/browser-ticket (host_owner_browser) flow in managed-host-browser.mjs.
// Apple App Attest / Android Play Integrity + Cloud installation pairing remain dedicated to native push only.

// P903-I4: Register (or remove on permission_state=denied) the device's APNs or FCM token
// for an ALREADY-ELIGIBLE Host pairing ONLY.
// - Prefers native isolated plugin (OysterunAppAttest / OysterunAndroidPush) so Host web JS
//   NEVER holds or reads reusable cross-Host installation_credential.
// - NEVER auto-pairs or repairs pairing (closing all implicit-pairing bypasses).
export async function registerOysterunPushToken(
  body: OysterunPushRegisterBody,
  options: {
    allowInitialPair?: boolean;
    explicitUserRepair?: boolean;
  } & OysterunPushScopeExpectation = {}
): Promise<unknown> {
  const authEpoch =
    typeof options.expectedAuthEpoch === 'number'
      ? options.expectedAuthEpoch
      : oysterunHostSignInEpoch;
  assertPushScopeCurrent(authEpoch, options);
  const configuration = await readOysterunHostPushConfiguration(authEpoch, options);
  const cloudStage = normalizeOysterunCloudStage(configuration.cloud_api_stage);
  const pinnedScope: OysterunPushScopeExpectation = {
    expectedAuthEpoch: authEpoch,
    expectedHostId: options.expectedHostId || configuration.host_id,
    expectedCloudStage: options.expectedCloudStage || cloudStage,
    expectedRegistrationEpoch: options.expectedRegistrationEpoch,
  };
  assertPushScopeCurrent(authEpoch, pinnedScope, {
    hostId: configuration.host_id,
    cloudStage,
  });
  void syncOysterunAndroidActiveHostContext(configuration.host_id, undefined, authEpoch);
  const bundleId = await resolveOysterunCloudBundleId({ body });
  assertPushScopeCurrent(authEpoch, pinnedScope, {
    hostId: configuration.host_id,
    cloudStage,
  });
  const resolvedTransport: OysterunPushTransport =
    body.transport ?? (isOysterunAndroidApp() || body.fcm_token ? 'fcm' : 'apns');
  const topic = body.topic || bundleId;
  const environment =
    resolvedTransport === 'fcm' ? 'fcm' : await resolveOysterunIOSAPNsEnvironment(bundleId);
  assertPushScopeCurrent(authEpoch, pinnedScope, {
    hostId: configuration.host_id,
    cloudStage,
  });
  const permissionState = body.permission_state ?? 'authorized';

  // P903-I4 Native Credential Isolation: perform Cloud /api/push/register strictly inside
  // the native plugin so Host web JS never sees installation_credential.
  const nativeIsolated = getOysterunNativeIsolatedPushPlugin();
  if (nativeIsolated && typeof nativeIsolated.registerPushToken === 'function') {
    if (typeof nativeIsolated.ensureInstallation === 'function') {
      const nativeTeamId =
        resolvedTransport === 'apns' ? await resolveOysterunIOSAppAttestTeamId() : null;
      assertPushScopeCurrent(authEpoch, pinnedScope, {
        hostId: configuration.host_id,
        cloudStage,
      });
      await nativeIsolated.ensureInstallation({
        cloudStage,
        bundleId,
        teamId: nativeTeamId,
      });
      assertPushScopeCurrent(authEpoch, pinnedScope, {
        hostId: configuration.host_id,
        cloudStage,
      });
    }
    const tokenValue =
      resolvedTransport === 'fcm'
        ? body.fcm_token || undefined
        : body.apns_token || undefined;
    const result = await nativeIsolated.registerPushToken({
      hostId: configuration.host_id,
      cloudStage,
      transport: resolvedTransport,
      ...(tokenValue ? { token: tokenValue } : {}),
      topic,
      environment,
      permissionState,
    });
    assertPushScopeCurrent(authEpoch, pinnedScope, {
      hostId: configuration.host_id,
      cloudStage,
    });
    return result;
  }

  // Non-native / unit-test fallback (still strictly non-pairing: never calls /api/host-installations/pair).
  const identity = await ensureOysterunCloudInstallationIdentity({
    cloudApiUrl: configuration.cloud_api_url,
    cloudApiStage: configuration.cloud_api_stage,
    bundleId,
    authEpoch,
  });
  assertPushAuthEpochCurrent(authEpoch);

  const buildPayload = (): Record<string, unknown> => {
    if (resolvedTransport === 'fcm') {
      return {
        host_id: configuration.host_id,
        transport: 'fcm',
        ...(body.fcm_token ? { fcm_token: body.fcm_token } : {}),
        topic,
        environment: 'fcm',
        permission_state: permissionState,
      };
    }
    return {
      ...body,
      transport: 'apns',
      host_id: configuration.host_id,
      topic,
      environment,
    };
  };

  if (permissionState === 'denied') {
    const deniedPayload = buildPayload();
    try {
      const deniedResult = await cloudJson(
        configuration.cloud_api_url,
        configuration.cloud_api_stage,
        '/api/push/register',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${identity.installation_credential}`,
          },
          body: JSON.stringify(deniedPayload),
        }
      );
      assertPushAuthEpochCurrent(authEpoch);
      return deniedResult;
    } catch (err) {
      if ((err as { staleAuthEpoch?: boolean })?.staleAuthEpoch) {
        throw err;
      }
      assertPushAuthEpochCurrent(authEpoch);
      if (isCloudPairingRevokedError(err) || isCloudHostUnpairedError(err)) {
        return { status: 'removed', token_hash_prefix: null };
      }
      throw err;
    }
  }

  // Check current status FIRST; NEVER auto-pair or repair revoked/unpaired installations here.
  const currentStatus = await readCloudPushStatusRaw(configuration, identity);
  assertPushAuthEpochCurrent(authEpoch);
  if (
    currentStatus.status === 'pairing_required' ||
    currentStatus.reason === 'host_pairing_revoked'
  ) {
    const err = new Error('host_pairing_revoked') as Error & {
      status?: number;
      errorCode?: string;
    };
    err.status = 403;
    err.errorCode = 'host_pairing_revoked';
    throw err;
  }

  const registerPayload = buildPayload();
  const registerResult = await cloudJson(
    configuration.cloud_api_url,
    configuration.cloud_api_stage,
    '/api/push/register',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${identity.installation_credential}`,
      },
      body: JSON.stringify(registerPayload),
    }
  );
  assertPushAuthEpochCurrent(authEpoch);
  return registerResult;
}

/**
 * P903-I4: Reads Cloud push registration status WITHOUT ever auto-pairing.
 * Uses native isolated plugin when present so Host web JS never sees installation_credential.
 */
export async function readOysterunPushRegistrationStatus(
  options: { allowInitialPair?: boolean } & OysterunPushScopeExpectation = {}
): Promise<OysterunPushRegistrationStatus> {
  const authEpoch =
    typeof options.expectedAuthEpoch === 'number'
      ? options.expectedAuthEpoch
      : oysterunHostSignInEpoch;
  assertPushScopeCurrent(authEpoch, options);
  const configuration = await readOysterunHostPushConfiguration(authEpoch, options);
  const cloudStage = normalizeOysterunCloudStage(configuration.cloud_api_stage);
  const pinnedScope: OysterunPushScopeExpectation = {
    expectedAuthEpoch: authEpoch,
    expectedHostId: options.expectedHostId || configuration.host_id,
    expectedCloudStage: options.expectedCloudStage || cloudStage,
    expectedRegistrationEpoch: options.expectedRegistrationEpoch,
  };
  assertPushScopeCurrent(authEpoch, pinnedScope, {
    hostId: configuration.host_id,
    cloudStage,
  });
  void syncOysterunAndroidActiveHostContext(configuration.host_id, undefined, authEpoch);

  const nativeIsolated = getOysterunNativeIsolatedPushPlugin();
  if (nativeIsolated && typeof nativeIsolated.getPushStatus === 'function') {
    const status = await nativeIsolated.getPushStatus({
      hostId: configuration.host_id,
      cloudStage,
    });
    assertPushScopeCurrent(authEpoch, pinnedScope, {
      hostId: configuration.host_id,
      cloudStage,
    });
    return status;
  }

  const bundleId = await resolveOysterunCloudBundleId({ body: {} });
  assertPushAuthEpochCurrent(authEpoch);
  const identity = await ensureOysterunCloudInstallationIdentity({
    cloudApiUrl: configuration.cloud_api_url,
    cloudApiStage: configuration.cloud_api_stage,
    bundleId,
    authEpoch,
  });
  assertPushAuthEpochCurrent(authEpoch);
  try {
    const status = await readCloudPushStatusRaw(configuration, identity);
    assertPushAuthEpochCurrent(authEpoch);
    return status;
  } catch (err) {
    if ((err as { staleAuthEpoch?: boolean })?.staleAuthEpoch) {
      throw err;
    }
    assertPushAuthEpochCurrent(authEpoch);
    if (isCloudPairingRevokedError(err)) {
      return {
        status: 'pairing_required',
        reason: 'host_pairing_revoked',
      };
    }
    if (isCloudHostUnpairedError(err)) {
      return {
        status: 'missing',
        reason: 'host_not_paired',
      };
    }
    throw err;
  }
}

/**
 * P903-I3/I4: Best-effort resolution of this phone's public Cloud installation_id
 * for self-targeted POST /devices/push/test without exposing installation_credential
 * or triggering automatic Host pairing.
 */
export async function resolveOysterunCurrentInstallationId(
  options: { allowEnsure?: boolean } & OysterunPushScopeExpectation = {}
): Promise<string | null> {
  const allowEnsure = options.allowEnsure === true;
  if (oysterunHostSignedOut) return null;
  const authEpoch =
    typeof options.expectedAuthEpoch === 'number'
      ? options.expectedAuthEpoch
      : oysterunHostSignInEpoch;
  const pinnedScope: OysterunPushScopeExpectation = {
    expectedAuthEpoch: authEpoch,
    expectedHostId: options.expectedHostId || activeVerifiedHostId || undefined,
    expectedCloudStage:
      options.expectedCloudStage ||
      (activeVerifiedCloudStageKnown ? activeVerifiedCloudStage : undefined),
    expectedRegistrationEpoch:
      options.expectedRegistrationEpoch || activeVerifiedRegistrationEpoch || undefined,
  };
  assertPushScopeCurrent(authEpoch, pinnedScope);
  let configuration: OysterunHostPushConfiguration | null = null;
  try {
    configuration = await readOysterunHostPushConfiguration(authEpoch, pinnedScope);
  } catch (err) {
    // B4.1: Scope conflict (e.g. /devices/push/status flipped Host A -> Host B) MUST propagate
    // immediately WITHOUT mutating global verified identity and WITHOUT calling any native plugin!
    if ((err as { staleAuthEpoch?: boolean })?.staleAuthEpoch) {
      throw err;
    }
    configuration = null;
  }
  assertPushScopeCurrent(authEpoch, pinnedScope);
  const verifiedStage =
    normalizeVerifiedHostCloudStage(configuration?.cloud_api_stage) ||
    getActiveOysterunVerifiedCloudStage();
  const hostId = configuration?.host_id || getActiveOysterunHostId();
  let nativeIsolated: OysterunNativeIsolatedPushPlugin | null = null;
  let isolatedShellDetected = false;
  try {
    nativeIsolated = getOysterunNativeIsolatedPushPlugin();
    if (nativeIsolated) isolatedShellDetected = true;
  } catch {
    // Incomplete isolated bridge on a P903 shell must still block JS cache fallback (B2).
    nativeIsolated = null;
    isolatedShellDetected = true;
  }
  if (nativeIsolated) {
    // B4.1 / B4.3: Never issue native push calls until BOTH hostId and verified cloudStage are established.
    if (!hostId || !verifiedStage) {
      return null;
    }
    const postConfigScope: OysterunPushScopeExpectation = {
      expectedAuthEpoch: authEpoch,
      expectedHostId: pinnedScope.expectedHostId || hostId,
      expectedCloudStage: pinnedScope.expectedCloudStage || verifiedStage,
      expectedRegistrationEpoch: pinnedScope.expectedRegistrationEpoch,
    };
    assertPushScopeCurrent(authEpoch, postConfigScope, {
      hostId,
      cloudStage: verifiedStage,
    });
    // Wave 1 (P22 / B2): Read current status FIRST without calling ensureInstallation so
    // read-only diagnostics and self-test checks never fabricate a fresh unpaired identity
    // and never fall back to stale web/localStorage JS installation identity.
    if (typeof nativeIsolated.getPushStatus === 'function') {
      try {
        const status = await nativeIsolated.getPushStatus({ hostId, cloudStage: verifiedStage });
        assertPushScopeCurrent(authEpoch, postConfigScope, {
          hostId,
          cloudStage: verifiedStage,
        });
        const rawStatus = typeof status?.status === 'string' ? status.status.trim() : '';
        const rawReason = typeof status?.reason === 'string' ? status.reason.trim() : '';
        if (
          rawStatus === 'pairing_required' ||
          rawReason === 'host_pairing_revoked' ||
          rawReason === 'host_not_paired'
        ) {
          return null;
        }
        const statusId =
          typeof status?.installation_id === 'string' ? status.installation_id.trim() : '';
        if (statusId) return statusId;
      } catch (err) {
        if ((err as { staleAuthEpoch?: boolean })?.staleAuthEpoch) {
          throw err;
        }
        // Fall through only to explicit allowEnsure; NEVER to JS localStorage cache!
      }
    }
    if (allowEnsure && typeof nativeIsolated.ensureInstallation === 'function') {
      try {
        const bundleId = await resolveOysterunCloudBundleId({ body: {} }).catch(() => '');
        const teamId = isOysterunAndroidApp()
          ? null
          : await resolveOysterunIOSAppAttestTeamId().catch(() => null);
        assertPushScopeCurrent(authEpoch, postConfigScope, {
          hostId,
          cloudStage: verifiedStage,
        });
        const ensured = await nativeIsolated.ensureInstallation({
          cloudStage: verifiedStage,
          ...(bundleId ? { bundleId } : {}),
          teamId,
        });
        assertPushScopeCurrent(authEpoch, postConfigScope, {
          hostId,
          cloudStage: verifiedStage,
        });
        const ensuredId =
          typeof ensured?.installation_id === 'string' ? ensured.installation_id.trim() : '';
        if (ensuredId) return ensuredId;
      } catch (err) {
        if ((err as { staleAuthEpoch?: boolean })?.staleAuthEpoch) {
          throw err;
        }
        return null;
      }
    }
    // B2: Isolated native App must NEVER fall back to stale localStorage JS installation identity.
    return null;
  }
  if (isolatedShellDetected) {
    return null;
  }
  if (configuration?.cloud_api_url) {
    const cached = loadOysterunCloudInstallationIdentity(
      configuration.cloud_api_url,
      configuration.cloud_api_stage
    );
    const cachedId =
      typeof cached?.installation_id === 'string' ? cached.installation_id.trim() : '';
    if (cachedId) return cachedId;
  }
  return null;
}

export async function sendOysterunPushTestNotification(
  options?: { installationId?: string | null }
): Promise<OysterunPushTestResponse> {
  const installationId =
    typeof options?.installationId === 'string' && options.installationId.trim()
      ? options.installationId.trim()
      : undefined;
  return hostJson<OysterunPushTestResponse>('/devices/push/test', {
    method: 'POST',
    body: JSON.stringify(installationId ? { installation_id: installationId } : {}),
  });
}

export function recordOysterunProof(
  bucket: keyof OysterunProofBucket,
  proof: Record<string, unknown>
) {
  const proofs = proofBucket();
  if (bucket === 'sendReconciliation') {
    const list = proofs[bucket] ?? [];
    list.push({
      at: new Date().toISOString(),
      ...proof,
    });
    proofs[bucket] = list;
    return;
  }
  if (bucket === 'semanticRows') {
    const now = new Date().toISOString();
    const identityKey = buildOysterunSemanticRowProofIdentityKey(proof);
    const list = proofs.semanticRows ?? [];
    const existingIndex = list.findIndex(
      (item) => buildOysterunSemanticRowProofIdentityKey(item) === identityKey
    );
    if (existingIndex >= 0) {
      const existing = list[existingIndex];
      if (!existing) {
        throw new Error('Oysterun semantic renderer proof identity lookup failed.');
      }
      const existingObservationCount =
        typeof existing.proof_observation_count === 'number' ? existing.proof_observation_count : 1;
      list[existingIndex] = {
        ...existing,
        ...proof,
        first_observed_at:
          typeof existing.first_observed_at === 'string'
            ? existing.first_observed_at
            : typeof existing.at === 'string'
            ? existing.at
            : now,
        last_observed_at: now,
        at: now,
        proof_observation_count: existingObservationCount + 1,
        proof_surface_mode: 'canonical_current_readout_by_identity',
      };
    } else {
      list.push({
        at: now,
        first_observed_at: now,
        last_observed_at: now,
        proof_observation_count: 1,
        proof_surface_mode: 'canonical_current_readout_by_identity',
        ...proof,
      });
    }
    proofs.semanticRows = list;
    return;
  }
  if (bucket === 'cancelControls') {
    const list = proofs.cancelControls ?? [];
    list.push({
      at: new Date().toISOString(),
      ...proof,
    });
    proofs.cancelControls = list;
    return;
  }
  if (bucket === 'interruptControls') {
    const list = proofs.interruptControls ?? [];
    list.push({
      at: new Date().toISOString(),
      ...proof,
    });
    proofs.interruptControls = list;
    return;
  }
  if (bucket === 'terminalCommands') {
    const list = proofs.terminalCommands ?? [];
    list.push({
      at: new Date().toISOString(),
      ...proof,
    });
    proofs.terminalCommands = list;
    return;
  }
  if (bucket === 'schedulerCommands') {
    const list = proofs.schedulerCommands ?? [];
    list.push({
      at: new Date().toISOString(),
      ...proof,
    });
    proofs.schedulerCommands = list;
    return;
  }
  if (bucket === 'matrixClientRecoveryTrigger') {
    const list = proofs.matrixClientRecoveryTrigger ?? [];
    list.push({
      at: new Date().toISOString(),
      ...proof,
    });
    proofs.matrixClientRecoveryTrigger = list;
    return;
  }
  if (bucket === 'providerControls') {
    const list = proofs.providerControls ?? [];
    list.push({
      at: new Date().toISOString(),
      ...proof,
    });
    proofs.providerControls = list;
    return;
  }
  if (bucket === 'sessionTransitions') {
    const list = proofs.sessionTransitions ?? [];
    list.push({
      at: new Date().toISOString(),
      ...proof,
    });
    proofs.sessionTransitions = list.slice(-100);
    return;
  }
  const scalarProofs = proofs as Record<string, Record<string, unknown> | undefined>;
  scalarProofs[bucket] = {
    ...(scalarProofs[bucket] ?? {}),
    at: new Date().toISOString(),
    ...proof,
  };
}

function validateOysterunMatrixBootstrap(
  bootstrap: OysterunMatrixBootstrapResponse,
  expectedSessionId: string
): OysterunMatrixBootstrapResponse {
  if (bootstrap.binding.host_session_id !== expectedSessionId) {
    throw new Error('Route C bootstrap returned a mismatched Host session binding.');
  }
  if (
    !bootstrap.binding.matrix_room_id ||
    bootstrap.room.roomId !== bootstrap.binding.matrix_room_id ||
    bootstrap.room.ready !== true ||
    bootstrap.binding.matrix_room_ready !== true
  ) {
    throw new Error('Route C bootstrap returned an unready or mismatched Matrix room binding.');
  }
  if (bootstrap.raw_synapse_token_exposed !== false) {
    throw new Error('Route C bootstrap violated raw Synapse token exposure contract.');
  }
  if (!bootstrap.session.accessToken.startsWith('oysterun_facade_')) {
    throw new Error('Route C bootstrap returned a non-Host-scoped Matrix facade token.');
  }
  if (bootstrap.session.baseUrl !== window.location.origin) {
    throw new Error('Route C bootstrap returned a non-Host-origin Matrix baseUrl.');
  }
  return bootstrap;
}

export async function acquireOysterunMatrixBootstrapForSession(
  sessionId: string,
  signal?: AbortSignal
): Promise<OysterunMatrixBootstrapResponse> {
  const normalizedSessionId = sessionId.trim();
  if (!normalizedSessionId) {
    throw new Error('Route C transition requires a destination Host session id.');
  }
  const reusable = reusableMatrixBootstraps.get(normalizedSessionId);
  // P493: a read-only bootstrap is never reused; the Host decides live or read-only again.
  if (isReusableMatrixBootstrap(reusable)) return reusable as OysterunMatrixBootstrapResponse;
  reusableMatrixBootstraps.delete(normalizedSessionId);
  const bootstrap = await hostJson<OysterunMatrixBootstrapResponse>(
    HOST_SCOPED_CINNY_SESSION_BOOTSTRAP_PATH,
    {
      method: 'POST',
      signal,
      body: JSON.stringify({
        route: 'oysterun_host_scoped_cinny_session_bootstrap',
        session_id: normalizedSessionId,
        session_route_source: 'clean_session_path',
        completed_turn_projection: {
          schema: 'local_turn_completion.v1',
          transport: 'matrix_unsigned',
        },
      }),
    }
  );
  const validated = validateOysterunMatrixBootstrap(bootstrap, normalizedSessionId);
  reusableMatrixBootstraps.set(normalizedSessionId, validated);
  return validated;
}

/** P408: the Session's token was rejected (or its client recovered); the next entry acquires a new one. */
export function forgetOysterunMatrixBootstrapForSession(sessionId: string): void {
  reusableMatrixBootstraps.delete(sessionId.trim());
}

/** P408: the bootstrap of the Session currently shown (parked with its client when the page switches away). */
export function getOysterunCommittedMatrixBootstrap(): OysterunMatrixBootstrapResponse | undefined {
  return cachedBootstrap;
}

// P398 (Owner Q10): a Session stopped while its Chat or one of its sub-pages
// is open becomes its read-only Chat in place; a stop made from its Chat page
// instead jumps to the next live Session (P400). That stop is marked here so
// the Chat does not also reopen it read-only.
const sessionStopJumps = new Set<string>();
export function markOysterunSessionStopJump(sessionId: string): void {
  if (sessionId) sessionStopJumps.add(sessionId);
}
/** One-shot: true once for the marked stop, which the open Chat then leaves to P400. */
export function consumeOysterunSessionStopJump(sessionId: string): boolean {
  return sessionStopJumps.delete(sessionId);
}
/** Resume or start of the Session: an earlier unconsumed stop no longer applies. */
export function forgetOysterunSessionStopJump(sessionId: string): void {
  sessionStopJumps.delete(sessionId);
}

// P398: the open Chat belongs to a stopped Session and is read-only: no
// composer, no typing, no read receipts or visits, no write actions.
export function isOysterunCurrentChatReadOnly(): boolean {
  return getOysterunCommittedMatrixBootstrap()?.read_only === true;
}

export function commitOysterunMatrixBootstrap(
  bootstrap: OysterunMatrixBootstrapResponse,
  expectedSessionId: string
): void {
  cachedBootstrap = validateOysterunMatrixBootstrap(bootstrap, expectedSessionId.trim());
  const projection = bootstrap.completed_turn_projection;
  if (projection?.enabled === true) {
    if (
      projection.schema !== 'local_turn_completion.v1' ||
      projection.annotation !== 'org.oysterun.completed_turn.v1' ||
      projection.transport !== 'matrix_unsigned' ||
      projection.mode !== 'canonical' ||
      !projection.generation
    ) {
      throw new Error('Route C bootstrap returned an invalid completed-turn projection contract.');
    }
    completedTurnProjectionBinding = {
      mode: 'canonical',
      generation: projection.generation,
    };
  } else {
    completedTurnProjectionBinding = {
      mode: 'legacy',
      generation: `legacy:${expectedSessionId.trim()}`,
    };
  }
}

function recordOysterunMatrixBootstrapProof(
  bootstrap: OysterunMatrixBootstrapResponse,
  sessionRoute: HostSessionRoute
): void {
  recordOysterunProof('matrixClientInit', {
    status: 'bootstrap_received_before_matrix_client_init',
    route: bootstrap.route,
    session_route_source: bootstrap.session_route_source ?? sessionRoute.source,
    initial_session_route_source: sessionRoute.initialSource,
    bootstrap_request_route_source: bootstrap.session_route_source ?? sessionRoute.source,
    host_session_id: bootstrap.binding.host_session_id,
    matrix_room_id: bootstrap.binding.matrix_room_id,
    matrix_user_id: bootstrap.binding.matrix_user_id,
    routec_matrix_actor_registry_version:
      bootstrap.routec_matrix_actor_registry?.registry_version ??
      bootstrap.binding.routec_matrix_actor_registry?.registry_version,
    routec_matrix_actor_count:
      bootstrap.routec_matrix_actor_registry?.actors.length ??
      bootstrap.binding.routec_matrix_actor_registry?.actors.length,
    routec_facade_sender_actor_key: bootstrap.routec_facade_sender_actor_key,
    routec_facade_sender_restriction: bootstrap.routec_facade_sender_restriction,
    semantic_role_is_sender:
      bootstrap.routec_matrix_actor_registry?.semantic_role_is_sender ??
      bootstrap.binding.routec_matrix_actor_registry?.semantic_role_is_sender,
    base_url: bootstrap.session.baseUrl,
    base_url_is_host_origin: bootstrap.session.baseUrl === window.location.origin,
    token_kind: 'host_scoped_matrix_facade_token',
    raw_synapse_token_exposed: false,
    browser_storage_raw_synapse_token: false,
    login_credential_typed: false,
    api_backdoor_session_created: false,
    matrix_intake_runtime_proof_claimed: false,
    foundation_readiness_claimed: false,
    pass_claimed: false,
    artifact_root: bootstrap.artifact_root,
  });
}

export async function bootstrapOysterunMatrixSession(): Promise<OysterunMatrixBootstrapResponse> {
  if (cachedBootstrap) return cachedBootstrap;
  const sessionRoute = requiredHostSessionRoute();
  const bootstrap = await acquireOysterunMatrixBootstrapForSession(sessionRoute.sessionId);
  commitOysterunMatrixBootstrap(bootstrap, sessionRoute.sessionId);
  recordOysterunMatrixBootstrapProof(bootstrap, sessionRoute);
  return bootstrap;
}

export function clearOysterunMatrixBootstrapCache(reason = 'matrix_facade_token_recovery'): void {
  const hadCachedBootstrap = Boolean(cachedBootstrap);
  if (cachedBootstrap) forgetOysterunMatrixBootstrapForSession(cachedBootstrap.binding.host_session_id);
  cachedBootstrap = undefined;
  completedTurnProjectionBinding = {
    mode: 'legacy',
    generation: `cleared:${reason}`,
  };
  recordOysterunProof('matrixClientRecovery', {
    status: 'bootstrap_cache_cleared',
    reason,
    source: ROUTEC_MATRIX_RECOVERY_PROOF_SOURCE,
    had_cached_bootstrap: hadCachedBootstrap,
    dashboard_auth_cleared: false,
    local_storage_cleared: false,
    raw_secret_material_exposed: false,
    foundation_pass_claimed: false,
  });
}

function sanitizeOysterunNavigationDiagnosticTarget(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const target = new URL(value, window.location.origin);
    target.searchParams.delete('token');
    target.searchParams.delete('oysterun_token');
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return null;
  }
}

export function recordOysterunRouteCNavigationDiagnostic(
  stage: string,
  detail: Record<string, unknown> = {}
): void {
  const navigationEntry = performance.getEntriesByType('navigation').at(-1) as
    | PerformanceNavigationTiming
    | undefined;
  const safeTarget = sanitizeOysterunNavigationDiagnosticTarget(detail.target);
  const safeCurrentLocation = sanitizeOysterunNavigationDiagnosticTarget(window.location.href);
  const safeCurrentUrl = safeCurrentLocation
    ? new URL(safeCurrentLocation, window.location.origin)
    : null;
  const safeDetail = { ...detail };
  delete safeDetail.target;
  void hostJson<{ status: string }>(ROUTEC_CLIENT_AUTH_LOSS_DIAGNOSTIC_PATH, {
    method: 'POST',
    keepalive: true,
    body: JSON.stringify({
      event: 'routec_navigation_history_stage',
      stage,
      pathname: safeCurrentUrl?.pathname ?? window.location.pathname,
      search: safeCurrentUrl?.search ?? '',
      visibility_state: document.visibilityState,
      capacitor_ios_runtime: isOysterunCapacitorIOSRuntime(),
      history_length: window.history.length,
      navigation_type: navigationEntry?.type ?? null,
      target: safeTarget,
      ...safeDetail,
      raw_secret_material_exposed: false,
    }),
  }).catch(() => {});
}

export async function recordOysterunRouteCClientAuthLossDiagnostic({
  session,
  trigger,
}: {
  session?: {
    baseUrl: string;
    userId: string;
    deviceId: string;
    accessToken: string;
  };
  trigger: string;
}): Promise<void> {
  const sessionTokenHash = await sha256HexForOysterunDiagnostic(session?.accessToken);
  let fallbackTokenHash: string | null = null;
  try {
    fallbackTokenHash = await sha256HexForOysterunDiagnostic(
      window.localStorage.getItem('cinny_access_token') ?? undefined
    );
  } catch {
    fallbackTokenHash = null;
  }
  await hostJson<{ status: string }>(ROUTEC_CLIENT_AUTH_LOSS_DIAGNOSTIC_PATH, {
    method: 'POST',
    keepalive: true,
    body: JSON.stringify({
      event: 'web_chat_matrix_session_logged_out',
      trigger,
      href: window.location.href,
      pathname: window.location.pathname,
      search: window.location.search,
      hash_present: Boolean(window.location.hash),
      visibility_state: document.visibilityState,
      capacitor_ios_runtime: isOysterunCapacitorIOSRuntime(),
      dashboard_token_present: Boolean(readOysterunDashboardTokenFromStorage()),
      host_session_id: cachedBootstrap?.binding.host_session_id ?? null,
      matrix_room_id: cachedBootstrap?.binding.matrix_room_id ?? null,
      matrix_user_id: session?.userId ?? cachedBootstrap?.binding.matrix_user_id ?? null,
      device_id: session?.deviceId ?? cachedBootstrap?.session.deviceId ?? null,
      session_facade_token_hash: sessionTokenHash,
      session_facade_token_hash_available: Boolean(sessionTokenHash),
      fallback_facade_token_hash: fallbackTokenHash,
      fallback_facade_token_hash_available: Boolean(fallbackTokenHash),
      cached_bootstrap_present: Boolean(cachedBootstrap),
      raw_secret_material_exposed: false,
    }),
  });
}

export function getOysterunBootstrappedRoomId(): string | undefined {
  return cachedBootstrap?.binding.matrix_room_id;
}

export function getOysterunBootstrappedHostSessionId(): string | undefined {
  return cachedBootstrap?.binding.host_session_id;
}

export function getOysterunBootstrappedHostSessionName(): string | undefined {
  const name = cachedBootstrap?.binding.host_session_name;
  return typeof name === 'string' && name.trim() ? name.trim() : undefined;
}

/**
 * P506 G6: the shown Session's current name. The Sessions list row follows a
 * rename made anywhere (pushed by the Host); the bootstrap copy is the fallback
 * while the row is not loaded.
 */
export function getOysterunCurrentHostSessionName(): string | undefined {
  const sessionId = getOysterunBootstrappedHostSessionId();
  if (sessionId) {
    const row = getOysterunSessionDataSnapshot().session_rows.find(
      (entry) => entry.session_id === sessionId
    );
    const name = row?.session_name?.trim();
    if (name) return name;
  }
  return getOysterunBootstrappedHostSessionName();
}

export function getOysterunMatrixRoomId(): string | undefined {
  return getOysterunBootstrappedRoomId();
}

export function getOysterunHostSessionId(): string | undefined {
  return getOysterunBootstrappedHostSessionId();
}

export function getOysterunRouteCComposerDraftHostSessionId(): string | undefined {
  return getOysterunHostSessionId() ?? readHostSessionRoute()?.sessionId;
}

export function getOysterunRouteCRoomEntryBindingProof(): OysterunRouteCRoomEntryBindingProof {
  const sessionRoute = readHostSessionRoute();
  if (cachedBootstrap) {
    return {
      contract: OYSTERUN_ROUTEC_ROOM_ENTRY_CONTRACT,
      host_session_id: cachedBootstrap.binding.host_session_id,
      matrix_room_id: cachedBootstrap.binding.matrix_room_id,
      matrix_room_ready:
        cachedBootstrap.room.ready === true && cachedBootstrap.binding.matrix_room_ready === true,
      binding_source: 'host_scoped_bootstrap',
      direct_api_substitute_used: false,
      stale_text_selector_required: false,
      screenshot_identity_required: false,
    };
  }
  if (sessionRoute) {
    return {
      contract: OYSTERUN_ROUTEC_ROOM_ENTRY_CONTRACT,
      host_session_id: sessionRoute.sessionId,
      matrix_room_ready: false,
      binding_source: 'host_session_route_without_bootstrap',
      direct_api_substitute_used: false,
      stale_text_selector_required: false,
      screenshot_identity_required: false,
    };
  }
  return {
    contract: OYSTERUN_ROUTEC_ROOM_ENTRY_CONTRACT,
    matrix_room_ready: false,
    binding_source: 'missing_host_session_route',
    direct_api_substitute_used: false,
    stale_text_selector_required: false,
    screenshot_identity_required: false,
  };
}

function requiredOysterunHostSessionId(): string {
  return getOysterunHostSessionId() ?? requiredHostSessionRoute().sessionId;
}

function isOysterunRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredStringField(
  record: Record<string, unknown>,
  field: string,
  context: string
): string {
  const value = record[field];
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Route C ${context} missing required string field: ${field}`);
  }
  return value.trim();
}

function optionalStringField(
  record: Record<string, unknown>,
  field: string,
  context: string
): string | null {
  const value = record[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new Error(`Route C ${context} field must be a string when present: ${field}`);
  }
  return value.trim() || null;
}

function optionalBooleanField(
  record: Record<string, unknown>,
  field: string,
  context: string
): boolean | null {
  const value = record[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'boolean') {
    throw new Error(`Route C ${context} field must be a boolean when present: ${field}`);
  }
  return value;
}

function optionalFiniteNumberField(
  record: Record<string, unknown>,
  field: string,
  context: string
): number | null {
  const value = record[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Route C ${context} field must be a finite number when present: ${field}`);
  }
  return value;
}

function readOysterunCancelSemanticHookContent(hook: Record<string, unknown>): {
  content: Record<string, unknown>;
  payload: Record<string, unknown>;
} {
  const { content } = hook;
  if (!isOysterunRecord(content)) {
    throw new Error('Route C cancel semantic source hook missing Matrix content object.');
  }
  const payload = content[OYSTERUN_SEMANTIC_NAMESPACE];
  if (!isOysterunRecord(payload)) {
    throw new Error('Route C cancel semantic source hook missing Oysterun semantic payload.');
  }
  return { content, payload };
}

function buildOysterunCancelSemanticWriteBody(
  hook: Record<string, unknown>,
  proof: OysterunHost2IntakeProof
): Record<string, unknown> {
  const endpointPath = requiredStringField(hook, 'endpoint_path', 'cancel semantic source hook');
  if (endpointPath !== HOST_SEMANTIC_EVENTS_PATH) {
    throw new Error(`Route C cancel semantic source hook endpoint mismatch: ${endpointPath}`);
  }
  if (hook.matrix_backed_semantic_source_hook !== true) {
    throw new Error('Route C cancel semantic source hook is not marked Matrix-backed.');
  }
  if (hook.matrix_write_required_for_runtime_acceptance !== true) {
    throw new Error('Route C cancel semantic source hook is not marked Matrix-write-required.');
  }
  if (hook.direct_matrix_harness_write_used !== false) {
    throw new Error(
      'Route C cancel semantic source hook must not use direct Matrix harness writes.'
    );
  }

  const { content, payload } = readOysterunCancelSemanticHookContent(hook);
  const semanticType = requiredStringField(hook, 'semantic_type', 'cancel semantic source hook');
  if (!OYSTERUN_CANCEL_SEMANTIC_TYPES.has(semanticType)) {
    throw new Error(
      `Route C cancel semantic source hook has unsupported semantic_type: ${semanticType}`
    );
  }

  const payloadSemanticType = requiredStringField(
    payload,
    'semantic_type',
    'cancel semantic payload'
  );
  const canonicalSemanticType = canonicalOysterunControlSemanticType(semanticType);
  if (canonicalOysterunControlSemanticType(payloadSemanticType) !== canonicalSemanticType) {
    throw new Error(
      `Route C cancel semantic hook type mismatch: hook=${semanticType} payload=${payloadSemanticType}`
    );
  }

  const targetUserEventId = requiredStringField(
    hook,
    'target_event_id',
    'cancel semantic source hook'
  );
  if (hook.target_event_id_kind !== 'server') {
    throw new Error('Route C cancel semantic source hook target_event_id_kind must be server.');
  }
  const proofTargetEventId =
    proof.host2_receipt_target_event_id ??
    proof.matrix_server_event_id ??
    proof.source_user_event_id;
  if (proofTargetEventId && targetUserEventId !== proofTargetEventId) {
    throw new Error(
      `Route C cancel semantic hook target mismatch: hook=${targetUserEventId} proof=${proofTargetEventId}`
    );
  }

  const payloadTargetUserEventId = requiredStringField(
    payload,
    'target_user_event_id',
    'cancel semantic payload'
  );
  const payloadTargetEventId = requiredStringField(
    payload,
    'target_event_id',
    'cancel semantic payload'
  );
  if (
    payloadTargetUserEventId !== targetUserEventId ||
    payloadTargetEventId !== targetUserEventId
  ) {
    throw new Error('Route C cancel semantic payload target does not match source hook target.');
  }
  if (payload.target_event_id_kind !== 'server') {
    throw new Error('Route C cancel semantic payload target_event_id_kind must be server.');
  }

  const hostSessionId = requiredStringField(payload, 'host_session_id', 'cancel semantic payload');
  if (hostSessionId !== proof.host_session_id) {
    throw new Error('Route C cancel semantic payload host_session_id does not match Host2 proof.');
  }
  const matrixRoomId = requiredStringField(payload, 'matrix_room_id', 'cancel semantic payload');
  if (matrixRoomId !== proof.matrix_room_id) {
    throw new Error('Route C cancel semantic payload matrix_room_id does not match Host2 proof.');
  }

  const controlRequestId = requiredStringField(
    hook,
    'control_request_id',
    'cancel semantic source hook'
  );
  const payloadControlRequestId = requiredStringField(
    payload,
    'control_request_id',
    'cancel semantic payload'
  );
  if (payloadControlRequestId !== controlRequestId) {
    throw new Error(
      'Route C cancel semantic payload control_request_id does not match source hook.'
    );
  }

  const semanticId = requiredStringField(payload, 'semantic_id', 'cancel semantic payload');
  const sourceUserEventId = requiredStringField(
    payload,
    'source_user_event_id',
    'cancel semantic payload'
  );

  return {
    session_id: hostSessionId,
    semantic_type: canonicalSemanticType,
    category: canonicalOysterunControlSemanticType(
      optionalStringField(payload, 'semantic_category', 'cancel semantic payload') ?? semanticType
    ),
    body: requiredStringField(content, 'body', 'cancel semantic Matrix content'),
    semantic_id: semanticId,
    txn_id: semanticId,
    lifecycle: requiredStringField(payload, 'lifecycle', 'cancel semantic payload'),
    host_outbox_id: optionalStringField(payload, 'host_outbox_id', 'cancel semantic payload'),
    client_request_id: requiredStringField(payload, 'client_request_id', 'cancel semantic payload'),
    source_user_event_id: sourceUserEventId,
    target_user_event_id: payloadTargetUserEventId,
    provider_id: optionalStringField(payload, 'provider_id', 'cancel semantic payload'),
    provider_turn_id: optionalStringField(payload, 'provider_turn_id', 'cancel semantic payload'),
    provider_turn_id_kind: optionalStringField(
      payload,
      'provider_turn_id_kind',
      'cancel semantic payload'
    ),
    semantic_contract: requiredStringField(payload, 'semantic_contract', 'cancel semantic payload'),
    cancel_outcome: optionalStringField(payload, 'cancel_outcome', 'cancel semantic payload'),
    control_request_id: controlRequestId,
    control_kind: 'cancel',
    control_family: 'session_control',
    control_origin: 'user',
    actor: 'oysterun-ui',
    allowed_actions: ['cancel'],
    target_id: payloadTargetUserEventId,
    target_session_id: hostSessionId,
    durable: true,
    replay_policy: canonicalSemanticType === 'control.request' ? 'latest_state_only' : 'always',
    control_outcome: canonicalOysterunControlOutcome(
      optionalStringField(payload, 'control_outcome', 'cancel semantic payload')
    ),
    outcome: canonicalOysterunControlOutcome(
      optionalStringField(payload, 'outcome', 'cancel semantic payload')
    ),
    agent_turn_started: optionalBooleanField(
      payload,
      'agent_turn_started',
      'cancel semantic payload'
    ),
    host2_intake_state: optionalStringField(
      payload,
      'host2_intake_state',
      'cancel semantic payload'
    ),
    provider_receives_canceled_user_event: optionalBooleanField(
      payload,
      'provider_receives_canceled_user_event',
      'cancel semantic payload'
    ),
    provider_started_for_target_event: optionalBooleanField(
      payload,
      'provider_started_for_target_event',
      'cancel semantic payload'
    ),
    same_event_both_canceled_and_started: optionalBooleanField(
      payload,
      'same_event_both_canceled_and_started',
      'cancel semantic payload'
    ),
    duplicate_user_row_count: optionalFiniteNumberField(
      payload,
      'duplicate_user_row_count',
      'cancel semantic payload'
    ),
    outbox_delivery_state: optionalStringField(
      payload,
      'outbox_delivery_state',
      'cancel semantic payload'
    ),
    ambiguous_state: optionalStringField(payload, 'ambiguous_state', 'cancel semantic payload'),
    direct_matrix_harness_write_used: false,
  };
}

async function commitOysterunCancelSemanticSourceHook(
  hook: Record<string, unknown>,
  proof: OysterunHost2IntakeProof
): Promise<OysterunCancelSemanticCommitProof> {
  const body = buildOysterunCancelSemanticWriteBody(hook, proof);
  const response = await hostJson<OysterunCancelSemanticCommitResponse>(HOST_SEMANTIC_EVENTS_PATH, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  if (response.status !== 'semantic_matrix_event_committed') {
    throw new Error(`Route C cancel semantic write did not commit: ${response.status}`);
  }
  const eventId = response.event_id;
  if (typeof eventId !== 'string' || !eventId.trim()) {
    throw new Error('Route C cancel semantic write response missing Matrix event_id.');
  }
  if (response.semantic_type !== body.semantic_type) {
    throw new Error('Route C cancel semantic write response semantic_type mismatch.');
  }
  if (response.event_type !== 'm.room.message') {
    throw new Error('Route C cancel semantic write response event_type mismatch.');
  }
  return {
    semantic_type: response.semantic_type,
    txn_id: response.txn_id,
    event_id: eventId,
    matrix_room_id: response.matrix_room_id,
    target_user_event_id: requiredStringField(
      body,
      'target_user_event_id',
      'cancel semantic write body'
    ),
    control_request_id: requiredStringField(
      body,
      'control_request_id',
      'cancel semantic write body'
    ),
    committed_by: response.committed_by,
  };
}

export async function commitOysterunCancelSemanticSourceHooks(
  proof: OysterunHost2IntakeProof
): Promise<OysterunCancelSemanticCommitProof[]> {
  const requestHook = proof.cancel_request_semantic_event_source_hook;
  if (!isOysterunRecord(requestHook)) {
    throw new Error('Route C cancel response missing request semantic source hook.');
  }
  const outcomeHook = proof.cancel_outcome_semantic_event_source_hook;
  if (!isOysterunRecord(outcomeHook)) {
    throw new Error('Route C cancel response missing outcome semantic source hook.');
  }
  return [
    await commitOysterunCancelSemanticSourceHook(requestHook, proof),
    await commitOysterunCancelSemanticSourceHook(outcomeHook, proof),
  ];
}

export function readOysterunIntakeReceipts(sessionId: string, roomId: string, eventIds: string[], signal: AbortSignal) {
  return hostJson<{ session_id: string; room_id: string; received: string[] }>('/routec/matrix/intake-receipts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session_id: sessionId, room_id: roomId, event_ids: eventIds }),
    signal,
  });
}

export async function getOysterunHost2IntakeProof({
  roomId,
  eventId,
}: {
  roomId: string;
  eventId: string;
}): Promise<OysterunHost2IntakeResponse> {
  const sessionId = requiredOysterunHostSessionId();
  const params = new URLSearchParams({
    session_id: sessionId,
    room_id: roomId,
    event_id: eventId,
  });
  return hostJson<OysterunHost2IntakeResponse>(`${HOST2_INTAKE_PROOF_PATH}?${params}`, {
    method: 'GET',
  });
}

export async function getOysterunHostSessionSnapshot({
  sessionId,
  knownRevision,
}: {
  sessionId?: string;
  knownRevision?: string;
} = {}): Promise<OysterunHostSessionSnapshotResponse> {
  const params = new URLSearchParams({
    session_id: sessionId ?? requiredOysterunHostSessionId(),
  });
  if (knownRevision) {
    params.set('known_revision', knownRevision);
  }
  return hostJson<OysterunHostSessionSnapshotResponse>(`${HOST_SESSION_SNAPSHOT_PATH}?${params}`, {
    method: 'GET',
    headers: {
      'X-Oysterun-RouteC': 'canonical-provider-lifecycle',
    },
  });
}

export type OysterunSessionInterruptResponse = {
  status: 'interrupted';
  session_id: string;
  agent_id: string;
  shell_exec_ids?: string[];
  interrupt_result?: {
    schema_version: 'routec.session_interrupt_result.v1';
    status: string;
    accepted: boolean;
    idempotent: boolean;
    provider: string;
    provider_interrupt_attempted: boolean;
    provider_interrupt_method: string | null;
    reason?: string | null;
    raw_provider_response_exposed: false;
    raw_secret_material_exposed?: false;
  };
  interrupt_outcome?: string;
  provider_interrupt_attempted?: boolean;
  interrupt_idempotent?: boolean;
  routec_p186_interrupt_diagnostic_proof?: {
    schema_version: 'routec.p186.interrupt_diagnostic_proof.v1';
    enabled_by_request: true;
    raw_provider_response_exposed: false;
    raw_secret_material_exposed: false;
    token_redacted: true;
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

export type OysterunTerminalCommandResponse = {
  status: 'started';
  session_id: string;
  agent_id: string;
  exec_id: string;
  terminal_exec_id: string;
  command: string;
  cwd: string;
  route: string;
  terminal_command_started_semantic_type: 'terminal.command.started';
  terminal_command_started_matrix_event_id: string;
  terminal_command_started_semantic_matrix_event_committed: true;
  terminal_command_result_matrix_event_required: true;
  expected_matrix_backed_semantic_truth: 'terminal.command.started/terminal.command.result';
  normal_message_user_sent: false;
  browser_shell_execution: false;
  provider_delivery_attempted: false;
  transcript_db_fallback_used: false;
  host_db_transcript_product_truth: false;
  [key: string]: unknown;
};

export const OYSTERUN_LEGACY_STOPLOOP_DEMOTED_MESSAGE =
  '/stoploop has moved. Open Loop from the chat ⋯ menu to pause or delete a loop.';

export function isOysterunRouteCLegacyStopLoopCommand(command: string): boolean {
  return /^\/stoploop(?:\s|$)/i.test(command.trim());
}

export async function interruptOysterunHostSession({
  matrixRoomId,
  command,
}: {
  matrixRoomId: string;
  command: string;
}): Promise<OysterunSessionInterruptResponse> {
  const sessionId = requiredOysterunHostSessionId();
  recordOysterunProof('interruptControls', {
    state: 'before_host_session_interrupt_request',
    command,
    host_session_id: sessionId,
    matrix_room_id: matrixRoomId,
    endpoint_path: HOST_SESSION_INTERRUPT_PATH,
    normal_matrix_message_send_blocked: true,
    direct_matrix_browser_write_used: false,
    local_transcript_replay_shortcut_used: false,
  });
  try {
    const response = await hostJson<OysterunSessionInterruptResponse>(HOST_SESSION_INTERRUPT_PATH, {
      method: 'POST',
      body: JSON.stringify({
        session_id: sessionId,
        command,
        matrix_room_id: matrixRoomId,
        route: 'routec_bang_bang_composer_interrupt',
      }),
    });
    if (response.status !== 'interrupted') {
      throw new Error(`Route C interrupt returned unexpected status: ${response.status}`);
    }
    if (response.session_id !== sessionId) {
      throw new Error('Route C interrupt returned mismatched session_id.');
    }
    recordOysterunProof('interruptControls', {
      state: 'after_host_session_interrupt_request',
      command,
      host_session_id: response.session_id,
      matrix_room_id: matrixRoomId,
      endpoint_path: HOST_SESSION_INTERRUPT_PATH,
      agent_id: response.agent_id,
      shell_exec_ids: response.shell_exec_ids ?? null,
      interrupt_outcome: response.interrupt_outcome ?? response.interrupt_result?.status ?? null,
      interrupt_idempotent: response.interrupt_idempotent === true,
      provider_interrupt_attempted: response.provider_interrupt_attempted === true,
      interrupt_result_schema_version: response.interrupt_result?.schema_version ?? null,
      raw_provider_response_exposed:
        response.interrupt_result?.raw_provider_response_exposed ?? false,
      diagnostic_proof_gated: response.routec_p186_interrupt_diagnostic_proof
        ? response.routec_p186_interrupt_diagnostic_proof.enabled_by_request === true
        : false,
      expected_matrix_backed_semantic_truth: 'control.request/control.outcome',
      normal_matrix_message_send_blocked: true,
      direct_matrix_browser_write_used: false,
      local_transcript_replay_shortcut_used: false,
    });
    return response;
  } catch (err) {
    recordOysterunProof('interruptControls', {
      state: 'host_session_interrupt_request_failed',
      command,
      host_session_id: sessionId,
      matrix_room_id: matrixRoomId,
      endpoint_path: HOST_SESSION_INTERRUPT_PATH,
      error: err instanceof Error ? err.message : String(err),
      normal_matrix_message_send_blocked: true,
      direct_matrix_browser_write_used: false,
      local_transcript_replay_shortcut_used: false,
    });
    throw err;
  }
}

// P348 R4.3: × stops one task of Claude's background work.
export async function stopOysterunClaudeBackgroundTask({
  taskId,
}: {
  taskId: string;
}): Promise<{ stopped: boolean; task_id: string; reason?: string; claude_background_work?: OysterunClaudeBackgroundWork }> {
  return hostJson(HOST_SESSION_BACKGROUND_TASK_STOP_PATH, {
    method: 'POST',
    body: JSON.stringify({ session_id: requiredOysterunHostSessionId(), task_id: taskId }),
  });
}

export async function runOysterunHostTerminalCommand({
  matrixRoomId,
  command,
}: {
  matrixRoomId: string;
  command: string;
}): Promise<OysterunTerminalCommandResponse> {
  const sessionId = requiredOysterunHostSessionId();
  const normalizedCommand = command.trim();
  if (!normalizedCommand) {
    throw new Error('Route C terminal command requires non-empty command text.');
  }
  recordOysterunProof('terminalCommands', {
    state: 'before_host_session_terminal_command_request',
    command: normalizedCommand,
    host_session_id: sessionId,
    matrix_room_id: matrixRoomId,
    endpoint_path: HOST_SESSION_TERMINAL_COMMAND_PATH,
    route: 'routec_single_bang_terminal_command',
    normal_matrix_message_send_blocked: true,
    direct_matrix_browser_write_used: false,
    browser_shell_execution: false,
  });
  try {
    const response = await hostJson<OysterunTerminalCommandResponse>(
      HOST_SESSION_TERMINAL_COMMAND_PATH,
      {
        method: 'POST',
        body: JSON.stringify({
          session_id: sessionId,
          command: normalizedCommand,
          matrix_room_id: matrixRoomId,
          route: 'routec_single_bang_terminal_command',
        }),
      }
    );
    if (response.status !== 'started') {
      throw new Error(`Route C terminal command returned unexpected status: ${response.status}`);
    }
    if (response.session_id !== sessionId) {
      throw new Error('Route C terminal command returned mismatched session_id.');
    }
    if (response.command !== normalizedCommand) {
      throw new Error('Route C terminal command returned mismatched command.');
    }
    if (response.terminal_exec_id !== response.exec_id) {
      throw new Error('Route C terminal command returned mismatched terminal_exec_id.');
    }
    if (
      response.terminal_command_started_semantic_type !== 'terminal.command.started' ||
      response.terminal_command_started_semantic_matrix_event_committed !== true ||
      typeof response.terminal_command_started_matrix_event_id !== 'string' ||
      response.terminal_command_started_matrix_event_id.length === 0
    ) {
      throw new Error(
        'Route C terminal command did not prove Matrix terminal.command.started durability.'
      );
    }
    if (response.terminal_command_result_matrix_event_required !== true) {
      throw new Error(
        'Route C terminal command did not require terminal.command.result durability.'
      );
    }
    if (
      response.expected_matrix_backed_semantic_truth !==
      'terminal.command.started/terminal.command.result'
    ) {
      throw new Error('Route C terminal command returned unexpected semantic truth contract.');
    }
    if (response.normal_message_user_sent !== false) {
      throw new Error('Route C terminal command response did not block normal message.user send.');
    }
    if (response.browser_shell_execution !== false) {
      throw new Error('Route C terminal command response violated Host-owned shell execution.');
    }
    if (response.provider_delivery_attempted !== false) {
      throw new Error('Route C terminal command response attempted provider delivery.');
    }
    if (response.transcript_db_fallback_used !== false) {
      throw new Error('Route C terminal command response used transcript DB fallback.');
    }
    if (response.host_db_transcript_product_truth !== false) {
      throw new Error(
        'Route C terminal command response treated Host DB transcript as product truth.'
      );
    }
    recordOysterunProof('terminalCommands', {
      state: 'after_host_session_terminal_command_request',
      command: response.command,
      host_session_id: response.session_id,
      matrix_room_id: matrixRoomId,
      endpoint_path: HOST_SESSION_TERMINAL_COMMAND_PATH,
      route: response.route,
      agent_id: response.agent_id,
      exec_id: response.exec_id,
      terminal_exec_id: response.terminal_exec_id,
      cwd: response.cwd,
      terminal_command_started_semantic_type: response.terminal_command_started_semantic_type,
      terminal_command_started_matrix_event_id: response.terminal_command_started_matrix_event_id,
      terminal_command_started_semantic_matrix_event_committed:
        response.terminal_command_started_semantic_matrix_event_committed,
      terminal_command_result_matrix_event_required:
        response.terminal_command_result_matrix_event_required,
      expected_matrix_backed_semantic_truth: response.expected_matrix_backed_semantic_truth,
      normal_matrix_message_send_blocked: true,
      direct_matrix_browser_write_used: false,
      browser_shell_execution: false,
      provider_delivery_attempted: false,
      transcript_db_fallback_used: false,
      host_db_transcript_product_truth: false,
    });
    return response;
  } catch (err) {
    recordOysterunProof('terminalCommands', {
      state: 'host_session_terminal_command_request_failed',
      command: normalizedCommand,
      host_session_id: sessionId,
      matrix_room_id: matrixRoomId,
      endpoint_path: HOST_SESSION_TERMINAL_COMMAND_PATH,
      route: 'routec_single_bang_terminal_command',
      error: err instanceof Error ? err.message : String(err),
      normal_matrix_message_send_blocked: true,
      direct_matrix_browser_write_used: false,
      browser_shell_execution: false,
    });
    throw err;
  }
}

export async function cancelOysterunHost2Intake({
  roomId,
  eventId,
}: {
  roomId: string;
  eventId: string;
}): Promise<OysterunHost2IntakeResponse> {
  const sessionId = requiredOysterunHostSessionId();
  return hostJson<OysterunHost2IntakeResponse>(HOST2_INTAKE_CANCEL_PATH, {
    method: 'POST',
    body: JSON.stringify({
      session_id: sessionId,
      matrix_room_id: roomId,
      event_id: eventId,
    }),
  });
}

export type OysterunProviderControlAction = 'accept' | 'submit' | 'reject';

export type OysterunMcpElicitationResponse = {
  action: 'accept' | 'decline' | 'cancel';
  content: unknown;
  _meta: unknown;
};

export type OysterunHostSessionStopResponse = {
  status: 'stopped' | 'killed';
  session_id: string;
  agent_id: string;
};

export async function stopOysterunHostSession(): Promise<OysterunHostSessionStopResponse> {
  const sessionId = requiredOysterunHostSessionId();
  const response = await hostJson<OysterunHostSessionStopResponse>('/session/stop', {
    method: 'POST',
    body: JSON.stringify({
      session_id: sessionId,
    }),
  });
  if (response.session_id !== sessionId) {
    throw new Error('Route C stop session returned mismatched session_id.');
  }
  if (response.status !== 'stopped' && response.status !== 'killed') {
    throw new Error(`Route C stop session returned unexpected status: ${response.status}`);
  }
  return response;
}

export type OysterunHostSessionRestartResponse = {
  session_id: string;
  session_name?: string | null;
  agent_id: string;
  provider?: string | null;
  model?: string | null;
  provider_resume_id?: string | null;
  provider_thread_id?: string | null;
  alive?: boolean;
  ready?: boolean;
  resumed?: boolean;
};

export async function restartOysterunHostSession(): Promise<OysterunHostSessionRestartResponse> {
  const sessionId = requiredOysterunHostSessionId();
  const response = await hostJson<OysterunHostSessionRestartResponse>(HOST_SESSION_RESTART_PATH, {
    method: 'POST',
    body: JSON.stringify({
      session_id: sessionId,
    }),
  });
  if (typeof response.session_id !== 'string' || !response.session_id.trim()) {
    throw new Error('Route C restart session returned missing session_id.');
  }
  if (response.resumed !== undefined && response.resumed !== true) {
    throw new Error('Route C restart session did not return resumed=true.');
  }
  return {
    ...response,
    session_id: response.session_id.trim(),
  };
}

export type OysterunProviderControlResponse = {
  status: 'routec_provider_control_response_accepted';
  route: 'routec_provider_control_response';
  session_id: string;
  agent_id: string;
  provider: string;
  request_id: string;
  subtype: string | null;
  control_kind: string | null;
  control_family: string | null;
  control_origin: string | null;
  allowed_actions: string[];
  control_outcome: 'accepted' | 'rejected';
  control_response_forwarded: boolean;
  provider_control_outcome_event_emitted: boolean;
  approval_resolution_persisted: boolean;
  matrix_backed_outcome_truth: 'control.outcome';
  browser_local_state_final_truth: false;
  direct_matrix_browser_write_used: false;
  local_transcript_replay_shortcut_used: false;
  foundation_pass_claimed: false;
};

export async function respondOysterunProviderControl({
  requestId,
  action,
  matrixRoomId,
  semanticId,
  controlKind,
  controlFamily,
  controlOrigin,
  elicitationResponse,
}: {
  requestId: string;
  action: OysterunProviderControlAction;
  matrixRoomId?: string | null;
  semanticId?: string | null;
  controlKind?: string | null;
  controlFamily?: string | null;
  controlOrigin?: string | null;
  elicitationResponse?: OysterunMcpElicitationResponse | null;
}): Promise<OysterunProviderControlResponse> {
  const sessionId = requiredOysterunHostSessionId();
  const response = await hostJson<OysterunProviderControlResponse>(
    HOST_PROVIDER_CONTROL_RESPONSE_PATH,
    {
      method: 'POST',
      body: JSON.stringify({
        session_id: sessionId,
        request_id: requestId,
        allow: action !== 'reject',
        action,
        response: elicitationResponse ?? null,
        matrix_room_id: matrixRoomId ?? null,
        semantic_id: semanticId ?? null,
        control_kind: controlKind ?? null,
        control_family: controlFamily ?? null,
        control_origin: controlOrigin ?? null,
      }),
    }
  );
  if (response.status !== 'routec_provider_control_response_accepted') {
    throw new Error(`Route C provider control response was not accepted: ${response.status}`);
  }
  if (response.session_id !== sessionId) {
    throw new Error('Route C provider control response returned mismatched session_id.');
  }
  if (response.request_id !== requestId) {
    throw new Error('Route C provider control response returned mismatched request_id.');
  }
  if (response.control_response_forwarded !== true) {
    throw new Error('Route C provider control response was not forwarded to Host provider.');
  }
  if (response.provider_control_outcome_event_emitted !== true) {
    throw new Error('Route C provider control response did not emit a provider control outcome.');
  }
  if (response.browser_local_state_final_truth !== false) {
    throw new Error(
      'Route C provider control response violated browser-local final truth contract.'
    );
  }
  if (response.direct_matrix_browser_write_used !== false) {
    throw new Error('Route C provider control response used direct browser Matrix write.');
  }
  return response;
}

export function recordOysterunProviderControlProof(
  proof: Record<string, unknown>,
  stage:
    | 'visible_before_click'
    | 'click_requested'
    | 'host_response_accepted'
    | 'click_failed'
    | 'matrix_outcome_visible'
) {
  recordOysterunProof('providerControls', {
    stage,
    control_surface: 'routec_semantic_control_request',
    control_surface_owner: 'oysterun-app',
    host_control_api_path: HOST_PROVIDER_CONTROL_RESPONSE_PATH,
    matrix_backed_request_truth: true,
    matrix_backed_outcome_truth: 'control.outcome',
    browser_local_state_final_truth: false,
    direct_matrix_browser_write_used: false,
    local_transcript_replay_shortcut_used: false,
    raw_markdown_html_button_truth_used: false,
    matrix_reaction_truth_used: false,
    generic_cinny_message_action_menu_primary_surface: false,
    foundation_pass_claimed: false,
    ...proof,
  });
}

export function recordOysterunCancelControlProof(
  proof: Record<string, unknown>,
  stage: 'visible_before_click' | 'click_requested' | 'click_resolved' | 'click_failed'
) {
  recordOysterunProof('cancelControls', {
    stage,
    event_id_kind: 'server',
    target_user_event_id_hash_kind: OYSTERUN_RAW_EVENT_ID_HASH_KIND,
    phase1_pass_claimed: false,
    closeout_readiness_claimed: false,
    ...proof,
  });
}

// This identity comes from the authenticated bootstrap, never from a route URL.
export const getOysterunVoiceInputHostIdentity = () => cachedBootstrap?.host_identity || undefined;
export type OysterunVoiceReceipt = {
  state: string;
  attempt_generation: number;
  result?: OysterunVoiceInputTranscriptionResponse & { error?: string };
};
function assertOysterunVoiceScope(sessionId?: string, hostIdentity?: string) {
  const current = requiredOysterunHostSessionId();
  if (
    (sessionId && sessionId !== current) ||
    (hostIdentity && hostIdentity !== getOysterunVoiceInputHostIdentity())
  )
    throw new Error('Saved recording belongs to a different Host or Session.');
  return current;
}
export const getOysterunVoiceReceipt = (
  captureId: string,
  sessionId?: string,
  hostIdentity?: string
) =>
  hostJson<OysterunVoiceReceipt>(
    `/session/voice-input/receipt?session_id=${encodeURIComponent(
      assertOysterunVoiceScope(sessionId, hostIdentity)
    )}&capture_id=${encodeURIComponent(captureId)}${
      hostIdentity ? `&host_identity=${encodeURIComponent(hostIdentity)}` : ''
    }`,
    { method: 'GET' }
  );
export const releaseOysterunVoiceReceipt = (
  captureId: string,
  sessionId?: string,
  hostIdentity?: string
) =>
  hostJson<OysterunVoiceReceipt>('/session/voice-input/release', {
    method: 'POST',
    body: JSON.stringify({
      session_id: assertOysterunVoiceScope(sessionId, hostIdentity),
      capture_id: captureId,
      host_identity: hostIdentity,
    }),
  });

// P516: switch a live Session's model; the Host applies it at the next turn
// boundary and reports stable, pending, applying or failed.
export type OysterunModelSelection = {
  model: string | null;
  reasoning_effort: string | null;
};

export type OysterunModelSwitch = {
  supported: boolean;
  reasoning_effort_supported: boolean;
  state: 'stable' | 'pending' | 'applying' | 'failed';
  current: OysterunModelSelection;
  requested: OysterunModelSelection | null;
  request_id: string | null;
  persist_config: boolean;
  error: { code: string; message: string } | null;
  last_result: {
    request_id?: string;
    outcome: 'applied' | 'failed';
    from: OysterunModelSelection;
    to?: OysterunModelSelection;
    requested?: OysterunModelSelection;
    at: string;
    // Set when "Update .oysterun/config.json" was ticked (Owner Q-P516-1 A).
    persist_config?: OysterunModelSwitchPersistResult;
  } | null;
  changed?: boolean;
  canceled?: boolean;
  // P534: a ticked folder save without a model change is written at once.
  persist_config_result?: OysterunModelSwitchPersistResult;
};

export type OysterunModelSwitchPersistResult = {
  status: 'saved' | 'not_saved_other_provider' | 'failed';
  message?: string;
  folder_provider?: string;
  provider_written?: boolean;
};

export type OysterunModelCatalogEntry = {
  id: string;
  label: string;
  hidden?: boolean;
  default_reasoning_effort?: string | null;
  reasoning_effort_options: string[];
};

export type OysterunSessionModelSwitchView = {
  provider: string;
  model_switch: OysterunModelSwitch;
  models: OysterunModelCatalogEntry[];
  hidden_model_labels?: Record<string, string>;
};

export async function getOysterunHostSessionModelSwitch(
  sessionId: string
): Promise<OysterunSessionModelSwitchView> {
  const status = (await sharedOysterunSessionStatus(sessionId)) as unknown as {
    provider: string;
    model_switch?: OysterunModelSwitch;
    provider_info?: { models?: OysterunModelCatalogEntry[] };
  };
  if (!status.model_switch) throw new Error('Session status has no model switch state.');
  const rawModels = status.provider_info?.models ?? [];
  const hiddenModelLabels: Record<string, string> = {};
  for (const entry of rawModels) {
    if (entry.hidden === true && entry.id && entry.label) {
      hiddenModelLabels[entry.id] = entry.label;
    }
  }
  return {
    provider: status.provider,
    model_switch: status.model_switch,
    models: rawModels.filter((entry) => entry.hidden !== true),
    ...(Object.keys(hiddenModelLabels).length > 0 ? { hidden_model_labels: hiddenModelLabels } : {}),
  };
}

export async function requestOysterunHostSessionModelSwitch(
  sessionId: string,
  request: { model: string; reasoning_effort?: string | null; persist_config?: boolean }
): Promise<OysterunModelSwitch> {
  const response = await hostJson<{ model_switch: OysterunModelSwitch }>('/session/model', {
    method: 'POST',
    body: JSON.stringify({
      session_id: sessionId,
      model: request.model,
      ...(request.reasoning_effort ? { reasoning_effort: request.reasoning_effort } : {}),
      ...(request.persist_config ? { persist_config: true } : {}),
    }),
  });
  return response.model_switch;
}
