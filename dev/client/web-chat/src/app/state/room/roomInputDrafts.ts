import { atom } from 'jotai';
import { atomFamily } from 'jotai/utils';
import { Descendant } from 'slate';
import { EncryptedAttachmentInfo } from 'browser-encrypt-attachment';
import { IEventRelation } from 'matrix-js-sdk';
import { createUploadAtomFamily } from '../upload';
import { TUploadContent } from '../../utils/matrix';
import { createListAtom } from '../list';

export type TUploadMetadata = {
  markedAsSpoiler: boolean;
};

export type TUploadItem = {
  file: TUploadContent;
  originalFile: TUploadContent;
  metadata: TUploadMetadata;
  encInfo: EncryptedAttachmentInfo | undefined;
};

export type TUploadListAtom = ReturnType<typeof createListAtom<TUploadItem>>;

export const roomIdToUploadItemsAtomFamily = atomFamily<string, TUploadListAtom>(createListAtom);

export const roomUploadAtomFamily = createUploadAtomFamily();

export type RoomIdToMsgAction =
  | {
      type: 'PUT';
      roomId: string;
      msg: Descendant[];
    }
  | {
      type: 'DELETE';
      roomId: string;
    };

const createMsgDraftAtom = () => atom<Descendant[]>([]);
export type TMsgDraftAtom = ReturnType<typeof createMsgDraftAtom>;
export const roomIdToMsgDraftAtomFamily = atomFamily<string, TMsgDraftAtom>(() =>
  createMsgDraftAtom()
);

export type RouteCComposerDraftScope = {
  storageKey: string;
  hostSessionId: string;
  hostIdentity?: string;
  legacyStorageKey?: string;
  matrixRoomId: string;
};

export type RouteCVoiceInputDraft = {
  recording_id: string;
  capture_ids: string[];
  next_segment_index: number;
  pending_send?: { key: string; client_request_id: string };
};

type RouteCComposerDraftRecord = {
  host_session_id: string;
  host_identity?: string;
  matrix_room_id: string;
  draft: Descendant[];
  voice_input?: RouteCVoiceInputDraft;
  updated_at: string;
  browser_storage_contains_credentials: false;
  browser_storage_contains_tokens: false;
  browser_storage_contains_runtime_config: false;
  browser_storage_contains_provider_secrets: false;
};

type RouteCComposerDraftStorage = Record<string, RouteCComposerDraftRecord>;

const ROUTE_C_COMPOSER_DRAFT_STORAGE_KEY = 'oysterun_routec_composer_drafts_v1';

function cloneMsgDraft(draft: Descendant[]): Descendant[] {
  return JSON.parse(JSON.stringify(draft)) as Descendant[];
}

function isRouteCComposerDraftRecord(value: unknown): value is RouteCComposerDraftRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Partial<RouteCComposerDraftRecord>;
  return (
    typeof record.host_session_id === 'string' &&
    typeof record.matrix_room_id === 'string' &&
    Array.isArray(record.draft)
  );
}

function normalizeRouteCVoiceInputDraft(value: unknown): RouteCVoiceInputDraft | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const draft = value as Partial<RouteCVoiceInputDraft>;
  if (
    typeof draft.recording_id !== 'string' ||
    !draft.recording_id.trim() ||
    !Array.isArray(draft.capture_ids) ||
    draft.capture_ids.some((captureId) => typeof captureId !== 'string' || !captureId.trim()) ||
    !Number.isSafeInteger(draft.next_segment_index) ||
    Number(draft.next_segment_index) < 1
  ) {
    return undefined;
  }
  return {
    recording_id: draft.recording_id.trim(),
    capture_ids: draft.capture_ids.map((captureId) => captureId.trim()),
    next_segment_index: Number(draft.next_segment_index),
    ...(draft.pending_send &&
    typeof draft.pending_send.key === 'string' &&
    typeof draft.pending_send.client_request_id === 'string'
      ? { pending_send: draft.pending_send }
      : {}),
  };
}

function readRouteCComposerDraftStorage(strict = false): RouteCComposerDraftStorage {
  if (typeof window === 'undefined') return {};
  try {
    const rawValue = window.localStorage.getItem(ROUTE_C_COMPOSER_DRAFT_STORAGE_KEY);
    if (!rawValue) return {};
    const parsed = JSON.parse(rawValue) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      if (strict) throw new Error('Composer storage is invalid.');
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed).filter(([, value]) => isRouteCComposerDraftRecord(value))
    );
  } catch (err) {
    if (strict) throw err;
    console.warn('[oysterun-routec] failed to read composer draft storage', err);
    return {};
  }
}

function writeRouteCComposerDraftStorage(storage: RouteCComposerDraftStorage) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ROUTE_C_COMPOSER_DRAFT_STORAGE_KEY, JSON.stringify(storage));
  } catch (err) {
    console.warn('[oysterun-routec] failed to write composer draft storage', err);
  }
}

export function createRouteCComposerDraftScope(
  hostSessionId: string,
  matrixRoomId: string,
  hostIdentity?: string
): RouteCComposerDraftScope | undefined {
  const normalizedHostSessionId = hostSessionId.trim();
  const normalizedMatrixRoomId = matrixRoomId.trim();
  if (!normalizedHostSessionId || !normalizedMatrixRoomId) return undefined;
  return {
    storageKey: `${
      hostIdentity ? `${hostIdentity}\u001f` : ''
    }${normalizedHostSessionId}\u001f${normalizedMatrixRoomId}`,
    ...(hostIdentity
      ? {
          hostIdentity,
          legacyStorageKey: `${normalizedHostSessionId}\u001f${normalizedMatrixRoomId}`,
        }
      : {}),
    hostSessionId: normalizedHostSessionId,
    matrixRoomId: normalizedMatrixRoomId,
  };
}

function scopedDraftRecord(storage: RouteCComposerDraftStorage, scope: RouteCComposerDraftScope) {
  const record =
    storage[scope.storageKey] ||
    (scope.legacyStorageKey ? storage[scope.legacyStorageKey] : undefined);
  return record &&
    (!record.host_identity || record.host_identity === scope.hostIdentity) &&
    record.host_session_id === scope.hostSessionId &&
    record.matrix_room_id === scope.matrixRoomId
    ? record
    : undefined;
}
function migrateOwnedLegacyDraft(
  storage: RouteCComposerDraftStorage,
  scope: RouteCComposerDraftScope
) {
  if (!scope.legacyStorageKey) return storage;
  const legacy = storage[scope.legacyStorageKey];
  if (
    !legacy ||
    (legacy.host_identity && legacy.host_identity !== scope.hostIdentity) ||
    legacy.host_session_id !== scope.hostSessionId ||
    legacy.matrix_room_id !== scope.matrixRoomId
  )
    return storage;
  const next = { ...storage };
  delete next[scope.legacyStorageKey];
  return next;
}

export function readRouteCComposerDraft(scope: RouteCComposerDraftScope): Descendant[] {
  const storage = readRouteCComposerDraftStorage();
  const record = scopedDraftRecord(storage, scope);
  if (!record) return [];
  if (
    record.host_session_id !== scope.hostSessionId ||
    record.matrix_room_id !== scope.matrixRoomId
  ) {
    return [];
  }
  return cloneMsgDraft(record.draft);
}

export function readRouteCVoiceInputDraft(
  scope: RouteCComposerDraftScope
): RouteCVoiceInputDraft | undefined {
  const storage = readRouteCComposerDraftStorage();
  const record = scopedDraftRecord(storage, scope);
  if (
    !record ||
    record.host_session_id !== scope.hostSessionId ||
    record.matrix_room_id !== scope.matrixRoomId
  ) {
    return undefined;
  }
  return normalizeRouteCVoiceInputDraft(record.voice_input);
}

export function writeRouteCComposerDraft(scope: RouteCComposerDraftScope, draft: Descendant[]) {
  const storage = readRouteCComposerDraftStorage();
  const existing = scopedDraftRecord(storage, scope);
  const existingVoiceInput = normalizeRouteCVoiceInputDraft(existing?.voice_input);
  writeRouteCComposerDraftStorage({
    ...migrateOwnedLegacyDraft(storage, scope),
    [scope.storageKey]: {
      ...(scope.hostIdentity ? { host_identity: scope.hostIdentity } : {}),
      host_session_id: scope.hostSessionId,
      matrix_room_id: scope.matrixRoomId,
      draft: cloneMsgDraft(draft),
      ...(existingVoiceInput ? { voice_input: existingVoiceInput } : {}),
      updated_at: new Date().toISOString(),
      browser_storage_contains_credentials: false,
      browser_storage_contains_tokens: false,
      browser_storage_contains_runtime_config: false,
      browser_storage_contains_provider_secrets: false,
    },
  });
}

export function writeRouteCVoiceInputDraft(
  scope: RouteCComposerDraftScope,
  voiceInput: RouteCVoiceInputDraft,
  draft: Descendant[] = readRouteCComposerDraft(scope),
  strict = false
) {
  const normalized = normalizeRouteCVoiceInputDraft(voiceInput);
  if (!normalized) {
    throw new Error('Route C Voice Input draft is invalid.');
  }
  const storage = readRouteCComposerDraftStorage(strict);
  const nextStorage: RouteCComposerDraftStorage = {
    ...migrateOwnedLegacyDraft(storage, scope),
    [scope.storageKey]: {
      ...(scope.hostIdentity ? { host_identity: scope.hostIdentity } : {}),
      host_session_id: scope.hostSessionId,
      matrix_room_id: scope.matrixRoomId,
      draft: cloneMsgDraft(draft),
      voice_input: normalized,
      updated_at: new Date().toISOString(),
      browser_storage_contains_credentials: false,
      browser_storage_contains_tokens: false,
      browser_storage_contains_runtime_config: false,
      browser_storage_contains_provider_secrets: false,
    },
  };
  if (strict) {
    const bytes = JSON.stringify(nextStorage);
    window.localStorage.setItem(ROUTE_C_COMPOSER_DRAFT_STORAGE_KEY, bytes);
    if (window.localStorage.getItem(ROUTE_C_COMPOSER_DRAFT_STORAGE_KEY) !== bytes)
      throw new Error('Composer text could not be safely saved.');
  } else writeRouteCComposerDraftStorage(nextStorage);
}

export function deleteRouteCVoiceInputDraft(scope: RouteCComposerDraftScope) {
  const storage = readRouteCComposerDraftStorage();
  const existing = scopedDraftRecord(storage, scope);
  if (!existing?.voice_input) return;
  writeRouteCComposerDraftStorage({
    ...storage,
    [scope.storageKey]: {
      ...existing,
      voice_input: undefined,
      updated_at: new Date().toISOString(),
    },
  });
}

export function deleteRouteCComposerDraft(scope: RouteCComposerDraftScope) {
  const storage = readRouteCComposerDraftStorage();
  if (!scopedDraftRecord(storage, scope)) return;
  const nextStorage = { ...migrateOwnedLegacyDraft(storage, scope) };
  delete nextStorage[scope.storageKey];
  writeRouteCComposerDraftStorage(nextStorage);
}

export type IReplyDraft = {
  userId: string;
  eventId: string;
  body: string;
  formattedBody?: string | undefined;
  relation?: IEventRelation | undefined;
};
const createReplyDraftAtom = () => atom<IReplyDraft | undefined>(undefined);
export type TReplyDraftAtom = ReturnType<typeof createReplyDraftAtom>;
export const roomIdToReplyDraftAtomFamily = atomFamily<string, TReplyDraftAtom>(() =>
  createReplyDraftAtom()
);
