export type OysterunHostOwnerMessageNeighborEvent = {
  event_id: string;
  routec_stream_seq: number;
  origin_server_ts: number | null;
};

type OysterunHostOwnerMessageNeighborProofCommon = {
  lookup_source: 'routec_host_owned_matrix_storage_room_event_index';
  lookup_strategy?: 'bounded_short_circuit_scan';
  order_by: 'routec_stream_seq';
  actor_key: 'human';
  actor_kind: 'human';
  stable_actor_metadata_required: true;
  display_name_used_for_ownership: false;
  body_scan_used_for_ownership: false;
  raw_event_payload_returned: false;
  message_body_returned: false;
  total_event_count?: number;
  max_scan_events_per_direction?: number;
  previous_scanned_event_count?: number;
  next_scanned_event_count?: number;
  previous_window_exhausted?: boolean;
  next_window_exhausted?: boolean;
};

type OysterunHostOwnerMessageNeighborProofLegacy = OysterunHostOwnerMessageNeighborProofCommon & {
  schema_version: 'routec.p180_host_owner_message_neighbors.v1';
};

type OysterunHostOwnerMessageNeighborProofBoundedV1 =
  OysterunHostOwnerMessageNeighborProofCommon & {
    schema_version: 'routec.p324_host_owner_neighbor_bounded_scan.v1';
    lookup_strategy: 'bounded_short_circuit_scan';
    total_event_count: number;
    max_scan_events_per_direction: number;
    previous_scanned_event_count: number;
    next_scanned_event_count: number;
    previous_window_exhausted: boolean;
    next_window_exhausted: boolean;
  };

type OysterunHostOwnerMessageNeighborProofBoundedV2 =
  OysterunHostOwnerMessageNeighborProofCommon & {
    schema_version: 'routec.p324_host_owner_neighbor_bounded_scan.v2';
    lookup_strategy: 'bounded_short_circuit_scan';
    control_row_strategy: 'per_direction_limit_plus_one';
    total_event_count_collected: false;
    max_scan_events_per_direction: 20000;
    control_row_limit_per_direction: 20001;
    previous_scanned_event_count: number;
    next_scanned_event_count: number;
    previous_window_exhausted: boolean;
    next_window_exhausted: boolean;
  };

export type OysterunHostOwnerMessageNeighborsResponse = {
  status: 'ok';
  session_id: string;
  matrix_room_id: string;
  anchor: {
    anchor_position: 'event' | 'latest';
    event_id: string | null;
    routec_stream_seq: number | null;
    host_owner_message: boolean;
  } | null;
  previous: OysterunHostOwnerMessageNeighborEvent | null;
  next: OysterunHostOwnerMessageNeighborEvent | null;
  boundaries: {
    no_host_owner_messages: boolean;
    at_first_host_owner_message: boolean;
    at_latest_host_owner_message: boolean;
    previous_window_exhausted?: boolean;
    next_window_exhausted?: boolean;
    previous_boundary_proven?: boolean;
    next_boundary_proven?: boolean;
  };
  proof:
    | OysterunHostOwnerMessageNeighborProofLegacy
    | OysterunHostOwnerMessageNeighborProofBoundedV1
    | OysterunHostOwnerMessageNeighborProofBoundedV2;
  committed_transcript_truth?: 'matrix_room_timeline';
  routec_host_owner_neighbor_endpoint?: true;
  host_owner_lookup_actor_source?: 'routec_matrix_actor_key';
  host_owner_lookup_body_scan_used?: false;
  raw_event_payload_returned?: false;
  message_body_returned?: false;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isBoundedInteger(value: unknown, min: number, max: number): value is number {
  return Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
}

function isOysterunHostOwnerMessageNeighborEvent(
  value: unknown
): value is OysterunHostOwnerMessageNeighborEvent {
  if (!isRecord(value)) return false;
  return (
    typeof value.event_id === 'string' &&
    value.event_id.trim().length > 0 &&
    Number.isSafeInteger(value.routec_stream_seq) &&
    (typeof value.origin_server_ts === 'number' || value.origin_server_ts === null)
  );
}

function hasCommonProofContract(proof: Record<string, unknown>): boolean {
  return (
    proof.lookup_source === 'routec_host_owned_matrix_storage_room_event_index' &&
    proof.order_by === 'routec_stream_seq' &&
    proof.actor_key === 'human' &&
    proof.actor_kind === 'human' &&
    proof.stable_actor_metadata_required === true &&
    proof.display_name_used_for_ownership === false &&
    proof.body_scan_used_for_ownership === false &&
    proof.raw_event_payload_returned === false &&
    proof.message_body_returned === false
  );
}

function hasBoundedScanFields(proof: Record<string, unknown>, maxScan: number): boolean {
  return (
    proof.lookup_strategy === 'bounded_short_circuit_scan' &&
    isBoundedInteger(proof.previous_scanned_event_count, 0, maxScan) &&
    isBoundedInteger(proof.next_scanned_event_count, 0, maxScan) &&
    typeof proof.previous_window_exhausted === 'boolean' &&
    typeof proof.next_window_exhausted === 'boolean'
  );
}

function isValidProof(proof: unknown): boolean {
  if (!isRecord(proof) || !hasCommonProofContract(proof)) return false;
  if (proof.schema_version === 'routec.p180_host_owner_message_neighbors.v1') return true;
  if (proof.schema_version === 'routec.p324_host_owner_neighbor_bounded_scan.v1') {
    return (
      Number.isSafeInteger(proof.total_event_count) &&
      Number(proof.total_event_count) >= 0 &&
      isBoundedInteger(proof.max_scan_events_per_direction, 1, 20_000) &&
      hasBoundedScanFields(proof, Number(proof.max_scan_events_per_direction))
    );
  }
  if (proof.schema_version === 'routec.p324_host_owner_neighbor_bounded_scan.v2') {
    const forbiddenCountFields = [
      'total_event_count',
      'searched_event_count',
      'host_owner_message_count',
      'remaining_event_count',
    ];
    return (
      forbiddenCountFields.every((field) => !Object.prototype.hasOwnProperty.call(proof, field)) &&
      proof.control_row_strategy === 'per_direction_limit_plus_one' &&
      proof.total_event_count_collected === false &&
      proof.max_scan_events_per_direction === 20_000 &&
      proof.control_row_limit_per_direction === 20_001 &&
      hasBoundedScanFields(proof, 20_000)
    );
  }
  return false;
}

export function assertOysterunHostOwnerMessageNeighborsResponse(
  value: unknown
): OysterunHostOwnerMessageNeighborsResponse {
  if (!isRecord(value)) {
    throw new Error('Route C Host Owner neighbor response must be an object.');
  }
  const proof = value.proof;
  const boundaries = value.boundaries;
  const anchor = value.anchor;
  const previous = value.previous;
  const next = value.next;
  const validAnchor =
    anchor === null ||
    (isRecord(anchor) &&
      (anchor.anchor_position === 'event' || anchor.anchor_position === 'latest') &&
      (typeof anchor.event_id === 'string' || anchor.event_id === null) &&
      (Number.isSafeInteger(anchor.routec_stream_seq) || anchor.routec_stream_seq === null) &&
      typeof anchor.host_owner_message === 'boolean');
  const v2 =
    isRecord(proof) && proof.schema_version === 'routec.p324_host_owner_neighbor_bounded_scan.v2';
  const validV2Boundaries =
    !v2 ||
    (isRecord(boundaries) &&
      typeof boundaries.previous_window_exhausted === 'boolean' &&
      typeof boundaries.next_window_exhausted === 'boolean' &&
      typeof boundaries.previous_boundary_proven === 'boolean' &&
      typeof boundaries.next_boundary_proven === 'boolean' &&
      boundaries.previous_window_exhausted === proof.previous_window_exhausted &&
      boundaries.next_window_exhausted === proof.next_window_exhausted);
  if (
    value.status !== 'ok' ||
    typeof value.session_id !== 'string' ||
    typeof value.matrix_room_id !== 'string' ||
    !validAnchor ||
    !(previous === null || isOysterunHostOwnerMessageNeighborEvent(previous)) ||
    !(next === null || isOysterunHostOwnerMessageNeighborEvent(next)) ||
    !isRecord(boundaries) ||
    typeof boundaries.no_host_owner_messages !== 'boolean' ||
    typeof boundaries.at_first_host_owner_message !== 'boolean' ||
    typeof boundaries.at_latest_host_owner_message !== 'boolean' ||
    (typeof boundaries.previous_window_exhausted !== 'undefined' &&
      typeof boundaries.previous_window_exhausted !== 'boolean') ||
    (typeof boundaries.next_window_exhausted !== 'undefined' &&
      typeof boundaries.next_window_exhausted !== 'boolean') ||
    !validV2Boundaries ||
    !isValidProof(proof) ||
    value.raw_event_payload_returned !== false ||
    value.message_body_returned !== false
  ) {
    throw new Error('Route C Host Owner neighbor response failed validation.');
  }
  return value as OysterunHostOwnerMessageNeighborsResponse;
}
