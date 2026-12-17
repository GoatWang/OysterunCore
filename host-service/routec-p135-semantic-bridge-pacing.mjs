export const ROUTEC_P135_SEMANTIC_BRIDGE_BATCH_MAX_EVENTS = 25;
export const ROUTEC_P135_SEMANTIC_BRIDGE_FLUSH_DELAY_MS = 50;

export function takeRouteCP135SemanticBridgeBatch(events) {
  return events.splice(0, ROUTEC_P135_SEMANTIC_BRIDGE_BATCH_MAX_EVENTS);
}

export function buildRouteCP135SemanticWritePacing({
  queueKey,
  batchIndex,
  batchEventCount,
  batchEventIndex,
  queuedAt,
  stableHash,
}) {
  return {
    p135_active_run_liveness_repair: true,
    schema: "routec.p135_provider_semantic_bridge_pacing.v1",
    queue_key_present: true,
    queue_key_hash: stableHash(queueKey).slice(0, 16),
    batch_index: batchIndex,
    batch_event_count: batchEventCount,
    batch_event_index: batchEventIndex,
    batch_max_events: ROUTEC_P135_SEMANTIC_BRIDGE_BATCH_MAX_EVENTS,
    flush_delay_ms: ROUTEC_P135_SEMANTIC_BRIDGE_FLUSH_DELAY_MS,
    serialized_per_host_session_source_event: true,
    storage_batch_commit_used: true,
    individual_durable_matrix_events_preserved: true,
    provider_lifecycle_policy_changed: false,
    matrix_budget_semantics_changed: false,
    p135_matrix_budget_bytes_changed: false,
    rejected_p134_256k_cap_recreated: false,
    payload_drop_or_truncation_used: false,
    raw_provider_or_tool_payload_logged: false,
    queued_at: queuedAt,
  };
}

export async function flushRouteCP135SemanticBridgeBatch({
  queue,
  batchMaxEvents,
  diagnosticsEnabled,
  runStorageBatch,
  writeSemanticEvent,
  stableHash,
  queuedAt = new Date().toISOString(),
}) {
  const events = queue.events.splice(0, batchMaxEvents);
  if (events.length === 0) return { events, empty: true };
  queue.batchIndex += 1;
  const batchIndex = queue.batchIndex;
  try {
    await runStorageBatch(async () => {
      for (let index = 0; index < events.length; index += 1) {
        const event = events[index];
        if (diagnosticsEnabled) {
          event.routec_semantic_write_pacing =
            buildRouteCP135SemanticWritePacing({
              queueKey: queue.key,
              batchIndex,
              batchEventCount: events.length,
              batchEventIndex: index + 1,
              queuedAt,
              stableHash,
            });
        } else {
          delete event.routec_semantic_write_pacing;
        }
        await writeSemanticEvent(event);
      }
    });
  } catch (error) {
    error.routeCP135SemanticBridgeEvents = events;
    throw error;
  }
  return { events, batchIndex, empty: false };
}
