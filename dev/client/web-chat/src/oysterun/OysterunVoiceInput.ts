import { Capacitor, registerPlugin } from '@capacitor/core';

export const OYSTERUN_VOICE_INPUT_MAX_BYTES = 20 * 1024 * 1024;
export const OYSTERUN_VOICE_INPUT_MAX_DURATION_MS = 10 * 60 * 1000;

const IOS_MIME_CANDIDATES = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];
const WEB_MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
const OYSTERUN_NATIVE_VOICE_RECORDER = 'OysterunVoiceRecorder';
const OYSTERUN_NATIVE_VOICE_READ_CHUNK_BYTES = 256 * 1024;

export type OysterunVoiceInputErrorStage =
  | 'permission'
  | 'device'
  | 'recorder_start'
  | 'recorder_stop'
  | 'native_file_read'
  | 'audio_validation'
  | 'host_upload'
  | 'provider_transcription'
  | 'message_send';

export class OysterunVoiceInputError extends Error {
  readonly stage: OysterunVoiceInputErrorStage;

  readonly code: string;

  constructor({
    stage,
    code,
    message,
  }: {
    stage: OysterunVoiceInputErrorStage;
    code: string;
    message: string;
  }) {
    super(message);
    this.name = 'OysterunVoiceInputError';
    this.stage = stage;
    this.code = code;
  }
}

type OysterunNativeVoiceRecorderResult = {
  fileUrl: string;
  filename: string;
  mimeType: string;
  durationMs: number;
  size: number;
  audioSha256: string;
};

type OysterunNativeVoiceRecorderPlugin = {
  status: () => Promise<{ available: boolean; permission: string }>;
  requestPermission: () => Promise<{ permission: string }>;
  start: () => Promise<{ started: boolean; mimeType: string }>;
  stop: () => Promise<OysterunNativeVoiceRecorderResult>;
  readChunk: (options: { fileUrl: string; offset: number; length: number }) => Promise<{
    offset: number;
    byteLength: number;
    dataBase64: string;
    eof: boolean;
  }>;
  cancel: () => Promise<{ cancelled: boolean }>;
  remove: (options: { fileUrl: string }) => Promise<{ removed: boolean }>;
};

const OysterunNativeVoiceRecorder = registerPlugin<OysterunNativeVoiceRecorderPlugin>(
  OYSTERUN_NATIVE_VOICE_RECORDER
);

function voiceInputError(
  stage: OysterunVoiceInputErrorStage,
  code: string,
  message: string
): OysterunVoiceInputError {
  return new OysterunVoiceInputError({ stage, code, message });
}

function errorName(error: unknown): string {
  if (error instanceof DOMException) return error.name;
  if (error instanceof Error) return error.name;
  return '';
}

export function normalizeOysterunVoiceInputError(
  error: unknown,
  fallback: {
    stage: OysterunVoiceInputErrorStage;
    code: string;
    message: string;
  }
): OysterunVoiceInputError {
  if (error instanceof OysterunVoiceInputError) return error;
  const name = errorName(error);
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return voiceInputError(
      'permission',
      'microphone_permission_denied',
      'Microphone permission was denied.'
    );
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return voiceInputError('device', 'microphone_not_found', 'No microphone was found.');
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return voiceInputError(
      'device',
      'microphone_unavailable',
      'The microphone is unavailable or already in use.'
    );
  }
  return voiceInputError(fallback.stage, fallback.code, fallback.message);
}

export function getOysterunVoiceInputErrorNotice(error: unknown): string {
  const normalized = normalizeOysterunVoiceInputError(error, {
    stage: 'host_upload',
    code: 'recording_failed',
    message: 'Voice recording failed.',
  });
  switch (normalized.code) {
    case 'microphone_permission_denied':
      return 'Microphone permission was denied. Enable it in device settings and try again.';
    case 'microphone_not_found':
      return 'No microphone was found.';
    case 'microphone_unavailable':
      return 'The microphone is unavailable or already in use.';
    case 'secure_context_required':
      return 'Microphone recording requires HTTPS or a supported native app.';
    case 'native_file_read_failed':
    case 'native_file_size_mismatch':
      return 'The app could not read the recording.';
    case 'recording_empty':
      return 'The recording is empty.';
    case 'recording_limit_exceeded':
      return 'The recording exceeds the 10-minute or 20 MiB limit.';
    case 'host_upload_failed':
      return 'The recording could not be uploaded.';
    case 'provider_transcription_failed':
      return 'Transcription failed.';
    default:
      return normalized.message;
  }
}

export function getOysterunVoiceInputErrorDiagnostic(error: unknown): {
  stage: OysterunVoiceInputErrorStage;
  code: string;
} {
  const normalized = normalizeOysterunVoiceInputError(error, {
    stage: 'host_upload',
    code: 'recording_failed',
    message: 'Voice recording failed.',
  });
  return {
    stage: normalized.stage,
    code: normalized.code,
  };
}

export function normalizeOysterunVoiceInputHostError(error: unknown): OysterunVoiceInputError {
  const code = (error as { data?: { code?: unknown } } | undefined)?.data?.code;
  if (
    typeof code === 'string' &&
    (code.startsWith('voice_input_provider_') ||
      code === 'voice_input_empty_transcript' ||
      code === 'voice_input_transcription_failed')
  ) {
    return voiceInputError(
      'provider_transcription',
      'provider_transcription_failed',
      'Transcription failed.'
    );
  }
  return normalizeOysterunVoiceInputError(error, {
    stage: 'host_upload',
    code: 'host_upload_failed',
    message: 'The recording could not be uploaded.',
  });
}

export type OysterunVoiceRecordingCapability =
  | { supported: true; adapter: 'native-ios' | 'secure-web'; warning: '' }
  | { supported: false; adapter: 'unavailable'; warning: string };

export function selectOysterunVoiceInputMimeType({
  ios,
  isTypeSupported = (value: string) => MediaRecorder.isTypeSupported(value),
}: {
  ios: boolean;
  isTypeSupported?: (value: string) => boolean;
}): string | undefined {
  const candidates = ios ? IOS_MIME_CANDIDATES : WEB_MIME_CANDIDATES;
  return candidates.find((candidate) => isTypeSupported(candidate));
}

export function isOysterunIOSNativeRuntime(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios';
}

export function getOysterunVoiceRecordingCapability(): OysterunVoiceRecordingCapability {
  if (isOysterunIOSNativeRuntime()) {
    if (Capacitor.isPluginAvailable(OYSTERUN_NATIVE_VOICE_RECORDER)) {
      return { supported: true, adapter: 'native-ios', warning: '' };
    }
    return {
      supported: false,
      adapter: 'unavailable',
      warning:
        'This Oysterun app build does not include native voice recording. Token testing remains available here.',
    };
  }
  if (window.isSecureContext !== true) {
    return {
      supported: false,
      adapter: 'unavailable',
      warning:
        'Microphone recording requires HTTPS or a supported native app. Token testing remains available here.',
    };
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    return {
      supported: false,
      adapter: 'unavailable',
      warning:
        'This browser does not expose microphone recording. Token testing remains available here.',
    };
  }
  if (typeof MediaRecorder !== 'function') {
    return {
      supported: false,
      adapter: 'unavailable',
      warning:
        'This browser does not support the required recorder. Token testing remains available here.',
    };
  }
  return { supported: true, adapter: 'secure-web', warning: '' };
}

export type OysterunVoiceRecording = {
  mimeType: string;
  startedAt: number;
  stop: () => Promise<{ audio: Blob; durationMs: number; audioSha256?: string }>;
  cancel: () => void;
};

export async function startOysterunVoiceRecording({
  onSizeLimit,
}: {
  onSizeLimit?: () => void;
} = {}): Promise<OysterunVoiceRecording> {
  const capability = getOysterunVoiceRecordingCapability();
  if (!capability.supported) {
    throw voiceInputError(
      window.isSecureContext === true ? 'device' : 'permission',
      window.isSecureContext === true ? 'recorder_unsupported' : 'secure_context_required',
      capability.warning
    );
  }
  if (capability.adapter === 'native-ios') {
    return startOysterunNativeVoiceRecording({ onSizeLimit });
  }
  return startOysterunWebVoiceRecording({ onSizeLimit });
}

async function startOysterunNativeVoiceRecording({
  onSizeLimit,
}: {
  onSizeLimit?: () => void;
}): Promise<OysterunVoiceRecording> {
  try {
    await OysterunNativeVoiceRecorder.requestPermission();
  } catch (error) {
    throw normalizeOysterunVoiceInputError(error, {
      stage: 'permission',
      code: 'microphone_permission_denied',
      message: 'Microphone permission was denied.',
    });
  }
  let started: { started: boolean; mimeType: string };
  try {
    started = await OysterunNativeVoiceRecorder.start();
  } catch (error) {
    throw normalizeOysterunVoiceInputError(error, {
      stage: 'recorder_start',
      code: 'recorder_start_failed',
      message: 'Could not start recording.',
    });
  }
  if (started.started !== true) {
    throw voiceInputError('recorder_start', 'recorder_start_failed', 'Could not start recording.');
  }
  const startedAt = performance.now();
  let stopPromise: Promise<{
    audio: Blob;
    durationMs: number;
    audioSha256?: string;
  }> | null = null;
  let cancelled = false;

  return {
    mimeType: started.mimeType || 'audio/mp4',
    startedAt,
    stop() {
      if (stopPromise) return stopPromise;
      stopPromise = (async () => {
        let result: OysterunNativeVoiceRecorderResult;
        try {
          result = await OysterunNativeVoiceRecorder.stop();
        } catch (error) {
          throw normalizeOysterunVoiceInputError(error, {
            stage: 'recorder_stop',
            code: 'recorder_stop_failed',
            message: 'Could not stop recording.',
          });
        }
        try {
          if (cancelled) {
            throw voiceInputError(
              'recorder_stop',
              'recording_cancelled',
              'Voice recording was cancelled.'
            );
          }
          if (
            !result.fileUrl ||
            !result.filename ||
            !Number.isSafeInteger(result.size) ||
            result.size <= 0
          ) {
            throw voiceInputError('audio_validation', 'recording_empty', 'The recording is empty.');
          }
          if (!/^[a-f0-9]{64}$/.test(result.audioSha256)) {
            throw voiceInputError(
              'native_file_read',
              'native_file_hash_invalid',
              'The app could not verify the recording.'
            );
          }
          if (result.size > OYSTERUN_VOICE_INPUT_MAX_BYTES) {
            onSizeLimit?.();
            throw voiceInputError(
              'audio_validation',
              'recording_limit_exceeded',
              'The recording exceeds the 20 MiB limit.'
            );
          }
          const audio = await readOysterunNativeVoiceRecording(result);
          if (!audio.size) {
            throw voiceInputError('audio_validation', 'recording_empty', 'The recording is empty.');
          }
          if (audio.size !== result.size) {
            throw voiceInputError(
              'native_file_read',
              'native_file_size_mismatch',
              'The app could not read the recording.'
            );
          }
          return {
            audio,
            durationMs: Math.max(1, Number(result.durationMs) || performance.now() - startedAt),
            audioSha256: result.audioSha256,
          };
        } finally {
          await OysterunNativeVoiceRecorder.remove({ fileUrl: result.fileUrl }).catch(() => {});
        }
      })();
      return stopPromise;
    },
    cancel() {
      if (cancelled) return;
      cancelled = true;
      void OysterunNativeVoiceRecorder.cancel().catch(() => {});
    },
  };
}

function decodeOysterunBase64Chunk(dataBase64: string): Uint8Array {
  let decoded: string;
  try {
    decoded = window.atob(dataBase64);
  } catch {
    throw voiceInputError(
      'native_file_read',
      'native_file_read_failed',
      'The app could not read the recording.'
    );
  }
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) {
    bytes[index] = decoded.charCodeAt(index);
  }
  return bytes;
}

async function readOysterunNativeVoiceRecording(
  result: OysterunNativeVoiceRecorderResult
): Promise<Blob> {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  while (offset < result.size) {
    const length = Math.min(OYSTERUN_NATIVE_VOICE_READ_CHUNK_BYTES, result.size - offset);
    let chunk: Awaited<ReturnType<OysterunNativeVoiceRecorderPlugin['readChunk']>>;
    try {
      chunk = await OysterunNativeVoiceRecorder.readChunk({
        fileUrl: result.fileUrl,
        offset,
        length,
      });
    } catch (error) {
      throw normalizeOysterunVoiceInputError(error, {
        stage: 'native_file_read',
        code: 'native_file_read_failed',
        message: 'The app could not read the recording.',
      });
    }
    const bytes = decodeOysterunBase64Chunk(chunk.dataBase64);
    const nextOffset = offset + bytes.byteLength;
    const shouldBeEof = nextOffset === result.size;
    if (
      chunk.offset !== offset ||
      chunk.byteLength !== bytes.byteLength ||
      bytes.byteLength !== length ||
      chunk.eof !== shouldBeEof
    ) {
      throw voiceInputError(
        'native_file_read',
        'native_file_size_mismatch',
        'The app could not read the recording.'
      );
    }
    chunks.push(bytes);
    offset = nextOffset;
  }
  if (offset !== result.size) {
    throw voiceInputError(
      'native_file_read',
      'native_file_size_mismatch',
      'The app could not read the recording.'
    );
  }
  return new Blob(chunks, { type: result.mimeType || 'audio/mp4' });
}

async function startOysterunWebVoiceRecording({
  onSizeLimit,
}: {
  onSizeLimit?: () => void;
}): Promise<OysterunVoiceRecording> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    throw normalizeOysterunVoiceInputError(error, {
      stage: 'recorder_start',
      code: 'recorder_start_failed',
      message: 'Could not start recording.',
    });
  }
  const stopTracks = () => {
    stream.getTracks().forEach((track) => track.stop());
  };
  const preferredMime = selectOysterunVoiceInputMimeType({
    ios: false,
  });
  let recorder: MediaRecorder;
  try {
    recorder = preferredMime
      ? new MediaRecorder(stream, { mimeType: preferredMime })
      : new MediaRecorder(stream);
  } catch (error) {
    stopTracks();
    throw normalizeOysterunVoiceInputError(error, {
      stage: 'recorder_start',
      code: 'recorder_start_failed',
      message: 'Could not start recording.',
    });
  }
  const chunks: BlobPart[] = [];
  const startedAt = performance.now();
  let cancelled = false;
  let recordedBytes = 0;
  let sizeLimitReported = false;
  let stopPromise: Promise<{
    audio: Blob;
    durationMs: number;
    audioSha256?: string;
  }> | null = null;

  recorder.addEventListener('dataavailable', (event) => {
    if (cancelled || event.data.size <= 0) return;
    if (recordedBytes + event.data.size > OYSTERUN_VOICE_INPUT_MAX_BYTES || sizeLimitReported) {
      if (sizeLimitReported) return;
      sizeLimitReported = true;
      queueMicrotask(() => onSizeLimit?.());
      return;
    }
    recordedBytes += event.data.size;
    chunks.push(event.data);
  });
  try {
    recorder.start(250);
  } catch (error) {
    stopTracks();
    throw normalizeOysterunVoiceInputError(error, {
      stage: 'recorder_start',
      code: 'recorder_start_failed',
      message: 'Could not start recording.',
    });
  }

  return {
    mimeType: recorder.mimeType || preferredMime || 'application/octet-stream',
    startedAt,
    stop() {
      if (stopPromise) return stopPromise;
      stopPromise = new Promise((resolve, reject) => {
        recorder.addEventListener(
          'error',
          (event) => {
            stopTracks();
            const recorderError = event as Event & { error?: DOMException };
            reject(
              normalizeOysterunVoiceInputError(recorderError.error, {
                stage: 'recorder_stop',
                code: 'recorder_stop_failed',
                message: 'Could not stop recording.',
              })
            );
          },
          { once: true }
        );
        recorder.addEventListener(
          'stop',
          () => {
            stopTracks();
            const durationMs = Math.max(1, performance.now() - startedAt);
            const audio = new Blob(chunks, {
              type: recorder.mimeType || preferredMime || 'application/octet-stream',
            });
            if (!audio.size) {
              reject(
                voiceInputError('audio_validation', 'recording_empty', 'The recording is empty.')
              );
              return;
            }
            resolve({ audio, durationMs });
          },
          { once: true }
        );
        if (recorder.state === 'inactive') {
          stopTracks();
          reject(
            voiceInputError('recorder_stop', 'recorder_stop_failed', 'Could not stop recording.')
          );
          return;
        }
        try {
          recorder.stop();
        } catch (error) {
          stopTracks();
          reject(
            normalizeOysterunVoiceInputError(error, {
              stage: 'recorder_stop',
              code: 'recorder_stop_failed',
              message: 'Could not stop recording.',
            })
          );
        }
      });
      return stopPromise;
    },
    cancel() {
      cancelled = true;
      chunks.length = 0;
      if (recorder.state !== 'inactive') recorder.stop();
      stopTracks();
    },
  };
}
