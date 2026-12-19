// Shared Layer 2 Host-backed collaborative draft sync helpers.
//
// Provides:
// 1. Per-tab client identity (origin_client_id) + strictly monotonic client_seq.
// 2. Self-echo & stale-revision WS event filtering.
// 3. Non-destructive field-level external merge (never clobbers focusedField or dirtyFields)
//    and deletion-safe attachment union.

let cachedTabClientId: string | null = null;
let clientSeqCounter = 0;

export function getOysterunTabClientId(): string {
  if (cachedTabClientId) return cachedTabClientId;
  const generated =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  cachedTabClientId = generated;
  return generated;
}

export function nextOysterunDraftClientSeq(): number {
  clientSeqCounter += 1;
  return clientSeqCounter;
}

export function shouldIgnoreExternalDraftEvent(
  event: {
    origin_client_id?: string | null;
    revision?: number | null;
  },
  local: {
    clientId: string;
    lastKnownRevision: number;
  }
): boolean {
  if (
    typeof event.origin_client_id === 'string' &&
    event.origin_client_id.length > 0 &&
    event.origin_client_id === local.clientId
  ) {
    return true;
  }
  if (
    typeof event.revision === 'number' &&
    Number.isFinite(event.revision) &&
    event.revision <= local.lastKnownRevision
  ) {
    return true;
  }
  return false;
}

export function mergeExternalDraftFields<T extends Record<string, unknown>>(
  local: T,
  server: T,
  options: {
    dirtyFields?: ReadonlySet<keyof T>;
    focusedField?: keyof T | null;
  } = {}
): { merged: T; changedKeys: Array<keyof T> } {
  const dirty = options.dirtyFields;
  const focused = options.focusedField ?? null;
  const merged = { ...local };
  const changedKeys: Array<keyof T> = [];

  for (const key of Object.keys(server) as Array<keyof T>) {
    if (key === focused || dirty?.has(key)) {
      continue;
    }
    if (!Object.is(local[key], server[key])) {
      merged[key] = server[key];
      changedKeys.push(key);
    }
  }

  return { merged, changedKeys };
}

export function mergeExternalDraftAttachments<T extends { upload_id: string }>(
  localUploaded: readonly T[],
  serverAttachments: readonly T[],
  deletedUploadIds?: ReadonlySet<string>
): T[] {
  const seen = new Set<string>();
  const result: T[] = [];

  for (const item of serverAttachments) {
    if (!item?.upload_id || deletedUploadIds?.has(item.upload_id) || seen.has(item.upload_id)) {
      continue;
    }
    seen.add(item.upload_id);
    result.push(item);
  }

  for (const item of localUploaded) {
    if (!item?.upload_id || deletedUploadIds?.has(item.upload_id) || seen.has(item.upload_id)) {
      continue;
    }
    seen.add(item.upload_id);
    result.push(item);
  }

  return result;
}
