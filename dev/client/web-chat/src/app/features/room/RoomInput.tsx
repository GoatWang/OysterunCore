import { App } from '@capacitor/app';
import {
  getOysterunSingleBangTerminalCommand,
  isOysterunBangBangInterruptCommand,
} from '../../../oysterun/OysterunBangCommand.mjs';
import { getManagedHostConnectionStatus, subscribeManagedHostConnectionStatus } from '../../../../../connectivity/managed-host-browser.mjs';
import { createConnectivityRandomId } from '../../../../../connectivity/random-id.mjs';
import {
  voiceDraftStore,
  prepareVoiceDraftStorage,
  coalesceVoiceRecovery,
  isVoiceRecoveryOwnedElsewhere,
  VOICE_DRAFT_PRE_RECORD_STORAGE_UNAVAILABLE_NOTICE,
  VOICE_DRAFT_UNSAFE_NOTICE,
  type VoiceDraft,
} from '../../../oysterun/OysterunVoiceDraftStore';
import {
  captureVoiceInputSelection,
  nearestVoiceInputPoint,
  type VoiceInputSelectionOwner,
} from '../../../oysterun/OysterunVoiceInputSelection';
import { useReferenceComposer } from '../../../oysterun/OysterunReferenceComposer';
import {
  clearVoiceDisabledNoticeDismissal,
  dismissVoiceDisabledNotice,
  resolveVoiceRecoveryNoticeAction,
} from '../../../oysterun/OysterunVoiceDisabledNotice';
import {
  resolveOysterunShellNotice,
  showOysterunShellNotice,
} from '../../../oysterun/OysterunShellNotice';
import { OYSTERUN_TRAFFIC_LIMIT_MESSAGE } from '../../../oysterun/oysterunTrafficLimit';
import { oysterunHostActionErrorText } from '../../../oysterun/oysterunUserError';
import { OYSTERUN_SAFE_AREA_POPOUT_CLASS } from '../../../oysterun/OysterunSafeArea';
import React, {
  CompositionEventHandler,
  FormEventHandler,
  KeyboardEventHandler,
  RefObject,
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { isKeyHotkey } from 'is-hotkey';
import { EventType, MsgType, RelationType } from 'matrix-js-sdk/lib/@types/event';
import type { IContent } from 'matrix-js-sdk/lib/models/event';
import type { Room } from 'matrix-js-sdk/lib/models/room';
import { ReactEditor } from 'slate-react';
import { BaseRange, Descendant, Editor, Transforms } from 'slate';
import { RoomEvent } from 'matrix-js-sdk';
import {
  forgetOysterunUnsentMessage,
  isOysterunUnsentMessageDelivered,
  readOysterunUnsentMessage,
  rememberOysterunUnsentMessage,
  shouldClearRestoredOysterunText,
  shouldRestoreOysterunUnsentText,
} from '../../../oysterun/OysterunUnsentSend';
import { HistoryEditor } from 'slate-history';
import { useLocation } from 'react-router-dom';
import {
  Box,
  Dialog,
  Icon,
  IconButton,
  Icons,
  Line,
  Overlay,
  OverlayBackdrop,
  OverlayCenter,
  PopOut,
  Scroll,
  Spinner,
  Text,
  config,
  toRem,
} from 'folds';

import { createOysterunPostCompositionEnterGuard } from '../../../oysterun/OysterunShortcutKeyboard';

import { useMatrixClient } from '../../hooks/useMatrixClient';
import {
  CustomEditor,
  Toolbar,
  toMatrixCustomHTML,
  toPlainText,
  AUTOCOMPLETE_PREFIXES,
  AutocompletePrefix,
  AutocompleteQuery,
  getAutocompleteQuery,
  getRouteCComposerAutocompleteQuery,
  getPrevAutocompleteRange,
  resetEditor,
  RoomMentionAutocomplete,
  UserMentionAutocomplete,
  EmoticonAutocomplete,
  createEmoticonElement,
  moveCursor,
  resetEditorHistory,
  hasMarkdownEscapeSequences,
  shouldSendFormattedBody,
  trimCustomHtml,
  isEmptyEditor,
  getBeginCommand,
  trimCommand,
  getMentions,
  cleanupOysterunCompositionDeletion,
  cloneOysterunSlateRange,
  isOysterunAppleWebKitIME,
  isOysterunSlateRangeValid,
  protectOysterunCompositionDeletion,
  reconcileOysterunCompositionSelection,
  resyncOysterunSelectionBeforeDelete,
  type ComposerDOMLifecycle,
  isCurrentComposerDOMLifecycle,
  releaseCurrentComposerFocus,
} from '../../components/editor';
import {
  findMarkdownEscapeOffsets,
  OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY,
} from '../../utils/markdownEscapeOffsets';
import { EmojiBoard, EmojiBoardTab } from '../../components/emoji-board';
import { UseStateProvider } from '../../components/UseStateProvider';
import {
  createRouteCDraftUploads,
  DraftUploadDeferred,
  type RouteCDraftTransfer,
} from './routeCDraftUploads';
import {
  cancelContentUpload,
  deleteUnsentContent,
  uploadUnsentContent,
  TUploadContent,
  getImageInfo,
  getMxIdLocalPart,
  mxcUrlToHttp,
} from '../../utils/matrix';
import { useTypingStatusUpdater } from '../../hooks/useTypingStatusUpdater';
import { useFilePasteHandler } from '../../hooks/useFilePasteHandler';
import { useFileDropZone } from '../../hooks/useFileDrop';
import {
  TUploadItem,
  TUploadMetadata,
  createRouteCComposerDraftScope,
  deleteRouteCComposerDraft,
  deleteRouteCVoiceInputDraft,
  readRouteCComposerDraft,
  readRouteCVoiceInputDraft,
  roomIdToMsgDraftAtomFamily,
  roomIdToReplyDraftAtomFamily,
  roomIdToUploadItemsAtomFamily,
  roomUploadAtomFamily,
  writeRouteCComposerDraft,
  writeRouteCVoiceInputDraft,
  type RouteCVoiceInputDraft,
} from '../../state/room/roomInputDrafts';
import { UploadCardRenderer } from '../../components/upload-card';
import {
  UploadBoard,
  UploadBoardContent,
  UploadBoardHeader,
  UploadBoardImperativeHandlers,
} from '../../components/upload-board';
import { Upload, UploadStatus, createUploadFamilyObserverAtom } from '../../state/upload';
import { getImageUrlBlob, loadImageElement } from '../../utils/dom';
import { safeFile } from '../../utils/mimeTypes';
import { useSetting } from '../../state/hooks/settings';
import { settingsAtom } from '../../state/settings';
import { getMemberDisplayName, getMentionContent, trimReplyFromBody } from '../../utils/room';
import { CommandAutocomplete, routeCComposerTakesEscape } from './CommandAutocomplete';
import { RouteCStopSquareIcon } from './RouteCStopSquareIcon';
import { RouteCPathAutocomplete } from './RouteCPathAutocomplete';
import { SessionReferenceAutocomplete } from './SessionReferenceAutocomplete';
import { getSessionReferenceController } from './sessionReferenceController';
import { getSessionReferenceInsertion } from '../../../../../session-data/composer-autocomplete-controller.mjs';
import {
  createDraftPersistenceController,
  type DraftPersistenceController,
} from '../../../oysterun/draftPersistenceController';
import { subscribeSessionReferences } from '../../../../../session-data/session-reference-dispatch.mjs';
import {
  selectComposerPrimaryAction,
  type OysterunRouteCRespondingState,
} from '../../../oysterun/OysterunMessageLifecycle';
import { Command, SHRUG, TABLEFLIP, UNFLIP, useCommands } from '../../hooks/useCommands';
import { mobileOrTablet } from '../../utils/user-agent';
import { useElementSizeObserver } from '../../hooks/useElementSizeObserver';
import { ReplyLayout, ThreadIndicator } from '../../components/message';
import { roomToParentsAtom } from '../../state/room/roomToParents';
import { useMediaAuthentication } from '../../hooks/useMediaAuthentication';
import { createRoomFilePicker } from './roomFilePicker';
import { mediaConnectionRevision, readMediaPolicy } from '../../hooks/readMediaPolicy';
import { getMediaUploadAvailability, useMediaUploadAvailability } from '../../hooks/useMediaConfig';
import { useOysterunMediaConfigRetry } from '../../../oysterun/OysterunMediaConfigRecovery';
import { useOysterunUploadReadyTiming } from '../../../oysterun/OysterunUploadReadyTiming';
import { useImagePackRooms } from '../../hooks/useImagePackRooms';
import { usePowerLevelsContext } from '../../hooks/usePowerLevels';
import colorMXID from '../../../util/colorMXID';
import { useIsDirectRoom } from '../../hooks/useRoom';
import { useAccessiblePowerTagColors, useGetMemberPowerTag } from '../../hooks/useMemberPowerTag';
import { useRoomCreators } from '../../hooks/useRoomCreators';
import { useTheme } from '../../hooks/useTheme';
import { useRoomCreatorsTag } from '../../hooks/useRoomCreatorsTag';
import { usePowerLevelTags } from '../../hooks/usePowerLevelTags';
import { useComposingCheck } from '../../hooks/useComposingCheck';
import {
  createOysterunRouteCMatrixClientRequestId,
  OYSTERUN_HOST_CORRELATION_NAMESPACE,
  sendOysterunMatrixMessage,
  withOysterunVoiceInputCorrelation,
  type OysterunVoiceInputCorrelation,
} from '../../../oysterun/OysterunSendAdapter';
import { buildOysterunComposerProofAttributes } from '../../../oysterun/OysterunProofFields';
import {
  consumeOysterunRouteCInsertPathQuery,
  getOysterunMatrixRoomId,
  getOysterunSessionDataSnapshot,
  isOysterunCurrentChatReadOnly,
  getOysterunRouteCComposerDraftHostSessionId,
  getOysterunRouteCHostSessionStatus,
  hasOysterunHostSessionRoute,
  interruptOysterunHostSession,
  isOysterunLocalDebugOrigin,
  isOysterunRouteCLegacyStopLoopCommand,
  notifyOysterunRouteCOptimisticProviderResponding,
  OYSTERUN_LEGACY_STOPLOOP_DEMOTED_MESSAGE,
  oysterunHostPageErrorText,
  runOysterunHostTerminalCommand,
  transcribeOysterunVoiceInput,
  sha256OysterunBlob,
  getOysterunVoiceInputHostIdentity,
  getOysterunVoiceReceipt,
  releaseOysterunVoiceReceipt,
  getOysterunBootstrappedProductSkillRoot,
  getOysterunRouteCProviderSkillStatus,
} from '../../../oysterun/OysterunHostClient';
import {
  hasOysterunSkillSlashCommand,
  replaceOysterunSkillSlashCommands,
} from '../../../oysterun/OysterunSkillSlashCommand';
import {
  formatOysterunComposerInsertion,
  insertOysterunComposerText,
} from '../../../oysterun/OysterunComposerInsertion';
import { isOysterunPhoneComposerMode } from '../../../oysterun/OysterunComposerInputPolicy';
import {
  isOysterunIOSApp,
  isOysterunTouchPlatform,
  useOysterunHardwareKeyboard,
} from '../../../oysterun/device/OysterunDevice';
import {
  logOysterunEnterDecision,
  type OysterunEnterDecision,
  type OysterunSendSource,
} from '../../../oysterun/OysterunSendSource';
import {
  OYSTERUN_VOICE_INPUT_MAX_BYTES,
  OYSTERUN_VOICE_INPUT_MAX_DURATION_MS,
  getOysterunVoiceInputErrorDiagnostic,
  getOysterunVoiceInputErrorNotice,
  isOysterunNativeVoiceRuntime,
  normalizeOysterunVoiceInputError,
  normalizeOysterunVoiceInputHostError,
  startOysterunVoiceRecording,
  type OysterunVoiceRecording,
} from '../../../oysterun/OysterunVoiceInput';
import { useOysterunVoiceInputCommittedFocus } from '../../../oysterun/useOysterunVoiceInputCommittedFocus';
import {
  focusOysterunComposerForTouchWeb,
  holdKeyboardForComposer,
  releaseComposerKeyboardStandIn,
  syncOysterunComposerDOMSelection,
} from '../../../oysterun/OysterunComposerKeyboardHandoff';
import { revealOysterunComposerCaret } from '../../../oysterun/OysterunComposerReveal';
import * as voiceCss from './RoomVoiceInput.css';
import {
  OYSTERUN_ROUTE_C_IMAGE_DISPLAY_DERIVATIVE_INFO_KEY,
  prepareRouteCImageDisplayDerivativeUpload,
  type RouteCImageDisplayDerivativeDiagnostics,
} from './RouteCImageDisplayDerivative';
import { REFRESH_ICON_PATH } from '../../../../../icons/refresh-icon.mjs';
import {
  acceptOysterunOptimisticTerminal,
  beginOysterunOptimisticTerminal,
  failOysterunOptimisticTerminal,
} from '../../../oysterun/OysterunTerminalOptimistic.mjs';

export type P222LifecycleDiagnostic = {
  revision: number;
  eventKind: 'setup' | 'entry' | 'pagehide' | 'visibilitychange' | 'cleanup';
  focused: boolean;
  connected: boolean;
  blurCalls: number;
  cleanupCalls: number;
};

interface RoomInputProps {
  editor: Editor;
  fileDropContainerRef: RefObject<HTMLElement>;
  roomId: string;
  room: Room;
  routeCRespondingState: OysterunRouteCRespondingState;
  p222LifecycleFixture?: boolean;
  onP222LifecycleDiagnostic?: (diagnostic: P222LifecycleDiagnostic) => void;
}

function cloneOysterunMsgDraft(draft: Descendant[]): Descendant[] {
  return JSON.parse(JSON.stringify(draft)) as Descendant[];
}

function hasOysterunMsgDraft(draft: Descendant[]): boolean {
  return draft.length > 0;
}

function getOysterunRouteCPathInsertSeparator(editor: Editor): string {
  // P513: lines are blocks, so an empty last block is the fresh line a previous insertion left.
  const lastLine = Editor.string(editor, [editor.children.length - 1]);
  if (!lastLine) return '';
  return /\s$/.test(lastLine) ? '' : '\n';
}

function shouldShowOysterunGenericComposerDecorations(routeCChatShell: boolean): boolean {
  // Route C keeps upload, text, send, and P3.6 helpers while removing generic decoration tools.
  return !routeCChatShell;
}

function routeCUploadPendingIdentity(item: TUploadItem, index: number): string {
  const file = item.file;
  const fileName = 'name' in file && typeof file.name === 'string' ? file.name : `blob-${index}`;
  const lastModified =
    'lastModified' in file && typeof file.lastModified === 'number' ? file.lastModified : 0;
  return `${fileName}:${file.size}:${lastModified}`;
}

const OYSTERUN_ROUTE_C_DISABLED_AUTOCOMPLETE_PREFIXES = new Set<AutocompletePrefix>([
  AutocompletePrefix.RoomMention,
  AutocompletePrefix.Emoticon,
]);
const OYSTERUN_ROUTE_C_LOCAL_SKILL_INSTALL_COMMAND = 'install_oysterun_skill';
const OYSTERUN_ROUTE_C_LOCAL_SKILL_INSTALL_PREFIX = `/${OYSTERUN_ROUTE_C_LOCAL_SKILL_INSTALL_COMMAND}`;
const OYSTERUN_ROUTE_C_LOCAL_SKILL_UPDATE_COMMAND = 'update_oysterun_skill';
const OYSTERUN_ROUTE_C_LOCAL_SKILL_UPDATE_PREFIX = `/${OYSTERUN_ROUTE_C_LOCAL_SKILL_UPDATE_COMMAND}`;
const OYSTERUN_P020_COMPOSER_IME_TRANSACTION = 'p020-composer-cjk-ime-transaction';

type RouteCLoopCliStatus = {
  state: 'error' | 'info';
  message: string;
};

type RouteCSendPendingToken = {
  key: string;
  clientRequestId: string;
};

type OysterunVoiceInputPhase = 'idle' | 'requesting' | 'recording' | 'transcribing';
type OysterunVoiceInputStopReason = 'user' | 'duration_limit' | 'size_limit';
type OysterunVoiceInputCompletionAction = 'append' | 'send';
type RouteCSubmitOptions = {
  awaitMessageSend?: boolean;
  sendSource?: OysterunSendSource;
  enterDecision?: OysterunEnterDecision;
};

function createOysterunVoiceInputRecordingId(): string {
  return createConnectivityRandomId();
}

function voiceInputCorrelationFromDraft(
  draft: RouteCVoiceInputDraft | undefined
): OysterunVoiceInputCorrelation | undefined {
  if (!draft || draft.capture_ids.length === 0) return undefined;
  return {
    schema_version: 1,
    recording_id: draft.recording_id,
    capture_ids: [...draft.capture_ids],
  };
}

type RouteCMatrixMediaUploadResponse = {
  content_uri?: string;
  saved_path?: string;
  saved_path_source?: string;
  filename?: string;
  mimetype?: string;
  byte_size?: number;
  sha256?: string;
  routec_host_owned_matrix_media_storage?: boolean;
};

const OYSTERUN_ROUTE_C_MEDIA_NAMESPACE = 'org.oysterun.media.v1';
const OYSTERUN_ROUTE_C_MULTI_MEDIA_MSGTYPE = 'org.oysterun.multi_media';
const OYSTERUN_ROUTE_C_MULTI_MEDIA_CONTRACT = 'routec_multi_media_product_message_v1';

type RouteCMultiMediaProductAttachment = {
  index: number;
  filename: string;
  content_uri: string;
  saved_path?: string;
  saved_path_source?: string;
  mimetype: string;
  byte_size: number;
  sha256?: string;
  msgtype: MsgType;
  info: Record<string, unknown>;
  [OYSTERUN_ROUTE_C_IMAGE_DISPLAY_DERIVATIVE_INFO_KEY]?: RouteCImageDisplayDerivativeDiagnostics;
};

type RouteCStagedMediaUpload = RouteCMultiMediaProductAttachment & {
  attachment_index: number;
  fileItem: TUploadItem;
  msgtype: MsgType;
  body: string;
  info: Record<string, unknown>;
  display_derivative_diagnostics?: RouteCImageDisplayDerivativeDiagnostics;
};

function getRouteCUploadFilename(fileItem: TUploadItem): string {
  const candidate =
    'name' in fileItem.originalFile && typeof fileItem.originalFile.name === 'string'
      ? fileItem.originalFile.name.trim()
      : '';
  return candidate || 'upload.bin';
}

function getRouteCMediaMimeType(file: TUploadContent): string {
  return file.type || 'application/octet-stream';
}

function getRouteCMatrixMediaMsgType(file: TUploadContent): MsgType {
  const mimeType = getRouteCMediaMimeType(file).toLowerCase();
  if (mimeType.startsWith('image/')) return MsgType.Image;
  if (mimeType.startsWith('video/')) return MsgType.Video;
  if (mimeType.startsWith('audio/')) return MsgType.Audio;
  return MsgType.File;
}

function getRouteCMediaBody(caption: string, fileItem: TUploadItem): string {
  const trimmedCaption = caption.trim();
  if (trimmedCaption) return trimmedCaption;
  return getRouteCUploadFilename(fileItem);
}

async function getRouteCStagedMediaInfo({
  fileItem,
  uploadFile,
  diagnostics,
}: {
  fileItem: TUploadItem;
  uploadFile: TUploadContent;
  diagnostics?: RouteCImageDisplayDerivativeDiagnostics;
}): Promise<Record<string, unknown>> {
  const { originalFile } = fileItem;
  const info: Record<string, unknown> = {
    mimetype: getRouteCMediaMimeType(uploadFile),
    size: uploadFile.size,
  };
  if (diagnostics) {
    info[OYSTERUN_ROUTE_C_IMAGE_DISPLAY_DERIVATIVE_INFO_KEY] = diagnostics;
  }
  if (getRouteCMatrixMediaMsgType(originalFile) !== MsgType.Image) {
    return info;
  }

  const imageUrl = URL.createObjectURL(uploadFile);
  try {
    const imageElement = await loadImageElement(imageUrl);
    return {
      ...info,
      ...getImageInfo(imageElement, uploadFile),
    };
  } catch (err) {
    console.warn('[oysterun-routec] image metadata probe failed for staged media send', err);
    return info;
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
}

type RouteCDraftUploadResult = {
  uploaded: RouteCMatrixMediaUploadResponse & { content_uri: string };
  uploadFile: TUploadContent;
  filename: string;
  mimetype: string;
  displayUpload: Awaited<ReturnType<typeof prepareRouteCImageDisplayDerivativeUpload>>;
};

const routeCDraftUploads = createRouteCDraftUploads<RouteCDraftUploadResult>();
// A Host restart replaces the room's Matrix client, so uploads look up the current one.
const routeCDraftClients = new Map<string, ReturnType<typeof useMatrixClient>>();

function createRouteCDraftTransfer(
  roomId: string,
  fileItem: TUploadItem
): RouteCDraftTransfer<RouteCDraftUploadResult> {
  const client = () => {
    const mx = routeCDraftClients.get(roomId);
    if (!mx) throw new Error('Matrix client is not ready.');
    return mx;
  };
  const filename = getRouteCUploadFilename(fileItem);
  // Prepared once: a retry must send the same bytes under the same upload key.
  let prepared: ReturnType<typeof prepareRouteCImageDisplayDerivativeUpload> | undefined;
  let uploadRequested = false;
  const requireConnection = () => {
    if (!navigator.onLine || getManagedHostConnectionStatus().connection_state !== 'connected') {
      throw new DraftUploadDeferred('Waiting for the Host connection.');
    }
  };
  const checkPolicy = async () => {
    requireConnection();
    const config = await readMediaPolicy(client()).catch(() => {
      throw new DraftUploadDeferred('Waiting for the Host upload settings.');
    });
    const policy = getMediaUploadAvailability(config);
    if (!policy.enabled || fileItem.file.size > policy.maxUploadSize) {
      throw new DraftUploadDeferred(policy.message ?? 'File exceeds the current Host size limit.');
    }
    return policy.maxUploadSize;
  };
  return {
    total: fileItem.file.size,
    upload: async (key, signal, onProgress) => {
      const revision = mediaConnectionRevision();
      let limit = await checkPolicy();
      prepared ??= prepareRouteCImageDisplayDerivativeUpload({
        file: fileItem.file,
        originalFile: fileItem.originalFile,
        filename,
      });
      const displayUpload = await prepared;
      const uploadFile = displayUpload.file;
      const mimetype = getRouteCMediaMimeType(uploadFile);
      if (revision !== mediaConnectionRevision()) limit = await checkPolicy();
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      if (uploadFile.size > limit) throw new DraftUploadDeferred('File exceeds the current Host size limit.');
      requireConnection();
      uploadRequested = true;
      const uploaded = await uploadUnsentContent<RouteCMatrixMediaUploadResponse>(client(), uploadFile, {
        name: filename,
        type: mimetype,
        key,
        signal,
        onProgress,
      });
      if (!uploaded.content_uri) {
        throw new Error('Matrix media upload did not return a content_uri');
      }
      return {
        uploaded: { ...uploaded, content_uri: uploaded.content_uri },
        uploadFile,
        filename,
        mimetype,
        displayUpload,
      };
    },
    remove: async (key) => uploadRequested && deleteUnsentContent(client(), key),
  };
}

async function buildRouteCStagedMediaUpload({
  fileItem,
  transfer,
  caption,
  attachmentIndex,
}: {
  fileItem: TUploadItem;
  transfer: RouteCDraftUploadResult;
  caption: string;
  attachmentIndex: number;
}): Promise<RouteCStagedMediaUpload> {
  const { uploaded, uploadFile, filename, mimetype, displayUpload } = transfer;
  const body = getRouteCMediaBody(caption, fileItem);
  const msgtype = getRouteCMatrixMediaMsgType(fileItem.originalFile);
  const info = await getRouteCStagedMediaInfo({
    fileItem,
    uploadFile,
    diagnostics: displayUpload.diagnostics,
  });
  if (uploaded.mimetype) info.mimetype = uploaded.mimetype;
  if (typeof uploaded.byte_size === 'number') info.size = uploaded.byte_size;

  return {
    attachment_index: attachmentIndex,
    fileItem,
    msgtype,
    body,
    filename,
    content_uri: uploaded.content_uri,
    saved_path: uploaded.saved_path,
    saved_path_source: uploaded.saved_path_source ?? 'host_owned_routec_matrix_media_store',
    mimetype: uploaded.mimetype ?? mimetype,
    byte_size: uploaded.byte_size ?? uploadFile.size,
    sha256: uploaded.sha256,
    info,
    display_derivative_diagnostics: displayUpload.diagnostics,
    ...(displayUpload.diagnostics
      ? {
          [OYSTERUN_ROUTE_C_IMAGE_DISPLAY_DERIVATIVE_INFO_KEY]: displayUpload.diagnostics,
        }
      : {}),
  };
}

function buildRouteCStagedMediaMessageContent({
  upload,
}: {
  upload: RouteCStagedMediaUpload;
}): IContent {
  return {
    msgtype: upload.msgtype,
    body: upload.body,
    filename: upload.filename,
    url: upload.content_uri,
    info: upload.info,
    [OYSTERUN_ROUTE_C_MEDIA_NAMESPACE]: {
      routec_phase17_3_media_send_commit: true,
      one_explicit_send_commits_one_matrix_media_event: true,
      one_explicit_send_commits_one_matrix_media_event_per_file: false,
      upload_occurs_only_during_explicit_send: true,
      split_text_event_created: false,
      content_uri: upload.content_uri,
      saved_path: upload.saved_path,
      saved_path_source: upload.saved_path_source,
      filename: upload.filename,
      mimetype: upload.mimetype,
      byte_size: upload.byte_size,
      sha256: upload.sha256,
      provider_prompt_shape: '[Attached files]\\n<saved_path>\\n\\nUser message:\\n<caption/text>',
      provider_prompt_user_message: upload.body,
      routec_host_owned_matrix_media_storage: true,
      ...(upload.display_derivative_diagnostics
        ? {
            [OYSTERUN_ROUTE_C_IMAGE_DISPLAY_DERIVATIVE_INFO_KEY]:
              upload.display_derivative_diagnostics,
          }
        : {}),
    },
  };
}

function buildRouteCMultiMediaProductMessageContent({
  uploads,
  caption,
}: {
  uploads: RouteCStagedMediaUpload[];
  caption: string;
}): IContent {
  const captionBody = caption.trim();
  const body = captionBody || `${uploads.length} attached files`;
  const attachments: RouteCMultiMediaProductAttachment[] = uploads.map((upload) => ({
    index: upload.attachment_index,
    filename: upload.filename,
    content_uri: upload.content_uri,
    saved_path: upload.saved_path,
    saved_path_source: upload.saved_path_source,
    mimetype: upload.mimetype,
    byte_size: upload.byte_size,
    sha256: upload.sha256,
    msgtype: upload.msgtype,
    info: upload.info,
    ...(upload.display_derivative_diagnostics
      ? {
          [OYSTERUN_ROUTE_C_IMAGE_DISPLAY_DERIVATIVE_INFO_KEY]:
            upload.display_derivative_diagnostics,
        }
      : {}),
  }));

  return {
    msgtype: OYSTERUN_ROUTE_C_MULTI_MEDIA_MSGTYPE,
    body,
    [OYSTERUN_ROUTE_C_MEDIA_NAMESPACE]: {
      contract: OYSTERUN_ROUTE_C_MULTI_MEDIA_CONTRACT,
      routec_phase160_multi_media_product_message: true,
      one_explicit_send_commits_one_matrix_media_event: true,
      one_explicit_send_commits_one_matrix_media_event_per_file: false,
      upload_occurs_only_during_explicit_send: true,
      split_text_event_created: false,
      provider_prompt_shape:
        '[Attached files]\\n<saved_path>...\\n\\nUser message:\\n<caption/text>',
      provider_prompt_user_message: body,
      attachments,
      attachment_count: attachments.length,
      caption: {
        body: captionBody,
        formatted_body: null,
        link_annotations: [],
      },
    },
  };
}

function getOysterunRouteCAllowedAutocompleteQuery(
  routeCChatShell: boolean,
  query: AutocompleteQuery<AutocompletePrefix> | undefined
): AutocompleteQuery<AutocompletePrefix> | undefined {
  if (
    routeCChatShell &&
    query &&
    OYSTERUN_ROUTE_C_DISABLED_AUTOCOMPLETE_PREFIXES.has(query.prefix)
  ) {
    return undefined;
  }
  return query;
}

function getOysterunComposerPlainText(value: Descendant[], isMarkdown: boolean): string {
  return toPlainText(value, isMarkdown).trim();
}

function normalizeOysterunLocalSkillInstallCommandTail(rawTail: string): string {
  return rawTail.replace(/^\s+/, ' ');
}

function getOysterunRouteCLocalSkillInstallComposerText(
  plainText: string,
  commandName?: string
): string | undefined {
  const trimmed = plainText.trim();
  if (!trimmed) return undefined;
  const normalizedCommandName = commandName?.trim().toLocaleLowerCase();
  if (normalizedCommandName === OYSTERUN_ROUTE_C_LOCAL_SKILL_INSTALL_COMMAND) {
    const tail = trimmed.toLocaleLowerCase().startsWith(OYSTERUN_ROUTE_C_LOCAL_SKILL_INSTALL_PREFIX)
      ? trimmed.slice(OYSTERUN_ROUTE_C_LOCAL_SKILL_INSTALL_PREFIX.length)
      : '';
    return `${OYSTERUN_ROUTE_C_LOCAL_SKILL_INSTALL_PREFIX}${normalizeOysterunLocalSkillInstallCommandTail(
      tail
    )}`.trim();
  }
  if (normalizedCommandName === OYSTERUN_ROUTE_C_LOCAL_SKILL_UPDATE_COMMAND) {
    const tail = trimmed.toLocaleLowerCase().startsWith(OYSTERUN_ROUTE_C_LOCAL_SKILL_UPDATE_PREFIX)
      ? trimmed.slice(OYSTERUN_ROUTE_C_LOCAL_SKILL_UPDATE_PREFIX.length)
      : '';
    return `${OYSTERUN_ROUTE_C_LOCAL_SKILL_INSTALL_PREFIX} --update${normalizeOysterunLocalSkillInstallCommandTail(
      tail
    )}`.trim();
  }
  if (trimmed.toLocaleLowerCase().startsWith(OYSTERUN_ROUTE_C_LOCAL_SKILL_UPDATE_PREFIX)) {
    const nextChar = trimmed.charAt(OYSTERUN_ROUTE_C_LOCAL_SKILL_UPDATE_PREFIX.length);
    if (nextChar && !/\s/.test(nextChar)) return undefined;
    return `${OYSTERUN_ROUTE_C_LOCAL_SKILL_INSTALL_PREFIX} --update${normalizeOysterunLocalSkillInstallCommandTail(
      trimmed.slice(OYSTERUN_ROUTE_C_LOCAL_SKILL_UPDATE_PREFIX.length)
    )}`.trim();
  }
  if (!trimmed.toLocaleLowerCase().startsWith(OYSTERUN_ROUTE_C_LOCAL_SKILL_INSTALL_PREFIX)) {
    return undefined;
  }
  const nextChar = trimmed.charAt(OYSTERUN_ROUTE_C_LOCAL_SKILL_INSTALL_PREFIX.length);
  if (nextChar && !/\s/.test(nextChar)) return undefined;
  return `${OYSTERUN_ROUTE_C_LOCAL_SKILL_INSTALL_PREFIX}${normalizeOysterunLocalSkillInstallCommandTail(
    trimmed.slice(OYSTERUN_ROUTE_C_LOCAL_SKILL_INSTALL_PREFIX.length)
  )}`.trim();
}

// P344: iOS native text backups (P095 `text_ready`). This version marks every backup it writes and records when
// it was saved (D1-A). A send or a manual clear covers the composer's backups saved until then; a per-composer note
// keeps a failed cleanup pending until the next foreground or entry finishes it.
const OYSTERUN_NATIVE_TEXT_SHADOW_VERSION = 'p344';
const OYSTERUN_NATIVE_TEXT_CLEANUP_STORAGE_KEY = 'oysterun_routec_native_text_cleanup_v1';

function oysterunNativeTextCommit(draft: Descendant[], voice: RouteCVoiceInputDraft | undefined) {
  return {
    draft,
    voice,
    shadow_version: OYSTERUN_NATIVE_TEXT_SHADOW_VERSION,
    saved_at: new Date().toISOString(),
  };
}

function isOysterunCurrentNativeText(row: VoiceDraft): boolean {
  const commit = row.textCommit as { shadow_version?: unknown } | undefined;
  return commit?.shadow_version === OYSTERUN_NATIVE_TEXT_SHADOW_VERSION;
}

function isOysterunNativeTextCoveredBy(row: VoiceDraft, before: string): boolean {
  if (row.state !== 'text_ready') return false;
  const savedAt = (row.textCommit as { saved_at?: unknown } | undefined)?.saved_at;
  return !isOysterunCurrentNativeText(row) || typeof savedAt !== 'string' || savedAt <= before;
}

function readOysterunNativeTextCleanups(): Record<string, string> {
  const raw = window.localStorage.getItem(OYSTERUN_NATIVE_TEXT_CLEANUP_STORAGE_KEY);
  if (!raw) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return parsed as Record<string, string>;
}

function markOysterunNativeTextCleanup(composerScope: string, before: string) {
  const pending = readOysterunNativeTextCleanups();
  if (!pending[composerScope] || pending[composerScope] < before) pending[composerScope] = before;
  window.localStorage.setItem(OYSTERUN_NATIVE_TEXT_CLEANUP_STORAGE_KEY, JSON.stringify(pending));
}

function finishOysterunNativeTextCleanup(composerScope: string, before: string) {
  const pending = readOysterunNativeTextCleanups();
  if (!pending[composerScope] || pending[composerScope] > before) return;
  delete pending[composerScope];
  if (Object.keys(pending).length)
    window.localStorage.setItem(OYSTERUN_NATIVE_TEXT_CLEANUP_STORAGE_KEY, JSON.stringify(pending));
  else window.localStorage.removeItem(OYSTERUN_NATIVE_TEXT_CLEANUP_STORAGE_KEY);
}

export const RoomInput = forwardRef<HTMLDivElement, RoomInputProps>(
  (
    {
      editor,
      fileDropContainerRef,
      roomId,
      room,
      routeCRespondingState,
      p222LifecycleFixture = false,
      onP222LifecycleDiagnostic,
    },
    ref
  ) => {
    const mx = useMatrixClient();
    const location = useLocation();
    const useAuthentication = useMediaAuthentication();
    const [enterForNewline] = useSetting(settingsAtom, 'enterForNewline');
    const [isMarkdown] = useSetting(settingsAtom, 'isMarkdown');
    const [hideActivity] = useSetting(settingsAtom, 'hideActivity');
    const [legacyUsernameColor] = useSetting(settingsAtom, 'legacyUsernameColor');
    const direct = useIsDirectRoom();
    const commands = useCommands(mx, room);
    const emojiBtnRef = useRef<HTMLButtonElement>(null);
    const roomToParents = useAtomValue(roomToParentsAtom);
    const powerLevels = usePowerLevelsContext();
    const creators = useRoomCreators(room);

    const routeCComposerDraftScope = useMemo(() => {
      const hostSessionId = getOysterunRouteCComposerDraftHostSessionId();
      if (!hostSessionId) return undefined;
      return createRouteCComposerDraftScope(
        hostSessionId,
        getOysterunMatrixRoomId() ?? roomId,
        getOysterunVoiceInputHostIdentity()
      );
    }, [roomId]);
    const msgDraftKey = routeCComposerDraftScope?.storageKey ?? roomId;
    const [msgDraft, setMsgDraft] = useAtom(roomIdToMsgDraftAtomFamily(msgDraftKey));
    const [replyDraft, setReplyDraft] = useAtom(roomIdToReplyDraftAtomFamily(roomId));
    const replyUserID = replyDraft?.userId;

    const powerLevelTags = usePowerLevelTags(room, powerLevels);
    const creatorsTag = useRoomCreatorsTag();
    const getMemberPowerTag = useGetMemberPowerTag(room, creators, powerLevels);
    const theme = useTheme();
    const accessibleTagColors = useAccessiblePowerTagColors(
      theme.kind,
      creatorsTag,
      powerLevelTags
    );

    const replyPowerTag = replyUserID ? getMemberPowerTag(replyUserID) : undefined;
    const replyPowerColor = replyPowerTag?.color
      ? accessibleTagColors.get(replyPowerTag.color)
      : undefined;
    const replyUsernameColor =
      legacyUsernameColor || direct ? colorMXID(replyUserID ?? '') : replyPowerColor;

    const [uploadBoard, setUploadBoard] = useState(true);
    const [selectedFiles, setSelectedFiles] = useAtom(roomIdToUploadItemsAtomFamily(roomId));
    const uploadFamilyObserverAtom = createUploadFamilyObserverAtom(
      roomUploadAtomFamily,
      selectedFiles.map((f) => f.file)
    );
    const uploadBoardHandlers = useRef<UploadBoardImperativeHandlers>();
    const routeCInsertPathConsumedRef = useRef<string>();
    const hardwareKeyboard = useOysterunHardwareKeyboard();
    const phoneComposerMode = isOysterunPhoneComposerMode(hardwareKeyboard);
    const submitWithBareEnter = !phoneComposerMode && !enterForNewline;
    const draftInsertedKeyRef = useRef<string>();
    const [routeCLoopCliStatus, setRouteCLoopCliStatus] = useState<RouteCLoopCliStatus>();
    const [mediaUploadNotice, setMediaUploadNotice] = useState<string>();
    const [mediaUploadNoticeError, setMediaUploadNoticeError] = useState(false);
    const [routeCInterruptInFlight, setRouteCInterruptInFlight] = useState(false);
    const terminalRequestRevisionRef = useRef(0);
    const terminalErrorRestoreTextRef = useRef<string>();
    const mediaUploadAvailability = useMediaUploadAvailability();
    const retryMediaConfig = useOysterunMediaConfigRetry();
    const mediaUploadEnabled = mediaUploadAvailability.enabled;
    const mediaUploadDisabledMessage =
      mediaUploadAvailability.message ?? 'File uploads are unavailable in this chat.';
    useSyncExternalStore(routeCDraftUploads.subscribe, routeCDraftUploads.version);
    const routeCMediaAwaitingUpload = selectedFiles.some(
      (item) => routeCDraftUploads.get(item.file)?.status !== 'uploaded'
    );
    const routeCChatShell = hasOysterunHostSessionRoute();
    const draftSessionId = routeCComposerDraftScope?.hostSessionId;
    const [readySessionId, setReadySessionId] = useState<string>();
    const hasAttachments = selectedFiles.length > 0;
    const readDraftSessionReady = useCallback(async () => {
      if (!routeCChatShell) return true;
      if (!draftSessionId) return false;
      const status = await getOysterunRouteCHostSessionStatus().catch(() => undefined);
      return status?.session_id === draftSessionId && status.active && status.alive && status.ready;
    }, [draftSessionId, routeCChatShell]);
    useEffect(() => {
      if (!hasAttachments || !routeCChatShell) {
        setReadySessionId(undefined);
        return undefined;
      }
      if (readySessionId && readySessionId === draftSessionId) return undefined;
      let disposed = false;
      let timer: ReturnType<typeof setTimeout>;
      const check = async () => {
        const ready = await readDraftSessionReady();
        if (disposed) return;
        setReadySessionId(ready ? draftSessionId : undefined);
        if (!ready) timer = setTimeout(check, 1500);
      };
      void check();
      return () => {
        disposed = true;
        clearTimeout(timer);
      };
    }, [hasAttachments, draftSessionId, routeCChatShell, readDraftSessionReady, readySessionId]);
    const awaitingSession = hasAttachments && routeCChatShell &&
      (!readySessionId || readySessionId !== draftSessionId);
    let routeCStagedMediaSendReadyMessage = 'Media is uploaded. Press Send to send one media event.';
    if (routeCMediaAwaitingUpload) {
      routeCStagedMediaSendReadyMessage = 'Waiting for attachments to finish uploading.';
    } else if (awaitingSession) {
      routeCStagedMediaSendReadyMessage = 'Media is uploaded. Waiting for the Session to be ready.';
    } else if (selectedFiles.length > 1) {
      routeCStagedMediaSendReadyMessage = `${selectedFiles.length} files are uploaded. Press Send to send one media event.`;
    }
    const voiceInputVisualFixtureValue =
      isOysterunLocalDebugOrigin() &&
      new URLSearchParams(window.location.search).get('oysterun_voice_input_fixture');
    const voiceInputVisualFixturePhase =
      voiceInputVisualFixtureValue === 'recording' ||
      voiceInputVisualFixtureValue === 'transcribing'
        ? voiceInputVisualFixtureValue
        : undefined;
    const voiceInputVisualFixture = voiceInputVisualFixturePhase !== undefined;
    const showGenericComposerDecorations =
      shouldShowOysterunGenericComposerDecorations(routeCChatShell);
    const [routeCSendPendingKey, setRouteCSendPendingKey] = useState<string | null>(null);
    const routeCSendPendingRef = useRef<RouteCSendPendingToken | null>(null);
    const routeCSendPending = routeCSendPendingKey !== null;
    const [voiceInputAvailable, setVoiceInputAvailable] = useState(voiceInputVisualFixture);
    const [voiceInputPhase, setVoiceInputPhase] = useState<OysterunVoiceInputPhase>(
      voiceInputVisualFixturePhase ?? 'idle'
    );
    const [voiceInputNotice, setVoiceInputNoticeState] = useState<string>();
    const [voiceInputNoticeInformational, setVoiceInputNoticeInformational] = useState(false);
    const voiceDisabledScopeKey = routeCComposerDraftScope?.storageKey || roomId;
    const voiceDisabledAnnouncementSeqRef = useRef(0);
    const [composerDisabledNotice, setComposerDisabledNotice] = useState<{
      captureId: string;
      message: string;
      visible: boolean;
      announcementSeq: number;
    }>();
    const setVoiceInputNotice = useCallback(
      (
        next:
          | string
          | undefined
          | ((prev: string | undefined) => string | undefined)
      ) => {
        if (typeof next === 'function') {
          setVoiceInputNoticeState(next);
        } else {
          if (!next) setComposerDisabledNotice(undefined);
          setVoiceInputNoticeState(next);
        }
      },
      []
    );
    const lastSubmitNotifiedErrorRef = useRef(false);
    const publishVoiceInputNotice = useCallback(
      (
        message: string | undefined,
        informational: boolean,
        notify = true,
        options?: {
          captureId?: string;
          error?: unknown;
          cause?: string;
          explicit?: boolean;
          restored?: boolean;
          fromVoiceRecovery?: boolean;
        }
      ) => {
        setVoiceInputNoticeInformational(informational);
        if (message && !informational && options?.fromVoiceRecovery) {
          const decision = resolveVoiceRecoveryNoticeAction({
            scopeKey: voiceDisabledScopeKey,
            captureId: options.captureId,
            activeCaptureId: retainedVoiceDraftRef.current?.captureId,
            hasRetainedDraft: Boolean(retainedVoiceDraftRef.current),
            removedCaptures: removedVoiceCapturesRef.current,
            error: options.error,
            cause: options.cause ?? message,
            message,
            explicit: options.explicit === true,
            restored: options.restored === true,
            fromVoiceRecovery: true,
          });
          if (decision.placement === 'composer_disabled') {
            setVoiceInputNoticeState(decision.message);
            const nextSeq = decision.announce
              ? (voiceDisabledAnnouncementSeqRef.current += 1)
              : 0;
            setComposerDisabledNotice({
              captureId: decision.captureId,
              message: decision.message,
              visible: decision.visible,
              announcementSeq: nextSeq,
            });
            return;
          }
        }
        setComposerDisabledNotice(undefined);
        setVoiceInputNoticeState(message);
        if (message && notify) {
          showOysterunShellNotice(message, { error: !informational });
        }
      },
      [voiceDisabledScopeKey]
    );
    const dismissComposerVoiceDisabledNotice = useCallback(() => {
      const targetCaptureId =
        composerDisabledNotice?.captureId || retainedVoiceDraftRef.current?.captureId;
      if (!targetCaptureId) return;
      dismissVoiceDisabledNotice(voiceDisabledScopeKey, targetCaptureId);
      setComposerDisabledNotice((prev) =>
        prev
          ? {
              ...prev,
              visible: false,
              announcementSeq: 0,
            }
          : undefined
      );
    }, [composerDisabledNotice?.captureId, voiceDisabledScopeKey]);
    const publishMediaUploadNotice = useCallback(
      (message: string | undefined, isError: boolean, notify = true) => {
        setMediaUploadNoticeError(isError);
        setMediaUploadNotice(message);
        if (message && notify) {
          showOysterunShellNotice(message, { error: isError });
        }
      },
      []
    );
    useEffect(() => {
      if (routeCLoopCliStatus?.message) {
        showOysterunShellNotice(routeCLoopCliStatus.message, {
          error: routeCLoopCliStatus.state === 'error',
        });
      }
    }, [routeCLoopCliStatus]);
    const voiceKeyboardStandIn = useRef<HTMLTextAreaElement | null>(null);
    const voiceInputSelectionRef = useRef<{
      transaction: number;
      lifecycle: ComposerDOMLifecycle;
      owner: VoiceInputSelectionOwner;
    }>();
    const voiceInputDraftRef = useRef<RouteCVoiceInputDraft | undefined>(
      routeCComposerDraftScope ? readRouteCVoiceInputDraft(routeCComposerDraftScope) : undefined
    );
    const voiceInputRecordingRef = useRef<OysterunVoiceRecording | null>(null);
    const voiceInputTimerRef = useRef<number>();
    const voiceInputTransactionRef = useRef(0);
    const voiceInputFinalizeRef = useRef<
      | ((action: OysterunVoiceInputCompletionAction, reason: OysterunVoiceInputStopReason) => void)
      | null
    >(null);
    const voiceInputSubmitRef = useRef<
      ((options?: RouteCSubmitOptions) => Promise<boolean>) | null
    >(null);
    const [retainedVoiceDraft, setRetainedVoiceDraft] = useState<VoiceDraft>();
    const retainedVoiceDraftRef = useRef<VoiceDraft>();
    const nativeTextDraftRef = useRef<VoiceDraft>();
    const nativeTextSaveRef = useRef(Promise.resolve());
    const nativeTextClearRevisionRef = useRef(0);
    // P344: the composer scope whose editor last held text (a manual clear releases only that composer).
    const composerTextScopeRef = useRef<string | undefined>(undefined);
    const nativeAudioSaveRef = useRef(Promise.resolve());
    const voiceAutomaticSendCaptureRef = useRef<string>();
    const voiceDraftRevisionRef = useRef(0);
    const voiceDraftTextRef = useRef(JSON.stringify(editor.children));
    const unsafeVoiceCapturesRef = useRef(new Set<string>());
    const removedVoiceCapturesRef = useRef(new Set<string>());
    const appliedVoiceCapturesRef = useRef(new Set<string>());
    const recoverVoiceRef = useRef<(explicit?: boolean, restored?: boolean) => Promise<void>>();
    const voiceInputBusy = voiceInputPhase !== 'idle';
    useOysterunUploadReadyTiming(roomId, !voiceInputBusy, 'voice_input_busy');
    const setRetainedVoice = (draft: VoiceDraft | undefined) => {
      const previousCaptureId = retainedVoiceDraftRef.current?.captureId;
      if (previousCaptureId && previousCaptureId !== draft?.captureId) {
        clearVoiceDisabledNoticeDismissal(voiceDisabledScopeKey, previousCaptureId);
        setComposerDisabledNotice((prev) =>
          prev?.captureId === previousCaptureId ? undefined : prev
        );
      }
      retainedVoiceDraftRef.current = draft;
      setRetainedVoiceDraft(draft);
    };
    const composerEditableRef = useRef<HTMLDivElement | null>(null);
    const composerLifecycleRevisionRef = useRef(0);
    const composerLifecycleRef = useRef<ComposerDOMLifecycle>({
      revision: 0,
      roomId,
      editor,
      editable: null,
      active: false,
    });

    useLayoutEffect(() => {
      const lifecycle: ComposerDOMLifecycle = {
        revision: composerLifecycleRevisionRef.current + 1,
        roomId,
        editor,
        editable: composerEditableRef.current,
        active: true,
      };
      composerLifecycleRevisionRef.current = lifecycle.revision;
      composerLifecycleRef.current = lifecycle;
      return () => {
        lifecycle.active = false;
        if (composerLifecycleRef.current === lifecycle) {
          composerLifecycleRevisionRef.current += 1;
        }
      };
    }, [editor, roomId]);

    useEffect(() => {
      voiceInputDraftRef.current = routeCComposerDraftScope
        ? readRouteCVoiceInputDraft(routeCComposerDraftScope)
        : undefined;
    }, [routeCComposerDraftScope]);

    useEffect(() => {
      const nativeRuntime = isOysterunNativeVoiceRuntime();
      const debugFixtureRuntime =
        p222LifecycleFixture &&
        isOysterunLocalDebugOrigin() &&
        new URLSearchParams(window.location.search).get('oysterun_p222_lifecycle_fixture') ===
          'detached_blur';
      if (!routeCChatShell || (!nativeRuntime && !debugFixtureRuntime)) return undefined;
      const lifecycle = composerLifecycleRef.current;
      let blurCalls = 0;
      let cleanupCalls = 0;
      const reportDiagnostic = (eventKind: P222LifecycleDiagnostic['eventKind']) => {
        const { editable } = lifecycle;
        onP222LifecycleDiagnostic?.({
          revision: lifecycle.revision,
          eventKind,
          focused: ReactEditor.isFocused(editor),
          connected: editable?.isConnected ?? false,
          blurCalls,
          cleanupCalls,
        });
      };
      const releaseNativeComposerFocus = (eventKind: 'entry' | 'pagehide' | 'visibilitychange') => {
        const released = releaseCurrentComposerFocus({
          current: composerLifecycleRef.current,
          expected: lifecycle,
          isFocused: ReactEditor.isFocused,
          blur: ReactEditor.blur,
        });
        if (released) blurCalls += 1;
        reportDiagnostic(eventKind);
      };
      reportDiagnostic('setup');
      releaseNativeComposerFocus('entry');
      const handleVisibilityChange = () => {
        if (document.visibilityState !== 'visible') {
          releaseNativeComposerFocus('visibilitychange');
        }
      };
      const handlePageHide = () => releaseNativeComposerFocus('pagehide');
      window.addEventListener('pagehide', handlePageHide);
      document.addEventListener('visibilitychange', handleVisibilityChange);
      return () => {
        window.removeEventListener('pagehide', handlePageHide);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        cleanupCalls += 1;
        reportDiagnostic('cleanup');
      };
    }, [editor, onP222LifecycleDiagnostic, p222LifecycleFixture, roomId, routeCChatShell]);

    const beginRouteCSendPending = useCallback(
      (key: string): RouteCSendPendingToken | null => {
        if (!routeCChatShell) {
          return {
            key,
            clientRequestId: createOysterunRouteCMatrixClientRequestId(),
          };
        }
        if (routeCSendPendingRef.current) return null;
        const voiceDraft = voiceInputDraftRef.current;
        const token = {
          key,
          clientRequestId:
            voiceDraft?.pending_send?.key === key
              ? voiceDraft.pending_send.client_request_id
              : createOysterunRouteCMatrixClientRequestId(),
        };
        if (voiceDraft?.capture_ids.length && routeCComposerDraftScope) {
          voiceInputDraftRef.current = {
            ...voiceDraft,
            pending_send: { key, client_request_id: token.clientRequestId },
          };
          writeRouteCVoiceInputDraft(
            routeCComposerDraftScope,
            voiceInputDraftRef.current,
            editor.children,
            true
          );
        }
        routeCSendPendingRef.current = token;
        setRouteCSendPendingKey(key);
        return token;
      },
      [routeCChatShell, routeCComposerDraftScope, editor]
    );

    const finishRouteCSendPending = useCallback((token: RouteCSendPendingToken | null) => {
      if (!token || routeCSendPendingRef.current?.clientRequestId !== token.clientRequestId) {
        return;
      }
      routeCSendPendingRef.current = null;
      setRouteCSendPendingKey(null);
    }, []);

    const imagePackRooms: Room[] = useImagePackRooms(roomId, roomToParents);

    const [toolbar, setToolbar] = useSetting(settingsAtom, 'editorToolbar');
    const [autocompleteQuery, setAutocompleteQuery] =
      useState<AutocompleteQuery<AutocompletePrefix>>();
    const sessionReferenceController = useMemo(
      () => getSessionReferenceController(editor),
      [editor]
    );
    const [routeCAtMode, setRouteCAtMode] = useState<'path' | 'member'>('path');
    const [routeCComposerPlainText, setRouteCComposerPlainText] = useState(() =>
      getOysterunComposerPlainText(editor.children, isMarkdown)
    );
    const routeCCompositionActiveRef = useRef(false);
    const routeCPostCompositionEnterGuardRef = useRef(createOysterunPostCompositionEnterGuard());
    const routeCPostCompositionFrameRef = useRef<number>();
    const routeCCompositionProtectionNodeRef = useRef<globalThis.Text | null>(null);
    const routeCLastValidSelectionRef = useRef<BaseRange | null>(
      isOysterunSlateRangeValid(editor, editor.selection)
        ? cloneOysterunSlateRange(editor.selection)
        : null
    );
    const commitVoiceInputFocus = useCallback(
      (requestedSelection: BaseRange | null) => {
        const lifecycle = composerLifecycleRef.current;
        if (
          lifecycle.editor !== editor ||
          lifecycle.roomId !== roomId ||
          !isCurrentComposerDOMLifecycle(composerLifecycleRef.current, lifecycle)
        ) {
          return;
        }
        let resolvedSelection = requestedSelection;
        const fallbackAnchor = requestedSelection?.anchor;
        if (!isOysterunSlateRangeValid(editor, resolvedSelection)) {
          if (!fallbackAnchor) return;
          const nearest = nearestVoiceInputPoint(editor, fallbackAnchor);
          resolvedSelection = { anchor: nearest, focus: nearest };
          // P809 #6 (Owner Option A): silent cursor recovery during recording.
        }
        Transforms.select(editor, resolvedSelection);
        routeCLastValidSelectionRef.current = cloneOysterunSlateRange(resolvedSelection);
        const standIn = voiceKeyboardStandIn.current;
        if (standIn) {
          if (standIn.ownerDocument.activeElement !== standIn) {
            releaseComposerKeyboardStandIn(voiceKeyboardStandIn);
            return;
          }
          focusOysterunComposerForTouchWeb(editor, resolvedSelection);
          releaseComposerKeyboardStandIn(voiceKeyboardStandIn);
          const finalSelection = cloneOysterunSlateRange(resolvedSelection);
          window.requestAnimationFrame(() => {
            if (
              !isCurrentComposerDOMLifecycle(composerLifecycleRef.current, lifecycle) ||
              composerLifecycleRef.current.editor !== editor
            ) {
              return;
            }
            const editable = composerEditableRef.current;
            if (!editable?.isConnected || document.activeElement !== editable) return;
            syncOysterunComposerDOMSelection(editor, finalSelection);
            revealOysterunComposerCaret();
          });
          return;
        }
        ReactEditor.focus(editor);
      },
      [editor, roomId]
    );
    const {
      requestFocus: requestVoiceInputFocusAfterCommit,
      clearFocusRequest: clearVoiceInputFocusRequest,
    } = useOysterunVoiceInputCommittedFocus<BaseRange | null>({
      phase: voiceInputPhase,
      transaction: voiceInputTransactionRef.current,
      commitFocus: commitVoiceInputFocus,
    });

    const sendTypingStatus = useTypingStatusUpdater(mx, roomId);

    const handleFiles = useCallback(
      (files: File[]) => {
        const row = draftSessionId && getOysterunSessionDataSnapshot().session_rows.find(
          (entry) => entry.session_id === draftSessionId
        );
        const guardReason =
          row && !row.running
            ? 'session_not_running'
            : getOysterunMatrixRoomId() === roomId && isOysterunCurrentChatReadOnly()
            ? 'chat_read_only'
            : room.currentState.getStateEvents(EventType.RoomTombstone, '')
            ? 'room_tombstone'
            : !room.currentState.maySendMessage(mx.getSafeUserId())
            ? 'cannot_send_message'
            : null;
        if (guardReason) {
          console.warn('[oysterun-media-upload] file selection blocked by room guard', {
            reason: guardReason,
            roomId,
            draftSessionId: draftSessionId || null,
            fileCount: files.length,
          });
          showOysterunShellNotice(
            guardReason === 'session_not_running'
              ? "Can't attach files while this Session is stopped."
              : "Can't attach files to this chat right now.",
            { error: true }
          );
          return;
        }
        setMediaUploadNotice(undefined);
        setUploadBoard(true);
        const fileItems: TUploadItem[] = files.map((selectedFile) => {
          const file = safeFile(selectedFile);
          return {
            file,
            originalFile: file,
            encInfo: undefined,
            metadata: {
              markedAsSpoiler: false,
            },
          };
        });
        setSelectedFiles({
          type: 'PUT',
          item: fileItems,
        });
        // Capture the original atom and client. A native picker can return
        // after a different Session has mounted its composer.
        fileItems.slice().reverse().forEach((item) => {
          routeCDraftUploads.start(item.file, createRouteCDraftTransfer(roomId, item), roomId);
        });
      },
      [draftSessionId, room, roomId, mx, setSelectedFiles]
    );
    const picker = useRef<ReturnType<typeof createRoomFilePicker>>();
    useLayoutEffect(() => {
      if (voiceInputBusy) return undefined;
      const current = createRoomFilePicker(handleFiles);
      picker.current = current;
      return () => {
        picker.current = undefined;
        current.dispose();
      };
    }, [handleFiles, voiceInputBusy]);
    const handlePaste = useFilePasteHandler(handleFiles);
    const dropZoneVisible = useFileDropZone(fileDropContainerRef, handleFiles);
    const [hideStickerBtn, setHideStickerBtn] = useState(document.body.clientWidth < 500);

    const isComposing = useComposingCheck();

    useElementSizeObserver(
      useCallback(() => fileDropContainerRef.current, [fileDropContainerRef]),
      useCallback((width) => setHideStickerBtn(width < 500), [])
    );

    useEffect(() => {
      if (mediaUploadEnabled) {
        setMediaUploadNotice(undefined);
      }
    }, [mediaUploadEnabled]);

    useEffect(() => {
      if (!routeCChatShell || voiceInputVisualFixture) return undefined;
      let disposed = false;
      getOysterunRouteCHostSessionStatus()
        .then((status) => {
          if (!disposed) setVoiceInputAvailable(status.voice_input?.available === true);
        })
        .catch((err: unknown) => {
          if (!disposed) setVoiceInputAvailable(false);
          console.warn('[oysterun-voice-input] status unavailable', err);
        });
      return () => {
        disposed = true;
      };
    }, [routeCChatShell, roomId, voiceInputVisualFixture]);

    const queueNativeTextDraft = useCallback((next: VoiceDraft) => {
      nativeTextDraftRef.current = next;
      nativeTextSaveRef.current = nativeTextSaveRef.current
        .catch(() => {})
        .then(async () => {
          // Keep edits queued for their exact composer even after navigation,
          // but an accepted send must never recreate its cleared checkpoint.
          if (!removedVoiceCapturesRef.current.has(next.captureId))
            await voiceDraftStore.save(next);
        })
        .catch(() => {
          if (nativeTextDraftRef.current?.captureId !== next.captureId) return;
          publishVoiceInputNotice(
            "Your draft couldn't be backed up. Keep the app open so you don't lose your text.",
            false
          );
        });
    }, []);

    // P344: the composer's text is gone (sent or cleared by hand): no native text backup of this composer may
    // come back. The attached backup is marked released without listing first; then every backup the release
    // covers is removed. A failure is reported and stays pending until the next foreground or entry finishes it.
    const releaseNativeComposerText = useCallback(
      (reason: 'sent' | 'cleared') => {
        nativeTextClearRevisionRef.current += 1;
        const releasedAt = new Date().toISOString();
        const attached = nativeTextDraftRef.current;
        const releasedCaptures = new Set(voiceInputDraftRef.current?.capture_ids || []);
        if (attached) releasedCaptures.add(attached.captureId);
        for (const captureId of releasedCaptures) removedVoiceCapturesRef.current.add(captureId);
        nativeTextDraftRef.current = undefined;
        voiceInputDraftRef.current = undefined;
        if (!routeCComposerDraftScope) return;
        const hostIdentity = getOysterunVoiceInputHostIdentity();
        if (!hostIdentity) return;
        const scope = {
          hostIdentity,
          sessionId: routeCComposerDraftScope.hostSessionId,
          roomId: routeCComposerDraftScope.matrixRoomId,
          composerScope: routeCComposerDraftScope.storageKey,
        };
        const warn = (error: unknown) =>
          console.warn(
            `[oysterun-voice-draft] ${reason} composer text cleanup did not finish; it finishes on the next foreground`,
            error
          );
        try {
          markOysterunNativeTextCleanup(scope.composerScope, releasedAt);
        } catch (error) {
          warn(error);
        }
        void nativeTextSaveRef.current
          .catch(() => {})
          .then(async () => {
            if (attached)
              await voiceDraftStore
                .save({
                  ...attached,
                  state: 'released',
                  nativeFileUrl: undefined,
                  textCommit: undefined,
                })
                .catch(warn);
            const rows = await voiceDraftStore.list(scope);
            await Promise.all(
              rows
                .filter(
                  (row) =>
                    isOysterunNativeTextCoveredBy(row, releasedAt) ||
                    (row.state === 'released' && releasedCaptures.has(row.captureId))
                )
                .map((row) => voiceDraftStore.remove(row.captureId))
            );
            finishOysterunNativeTextCleanup(scope.composerScope, releasedAt);
          })
          .catch(warn);
      },
      [routeCComposerDraftScope]
    );

    const clearMsgDraft = useCallback(() => {
      if (typeof composerDraftPersistenceRef !== 'undefined') {
        composerDraftPersistenceRef.current?.invalidate();
      }
      releaseNativeComposerText('sent');
      setMsgDraft([]);
      if (routeCComposerDraftScope) deleteRouteCComposerDraft(routeCComposerDraftScope);
    }, [releaseNativeComposerText, routeCComposerDraftScope, setMsgDraft]);

    const appendVoiceInputTranscript = useCallback(
      (transcript: string) => {
        const normalized = transcript.trim();
        if (!normalized) throw new Error('Voice Input transcription response is empty.');
        const owned = voiceInputSelectionRef.current;
        if (
          !owned ||
          owned.transaction !== voiceInputTransactionRef.current ||
          !isCurrentComposerDOMLifecycle(composerLifecycleRef.current, owned.lifecycle)
        ) {
          throw new Error('Voice Input composer is no longer current.');
        }
        const inserted = owned.owner.insert(normalized);
        if (inserted.recovered) {
          publishVoiceInputNotice('Voice text added to your draft.', true);
        }
        const nextDraft = cloneOysterunMsgDraft(editor.children);
        setMsgDraft(nextDraft);
        // P095 owns the atomic text/capture commit; no text-only write may race it.
        setRouteCComposerPlainText(getOysterunComposerPlainText(nextDraft, isMarkdown));
        return inserted;
      },
      [editor, isMarkdown, routeCComposerDraftScope, setMsgDraft]
    );

    const ensureVoiceInputDraft = useCallback((): RouteCVoiceInputDraft => {
      const existing = voiceInputDraftRef.current;
      if (existing) return existing;
      const created: RouteCVoiceInputDraft = {
        recording_id: createOysterunVoiceInputRecordingId(),
        capture_ids: [],
        next_segment_index: 1,
      };
      voiceInputDraftRef.current = created;
      if (routeCComposerDraftScope) {
        writeRouteCVoiceInputDraft(routeCComposerDraftScope, created, editor.children);
      }
      return created;
    }, [editor, routeCComposerDraftScope]);

    const recoverVoiceInput = useCallback(
      async (explicit = false, restored = false) => {
        const saved = retainedVoiceDraftRef.current;
        if (!saved || removedVoiceCapturesRef.current.has(saved.captureId)) return;
        const lifecycle = composerLifecycleRef.current;
        const transaction = voiceInputTransactionRef.current;
        const current = () =>
          document.visibilityState !== 'hidden' &&
          voiceInputTransactionRef.current === transaction &&
          isCurrentComposerDOMLifecycle(composerLifecycleRef.current, lifecycle) &&
          retainedVoiceDraftRef.current?.captureId === saved.captureId &&
          !removedVoiceCapturesRef.current.has(saved.captureId);
        const joinedPreviousComposer = isVoiceRecoveryOwnedElsewhere(saved.captureId, lifecycle);
        await coalesceVoiceRecovery(
          saved.captureId,
          async () => {
            setVoiceInputPhase('transcribing');
            try {
              await nativeAudioSaveRef.current;
              if (!current()) return;
              let draft = retainedVoiceDraftRef.current || saved;
              let transcript: string | undefined;
              if (!draft.textCommit) {
                const receipt = await getOysterunVoiceReceipt(
                  draft.captureId,
                  draft.sessionId,
                  draft.hostIdentity
                );
                if (!current()) return;
                if (receipt.state === 'released') {
                  await voiceDraftStore.remove(draft.captureId);
                  setRetainedVoice(undefined);
                  setVoiceInputNotice(undefined);
                  return;
                }
                if (receipt.state === 'succeeded') transcript = receipt.result?.transcript;
                else if (
                  ['failed_retryable', 'failed_terminal', 'outcome_unknown'].includes(receipt.state)
                ) {
                  if (!explicit) {
                    draft = {
                      ...draft,
                      state:
                        receipt.state === 'outcome_unknown' ? 'outcome_unknown' : 'provider_failed',
                    };
                    await voiceDraftStore.save(draft);
                    if (!current()) return;
                    setRetainedVoice(draft);
                    const receiptProviderStatus = (
                      receipt.result as { provider_status?: unknown } | undefined
                    )?.provider_status;
                    throw Object.assign(
                      new Error(
                        receipt.result?.error ||
                          'The recording outcome is unknown. Retry to make a new attempt.'
                      ),
                      {
                        data: receipt.result ? { ...receipt.result } : undefined,
                        ...(typeof receiptProviderStatus === 'number'
                          ? { status: receiptProviderStatus >= 500 ? 502 : receiptProviderStatus }
                          : {}),
                      }
                    );
                  }
                  draft = { ...draft, generation: receipt.attempt_generation + 1 };
                } else if (receipt.state === 'provider_started') {
                  draft = { ...draft, state: 'provider_processing' };
                  await voiceDraftStore.save(draft);
                  if (!current()) return;
                  setRetainedVoice(draft);
                  setVoiceInputNotice(undefined);
                  return;
                } else if (!['not_received', 'received'].includes(receipt.state))
                  throw new Error('Recording receipt is unavailable.');
                if (!transcript) {
                  const audio = await voiceDraftStore.audio(draft);
                  if (!current()) return;
                  draft = {
                    ...draft,
                    ...(draft.nativeFileUrl ||
                    typeof Blob === 'undefined' ||
                    !(audio instanceof Blob)
                      ? {}
                      : { audio }),
                    state: 'uploading',
                  };
                  try {
                    await voiceDraftStore.save(draft);
                    if (!current()) return;
                    unsafeVoiceCapturesRef.current.delete(draft.captureId);
                  } catch {
                    if (!current()) return;
                    unsafeVoiceCapturesRef.current.add(draft.captureId);
                    throw new Error(VOICE_DRAFT_UNSAFE_NOTICE);
                  }
                  setRetainedVoice(draft);
                  const result = await transcribeOysterunVoiceInput({
                    audio,
                    captureId: draft.captureId,
                    recordingId: draft.recordingId,
                    segmentIndex: draft.segmentIndex,
                    durationMs: draft.durationMs,
                    audioSha256: draft.audioSha256,
                    expectedSessionId: draft.sessionId,
                    expectedHostIdentity: draft.hostIdentity,
                    attemptGeneration: draft.generation,
                    explicitRetry: explicit && draft.generation > 1,
                  });
                  transcript = result.transcript;
                }
              }
              if (!current()) return;
              const revisionUnchanged =
                JSON.stringify(editor.children) === draft.revision &&
                voiceDraftRevisionRef.current === draft.composerRevision;
              let inserted: ReturnType<VoiceInputSelectionOwner['insert']> | undefined;
              let textCommit = draft.textCommit as
                | {
                    draft: Descendant[];
                    voice: RouteCVoiceInputDraft;
                    transcript?: string;
                    baseRevision?: string;
                  }
                | undefined;
              const previous = voiceInputDraftRef.current;
              const alreadyApplied =
                previous?.capture_ids.includes(draft.captureId) ||
                appliedVoiceCapturesRef.current.has(draft.captureId) ||
                (textCommit &&
                  JSON.stringify(editor.children) === JSON.stringify(textCommit.draft));
              if (!textCommit && alreadyApplied && previous)
                textCommit = { draft: cloneOysterunMsgDraft(editor.children), voice: previous };
              if (!textCommit && !alreadyApplied) {
                if (!voiceInputSelectionRef.current) {
                  const fallback = draft.selection?.anchor || Editor.start(editor, []);
                  const selection = isOysterunSlateRangeValid(editor, draft.selection)
                    ? draft.selection
                    : (() => {
                        const point = nearestVoiceInputPoint(editor, fallback);
                        return { anchor: point, focus: point };
                      })();
                  voiceInputSelectionRef.current = {
                    transaction: voiceInputTransactionRef.current,
                    lifecycle,
                    owner: captureVoiceInputSelection(
                      editor,
                      selection,
                      !isOysterunSlateRangeValid(editor, draft.selection)
                    ),
                  };
                }
                const baseRevision = JSON.stringify(editor.children);
                inserted = appendVoiceInputTranscript(transcript!);
                appliedVoiceCapturesRef.current.add(draft.captureId);
                const voice: RouteCVoiceInputDraft = {
                  recording_id: draft.recordingId,
                  capture_ids: [
                    ...(previous?.recording_id === draft.recordingId ? previous.capture_ids : []),
                    draft.captureId,
                  ],
                  next_segment_index: draft.segmentIndex + 1,
                };
                textCommit = {
                  draft: cloneOysterunMsgDraft(editor.children),
                  voice,
                  transcript,
                  baseRevision,
                };
                draft = { ...draft, textCommit };
                // Publish the checkpoint to pagehide before the asynchronous store commit.
                // Pagehide must write text + applied capture together, or leave original text intact.
                setRetainedVoice(draft);
                await voiceDraftStore.save(draft);
              }
              if (textCommit) {
                if (!alreadyApplied && !appliedVoiceCapturesRef.current.has(draft.captureId)) {
                  // The checkpoint may be restored without opening the keyboard or sending.
                  // If the authored draft changed, insert once into that draft instead of replacing it.
                  if (
                    Editor.string(editor, []).trim() &&
                    JSON.stringify(editor.children) !== (textCommit.baseRevision || draft.revision)
                  ) {
                    const recoveredTranscript =
                      textCommit.transcript ||
                      (
                        await getOysterunVoiceReceipt(
                          draft.captureId,
                          draft.sessionId,
                          draft.hostIdentity
                        )
                      ).result?.transcript;
                    if (!recoveredTranscript)
                      throw new Error('The saved transcript could not be recovered.');
                    inserted = appendVoiceInputTranscript(recoveredTranscript);
                    textCommit = { ...textCommit, draft: cloneOysterunMsgDraft(editor.children) };
                  } else {
                    Editor.withoutNormalizing(editor, () => {
                      for (let index = editor.children.length - 1; index >= 0; index -= 1)
                        Transforms.removeNodes(editor, { at: [index] });
                      Transforms.insertNodes(editor, cloneOysterunMsgDraft(textCommit!.draft), {
                        at: [0],
                      });
                    });
                  }
                  setMsgDraft(cloneOysterunMsgDraft(editor.children));
                  appliedVoiceCapturesRef.current.add(draft.captureId);
                }
                if (!routeCComposerDraftScope) throw new Error('Composer scope is unavailable.');
                // Strict text commit must succeed before audio becomes text-only.
                writeRouteCVoiceInputDraft(
                  routeCComposerDraftScope,
                  textCommit.voice,
                  editor.children,
                  true
                );
                voiceInputDraftRef.current = textCommit.voice;
                const ready: VoiceDraft = {
                  ...draft,
                  state: 'text_ready',
                  audio: undefined,
                  textCommit: oysterunNativeTextCommit(
                    cloneOysterunMsgDraft(editor.children),
                    textCommit.voice
                  ),
                };
                await voiceDraftStore.save(ready);
                if (isOysterunNativeVoiceRuntime()) nativeTextDraftRef.current = ready;
                setRetainedVoice(undefined);
                if (!inserted?.recovered) setVoiceInputNotice(undefined);
                void releaseOysterunVoiceReceipt(
                  draft.captureId,
                  draft.sessionId,
                  draft.hostIdentity
                )
                  .then(() => {
                    if (!isOysterunNativeVoiceRuntime())
                      return voiceDraftStore.remove(draft.captureId);
                    return undefined;
                  })
                  .catch(() => {});
                if (
                  draft.action === 'send' &&
                  revisionUnchanged &&
                  (!restored || voiceAutomaticSendCaptureRef.current === draft.captureId)
                ) {
                  releaseComposerKeyboardStandIn(voiceKeyboardStandIn);
                  lastSubmitNotifiedErrorRef.current = false;
                  if (
                    (await voiceInputSubmitRef.current?.({
                      awaitMessageSend: true,
                      sendSource: 'voice',
                    })) !== true &&
                    !lastSubmitNotifiedErrorRef.current
                  ) {
                    publishVoiceInputNotice('Failed to send message.', false);
                  }
                } else if (!restored && inserted && draft.action === 'append')
                  requestVoiceInputFocusAfterCommit(
                    voiceInputTransactionRef.current,
                    inserted.selection
                  );
                else releaseComposerKeyboardStandIn(voiceKeyboardStandIn);
                voiceAutomaticSendCaptureRef.current = undefined;
              }
            } catch (error) {
              if (!current()) return;
              releaseComposerKeyboardStandIn(voiceKeyboardStandIn);
              const cause =
                error instanceof Error
                  ? oysterunHostPageErrorText(error)
                  : getOysterunVoiceInputErrorNotice(error);
              // P825 H11/H13 (Owner Q2 = A, Approach 1): align copy to actual local-storage state without stacking duplicate suffixes.
              let message: string;
              if (cause === VOICE_DRAFT_UNSAFE_NOTICE || cause === OYSTERUN_TRAFFIC_LIMIT_MESSAGE) {
                message = cause;
              } else if (unsafeVoiceCapturesRef.current.has(saved.captureId)) {
                message = `${cause} This recording isn't saved locally—stay on this page to retry.`;
              } else if (isOysterunNativeVoiceRuntime()) {
                message = saved.nativeFileUrl ? `${cause} Saved in this app.` : cause;
              } else {
                message = `${cause} Saved in this browser.`;
              }
              // P821 H10 & P869: notify directly on manual recording/retry failures without re-firing
              // on background automatic recovery passes; route retained-draft voice_input_unavailable
              // to the composer-local notice without calling showOysterunShellNotice.
              publishVoiceInputNotice(message, false, explicit || !restored, {
                captureId: saved.captureId,
                error,
                cause,
                explicit,
                restored,
                fromVoiceRecovery: true,
              });
            } finally {
              if (isCurrentComposerDOMLifecycle(composerLifecycleRef.current, lifecycle)) {
                if (!retainedVoiceDraftRef.current) {
                  voiceInputSelectionRef.current?.owner.dispose();
                  voiceInputSelectionRef.current = undefined;
                }
                setVoiceInputPhase('idle');
              }
            }
          },
          lifecycle
        );
        if (joinedPreviousComposer && current()) await recoverVoiceRef.current?.(explicit, true);
      },
      [
        editor,
        appendVoiceInputTranscript,
        routeCComposerDraftScope,
        requestVoiceInputFocusAfterCommit,
        setMsgDraft,
      ]
    );
    recoverVoiceRef.current = recoverVoiceInput;

    const removeRetainedVoiceInput = async () => {
      const draft = retainedVoiceDraftRef.current;
      if (!draft || removedVoiceCapturesRef.current.has(draft.captureId)) return;
      removedVoiceCapturesRef.current.add(draft.captureId);
      voiceAutomaticSendCaptureRef.current = undefined;
      voiceInputTransactionRef.current += 1;
      voiceInputSelectionRef.current?.owner.dispose();
      voiceInputSelectionRef.current = undefined;
      try {
        if (unsafeVoiceCapturesRef.current.has(draft.captureId))
          await voiceDraftStore.discardUnsaved(draft);
        else
          await voiceDraftStore.save({
            ...draft,
            state: 'released',
            audio: undefined,
            textCommit: undefined,
          });
        unsafeVoiceCapturesRef.current.delete(draft.captureId);
        setRetainedVoice(undefined);
        setVoiceInputNotice(undefined);
        setVoiceInputPhase('idle');
        void releaseOysterunVoiceReceipt(draft.captureId, draft.sessionId, draft.hostIdentity)
          .then(() => voiceDraftStore.remove(draft.captureId))
          .catch(() => {});
      } catch {
        removedVoiceCapturesRef.current.delete(draft.captureId);
        publishVoiceInputNotice('Could not remove the saved recording. Retry removal.', false);
      }
    };

    useEffect(() => {
      if (!routeCComposerDraftScope) return undefined;
      let active = true;
      const restore = async () => {
        const clearRevision = nativeTextClearRevisionRef.current;
        const contentRevision = voiceDraftRevisionRef.current;
        const hostIdentity = getOysterunVoiceInputHostIdentity();
        if (!hostIdentity || !active) return;
        try {
          await nativeTextSaveRef.current;
          const listed = await voiceDraftStore.list({
            hostIdentity,
            sessionId: routeCComposerDraftScope.hostSessionId,
            roomId: routeCComposerDraftScope.matrixRoomId,
            composerScope: routeCComposerDraftScope.storageKey,
          });
          if (!active || nativeTextClearRevisionRef.current !== clearRevision) return;
          // P344: first finish a cleanup still pending from a send or manual clear (until then nothing is put
          // back), then drop backups written before this version that this origin's composer record does not own
          // (D1-A). A failure stops here: no text is restored.
          const removed = new Set<string>();
          const pendingBefore =
            readOysterunNativeTextCleanups()[routeCComposerDraftScope.storageKey];
          const covered = pendingBefore
            ? listed.filter((row) => isOysterunNativeTextCoveredBy(row, pendingBefore))
            : [];
          const ownedCaptures = new Set(voiceInputDraftRef.current?.capture_ids || []);
          const legacy = isOysterunNativeVoiceRuntime()
            ? listed.filter(
                (row) =>
                  row.state === 'text_ready' &&
                  !isOysterunCurrentNativeText(row) &&
                  !ownedCaptures.has(row.captureId) &&
                  !covered.includes(row)
              )
            : [];
          await Promise.all(
            [...covered, ...legacy].map(async (row) => {
              await voiceDraftStore.remove(row.captureId);
              removed.add(row.captureId);
            })
          );
          if (pendingBefore)
            finishOysterunNativeTextCleanup(routeCComposerDraftScope.storageKey, pendingBefore);
          if (!active || nativeTextClearRevisionRef.current !== clearRevision) return;
          const rows = listed.filter((row) => !removed.has(row.captureId));
          for (const row of rows.filter((row) => ['released', 'text_ready'].includes(row.state)))
            void releaseOysterunVoiceReceipt(row.captureId, row.sessionId, row.hostIdentity)
              .then(() => {
                if (row.state === 'released' || !isOysterunNativeVoiceRuntime())
                  return voiceDraftStore.remove(row.captureId);
                return undefined;
              })
              .catch(() => {});
          const audio = rows.find((row) => !['text_ready', 'released'].includes(row.state));
          if (audio && !retainedVoiceDraftRef.current) {
            if (isOysterunNativeVoiceRuntime() && !Editor.string(editor, []).trim()) {
              const authored = JSON.parse(audio.composerDraft || audio.revision) as Descendant[];
              if (Array.isArray(authored) && authored.length) {
                Editor.withoutNormalizing(editor, () => {
                  for (let index = editor.children.length - 1; index >= 0; index -= 1)
                    Transforms.removeNodes(editor, { at: [index] });
                  Transforms.insertNodes(editor, cloneOysterunMsgDraft(authored), { at: [0] });
                });
                setMsgDraft(cloneOysterunMsgDraft(editor.children));
              }
            }
            const validPosition = isOysterunSlateRangeValid(editor, audio.selection);
            const point = nearestVoiceInputPoint(
              editor,
              audio.selection?.anchor || Editor.start(editor, [])
            );
            voiceInputSelectionRef.current = {
              transaction: voiceInputTransactionRef.current,
              lifecycle: composerLifecycleRef.current,
              owner: captureVoiceInputSelection(
                editor,
                validPosition ? audio.selection : { anchor: point, focus: point },
                !validPosition
              ),
            };
            setRetainedVoice(audio);
            await recoverVoiceRef.current?.(false, true);
          } else if (retainedVoiceDraftRef.current) await recoverVoiceRef.current?.(false, true);
          else if (isOysterunNativeVoiceRuntime()) {
            const textRows = rows.filter((row) => row.state === 'text_ready');
            const localVoice = voiceInputDraftRef.current;
            const matchingText = localVoice
              ? textRows.filter((row) => localVoice.capture_ids.includes(row.captureId)).at(-1)
              : textRows.at(-1);
            const nativeText =
              nativeTextDraftRef.current?.captureId === matchingText?.captureId
                ? nativeTextDraftRef.current
                : matchingText;
            const text = nativeText?.textCommit as
              | { draft: Descendant[]; voice: RouteCVoiceInputDraft }
              | undefined;
            if (nativeText && text) {
              // Attach ownership even when same-origin storage has already populated
              // the editor. Only a still-untouched empty editor takes native text.
              if (
                !Editor.string(editor, []).trim() &&
                voiceDraftRevisionRef.current === contentRevision
              ) {
                Editor.withoutNormalizing(editor, () => {
                  for (let index = editor.children.length - 1; index >= 0; index -= 1)
                    Transforms.removeNodes(editor, { at: [index] });
                  Transforms.insertNodes(editor, cloneOysterunMsgDraft(text.draft), { at: [0] });
                });
                setMsgDraft(cloneOysterunMsgDraft(editor.children));
              }
              voiceInputDraftRef.current ||= text.voice;
              queueNativeTextDraft({
                ...nativeText,
                nativeFileUrl: undefined,
                textCommit: oysterunNativeTextCommit(
                  cloneOysterunMsgDraft(editor.children),
                  voiceInputDraftRef.current
                ),
              });
            }
          }
        } catch (error) {
          if (active) {
            publishVoiceInputNotice(
              error instanceof Error
                ? oysterunHostPageErrorText(error)
                : "We couldn't read this saved recording. Please record again.",
              false,
              false
            );
          }
        }
      };
      const visible = () => {
        if (document.visibilityState === 'visible') void restore();
      };
      void restore();
      window.addEventListener('online', restore);
      document.addEventListener('visibilitychange', visible);
      const unsubscribe = subscribeManagedHostConnectionStatus((status) => {
        if (status?.connection_state === 'connected') void restore();
      });
      const app = App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) void restore();
      });
      return () => {
        active = false;
        window.removeEventListener('online', restore);
        document.removeEventListener('visibilitychange', visible);
        unsubscribe();
        void app.then((handle) => handle.remove());
      };
    }, [editor, queueNativeTextDraft, routeCComposerDraftScope, setMsgDraft]);

    const finalizeVoiceInput = useCallback(
      async (action: OysterunVoiceInputCompletionAction, reason: OysterunVoiceInputStopReason) => {
        const recording = voiceInputRecordingRef.current;
        if (!recording) return;
        voiceInputRecordingRef.current = null;
        if (voiceInputTimerRef.current !== undefined) {
          window.clearTimeout(voiceInputTimerRef.current);
          voiceInputTimerRef.current = undefined;
        }
        const owned = voiceInputSelectionRef.current;
        if (
          !owned ||
          !isCurrentComposerDOMLifecycle(composerLifecycleRef.current, owned.lifecycle)
        ) {
          recording.cancel();
          return;
        }
        if (action === 'append' && reason === 'user')
          holdKeyboardForComposer(voiceKeyboardStandIn, composerEditableRef.current);
        const heldKeyboard = voiceKeyboardStandIn.current;
        if (reason === 'duration_limit') {
          publishVoiceInputNotice('10-minute recording limit reached. Transcribing now…', true);
        } else if (reason === 'size_limit') {
          publishVoiceInputNotice('Recording size limit reached. Transcribing now…', true);
        }
        setVoiceInputPhase('transcribing');
        try {
          const hostIdentity = getOysterunVoiceInputHostIdentity();
          if (!hostIdentity || !routeCComposerDraftScope)
            throw new Error('The registered recording scope is unavailable.');
          const voice = ensureVoiceInputDraft();
          const metadata = {
            version: 1,
            hostIdentity,
            sessionId: routeCComposerDraftScope.hostSessionId,
            roomId: routeCComposerDraftScope.matrixRoomId,
            composerScope: routeCComposerDraftScope.storageKey,
            captureId: createOysterunVoiceInputRecordingId(),
            recordingId: voice.recording_id,
            segmentIndex: voice.next_segment_index,
            generation: 1,
            state: 'saved_local',
            action,
            revision: JSON.stringify(editor.children),
            composerDraft: JSON.stringify(editor.children),
            composerRevision: voiceDraftRevisionRef.current,
            selection: owned.owner.snapshot(),
            createdAt: new Date().toISOString(),
          };
          const { audio, durationMs, audioSha256, nativeFileUrl, nativeSize, nativeMimeType } =
            await recording.stop(metadata);
          if (!audio && !nativeFileUrl) throw new Error('The recording is empty.');
          const draft: VoiceDraft = {
            ...metadata,
            version: 1,
            state: 'saved_local',
            action,
            durationMs: Math.min(durationMs, OYSTERUN_VOICE_INPUT_MAX_DURATION_MS),
            size: audio?.size ?? nativeSize ?? 0,
            mimeType: audio?.type ?? nativeMimeType ?? recording.mimeType,
            audioSha256: audioSha256 || (await sha256OysterunBlob(audio!)),
            audio,
            nativeFileUrl,
          };
          voiceAutomaticSendCaptureRef.current = action === 'send' ? draft.captureId : undefined;
          setRetainedVoice(draft);
          try {
            await voiceDraftStore.save(draft);
          } catch {
            unsafeVoiceCapturesRef.current.add(draft.captureId);
            throw new Error(VOICE_DRAFT_UNSAFE_NOTICE);
          }
          await recoverVoiceInput(false, false);
        } catch (error) {
          if (voiceKeyboardStandIn.current === heldKeyboard)
            releaseComposerKeyboardStandIn(voiceKeyboardStandIn);
          publishVoiceInputNotice(
            error instanceof Error
              ? oysterunHostPageErrorText(error)
              : getOysterunVoiceInputErrorNotice(error),
            false
          );
          setVoiceInputPhase('idle');
        }
      },
      [editor, ensureVoiceInputDraft, routeCComposerDraftScope, recoverVoiceInput]
    );
    voiceInputFinalizeRef.current = (action, reason) => {
      finalizeVoiceInput(action, reason);
    };

    const startVoiceInput = useCallback(async () => {
      if (!voiceInputAvailable || voiceInputBusy || retainedVoiceDraftRef.current) return;
      let storageWarning: string | undefined;
      try {
        storageWarning = await prepareVoiceDraftStorage();
      } catch (error) {
        publishVoiceInputNotice(
          error instanceof Error
            ? oysterunHostPageErrorText(error)
            : VOICE_DRAFT_PRE_RECORD_STORAGE_UNAVAILABLE_NOTICE,
          false
        );
        return;
      }
      const transaction = voiceInputTransactionRef.current + 1;
      voiceInputTransactionRef.current = transaction;
      clearVoiceInputFocusRequest();
      voiceInputSelectionRef.current?.owner.dispose();
      const lifecycle = composerLifecycleRef.current;
      if (!isCurrentComposerDOMLifecycle(lifecycle, lifecycle)) return;
      const owned = {
        transaction,
        lifecycle,
        owner: captureVoiceInputSelection(
          editor,
          isOysterunSlateRangeValid(editor, editor.selection)
            ? editor.selection
            : routeCLastValidSelectionRef.current
        ),
      };
      voiceInputSelectionRef.current = owned;
      publishVoiceInputNotice(storageWarning, !!storageWarning);
      setVoiceInputPhase('requesting');
      try {
        const recording = await startOysterunVoiceRecording({
          onSizeLimit: () => {
            if (
              voiceInputTransactionRef.current === transaction &&
              voiceInputSelectionRef.current === owned
            ) {
              voiceInputFinalizeRef.current?.('append', 'size_limit');
            }
          },
        });
        if (
          voiceInputTransactionRef.current !== transaction ||
          !isCurrentComposerDOMLifecycle(composerLifecycleRef.current, lifecycle)
        ) {
          owned.owner.dispose();
          recording.cancel();
          return;
        }
        voiceInputRecordingRef.current = recording;
        setVoiceInputPhase('recording');
        voiceInputTimerRef.current = window.setTimeout(() => {
          if (
            voiceInputTransactionRef.current === transaction &&
            voiceInputSelectionRef.current === owned
          ) {
            voiceInputFinalizeRef.current?.('append', 'duration_limit');
          }
        }, OYSTERUN_VOICE_INPUT_MAX_DURATION_MS);
      } catch (err) {
        owned.owner.dispose();
        if (
          voiceInputTransactionRef.current !== transaction ||
          !isCurrentComposerDOMLifecycle(composerLifecycleRef.current, lifecycle)
        )
          return;
        voiceInputSelectionRef.current = undefined;
        console.error(
          '[oysterun-voice-input] microphone start failed',
          getOysterunVoiceInputErrorDiagnostic(err)
        );
        publishVoiceInputNotice(getOysterunVoiceInputErrorNotice(err), false);
        setVoiceInputPhase('idle');
      }
    }, [clearVoiceInputFocusRequest, editor, voiceInputAvailable, voiceInputBusy]);

    const cancelVoiceInput = useCallback(() => {
      releaseComposerKeyboardStandIn(voiceKeyboardStandIn);
      voiceAutomaticSendCaptureRef.current = undefined;
      voiceInputTransactionRef.current += 1;
      voiceInputSelectionRef.current?.owner.dispose();
      voiceInputSelectionRef.current = undefined;
      clearVoiceInputFocusRequest();
      if (voiceInputTimerRef.current !== undefined) {
        window.clearTimeout(voiceInputTimerRef.current);
        voiceInputTimerRef.current = undefined;
      }
      voiceInputRecordingRef.current?.cancel();
      voiceInputRecordingRef.current = null;
      setVoiceInputNotice(undefined);
      setVoiceInputPhase('idle');
    }, [clearVoiceInputFocusRequest]);

    useEffect(() => {
      setVoiceInputPhase('idle');
      setVoiceInputNotice(undefined);
      setVoiceInputNoticeInformational(false);
      clearVoiceInputFocusRequest();
      return () => {
        releaseComposerKeyboardStandIn(voiceKeyboardStandIn);
        voiceInputTransactionRef.current += 1;
        voiceInputSelectionRef.current?.owner.dispose();
        voiceInputSelectionRef.current = undefined;
        if (voiceInputTimerRef.current !== undefined) {
          window.clearTimeout(voiceInputTimerRef.current);
        }
        voiceInputRecordingRef.current?.cancel();
        voiceInputRecordingRef.current = null;
      };
    }, [clearVoiceInputFocusRequest, editor, roomId]);

    useEffect(() => {
      const cancelHidden = () => {
        if (document.visibilityState === 'hidden') cancelVoiceInput();
      };
      const cancelPage = () => cancelVoiceInput();
      document.addEventListener('visibilitychange', cancelHidden);
      window.addEventListener('pagehide', cancelPage);
      return () => {
        document.removeEventListener('visibilitychange', cancelHidden);
        window.removeEventListener('pagehide', cancelPage);
      };
    }, [cancelVoiceInput]);

    useEffect(() => {
      if (draftInsertedKeyRef.current === msgDraftKey) return;
      draftInsertedKeyRef.current = msgDraftKey;
      const persistedRouteCDraft = routeCComposerDraftScope
        ? readRouteCComposerDraft(routeCComposerDraftScope)
        : [];
      const draftToInsert = hasOysterunMsgDraft(msgDraft) ? msgDraft : persistedRouteCDraft;
      if (!hasOysterunMsgDraft(draftToInsert)) return;
      const clonedDraft = cloneOysterunMsgDraft(draftToInsert);
      Transforms.insertFragment(editor, clonedDraft);
      if (!hasOysterunMsgDraft(msgDraft)) {
        setMsgDraft(clonedDraft);
      }
    }, [editor, msgDraft, msgDraftKey, routeCComposerDraftScope, setMsgDraft]);

    useEffect(() => {
      const insertPath = consumeOysterunRouteCInsertPathQuery();
      if (!insertPath) return;
      const consumedKey = `${roomId}:${insertPath}`;
      if (routeCInsertPathConsumedRef.current === consumedKey) return;
      routeCInsertPathConsumedRef.current = consumedKey;

      const editorWasEmpty = isEmptyEditor(editor);
      const insertTarget = editorWasEmpty ? Editor.start(editor, []) : Editor.end(editor, []);
      const separator = editorWasEmpty ? '' : getOysterunRouteCPathInsertSeparator(editor);
      // P523: the path is its own undo step, not merged into the draft restored just before it.
      HistoryEditor.withNewBatch(editor, () => {
        Transforms.select(editor, insertTarget);
        insertOysterunComposerText(editor, `${separator}${formatOysterunComposerInsertion(insertPath)}`);
      });
      ReactEditor.focus(editor);
    }, [editor, location.search, roomId]);

    const composerDraftPersistenceRef = useRef<DraftPersistenceController | null>(null);
    useEffect(() => {
      const persistCurrentDraft = () => {
        if (!isEmptyEditor(editor)) {
          const parsedDraft = cloneOysterunMsgDraft(editor.children);
          setMsgDraft(parsedDraft);
          if (routeCComposerDraftScope) {
            const checkpoint = retainedVoiceDraftRef.current?.textCommit as
              | { voice: RouteCVoiceInputDraft; draft: Descendant[] }
              | undefined;
            const checkpointCapture = retainedVoiceDraftRef.current?.captureId;
            if (
              checkpoint &&
              checkpointCapture &&
              (appliedVoiceCapturesRef.current.has(checkpointCapture) ||
                JSON.stringify(parsedDraft) === JSON.stringify(checkpoint.draft))
            ) {
              try {
                writeRouteCVoiceInputDraft(
                  routeCComposerDraftScope,
                  checkpoint.voice,
                  parsedDraft,
                  true
                );
              } catch {
                /* Keep durable audio/checkpoint; never save inserted text without its capture identity. */
              }
            } else writeRouteCComposerDraft(routeCComposerDraftScope, parsedDraft);
          }
          return;
        }
        setMsgDraft([]);
        voiceInputDraftRef.current = undefined;
        if (routeCComposerDraftScope) {
          deleteRouteCComposerDraft(routeCComposerDraftScope);
        }
      };
      const draftController = createDraftPersistenceController(
        {
          getSnapshot: () => null,
          save: () => {
            persistCurrentDraft();
          },
        },
        { debounceMs: 500, retryDelaysMs: [] }
      );
      composerDraftPersistenceRef.current = draftController;
      const handlePageHide = () => {
        draftController.invalidate();
        persistCurrentDraft();
      };
      const handleVisibilityChange = () => {
        if (document.visibilityState === 'hidden') {
          void draftController.flush({ force: true });
        }
      };
      window.addEventListener('pagehide', handlePageHide);
      document.addEventListener('visibilitychange', handleVisibilityChange);
      return () => {
        window.removeEventListener('pagehide', handlePageHide);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        draftController.dispose();
        if (composerDraftPersistenceRef.current === draftController) {
          composerDraftPersistenceRef.current = null;
        }
        persistCurrentDraft();
        resetEditor(editor);
        resetEditorHistory(editor);
      };
    }, [msgDraftKey, routeCComposerDraftScope, editor, setMsgDraft]);

    useEffect(() => {
      setRouteCComposerPlainText(getOysterunComposerPlainText(editor.children, isMarkdown));
    }, [editor, isMarkdown]);

    const handleFileMetadata = useCallback(
      (fileItem: TUploadItem, metadata: TUploadMetadata) => {
        setSelectedFiles({
          type: 'REPLACE',
          item: fileItem,
          replacement: { ...fileItem, metadata },
        });
      },
      [setSelectedFiles]
    );

    useLayoutEffect(() => {
      routeCDraftClients.set(roomId, mx);
      routeCDraftUploads.wake();
    }, [mx, roomId]);

    useEffect(() => {
      const wake = () => routeCDraftUploads.wake();
      const visible = () => {
        if (document.visibilityState === 'visible') wake();
      };
      window.addEventListener('online', wake);
      document.addEventListener('visibilitychange', visible);
      let connected = true;
      const unsubscribe = subscribeManagedHostConnectionStatus((status) => {
        const wasConnected = connected;
        connected = status?.connection_state === 'connected';
        if (connected && !wasConnected) wake();
      });
      const app = App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) wake();
      });
      return () => {
        window.removeEventListener('online', wake);
        document.removeEventListener('visibilitychange', visible);
        unsubscribe();
        void app.then((handle) => handle.remove());
      };
    }, []);

    const handleRemoveUpload = useCallback(
      (upload: TUploadContent | TUploadContent[]) => {
        const uploads = Array.isArray(upload) ? upload : [upload];
        uploads.forEach((u) => routeCDraftUploads.remove(u));
        setSelectedFiles({
          type: 'DELETE',
          item: selectedFiles.filter((f) => uploads.find((u) => u === f.file)),
        });
        uploads.forEach((u) => roomUploadAtomFamily.remove(u));
      },
      [setSelectedFiles, selectedFiles]
    );

    const handleCancelUpload = (uploads: Upload[]) => {
      uploads.forEach((upload) => {
        if (upload.status === UploadStatus.Loading) {
          cancelContentUpload(mx, upload.promise);
        }
      });
      handleRemoveUpload(uploads.map((upload) => upload.file));
    };

    const submit = useCallback(
      async (options?: RouteCSubmitOptions) => {
        if (retainedVoiceDraftRef.current || routeCMediaAwaitingUpload || awaitingSession) return false;
        // P641: a pasted or typed /oysterun_<module>_skill is sent as if its / menu row had been picked, when the
        // menu would offer that row (the provider's Oysterun skills installed and Oysterun-managed). A terminal
        // command (`!...`) is left as typed.
        const productSkillRoot = routeCChatShell ? getOysterunBootstrappedProductSkillRoot() : undefined;
        if (
          productSkillRoot &&
          !toPlainText(editor.children, false).trim().startsWith('!') &&
          hasOysterunSkillSlashCommand(editor)
        ) {
          const skillStatus = await getOysterunRouteCProviderSkillStatus().catch((err) => {
            console.warn('[oysterun-routec] skill status read failed; skill command sent as typed', err);
            return null;
          });
          if (
            skillStatus?.provider_supported !== false &&
            skillStatus?.installed &&
            skillStatus.ownership_marker_valid
          ) {
            replaceOysterunSkillSlashCommands(editor, productSkillRoot);
          }
        }
        const commandName = getBeginCommand(editor);
        const markdownEscapeRemoved = hasMarkdownEscapeSequences(editor.children, isMarkdown);
        let plainText = toPlainText(editor.children, isMarkdown).trim();
        // P499: the text as typed (escapes kept) and as sent, to record the removed escapes.
        const unescapedPlainText = plainText;
        const markdownEscapeSource = markdownEscapeRemoved
          ? toPlainText(editor.children, false).trim()
          : undefined;
        let customHtml = trimCustomHtml(
          toMatrixCustomHTML(editor.children, {
            allowTextFormatting: true,
            allowBlockMarkdown: isMarkdown,
            allowInlineMarkdown: isMarkdown,
          })
        );
        let msgType = MsgType.Text;
        const voiceInputCorrelation = voiceInputCorrelationFromDraft(voiceInputDraftRef.current);
        const routeCLocalSkillInstallText = hasOysterunHostSessionRoute()
          ? getOysterunRouteCLocalSkillInstallComposerText(plainText, commandName)
          : undefined;
        if (routeCLocalSkillInstallText) {
          plainText = routeCLocalSkillInstallText;
          customHtml = routeCLocalSkillInstallText;
        }

        if (hasOysterunHostSessionRoute() && isOysterunBangBangInterruptCommand(plainText)) {
          if (routeCInterruptInFlight) return false;
          setRouteCInterruptInFlight(true);
          resetEditor(editor);
          resetEditorHistory(editor);
          setRouteCComposerPlainText('');
          clearMsgDraft();
          setReplyDraft(undefined);
          sendTypingStatus(false);
          interruptOysterunHostSession({
            matrixRoomId: roomId,
            command: plainText,
          })
            .catch((err: unknown) => {
              console.error('[oysterun-routec] !! interrupt request failed', err);
            })
            .finally(() => setRouteCInterruptInFlight(false));
          return true;
        }

        if (hasOysterunHostSessionRoute() && plainText === '!') {
          return false;
        }

        if (hasOysterunHostSessionRoute() && isOysterunRouteCLegacyStopLoopCommand(plainText)) {
          setRouteCLoopCliStatus({
            state: 'info',
            message: OYSTERUN_LEGACY_STOPLOOP_DEMOTED_MESSAGE,
          });
          sendTypingStatus(false);
          return false;
        }

        const terminalCommand = hasOysterunHostSessionRoute()
          ? getOysterunSingleBangTerminalCommand(plainText)
          : undefined;
        if (terminalCommand) {
          const submittedCommand = `!${terminalCommand}`;
          const requestRevision = ++terminalRequestRevisionRef.current;
          const requestId = `${roomId}:${requestRevision}`;
          resetEditor(editor);
          resetEditorHistory(editor);
          setRouteCComposerPlainText('');
          clearMsgDraft();
          setReplyDraft(undefined);
          sendTypingStatus(false);
          resolveOysterunShellNotice(`terminal-command-error:${roomId}`);
          beginOysterunOptimisticTerminal({ requestId, roomId, command: terminalCommand });
          runOysterunHostTerminalCommand({
            matrixRoomId: roomId,
            command: terminalCommand,
          })
            .then((response) =>
              acceptOysterunOptimisticTerminal(
                requestId,
                {
                  roomId,
                  execId: response.terminal_exec_id,
                },
                undefined,
                (message) => {
                  if (terminalRequestRevisionRef.current !== requestRevision) return;
                  showOysterunShellNotice(message, {
                    error: true,
                    dedupeKey: `terminal-command-error:${roomId}`,
                  });
                }
              )
            )
            .catch((err: unknown) => {
              console.error('[oysterun-routec] ! terminal command request failed', err);
              const isLatestRequest = terminalRequestRevisionRef.current === requestRevision;
              const composerHasNewText = Boolean(
                getOysterunComposerPlainText(editor.children, isMarkdown).trim()
              );
              const sameComposer =
                composerLifecycleRef.current.active && getOysterunMatrixRoomId() === roomId;
              const restoredToDraft = isLatestRequest && sameComposer && !composerHasNewText;
              if (restoredToDraft) {
                terminalErrorRestoreTextRef.current = submittedCommand;
                Transforms.insertText(editor, submittedCommand, { at: Editor.start(editor, []) });
                const restoredDraft = cloneOysterunMsgDraft(editor.children);
                setMsgDraft(restoredDraft);
                setRouteCComposerPlainText(submittedCommand);
              }
              const baseAction = restoredToDraft
                ? "Couldn't run that command"
                : `Couldn't run "${terminalCommand}"`;
              const formatted = oysterunHostActionErrorText(baseAction, err, { isUpload: false });
              // P821 H10 (Tweak 6b = A): honest error cause + next step without unsubstantiated side-effect claims.
              const message =
                formatted === OYSTERUN_TRAFFIC_LIMIT_MESSAGE
                  ? formatted
                  : restoredToDraft
                  ? `${formatted} It was restored to your draft.`
                  : sameComposer && composerHasNewText
                  ? `${formatted} Your newer draft was kept.`
                  : formatted;
              failOysterunOptimisticTerminal(requestId, message);
              if (isLatestRequest) {
                showOysterunShellNotice(message, {
                  error: true,
                  dedupeKey: `terminal-command-error:${roomId}`,
                });
              }
            });
          return true;
        }

        if (selectedFiles.length > 0) {
          const orderedFiles = Array.from(selectedFiles).reverse();
          const pendingToken = routeCChatShell
            ? beginRouteCSendPending(
                `media:${roomId}:${orderedFiles
                  .map(routeCUploadPendingIdentity)
                  .join('|')}:${plainText}`
              )
            : null;
          if (routeCChatShell && !pendingToken) {
            // P809 #1 (Owner Option A): silently ignore duplicate staged media send while send is in flight.
            sendTypingStatus(false);
            return false;
          }
          setRouteCLoopCliStatus(undefined);
          sendTypingStatus(false);
          const sendUploadedFiles = async (transfers: RouteCDraftUploadResult[]) => {
            const uploadedFiles: RouteCStagedMediaUpload[] = [];
            for (const [attachmentIndex, fileItem] of orderedFiles.entries()) {
              uploadedFiles.push(
                await buildRouteCStagedMediaUpload({
                  fileItem,
                  transfer: transfers[attachmentIndex],
                  caption: plainText,
                  attachmentIndex,
                })
              );
            }
            const content = withOysterunVoiceInputCorrelation(
              uploadedFiles.length > 1
                ? buildRouteCMultiMediaProductMessageContent({
                    uploads: uploadedFiles,
                    caption: plainText,
                  })
                : buildRouteCStagedMediaMessageContent({ upload: uploadedFiles[0] }),
              voiceInputCorrelation
            );
            // Owner walk 2026-11-08: the agent's typing status follows a media message the way it
            // follows a text message (the same optimistic signal wakes the lifecycle poll).
            const optimisticClientRequestId = pendingToken?.clientRequestId;
            if (optimisticClientRequestId) {
              notifyOysterunRouteCOptimisticProviderResponding({
                status: 'accepted',
                roomId,
                clientRequestId: optimisticClientRequestId,
              });
            }
            const response: any = await sendOysterunMatrixMessage(mx, roomId, content as any, {
              clientRequestId: pendingToken?.clientRequestId,
              sendSource: options?.sendSource,
              enterDecision: options?.enterDecision,
            });
            if (optimisticClientRequestId) {
              notifyOysterunRouteCOptimisticProviderResponding({
                status: 'accepted',
                roomId,
                clientRequestId: optimisticClientRequestId,
                eventId: typeof response?.event_id === 'string' ? response.event_id : null,
              });
            }
          };
          try {
            if (!(await readDraftSessionReady())) {
              setReadySessionId(undefined);
              return false;
            }
            const transfers = orderedFiles.map((item) => {
              const state = routeCDraftUploads.get(item.file);
              if (state?.status !== 'uploaded') throw new Error('Media upload is not finished.');
              return state.result;
            });
            try {
              await sendUploadedFiles(transfers);
            } catch (err) {
              // The Host removes unsent uploads after 24 hours: upload again and send once more.
              if ((err as { errcode?: string })?.errcode !== 'M_NOT_FOUND') throw err;
              publishMediaUploadNotice(
                orderedFiles.length > 1
                  ? `Uploading ${orderedFiles.length} files…`
                  : 'Uploading your file…',
                false
              );
              const uploadedAgain: RouteCDraftUploadResult[] = [];
              for (const item of orderedFiles) {
                uploadedAgain.push(await routeCDraftUploads.uploadAgain(item.file));
              }
              await sendUploadedFiles(uploadedAgain);
            }
            selectedFiles.forEach((item) => routeCDraftUploads.forget(item.file));
            selectedFiles.forEach((item) => roomUploadAtomFamily.remove(item.file));
            setSelectedFiles({
              type: 'DELETE',
              item: selectedFiles,
            });
            resetEditor(editor);
            resetEditorHistory(editor);
            setRouteCComposerPlainText('');
            clearMsgDraft();
            setReplyDraft(undefined);
            setMediaUploadNoticeError(false);
            setMediaUploadNotice(undefined);
            return true;
          } catch (err) {
            const rawMessage = err instanceof Error ? err.message : String(err);
            if (pendingToken?.clientRequestId) {
              notifyOysterunRouteCOptimisticProviderResponding({
                status: 'failed',
                roomId,
                clientRequestId: pendingToken.clientRequestId,
                reason: rawMessage,
              });
            }
            const attachmentErrorMessage = oysterunHostActionErrorText(
              "Couldn't send the attachment",
              err,
              { isUpload: true }
            );
            lastSubmitNotifiedErrorRef.current = true;
            publishMediaUploadNotice(attachmentErrorMessage, true);
            console.error('[oysterun-routec] staged media send failed', err);
            return false;
          } finally {
            finishRouteCSendPending(pendingToken);
          }
        }

        const routeCProviderSlashCommand =
          hasOysterunHostSessionRoute() && commandName && !commands[commandName as Command];
        if (commandName && !routeCProviderSlashCommand) {
          plainText = trimCommand(commandName, plainText);
          customHtml = trimCommand(commandName, customHtml);
        }
        if (commandName === Command.Me) {
          msgType = MsgType.Emote;
        } else if (commandName === Command.Notice) {
          msgType = MsgType.Notice;
        } else if (commandName === Command.Shrug) {
          plainText = `${SHRUG} ${plainText}`;
          customHtml = `${SHRUG} ${customHtml}`;
        } else if (commandName === Command.TableFlip) {
          plainText = `${TABLEFLIP} ${plainText}`;
          customHtml = `${TABLEFLIP} ${customHtml}`;
        } else if (commandName === Command.UnFlip) {
          plainText = `${UNFLIP} ${plainText}`;
          customHtml = `${UNFLIP} ${customHtml}`;
        } else if (commandName && !routeCProviderSlashCommand) {
          const commandContent = commands[commandName as Command];
          if (commandContent) {
            commandContent.exe(plainText);
          }
          resetEditor(editor);
          resetEditorHistory(editor);
          setRouteCComposerPlainText('');
          sendTypingStatus(false);
          return true;
        }

        if (plainText === '') return false;

        resolveOysterunShellNotice(`terminal-command-error:${roomId}`);
        setRouteCLoopCliStatus(undefined);

        const body = plainText;
        const formattedBody = customHtml;
        const mentionData = getMentions(mx, roomId, editor);

        const content: IContent = {
          msgtype: msgType,
          body,
        };

        if (replyDraft && replyDraft.userId !== mx.getUserId()) {
          mentionData.users.add(replyDraft.userId);
        }

        const mMentions = getMentionContent(Array.from(mentionData.users), mentionData.room);
        content['m.mentions'] = mMentions;

        // P499: only when `body` is exactly the unescaped composer text (no command rewrote it).
        const markdownEscapeOffsets =
          markdownEscapeSource !== undefined && body === unescapedPlainText
            ? findMarkdownEscapeOffsets(markdownEscapeSource, body)
            : undefined;
        if (markdownEscapeOffsets) content[OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY] = markdownEscapeOffsets;
        if (
          shouldSendFormattedBody(formattedBody, body, {
            reply: Boolean(replyDraft),
            markdownEscapeRemoved,
          })
        ) {
          content.format = 'org.matrix.custom.html';
          content.formatted_body = formattedBody;
        }
        if (replyDraft) {
          content['m.relates_to'] = {
            'm.in_reply_to': {
              event_id: replyDraft.eventId,
            },
          };
          if (replyDraft.relation?.rel_type === RelationType.Thread) {
            content['m.relates_to'].event_id = replyDraft.relation.event_id;
            content['m.relates_to'].rel_type = RelationType.Thread;
            content['m.relates_to'].is_falling_back = false;
          }
        }
        const pendingToken = routeCChatShell
          ? beginRouteCSendPending(`message:${roomId}:${body}`)
          : null;
        if (routeCChatShell && !pendingToken) {
          sendTypingStatus(false);
          return false;
        }
        const optimisticClientRequestId = pendingToken?.clientRequestId;
        if (optimisticClientRequestId) {
          notifyOysterunRouteCOptimisticProviderResponding({
            status: 'accepted',
            roomId,
            clientRequestId: optimisticClientRequestId,
          });
        }
        if (retainedVoiceDraftRef.current) {
          finishRouteCSendPending(pendingToken);
          return false;
        }
        const correlatedContent = withOysterunVoiceInputCorrelation(content, voiceInputCorrelation);
        // P544: the text as it stands in the message box, put back there if this send fails.
        const submittedComposerText = getOysterunComposerPlainText(editor.children, isMarkdown);
        const sendPromise = sendOysterunMatrixMessage(mx, roomId, correlatedContent as any, {
          clientRequestId: pendingToken?.clientRequestId,
          transactionId: voiceInputCorrelation ? pendingToken?.clientRequestId : undefined,
          sendSource: options?.sendSource,
          enterDecision: options?.enterDecision,
        });
        const handleMessageSendAccepted = (response: any) => {
          if (optimisticClientRequestId) {
            notifyOysterunRouteCOptimisticProviderResponding({
              status: 'accepted',
              roomId,
              clientRequestId: optimisticClientRequestId,
              eventId: typeof response?.event_id === 'string' ? response.event_id : null,
            });
          }
          // P303 (Owner decision A): a sent message also clears the informational
          // voice insertion-position recovery notices.
          setVoiceInputNotice((notice) =>
            (voiceInputCorrelation && notice === 'Failed to send message.') ||
            notice === 'Voice text added to your draft.'
              ? undefined
              : notice
          );
          clearMsgDraft();
        };
        // P544: a later send of the same text that succeeds ends the delivery check.
        const forgetResentUnsentMessage = () => {
          const unsent = readOysterunUnsentMessage(sessionStorage, roomId);
          if (unsent && unsent.text.trim() === submittedComposerText.trim()) {
            forgetOysterunUnsentMessage(sessionStorage, roomId);
            // The resent message replaces its earlier unsent copy, so the row does not stay twice. This client keeps
            // local copies in the live timeline (chronological ordering; Room.getPendingEvents would throw).
            const room = mx.getRoom(roomId);
            const stale = (room?.getLiveTimeline().getEvents() ?? []).filter(
              (event) =>
                event.status === 'not_sent' &&
                (event.getContent()?.[OYSTERUN_HOST_CORRELATION_NAMESPACE] as { client_request_id?: unknown } | undefined)
                  ?.client_request_id === unsent.clientRequestId
            );
            stale.forEach((event) => mx.cancelPendingEvent(event));
          }
        };
        const handleMessageSendFailed = (err: unknown) => {
          if (optimisticClientRequestId) {
            notifyOysterunRouteCOptimisticProviderResponding({
              status: 'failed',
              roomId,
              clientRequestId: optimisticClientRequestId,
              reason: err instanceof Error ? err.message : String(err),
            });
          }
          console.error('[oysterun-routec] message send failed', err);
        };
        // P544 (P390): a failed send never vanishes silently. The row says it may not have been sent (Message.tsx);
        // here its text goes back into an empty message box (a newer draft is kept) for the user's own Send, and is
        // remembered so it can be removed again if the Host turns out to have received it. Never resent here.
        const restoreFailedMessageText = () => {
          const composerText = getOysterunComposerPlainText(editor.children, isMarkdown);
          if (getOysterunMatrixRoomId() !== roomId) return;
          if (!shouldRestoreOysterunUnsentText(composerText, submittedComposerText)) return;
          Transforms.insertText(editor, submittedComposerText, { at: Editor.start(editor, []) });
          setMsgDraft(cloneOysterunMsgDraft(editor.children));
          setRouteCComposerPlainText(submittedComposerText);
          if (optimisticClientRequestId) {
            rememberOysterunUnsentMessage(sessionStorage, roomId, {
              clientRequestId: optimisticClientRequestId,
              text: submittedComposerText,
            });
          }
        };
        if (options?.awaitMessageSend || voiceInputCorrelation) {
          try {
            const response = await sendPromise;
            handleMessageSendAccepted(response);
            forgetResentUnsentMessage();
            resetEditor(editor);
            resetEditorHistory(editor);
            setRouteCComposerPlainText('');
            setReplyDraft(undefined);
            sendTypingStatus(false);
            return true;
          } catch (err) {
            handleMessageSendFailed(err);
            sendTypingStatus(false);
            return false;
          } finally {
            finishRouteCSendPending(pendingToken);
          }
        }
        // P544: only a failed send puts its text back; an error after the Host accepted it is not a failed send.
        sendPromise
          .then(
            (response: any) => {
              handleMessageSendAccepted(response);
              forgetResentUnsentMessage();
            },
            (err: unknown) => {
              handleMessageSendFailed(err);
              restoreFailedMessageText();
            }
          )
          .finally(() => finishRouteCSendPending(pendingToken));
        resetEditor(editor);
        resetEditorHistory(editor);
        setRouteCComposerPlainText('');
        setReplyDraft(undefined);
        sendTypingStatus(false);
        return true;
      },
      [
        mx,
        roomId,
        editor,
        replyDraft,
        sendTypingStatus,
        setReplyDraft,
        isMarkdown,
        commands,
        clearMsgDraft,
        selectedFiles,
        awaitingSession,
        readDraftSessionReady,
        setMediaUploadNotice,
        setSelectedFiles,
        routeCInterruptInFlight,
        routeCChatShell,
        beginRouteCSendPending,
        finishRouteCSendPending,
        routeCMediaAwaitingUpload,
        setMsgDraft,
      ]
    );
    voiceInputSubmitRef.current = submit;

    // P544 (P390 delivery check): when the Host's event for a remembered unsent message arrives (the Host did receive
    // it), the text put back into the message box is removed again if the user has not changed it, so no duplicate
    // send is suggested. Runs on open (a Chat reconnect remounts this) and on every new timeline event.
    useEffect(() => {
      const room = mx.getRoom(roomId);
      if (!room) return undefined;
      const check = () => {
        const unsent = readOysterunUnsentMessage(sessionStorage, roomId);
        if (!unsent) return;
        if (!isOysterunUnsentMessageDelivered(unsent, room.getLiveTimeline().getEvents())) return;
        forgetOysterunUnsentMessage(sessionStorage, roomId);
        if (!shouldClearRestoredOysterunText(getOysterunComposerPlainText(editor.children, isMarkdown), unsent))
          return;
        resetEditor(editor);
        clearMsgDraft();
        setRouteCComposerPlainText('');
      };
      check();
      room.on(RoomEvent.Timeline, check);
      return () => {
        room.removeListener(RoomEvent.Timeline, check);
      };
    }, [mx, roomId, editor, isMarkdown, clearMsgDraft]);

    const routeCPrimaryAction = routeCChatShell && !hasAttachments
      ? selectComposerPrimaryAction(routeCRespondingState.rawLifecycle, routeCComposerPlainText)
      : 'send';
    const routeCDisplayedPrimaryAction = voiceInputBusy ? 'send' : routeCPrimaryAction;
    const routeCInterruptButtonDisabled =
      routeCPrimaryAction === 'interrupt' && routeCInterruptInFlight;
    const routeCSendButtonDisabled =
      routeCPrimaryAction === 'send' && (routeCSendPending || routeCMediaAwaitingUpload || awaitingSession);
    const routeCPrimaryButtonDisabled =
      voiceInputPhase === 'recording'
        ? false
        : routeCInterruptButtonDisabled ||
          routeCSendButtonDisabled ||
          voiceInputBusy ||
          (routeCPrimaryAction === 'send' && !!retainedVoiceDraft);
    let routeCPrimaryButtonLabel =
      routeCPrimaryAction === 'interrupt' ? 'Stop response' : 'Send message';
    if (voiceInputPhase === 'requesting') {
      routeCPrimaryButtonLabel = 'Starting voice input';
    } else if (voiceInputPhase === 'recording') {
      routeCPrimaryButtonLabel = 'Transcribe and send recording';
    } else if (voiceInputPhase === 'transcribing') {
      routeCPrimaryButtonLabel = 'Transcribing voice input';
    }
    let voiceInputPrimaryActionProof: string | undefined;
    if (voiceInputPhase === 'recording') {
      voiceInputPrimaryActionProof = 'transcribe_append_send';
    } else if (voiceInputPhase === 'transcribing') {
      voiceInputPrimaryActionProof = 'transcription_pending';
    }

    const handleRouteCPrimaryAction = useCallback(() => {
      if (voiceInputPhase === 'recording') {
        voiceInputFinalizeRef.current?.('send', 'user');
        return;
      }
      if (voiceInputBusy) return;
      if (routeCPrimaryAction === 'interrupt') {
        if (routeCInterruptInFlight) return;
        setRouteCInterruptInFlight(true);
        sendTypingStatus(false);
        interruptOysterunHostSession({
          matrixRoomId: roomId,
          command: '!!',
        })
          .catch((err: unknown) => {
            console.error('[oysterun-routec] stop-square interrupt request failed', err);
          })
          .finally(() => setRouteCInterruptInFlight(false));
        return;
      }
      void submit({ sendSource: 'button' });
    }, [
      roomId,
      routeCInterruptInFlight,
      routeCPrimaryAction,
      sendTypingStatus,
      submit,
      voiceInputBusy,
      voiceInputPhase,
    ]);

    const referenceComposer = useReferenceComposer();
    const handleEditorChange = useCallback(
      (value: Descendant[]) => {
        const contentRevision = JSON.stringify(value);
        const contentChanged = contentRevision !== voiceDraftTextRef.current;
        if (contentChanged) {
          voiceDraftTextRef.current = contentRevision;
          voiceDraftRevisionRef.current += 1;
          const composerText = getOysterunComposerPlainText(value, isMarkdown);
          if (terminalErrorRestoreTextRef.current === composerText) {
            terminalErrorRestoreTextRef.current = undefined;
          } else {
            terminalErrorRestoreTextRef.current = undefined;
            resolveOysterunShellNotice(`terminal-command-error:${roomId}`);
          }
        }
        // P344: text deleted by hand in this composer releases its native text backups and its saved draft at
        // once (not at pagehide). Only a composer that held text counts; a recording kept for Retry/Remove and
        // its association are left alone.
        const composerScopeKey = routeCComposerDraftScope?.storageKey;
        const composerEmpty = !getOysterunComposerPlainText(value, isMarkdown).trim();
        if (!composerEmpty) {
          composerTextScopeRef.current = composerScopeKey;
          if (contentChanged && typeof composerDraftPersistenceRef !== 'undefined') {
            composerDraftPersistenceRef.current?.markDirty();
          }
        } else if (
          contentChanged &&
          routeCComposerDraftScope &&
          composerTextScopeRef.current === composerScopeKey &&
          !retainedVoiceDraftRef.current
        ) {
          composerTextScopeRef.current = undefined;
          if (typeof composerDraftPersistenceRef !== 'undefined') {
            composerDraftPersistenceRef.current?.invalidate();
          }
          releaseNativeComposerText('cleared');
          setMsgDraft([]);
          deleteRouteCComposerDraft(routeCComposerDraftScope);
        }
        const pendingAudio = retainedVoiceDraftRef.current;
        if (
          pendingAudio &&
          !pendingAudio.textCommit &&
          isOysterunNativeVoiceRuntime() &&
          !removedVoiceCapturesRef.current.has(pendingAudio.captureId)
        ) {
          const next = {
            ...pendingAudio,
            composerDraft: contentRevision,
            selection: voiceInputSelectionRef.current?.owner.snapshot() ?? pendingAudio.selection,
          };
          setRetainedVoice(next);
          nativeAudioSaveRef.current = nativeAudioSaveRef.current
            .catch(() => {})
            .then(async () => {
              const current = retainedVoiceDraftRef.current;
              if (
                current?.captureId === next.captureId &&
                !current.textCommit &&
                !removedVoiceCapturesRef.current.has(next.captureId)
              )
                await voiceDraftStore.save({
                  ...current,
                  composerDraft: next.composerDraft,
                  selection: next.selection,
                });
            })
            .catch(() => {
              publishVoiceInputNotice(
                "Your draft couldn't be backed up. Keep the app open so you don't lose your text.",
                false
              );
            });
        }
        const nativeText = nativeTextDraftRef.current;
        if (
          nativeText &&
          voiceInputDraftRef.current &&
          isOysterunNativeVoiceRuntime() &&
          routeCComposerDraftScope &&
          nativeText.hostIdentity === getOysterunVoiceInputHostIdentity() &&
          nativeText.sessionId === routeCComposerDraftScope.hostSessionId &&
          nativeText.roomId === routeCComposerDraftScope.matrixRoomId &&
          nativeText.composerScope === routeCComposerDraftScope.storageKey
        ) {
          const next = {
            ...nativeText,
            nativeFileUrl: undefined,
            textCommit: oysterunNativeTextCommit(
              cloneOysterunMsgDraft(value),
              voiceInputDraftRef.current
            ),
          };
          queueNativeTextDraft(next);
        }
        referenceComposer?.capture();
        setRouteCComposerPlainText(getOysterunComposerPlainText(value, isMarkdown));
        if (isOysterunSlateRangeValid(editor, editor.selection)) {
          routeCLastValidSelectionRef.current = cloneOysterunSlateRange(editor.selection);
        }
        if (routeCChatShell && !routeCCompositionActiveRef.current) {
          const nextQuery = getOysterunRouteCAllowedAutocompleteQuery(
            true,
            getRouteCComposerAutocompleteQuery(editor)
          );
          setAutocompleteQuery(
            getOysterunRouteCAllowedAutocompleteQuery(true, sessionReferenceController.query())
          );
          if (nextQuery?.prefix !== AutocompletePrefix.UserMention) setRouteCAtMode('path');
        }
      },
      [
        editor,
        isMarkdown,
        queueNativeTextDraft,
        referenceComposer,
        releaseNativeComposerText,
        roomId,
        routeCChatShell,
        routeCComposerDraftScope,
        sessionReferenceController,
        setMsgDraft,
      ]
    );

    useEffect(() => {
      if (!routeCChatShell) return undefined;
      return subscribeSessionReferences(({ sessionName }) => {
        if (routeCCompositionActiveRef.current) return false;
        const selection = isOysterunSlateRangeValid(editor, editor.selection)
          ? editor.selection
          : routeCLastValidSelectionRef.current;
        if (selection && isOysterunSlateRangeValid(editor, selection)) {
          Transforms.select(editor, selection);
        } else {
          Transforms.select(editor, Editor.end(editor, []));
        }
        const skillRoot = getOysterunBootstrappedProductSkillRoot();
        if (!skillRoot) return false;
        sessionReferenceController.insert(
          getSessionReferenceInsertion(sessionName),
          undefined,
          skillRoot
        );
        setAutocompleteQuery(undefined);
        setRouteCAtMode('path');
        routeCLastValidSelectionRef.current = cloneOysterunSlateRange(editor.selection);
        ReactEditor.focus(editor);
        return true;
      });
    }, [editor, routeCChatShell, sessionReferenceController]);

    // P500: whether the / command menu is shown. A hidden command query (a path such as /tmp/x at the end) takes no
    // Esc; the menu, when shown, still closes on Esc.
    const routeCCommandMenuVisibleRef = useRef(true);
    const handleRouteCCommandMenuVisible = useCallback((visible: boolean) => {
      routeCCommandMenuVisibleRef.current = visible;
    }, []);

    const handleKeyDown: KeyboardEventHandler = useCallback(
      (evt) => {
        if (isOysterunAppleWebKitIME() && routeCPostCompositionEnterGuardRef.current.consume(evt)) {
          evt.preventDefault();
          return;
        }
        if (routeCCompositionActiveRef.current || isComposing(evt)) {
          if (isOysterunAppleWebKitIME()) {
            routeCPostCompositionEnterGuardRef.current.markComposingKeyDown(evt);
          }
          return;
        }
        if (isKeyHotkey('mod+enter', evt) || isKeyHotkey('enter', evt)) {
          const mod = isKeyHotkey('mod+enter', evt);
          const enterDecision: OysterunEnterDecision = {
            action: mod || submitWithBareEnter ? 'send' : 'newline',
            ios_app: isOysterunIOSApp(),
            hardware_keyboard: hardwareKeyboard,
            touch: isOysterunTouchPlatform(),
            submit_with_bare_enter: submitWithBareEnter,
            mod,
          };
          logOysterunEnterDecision('composer', enterDecision);
          if (enterDecision.action === 'send') {
            evt.preventDefault();
            void submit({ sendSource: mod ? 'mod_enter' : 'enter', enterDecision });
          }
        }
        if (isKeyHotkey('escape', evt)) {
          if (
            autocompleteQuery &&
            routeCComposerTakesEscape(autocompleteQuery, routeCCommandMenuVisibleRef.current)
          ) {
            evt.preventDefault();
            if (autocompleteQuery.prefix === AutocompletePrefix.SessionReference)
              sessionReferenceController.dismiss(autocompleteQuery);
            setAutocompleteQuery(undefined);
            setRouteCAtMode('path');
            return;
          }
          if (replyDraft) {
            evt.preventDefault();
            setReplyDraft(undefined);
          }
        }
      },
      [
        submit,
        setReplyDraft,
        submitWithBareEnter,
        hardwareKeyboard,
        autocompleteQuery,
        isComposing,
        replyDraft,
        sessionReferenceController,
      ]
    );

    const refreshAutocompleteQuery = useCallback(() => {
      const query = routeCChatShell
        ? getRouteCComposerAutocompleteQuery(editor)
        : (() => {
            const prevWordRange = getPrevAutocompleteRange(editor);
            return prevWordRange
              ? getAutocompleteQuery<AutocompletePrefix>(
                  editor,
                  prevWordRange,
                  AUTOCOMPLETE_PREFIXES
                )
              : undefined;
          })();
      const nextQuery = getOysterunRouteCAllowedAutocompleteQuery(routeCChatShell, query);
      setAutocompleteQuery(
        routeCChatShell
          ? getOysterunRouteCAllowedAutocompleteQuery(true, sessionReferenceController.query())
          : nextQuery
      );
      if (nextQuery?.prefix !== AutocompletePrefix.UserMention) {
        setRouteCAtMode('path');
      }
    }, [editor, routeCChatShell, sessionReferenceController]);

    const clearRouteCPostCompositionFrame = useCallback(() => {
      if (routeCPostCompositionFrameRef.current === undefined) return;
      window.cancelAnimationFrame(routeCPostCompositionFrameRef.current);
      routeCPostCompositionFrameRef.current = undefined;
    }, []);

    const clearRouteCCompositionProtection = useCallback(() => {
      cleanupOysterunCompositionDeletion(routeCCompositionProtectionNodeRef.current);
      routeCCompositionProtectionNodeRef.current = null;
    }, []);

    const scheduleRouteCPostCompositionReconciliation = useCallback(() => {
      clearRouteCPostCompositionFrame();
      routeCPostCompositionFrameRef.current = window.requestAnimationFrame(() => {
        routeCPostCompositionFrameRef.current = undefined;
        clearRouteCCompositionProtection();
        if (routeCCompositionActiveRef.current) return;
        reconcileOysterunCompositionSelection(editor, routeCLastValidSelectionRef.current);
        if (isOysterunSlateRangeValid(editor, editor.selection)) {
          routeCLastValidSelectionRef.current = cloneOysterunSlateRange(editor.selection);
        }
        if (!hideActivity) {
          sendTypingStatus(!isEmptyEditor(editor));
        }
        refreshAutocompleteQuery();
      });
    }, [
      clearRouteCCompositionProtection,
      clearRouteCPostCompositionFrame,
      editor,
      hideActivity,
      refreshAutocompleteQuery,
      sendTypingStatus,
    ]);

    useEffect(
      () => () => {
        clearRouteCPostCompositionFrame();
        clearRouteCCompositionProtection();
      },
      [clearRouteCCompositionProtection, clearRouteCPostCompositionFrame]
    );

    const handleCompositionStart: CompositionEventHandler<HTMLDivElement> = useCallback(() => {
      routeCCompositionActiveRef.current = true;
      if (typeof composerDraftPersistenceRef !== 'undefined') {
        composerDraftPersistenceRef.current?.setComposing(true);
      }
      routeCPostCompositionEnterGuardRef.current.reset();
      clearRouteCPostCompositionFrame();
      clearRouteCCompositionProtection();
      if (isOysterunSlateRangeValid(editor, editor.selection)) {
        routeCLastValidSelectionRef.current = cloneOysterunSlateRange(editor.selection);
      }
      setAutocompleteQuery(undefined);
      setRouteCAtMode('path');
    }, [clearRouteCCompositionProtection, clearRouteCPostCompositionFrame, editor]);

    const handleCompositionUpdate: CompositionEventHandler<HTMLDivElement> = useCallback(() => {
      routeCCompositionActiveRef.current = true;
    }, []);

    const handleCompositionEnd: CompositionEventHandler<HTMLDivElement> = useCallback(
      (evt) => {
        routeCCompositionActiveRef.current = false;
        if (typeof composerDraftPersistenceRef !== 'undefined') {
          composerDraftPersistenceRef.current?.setComposing(false);
        }
        if (isOysterunAppleWebKitIME()) {
          routeCPostCompositionEnterGuardRef.current.record(evt.timeStamp);
        }
        scheduleRouteCPostCompositionReconciliation();
      },
      [scheduleRouteCPostCompositionReconciliation]
    );

    const handleDOMBeforeInput = useCallback(
      (evt: InputEvent) => {
        // P525: a delete removes at the caret the user sees, even when Slate missed the last selectionchange.
        resyncOysterunSelectionBeforeDelete(editor, evt);
        if (!isOysterunAppleWebKitIME()) return;
        clearRouteCCompositionProtection();
        routeCCompositionProtectionNodeRef.current = protectOysterunCompositionDeletion(evt);
      },
      [clearRouteCCompositionProtection, editor]
    );

    const handleInput: FormEventHandler<HTMLDivElement> = useCallback(
      (evt) => {
        const { inputType } = evt.nativeEvent as InputEvent;
        if (inputType === 'deleteCompositionText') clearRouteCCompositionProtection();
      },
      [clearRouteCCompositionProtection]
    );

    const handleKeyUp: KeyboardEventHandler = useCallback(
      (evt) => {
        if (isKeyHotkey('escape', evt)) {
          evt.preventDefault();
          return;
        }

        if (routeCCompositionActiveRef.current || isComposing(evt)) return;

        if (!hideActivity) {
          sendTypingStatus(!isEmptyEditor(editor));
        }

        refreshAutocompleteQuery();
      },
      [editor, hideActivity, isComposing, refreshAutocompleteQuery, sendTypingStatus]
    );

    const handleCloseAutocomplete = useCallback(() => {
      if (autocompleteQuery?.prefix === AutocompletePrefix.SessionReference) {
        sessionReferenceController.dismiss(autocompleteQuery);
      } else {
        ReactEditor.focus(editor);
      }
      setAutocompleteQuery(undefined);
      setRouteCAtMode('path');
    }, [editor, autocompleteQuery, sessionReferenceController]);

    const handleRouteCMemberMode = useCallback(() => {
      setRouteCAtMode('member');
      ReactEditor.focus(editor);
    }, [editor]);

    // P857: Memoize editableRef so slate-react's callbackRef never invokes
    // prevCallbackRef(null) on ordinary RoomInput re-renders (streaming ticks,
    // 500ms draft debounce, or autocomplete updates).
    const handleEditableRef = useCallback(
      (editable: HTMLDivElement | null) => {
        composerEditableRef.current = editable;
        const lifecycle = composerLifecycleRef.current;
        if (lifecycle.editor === editor && lifecycle.roomId === roomId) {
          lifecycle.editable = editable;
        }
      },
      [editor, roomId]
    );

    const handleEmoticonSelect = (key: string, shortcode: string) => {
      editor.insertNode(createEmoticonElement(key, shortcode));
      moveCursor(editor);
    };

    const handleStickerSelect = async (mxc: string, shortcode: string, label: string) => {
      const stickerUrl = mxcUrlToHttp(mx, mxc, useAuthentication);
      if (!stickerUrl) return;

      const info = await getImageInfo(
        await loadImageElement(stickerUrl),
        await getImageUrlBlob(stickerUrl)
      );

      mx.sendEvent(roomId, EventType.Sticker, {
        body: label,
        url: mxc,
        info,
      });
    };

    return (
      <div
        ref={ref}
        {...buildOysterunComposerProofAttributes(roomId)}
        data-oysterun-routec-insert-path-consumer={
          routeCChatShell ? 'query_insert_path_to_cinny_composer' : undefined
        }
        data-oysterun-clean-session-insert-path-consumer={
          routeCChatShell ? 'query_insert_path_to_cinny_composer' : undefined
        }
        data-oysterun-routec-insert-path-room-id={routeCChatShell ? roomId : undefined}
        data-oysterun-clean-session-insert-path-room-id={routeCChatShell ? roomId : undefined}
        data-oysterun-routec-p020-composer-ime-transaction={
          routeCChatShell ? OYSTERUN_P020_COMPOSER_IME_TRANSACTION : undefined
        }
      >
        <div
          data-oysterun-routec-p020-composer-stable-identity={
            routeCChatShell ? 'stable-editor-without-remount-key' : undefined
          }
          data-testid={voiceInputBusy ? 'oysterun-voice-input-composer-state' : undefined}
        >
          {selectedFiles.length > 0 && (
            <UploadBoard
              header={
                <UploadBoardHeader
                  open={uploadBoard}
                  onToggle={() => setUploadBoard(!uploadBoard)}
                  uploadFamilyObserverAtom={uploadFamilyObserverAtom}
                  imperativeHandlerRef={uploadBoardHandlers}
                  onCancel={handleCancelUpload}
                  uploadAvailable={mediaUploadEnabled}
                  uploadUnavailableMessage={mediaUploadDisabledMessage}
                  uploadUnavailableReason={mediaUploadAvailability.reason}
                  stagedPreview
                  stagedPreviewMessage={routeCStagedMediaSendReadyMessage}
                />
              }
            >
              {uploadBoard && (
                <Scroll size="300" hideTrack visibility="Hover">
                  <UploadBoardContent>
                    {Array.from(selectedFiles)
                      .reverse()
                      .map((fileItem, index) => (
                        <UploadCardRenderer
                          // eslint-disable-next-line react/no-array-index-key
                          key={index}
                          isEncrypted={!!fileItem.encInfo}
                          fileItem={fileItem}
                          upload={routeCDraftUploads.get(fileItem.file)}
                          setMetadata={handleFileMetadata}
                          onRemove={handleRemoveUpload}
                          onRetry={routeCDraftUploads.retry}
                        />
                      ))}
                  </UploadBoardContent>
                </Scroll>
              )}
            </UploadBoard>
          )}
          <Overlay
            open={dropZoneVisible}
            backdrop={<OverlayBackdrop />}
            style={{ pointerEvents: 'none' }}
          >
            <OverlayCenter>
              <Dialog variant="Primary">
                <Box
                  direction="Column"
                  justifyContent="Center"
                  alignItems="Center"
                  gap="500"
                  style={{ padding: toRem(60) }}
                >
                  <Icon size="600" src={Icons.File} />
                  <Text size="H4" align="Center">
                    {`Drop Files in "${room?.name || 'Room'}"`}
                  </Text>
                  <Text align="Center">
                    Drop files here to attach them.
                  </Text>
                </Box>
              </Dialog>
            </OverlayCenter>
          </Overlay>
          {autocompleteQuery?.prefix === AutocompletePrefix.RoomMention && (
            <RoomMentionAutocomplete
              roomId={roomId}
              editor={editor}
              query={autocompleteQuery}
              requestClose={handleCloseAutocomplete}
            />
          )}
          {routeCChatShell && autocompleteQuery?.prefix === AutocompletePrefix.SessionReference && (
            <SessionReferenceAutocomplete
              editor={editor}
              query={autocompleteQuery}
              requestClose={handleCloseAutocomplete}
            />
          )}
          {autocompleteQuery?.prefix === AutocompletePrefix.UserMention &&
            routeCChatShell &&
            routeCAtMode === 'path' && (
              <RouteCPathAutocomplete
                room={room}
                editor={editor}
                query={autocompleteQuery}
                requestClose={handleCloseAutocomplete}
                requestMemberMode={handleRouteCMemberMode}
                requestRefresh={refreshAutocompleteQuery}
              />
            )}
          {autocompleteQuery?.prefix === AutocompletePrefix.UserMention &&
            (!routeCChatShell || routeCAtMode === 'member') && (
              <UserMentionAutocomplete
                room={room}
                editor={editor}
                query={autocompleteQuery}
                requestClose={handleCloseAutocomplete}
              />
            )}
          {showGenericComposerDecorations &&
            autocompleteQuery?.prefix === AutocompletePrefix.Emoticon && (
              <EmoticonAutocomplete
                imagePackRooms={imagePackRooms}
                editor={editor}
                query={autocompleteQuery}
                requestClose={handleCloseAutocomplete}
              />
            )}
          {autocompleteQuery?.prefix === AutocompletePrefix.Command && (
            <CommandAutocomplete
              room={room}
              editor={editor}
              query={autocompleteQuery}
              requestClose={handleCloseAutocomplete}
              routeCActiveTokenMode={routeCChatShell}
              onRouteCMenuVisibleChange={handleRouteCCommandMenuVisible}
            />
          )}
          <CustomEditor
            editableRef={handleEditableRef}
            editableName="RoomInput"
            enterKeyHint={phoneComposerMode ? 'enter' : undefined}
            editor={editor}
            placeholder="Send a message..."
            onKeyDown={handleKeyDown}
            onKeyUp={handleKeyUp}
            onCompositionStart={handleCompositionStart}
            onCompositionUpdate={handleCompositionUpdate}
            onCompositionEnd={handleCompositionEnd}
            onDOMBeforeInput={handleDOMBeforeInput}
            onInput={handleInput}
            onChange={handleEditorChange}
            onPaste={handlePaste}
            editableDisabled={voiceInputBusy && !retainedVoiceDraft}
            centerOverlay={
              voiceInputPhase === 'requesting' || voiceInputPhase === 'recording' ? (
                <div
                  className={voiceCss.RecordingCapsule}
                  data-testid="oysterun-voice-input-recording-capsule"
                  data-oysterun-voice-input-phase={voiceInputPhase}
                >
                  <button
                    className={voiceCss.RecordingControl}
                    type="button"
                    onClick={cancelVoiceInput}
                    aria-label="Cancel recording"
                    data-testid="oysterun-voice-input-cancel"
                    data-oysterun-voice-input-action="cancel_discard"
                  >
                    <Icon src={Icons.Cross} size="100" />
                  </button>
                  {voiceInputPhase === 'recording' ? (
                    <div className={voiceCss.Waveform} aria-label="Recording">
                      {Array.from({ length: 17 }, (_, index) => (
                        <span
                          // Fixed visual bars are intentionally positional.
                          // eslint-disable-next-line react/no-array-index-key
                          key={index}
                          className={voiceCss.WaveformDot}
                          style={{
                            animationDelay: `${(index % 7) * 90}ms`,
                            height: `${8 + ((index * 7) % 15)}px`,
                          }}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className={voiceCss.TranscribingStatus} role="status" aria-live="polite">
                      <Spinner size="100" variant="Secondary" />
                      <span>
                        {voiceInputPhase === 'requesting'
                          ? 'Starting recording...'
                          : 'Transcribing...'}
                      </span>
                    </div>
                  )}
                  <button
                    className={voiceCss.RecordingControl}
                    type="button"
                    onClick={() => voiceInputFinalizeRef.current?.('append', 'user')}
                    disabled={voiceInputPhase !== 'recording'}
                    aria-label="Stop recording, transcribe, and append"
                    data-testid="oysterun-voice-input-stop"
                    data-oysterun-voice-input-action="transcribe_append"
                  >
                    <span className={voiceCss.StopSquare} aria-hidden="true" />
                  </button>
                </div>
              ) : undefined
            }
            top={
              <>
                {(voiceInputPhase === 'transcribing' ||
                  (retainedVoiceDraft && !voiceInputNotice)) && (
                  <div
                    className={voiceCss.VoiceStatus}
                    role="status"
                    aria-live="polite"
                    data-testid="oysterun-voice-input-transcribing"
                  >
                    <Spinner size="100" variant="Secondary" />
                    <span>Transcribing...</span>
                    {retainedVoiceDraft && (
                      <span className={voiceCss.StatusActions}>
                        <button
                          className={voiceCss.VoiceAction}
                          type="button"
                          aria-label="Retry recording"
                          disabled={voiceInputBusy}
                          onClick={() => void recoverVoiceInput(true, true)}
                        >
                          <svg
                            viewBox="0 0 24 24"
                            aria-hidden="true"
                            width="14"
                            height="14"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <path fill="currentColor" stroke="none" d={REFRESH_ICON_PATH} />
                          </svg>
                        </button>
                        <button
                          className={voiceCss.VoiceAction}
                          type="button"
                          aria-label="Remove recording"
                          onClick={() => void removeRetainedVoiceInput()}
                        >
                          <Icon src={Icons.Delete} size="50" />
                        </button>
                      </span>
                    )}
                  </div>
                )}
                {voiceInputNotice &&
                  (voiceInputNoticeInformational ||
                    (retainedVoiceDraft && voiceInputPhase !== 'transcribing')) &&
                  (() => {
                    const isActiveComposerDisabledNotice = Boolean(
                      !voiceInputNoticeInformational &&
                        retainedVoiceDraft &&
                        composerDisabledNotice &&
                        composerDisabledNotice.captureId === retainedVoiceDraft.captureId
                    );
                    const showComposerDisabledText = Boolean(
                      isActiveComposerDisabledNotice && composerDisabledNotice?.visible
                    );
                    const shouldAnnounceDisabledNotice = Boolean(
                      showComposerDisabledText &&
                        (composerDisabledNotice?.announcementSeq ?? 0) > 0
                    );
                    return (
                      <div
                        className={voiceCss.VoiceNotice}
                        role={
                          voiceInputNoticeInformational
                            ? 'status'
                            : isActiveComposerDisabledNotice
                              ? undefined
                              : 'alert'
                        }
                        aria-live={
                          voiceInputNoticeInformational
                            ? 'polite'
                            : isActiveComposerDisabledNotice
                              ? undefined
                              : 'assertive'
                        }
                        data-testid="oysterun-voice-input-error"
                      >
                        {voiceInputNoticeInformational ? (
                          <span className={voiceCss.VoiceNoticeText}>{voiceInputNotice}</span>
                        ) : showComposerDisabledText ? (
                          <span
                            className={voiceCss.VoiceNoticeText}
                            data-testid="oysterun-voice-input-disabled-reason"
                          >
                            {composerDisabledNotice?.message}
                          </span>
                        ) : null}
                        {shouldAnnounceDisabledNotice && (
                          <span
                            key={composerDisabledNotice?.announcementSeq}
                            className={voiceCss.VoiceNoticeLiveAnnouncement}
                            role="alert"
                            aria-live="assertive"
                            data-testid="oysterun-voice-input-disabled-alert"
                          >
                            {composerDisabledNotice?.message}
                          </span>
                        )}
                        {retainedVoiceDraft && (
                          <span className={voiceCss.NoticeActions}>
                            {showComposerDisabledText && (
                              <button
                                className={voiceCss.VoiceNoticeDismissAction}
                                type="button"
                                aria-label="Dismiss voice input error"
                                onClick={dismissComposerVoiceDisabledNotice}
                              >
                                <Icon src={Icons.Cross} size="50" />
                              </button>
                            )}
                            <button
                              className={voiceCss.VoiceNoticeAction}
                              type="button"
                              aria-label="Retry recording"
                              disabled={voiceInputBusy}
                              onClick={() => void recoverVoiceInput(true, true)}
                            >
                              <svg
                                viewBox="0 0 24 24"
                                aria-hidden="true"
                                width="14"
                                height="14"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.6"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              >
                                <path fill="currentColor" stroke="none" d={REFRESH_ICON_PATH} />
                              </svg>
                            </button>
                            <button
                              className={voiceCss.VoiceNoticeAction}
                              type="button"
                              aria-label="Remove recording"
                              onClick={() => void removeRetainedVoiceInput()}
                            >
                              <Icon src={Icons.Delete} size="50" />
                            </button>
                          </span>
                        )}
                      </div>
                    );
                  })()}
                {mediaUploadNotice && !mediaUploadNoticeError && (
                  <Box
                    direction="Column"
                    gap="100"
                    style={{ padding: `${config.space.S200} ${config.space.S300} 0` }}
                    data-oysterun-media-upload-guard="disabled_upload_notice_no_upload"
                    data-oysterun-media-upload-disabled-reason={mediaUploadAvailability.reason}
                    data-oysterun-routec-media-send-guard={
                      selectedFiles.length > 1
                        ? 'multi_file_media_staged_for_explicit_send'
                        : undefined
                    }
                    data-oysterun-clean-session-media-send-guard={
                      selectedFiles.length > 1
                        ? 'multi_file_media_staged_for_explicit_send'
                        : undefined
                    }
                    data-oysterun-routec-media-send-commit={
                      mediaUploadNotice === 'Uploading your file…' ||
                      mediaUploadNotice.startsWith('Uploading ')
                        ? 'explicit_send_uploading_staged_files'
                        : undefined
                    }
                    data-oysterun-clean-session-media-send-commit={
                      mediaUploadNotice === 'Uploading your file…' ||
                      mediaUploadNotice.startsWith('Uploading ')
                        ? 'explicit_send_uploading_staged_files'
                        : undefined
                    }
                  >
                    <Text size="T200" priority="300" role="status" aria-live="polite">
                      {mediaUploadNotice}
                    </Text>
                  </Box>
                )}
                {replyDraft && (
                  <div>
                    <Box
                      alignItems="Center"
                      gap="300"
                      style={{ padding: `${config.space.S200} ${config.space.S300} 0` }}
                    >
                      <IconButton
                        onClick={() => setReplyDraft(undefined)}
                        variant="SurfaceVariant"
                        size="300"
                        radii="300"
                      >
                        <Icon src={Icons.Cross} size="50" />
                      </IconButton>
                      <Box direction="Row" gap="200" alignItems="Center">
                        {replyDraft.relation?.rel_type === RelationType.Thread && (
                          <ThreadIndicator />
                        )}
                        <ReplyLayout
                          userColor={replyUsernameColor}
                          username={
                            <Text size="T300" truncate>
                              <b>
                                {getMemberDisplayName(room, replyDraft.userId) ??
                                  getMxIdLocalPart(replyDraft.userId) ??
                                  replyDraft.userId}
                              </b>
                            </Text>
                          }
                        >
                          <Text size="T300" truncate>
                            {trimReplyFromBody(replyDraft.body)}
                          </Text>
                        </ReplyLayout>
                      </Box>
                    </Box>
                  </div>
                )}
              </>
            }
            before={
              !voiceInputBusy ? (
                <>
                  <IconButton
                    onClick={() => {
                      picker.current?.pick();
                      if (mediaUploadAvailability.reason === 'media_config_unavailable') {
                        retryMediaConfig?.('upload_button');
                      }
                    }}
                    variant="SurfaceVariant"
                    size="300"
                    radii="300"
                    aria-label="Attach files"
                    title="Attach files"
                    data-oysterun-media-upload-guard="upload_available"
                  >
                    <Icon src={Icons.PlusCircle} />
                  </IconButton>
                </>
              ) : undefined
            }
            after={
              <>
                {showGenericComposerDecorations && (
                  <>
                    <IconButton
                      variant="SurfaceVariant"
                      size="300"
                      radii="300"
                      onClick={() => setToolbar(!toolbar)}
                    >
                      <Icon src={toolbar ? Icons.AlphabetUnderline : Icons.Alphabet} />
                    </IconButton>
                    <UseStateProvider initial={undefined}>
                      {(emojiBoardTab: EmojiBoardTab | undefined, setEmojiBoardTab) => (
                        <PopOut
                          className={OYSTERUN_SAFE_AREA_POPOUT_CLASS}
                          offset={16}
                          alignOffset={-44}
                          position="Top"
                          align="End"
                          anchor={
                            emojiBoardTab === undefined
                              ? undefined
                              : emojiBtnRef.current?.getBoundingClientRect() ?? undefined
                          }
                          content={
                            <EmojiBoard
                              tab={emojiBoardTab}
                              onTabChange={setEmojiBoardTab}
                              imagePackRooms={imagePackRooms}
                              returnFocusOnDeactivate={false}
                              onEmojiSelect={handleEmoticonSelect}
                              onCustomEmojiSelect={handleEmoticonSelect}
                              onStickerSelect={handleStickerSelect}
                              requestClose={() => {
                                setEmojiBoardTab((t) => {
                                  if (t) {
                                    if (!mobileOrTablet()) ReactEditor.focus(editor);
                                    return undefined;
                                  }
                                  return t;
                                });
                              }}
                            />
                          }
                        >
                          {!hideStickerBtn && (
                            <IconButton
                              aria-pressed={emojiBoardTab === EmojiBoardTab.Sticker}
                              onClick={() => setEmojiBoardTab(EmojiBoardTab.Sticker)}
                              variant="SurfaceVariant"
                              size="300"
                              radii="300"
                            >
                              <Icon
                                src={Icons.Sticker}
                                filled={emojiBoardTab === EmojiBoardTab.Sticker}
                              />
                            </IconButton>
                          )}
                          <IconButton
                            ref={emojiBtnRef}
                            aria-pressed={
                              hideStickerBtn
                                ? !!emojiBoardTab
                                : emojiBoardTab === EmojiBoardTab.Emoji
                            }
                            onClick={() => setEmojiBoardTab(EmojiBoardTab.Emoji)}
                            variant="SurfaceVariant"
                            size="300"
                            radii="300"
                          >
                            <Icon
                              src={Icons.Smile}
                              filled={
                                hideStickerBtn
                                  ? !!emojiBoardTab
                                  : emojiBoardTab === EmojiBoardTab.Emoji
                              }
                            />
                          </IconButton>
                        </PopOut>
                      )}
                    </UseStateProvider>
                  </>
                )}
                {routeCChatShell && voiceInputAvailable && voiceInputPhase === 'idle' && (
                  <IconButton
                    onClick={() => startVoiceInput()}
                    variant="SurfaceVariant"
                    size="300"
                    radii="300"
                    aria-label="Record voice input"
                    title="Record voice input"
                    disabled={!!retainedVoiceDraft}
                    data-testid="oysterun-voice-input-button"
                  >
                    <Icon src={Icons.Mic} />
                  </IconButton>
                )}
                {routeCChatShell && voiceInputPhase === 'transcribing' && (
                  <IconButton
                    variant="SurfaceVariant"
                    size="300"
                    radii="300"
                    aria-label="Transcribing voice input"
                    title="Transcribing..."
                    disabled
                    data-testid="oysterun-voice-input-transcribing-spinner"
                  >
                    <Spinner size="100" variant="Secondary" />
                  </IconButton>
                )}
                <IconButton
                  onClick={handleRouteCPrimaryAction}
                  disabled={routeCPrimaryButtonDisabled}
                  style={
                    voiceInputPhase === 'recording'
                      ? { backgroundColor: '#000000', color: '#ffffff' }
                      : undefined
                  }
                  variant="SurfaceVariant"
                  size="300"
                  radii="300"
                  aria-label={routeCPrimaryButtonLabel}
                  title={routeCPrimaryButtonLabel}
                  data-testid={
                    routeCDisplayedPrimaryAction === 'interrupt'
                      ? 'oysterun-routec-stop-response-button'
                      : 'oysterun-routec-send-button'
                  }
                  data-oysterun-clean-session-testid={
                    routeCDisplayedPrimaryAction === 'interrupt'
                      ? 'oysterun-clean-session-stop-response-button'
                      : 'oysterun-clean-session-send-button'
                  }
                  data-oysterun-room-id={roomId}
                  data-oysterun-voice-input-action={voiceInputPrimaryActionProof}
                  data-oysterun-routec-primary-action={
                    routeCChatShell ? routeCDisplayedPrimaryAction : undefined
                  }
                  data-oysterun-clean-session-primary-action={
                    routeCChatShell ? routeCDisplayedPrimaryAction : undefined
                  }
                  data-oysterun-routec-primary-action-source={
                    routeCPrimaryAction === 'interrupt'
                      ? 'responding_empty_composer_interrupt'
                      : undefined
                  }
                  data-oysterun-clean-session-primary-action-source={
                    routeCPrimaryAction === 'interrupt'
                      ? 'responding_empty_composer_interrupt'
                      : undefined
                  }
                  data-oysterun-routec-agent-responding={
                    routeCChatShell ? String(routeCRespondingState.agentResponding) : undefined
                  }
                  data-oysterun-clean-session-agent-responding={
                    routeCChatShell ? String(routeCRespondingState.agentResponding) : undefined
                  }
                  data-oysterun-routec-composer-text-empty={
                    routeCChatShell ? String(routeCComposerPlainText.length === 0) : undefined
                  }
                  data-oysterun-clean-session-composer-text-empty={
                    routeCChatShell ? String(routeCComposerPlainText.length === 0) : undefined
                  }
                  data-oysterun-routec-stop-response-endpoint={
                    routeCPrimaryAction === 'interrupt' ? '/session/interrupt' : undefined
                  }
                  data-oysterun-clean-session-stop-response-endpoint={
                    routeCPrimaryAction === 'interrupt' ? '/session/interrupt' : undefined
                  }
                  data-oysterun-routec-interrupt-in-flight={
                    routeCChatShell ? String(routeCInterruptInFlight) : undefined
                  }
                  data-oysterun-clean-session-interrupt-in-flight={
                    routeCChatShell ? String(routeCInterruptInFlight) : undefined
                  }
                  data-oysterun-routec-interrupt-one-shot-disabled={
                    routeCChatShell ? String(routeCInterruptButtonDisabled) : undefined
                  }
                  data-oysterun-clean-session-interrupt-one-shot-disabled={
                    routeCChatShell ? String(routeCInterruptButtonDisabled) : undefined
                  }
                  data-oysterun-routec-send-pending={
                    routeCChatShell ? String(routeCSendPending) : undefined
                  }
                  data-oysterun-clean-session-send-pending={
                    routeCChatShell ? String(routeCSendPending) : undefined
                  }
                  data-oysterun-routec-send-pending-key={
                    routeCChatShell ? routeCSendPendingKey ?? '' : undefined
                  }
                  data-oysterun-clean-session-send-pending-key={
                    routeCChatShell ? routeCSendPendingKey ?? '' : undefined
                  }
                  data-oysterun-routec-send-one-shot-disabled={
                    routeCChatShell ? String(routeCSendButtonDisabled) : undefined
                  }
                  data-oysterun-clean-session-send-one-shot-disabled={
                    routeCChatShell ? String(routeCSendButtonDisabled) : undefined
                  }
                  data-oysterun-routec-provider-lifecycle-source={
                    routeCChatShell ? routeCRespondingState.providerLifecycleSource : undefined
                  }
                  data-oysterun-clean-session-provider-lifecycle-source={
                    routeCChatShell ? routeCRespondingState.providerLifecycleSource : undefined
                  }
                  data-oysterun-routec-provider-lifecycle-state={
                    routeCChatShell ? routeCRespondingState.providerLifecycleState : undefined
                  }
                  data-oysterun-clean-session-provider-lifecycle-state={
                    routeCChatShell ? routeCRespondingState.providerLifecycleState : undefined
                  }
                  data-oysterun-routec-related-polling-allowed={
                    routeCChatShell
                      ? String(routeCRespondingState.relatedPollingAllowed)
                      : undefined
                  }
                  data-oysterun-clean-session-related-polling-allowed={
                    routeCChatShell
                      ? String(routeCRespondingState.relatedPollingAllowed)
                      : undefined
                  }
                >
                  {routeCDisplayedPrimaryAction === 'interrupt' ? (
                    <RouteCStopSquareIcon />
                  ) : (
                    <Icon src={Icons.Send} />
                  )}
                </IconButton>
              </>
            }
            bottom={
              showGenericComposerDecorations &&
              toolbar && (
                <div>
                  <Line variant="SurfaceVariant" size="300" />
                  <Toolbar />
                </div>
              )
            }
          />
        </div>
      </div>
    );
  }
);
