import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clearOysterunBugReportDraft,
  deleteOysterunBugReportUpload,
  fetchOysterunBugReportDiagnosticsPreview,
  fetchOysterunBugReportDraft,
  fetchOysterunBugReportUploadBlob,
  oysterunHostPageErrorText,
  saveOysterunBugReportDraft,
  submitOysterunBugReport,
  uploadOysterunBugReportFile,
  type OysterunBugReportAttachment,
  type OysterunBugReportDraft,
} from './OysterunHostClient';
import { OysterunOverlay } from './OysterunOverlay';
import { showOysterunShellNotice } from './OysterunShellNotice';
import './OysterunBugReportModal.css';

export const BUG_REPORT_SURFACES = [
  'Chat',
  'Sidebar & Sessions',
  'Host Preferences',
  'Explorer / Preview',
  'Scheduler',
  'Mail',
  'Website',
  'Terminal',
  'iOS / Android App',
  'CLI / Skills',
  'Other',
] as const;

const MAX_FILES = 5;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const ALLOWED_EXT_RE = /\.(png|jpe?g|webp|mp4|mov|webm|log|txt|json|md)$/i;
const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const AUTO_SAVE_DEBOUNCE_MS = 450;

type UploadRow =
  | {
      localId: string;
      status: 'uploaded';
      attachment: OysterunBugReportAttachment;
    }
  | {
      localId: string;
      status: 'uploading';
      file: File;
      filename: string;
      loadedBytes: number;
      totalBytes: number;
      controller: AbortController;
    }
  | {
      localId: string;
      status: 'error';
      file: File;
      filename: string;
      sizeBytes: number;
      errorMessage: string;
    };

type PreviewState =
  | { kind: 'diagnostics'; loading: boolean; text: string; sizeBytes: number; error: string | null }
  | {
      kind: 'attachment';
      attachment: OysterunBugReportAttachment;
      loading: boolean;
      objectUrl: string | null;
      textContent: string | null;
      error: string | null;
    };

type Props = {
  open: boolean;
  syncVersion: number;
  sidebarOpen: boolean;
  phone: boolean;
  onClose: () => void;
  onDraftPresenceChange: (hasDraft: boolean) => void;
};

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(bytes >= 10 * 1024 ? 0 : 1)} KB`;
  return `${bytes} B`;
}

function detectClientPlatform(): string {
  if (typeof navigator === 'undefined') return 'Unknown';
  const ua = navigator.userAgent || '';
  if (/iphone|ipad|ipod/i.test(ua)) return 'iOS Safari / WebKit';
  if (/android/i.test(ua)) return 'Android Chrome';
  if (/mac/i.test(ua) && /safari/i.test(ua) && !/chrome/i.test(ua)) return 'macOS Safari / WebKit';
  if (/firefox/i.test(ua)) return 'Firefox';
  if (/chrome/i.test(ua)) return 'Chrome / Chromium';
  return 'Web Browser';
}

function collectClientDiagnostics(sidebarOpen: boolean, phone: boolean) {
  const pathname = typeof window !== 'undefined' ? window.location.pathname : '/app';
  const width = typeof window !== 'undefined' ? Math.round(window.innerWidth) : 0;
  const height = typeof window !== 'undefined' ? Math.round(window.innerHeight) : 0;
  const dpr = typeof window !== 'undefined' ? Number((window.devicePixelRatio || 1).toFixed(1)) : 1;
  return {
    surface: pathname,
    viewport: width > 0 && height > 0 ? `${width}x${height}@${dpr}x` : 'unknown',
    platform: detectClientPlatform(),
    sidebar_state: !sidebarOpen ? 'closed' : phone ? 'drawer_open' : 'open',
  };
}

function AttachmentIcon({ kind }: { kind: 'image' | 'video' | 'text' }) {
  if (kind === 'image') {
    return (
      <span className="oysterun-bug-file-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <circle cx="8.5" cy="9.5" r="1.5" />
          <path d="M21 16l-5-5L5 20" />
        </svg>
      </span>
    );
  }
  return (
    <span className="oysterun-bug-file-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6" />
        <path d="M8 13h8M8 17h6" />
      </svg>
    </span>
  );
}

export function OysterunBugReportModal({
  open,
  syncVersion,
  sidebarOpen,
  phone,
  onClose,
  onDraftPresenceChange,
}: Props) {
  const [title, setTitle] = useState('');
  const [affectedSurface, setAffectedSurface] = useState<string>('Chat');
  const [whatHappened, setWhatHappened] = useState('');
  const [stepsToReproduce, setStepsToReproduce] = useState('');
  const [expectedBehavior, setExpectedBehavior] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [environmentNotes, setEnvironmentNotes] = useState('');
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true);
  const [draftSource, setDraftSource] = useState<'manual' | 'agent'>('manual');
  const [draftedBySessionName, setDraftedBySessionName] = useState<string | null>(null);
  const [rows, setRows] = useState<UploadRow[]>([]);
  const [draftSaved, setDraftSaved] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [diagnosticsSizeBytes, setDiagnosticsSizeBytes] = useState<number>(0);
  const [diagnosticsJsonText, setDiagnosticsJsonText] = useState<string>('');
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [hydrationTick, setHydrationTick] = useState(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const hydratedRef = useRef(false);
  const wasOpenRef = useRef(false);
  const lastHydratedSyncVersionRef = useRef(syncVersion);
  const userEditedSinceOpenRef = useRef(false);
  const userEditedFieldsRef = useRef<Set<string>>(new Set());
  const markUserEdited = useCallback((field?: string) => {
    userEditedSinceOpenRef.current = true;
    if (field) userEditedFieldsRef.current.add(field);
  }, []);
  const latestPayloadRef = useRef<{
    title: string;
    affected_surface: string;
    what_happened: string;
    steps_to_reproduce: string;
    expected_behavior: string;
    contact_email: string;
    environment_notes: string;
    include_diagnostics: boolean;
    attachments: string[];
  } | null>(null);

  const applyDraftToForm = useCallback(
    (draft: OysterunBugReportDraft | null, options?: { preserveFields?: ReadonlySet<string> }) => {
      const preserve = options?.preserveFields;
      if (!draft) {
        setTitle('');
        setAffectedSurface('Chat');
        setWhatHappened('');
        setStepsToReproduce('');
        setExpectedBehavior('');
        setContactEmail('');
        setEnvironmentNotes('');
        setIncludeDiagnostics(true);
        setDraftSource('manual');
        setDraftedBySessionName(null);
        setRows((prev) => prev.filter((r) => r.status === 'uploading' || r.status === 'error'));
        setDraftSaved(false);
        onDraftPresenceChange(false);
        return;
      }
      if (!preserve?.has('title')) setTitle(draft.title || '');
      if (!preserve?.has('affected_surface')) setAffectedSurface(draft.affected_surface || 'Chat');
      if (!preserve?.has('what_happened')) setWhatHappened(draft.what_happened || '');
      if (!preserve?.has('steps_to_reproduce')) setStepsToReproduce(draft.steps_to_reproduce || '');
      if (!preserve?.has('expected_behavior')) setExpectedBehavior(draft.expected_behavior || '');
      if (!preserve?.has('contact_email')) setContactEmail(draft.contact_email || '');
      setEnvironmentNotes(draft.environment_notes || '');
      if (!preserve?.has('include_diagnostics')) {
        setIncludeDiagnostics(draft.include_diagnostics !== false);
      }
      setDraftSource(draft.source === 'agent' ? 'agent' : 'manual');
      setDraftedBySessionName(draft.drafted_by_session_name || null);
      setRows((prev) => {
        if (preserve?.has('attachments')) {
          const existingIds = new Set(
            prev
              .filter((r): r is Extract<UploadRow, { status: 'uploaded' }> => r.status === 'uploaded')
              .map((r) => r.attachment.upload_id)
          );
          const serverExtra: UploadRow[] = (draft.attachments || [])
            .filter((att) => !existingIds.has(att.upload_id))
            .map((att) => ({
              localId: att.upload_id,
              status: 'uploaded',
              attachment: att,
            }));
          return [...serverExtra, ...prev];
        }
        const activeTransient = prev.filter((r) => r.status === 'uploading' || r.status === 'error');
        const uploadedRows: UploadRow[] = (draft.attachments || []).map((att) => ({
          localId: att.upload_id,
          status: 'uploaded',
          attachment: att,
        }));
        return [...uploadedRows, ...activeTransient];
      });
      setDraftSaved(!preserve || preserve.size === 0);
      onDraftPresenceChange(true);
    },
    [onDraftPresenceChange]
  );

  // Hydrate single draft when modal opens or receives an explicit WS syncVersion update.
  // Never re-fetch on sidebarOpen/phone changes, and never clobber early user edits made while
  // the initial remote GET is still in flight.
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      hydratedRef.current = false;
      return;
    }
    const isInitialOpen = !wasOpenRef.current;
    const isExplicitSyncUpdate =
      !isInitialOpen && syncVersion !== lastHydratedSyncVersionRef.current;
    wasOpenRef.current = true;
    lastHydratedSyncVersionRef.current = syncVersion;

    if (!isInitialOpen && !isExplicitSyncUpdate) {
      return;
    }

    if (isInitialOpen) {
      userEditedSinceOpenRef.current = false;
      userEditedFieldsRef.current.clear();
    }

    let cancelled = false;
    hydratedRef.current = false;
    void fetchOysterunBugReportDraft()
      .then((draft) => {
        if (cancelled) return;
        if (isExplicitSyncUpdate) {
          userEditedSinceOpenRef.current = false;
          userEditedFieldsRef.current.clear();
          applyDraftToForm(draft);
        } else if (userEditedSinceOpenRef.current) {
          if (draft) {
            applyDraftToForm(draft, { preserveFields: userEditedFieldsRef.current });
          }
        } else {
          applyDraftToForm(draft);
        }
        hydratedRef.current = true;
        setHydrationTick((n) => n + 1);
      })
      .catch(() => {
        if (cancelled) return;
        hydratedRef.current = true;
        setHydrationTick((n) => n + 1);
      });

    return () => {
      cancelled = true;
    };
  }, [open, syncVersion, applyDraftToForm]);

  // Refresh sanitized diagnostics preview independently when viewport/sidebar changes.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const clientDiag = collectClientDiagnostics(sidebarOpen, phone);
    void fetchOysterunBugReportDiagnosticsPreview(clientDiag)
      .then(({ diagnostics, size_bytes }) => {
        if (cancelled) return;
        setDiagnosticsJsonText(JSON.stringify(diagnostics, null, 2));
        setDiagnosticsSizeBytes(size_bytes);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [open, sidebarOpen, phone]);

  const uploadedAttachments = useMemo(
    () =>
      rows
        .filter((row): row is Extract<UploadRow, { status: 'uploaded' }> => row.status === 'uploaded')
        .map((row) => row.attachment),
    [rows]
  );

  const hasUploading = useMemo(() => rows.some((r) => r.status === 'uploading'), [rows]);
  const hasUploadError = useMemo(() => rows.some((r) => r.status === 'error'), [rows]);

  const hasAnyContent = useMemo(
    () =>
      Boolean(
        title.trim() ||
          whatHappened.trim() ||
          stepsToReproduce.trim() ||
          expectedBehavior.trim() ||
          contactEmail.trim() ||
          environmentNotes.trim() ||
          rows.length > 0
      ),
    [title, whatHappened, stepsToReproduce, expectedBehavior, contactEmail, environmentNotes, rows.length]
  );

  const emailInvalid = useMemo(() => {
    const trimmed = contactEmail.trim();
    return Boolean(trimmed) && (trimmed.length > 254 || !BASIC_EMAIL_RE.test(trimmed));
  }, [contactEmail]);

  const canSubmit = useMemo(
    () =>
      Boolean(title.trim()) &&
      Boolean(whatHappened.trim()) &&
      !emailInvalid &&
      !hasUploading &&
      !hasUploadError &&
      !submitting,
    [title, whatHappened, emailInvalid, hasUploading, hasUploadError, submitting]
  );

  const persistDraftNow = useCallback(
    async (payload: {
      title: string;
      affected_surface: string;
      what_happened: string;
      steps_to_reproduce: string;
      expected_behavior: string;
      contact_email: string;
      environment_notes: string;
      include_diagnostics: boolean;
      attachments: string[];
    }) => {
      try {
        const saved = await saveOysterunBugReportDraft(payload);
        const present = Boolean(saved);
        setDraftSaved(present);
        onDraftPresenceChange(present);
      } catch {
        // Keep user input intact; next edit or submit will retry
      }
    },
    [onDraftPresenceChange]
  );

  // Debounced auto-save whenever editable fields or uploaded attachments change
  useEffect(() => {
    if (!open) return;
    const payload = {
      title,
      affected_surface: affectedSurface,
      what_happened: whatHappened,
      steps_to_reproduce: stepsToReproduce,
      expected_behavior: expectedBehavior,
      contact_email: contactEmail,
      environment_notes: environmentNotes,
      include_diagnostics: includeDiagnostics,
      attachments: uploadedAttachments.map((a) => a.upload_id),
    };
    latestPayloadRef.current = payload;

    if (!hydratedRef.current || !userEditedSinceOpenRef.current) return;

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void persistDraftNow(payload);
    }, AUTO_SAVE_DEBOUNCE_MS);

    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [
    open,
    hydrationTick,
    title,
    affectedSurface,
    whatHappened,
    stepsToReproduce,
    expectedBehavior,
    contactEmail,
    environmentNotes,
    includeDiagnostics,
    uploadedAttachments,
    persistDraftNow,
  ]);

  const closePreview = useCallback(() => {
    setPreview((current) => {
      if (current?.kind === 'attachment' && current.objectUrl) {
        URL.revokeObjectURL(current.objectUrl);
      }
      return null;
    });
  }, []);

  const handleSilentClose = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      if (latestPayloadRef.current) {
        void persistDraftNow(latestPayloadRef.current);
      }
    } else if (userEditedSinceOpenRef.current && !hydratedRef.current && latestPayloadRef.current) {
      void persistDraftNow(latestPayloadRef.current);
    }
    closePreview();
    onClose();
  }, [closePreview, onClose, persistDraftNow]);

  // Escape closes preview first, otherwise silently closes Bug Report modal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (preview) {
        closePreview();
      } else {
        handleSilentClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, preview, closePreview, handleSilentClose]);

  const startFileUpload = useCallback(
    (file: File, existingLocalId?: string, reservedBytes?: number): boolean => {
      const localId = existingLocalId || `up-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const filename = file.name || 'attachment';

      // Immediate client-side limit checks before hitting Host (Host still enforces authoritatively)
      if (!ALLOWED_EXT_RE.test(filename)) {
        const row: UploadRow = {
          localId,
          status: 'error',
          file,
          filename,
          sizeBytes: file.size,
          errorMessage: 'Unsupported file type. Use PNG, JPG, WebP, MP4, MOV, WebM, .log, .txt, .json, or .md.',
        };
        setRows((prev) =>
          existingLocalId ? prev.map((r) => (r.localId === localId ? row : r)) : [...prev, row]
        );
        return false;
      }
      if (file.size > MAX_FILE_BYTES) {
        const row: UploadRow = {
          localId,
          status: 'error',
          file,
          filename,
          sizeBytes: file.size,
          errorMessage: 'File exceeds the 25 MiB single-file limit.',
        };
        setRows((prev) =>
          existingLocalId ? prev.map((r) => (r.localId === localId ? row : r)) : [...prev, row]
        );
        return false;
      }

      const currentBytes =
        typeof reservedBytes === 'number'
          ? reservedBytes
          : rows.reduce((sum, r) => {
              if (r.localId === localId) return sum;
              if (r.status === 'uploaded') return sum + r.attachment.size_bytes;
              if (r.status === 'uploading') return sum + r.totalBytes;
              return sum;
            }, 0);
      if (currentBytes + file.size > MAX_TOTAL_BYTES) {
        const row: UploadRow = {
          localId,
          status: 'error',
          file,
          filename,
          sizeBytes: file.size,
          errorMessage: 'Total attachments would exceed the 50 MiB report limit.',
        };
        setRows((prev) =>
          existingLocalId ? prev.map((r) => (r.localId === localId ? row : r)) : [...prev, row]
        );
        showOysterunShellNotice('Total attachments cannot exceed the 50 MiB report limit.', {
          error: true,
          dedupeKey: 'bug-report-max-total-bytes',
        });
        return false;
      }

      const controller = new AbortController();
      const uploadingRow: UploadRow = {
        localId,
        status: 'uploading',
        file,
        filename,
        loadedBytes: 0,
        totalBytes: file.size,
        controller,
      };
      setRows((prev) =>
        existingLocalId ? prev.map((r) => (r.localId === localId ? uploadingRow : r)) : [...prev, uploadingRow]
      );

      void uploadOysterunBugReportFile(file, {
        signal: controller.signal,
        onProgress: ({ loaded, total }) => {
          setRows((prev) =>
            prev.map((r) =>
              r.localId === localId && r.status === 'uploading'
                ? { ...r, loadedBytes: loaded, totalBytes: total || file.size }
                : r
            )
          );
        },
      })
        .then((attachment) => {
          setRows((prev) =>
            prev.map((r) =>
              r.localId === localId
                ? { localId: attachment.upload_id, status: 'uploaded', attachment }
                : r
            )
          );
        })
        .catch((err) => {
          if (controller.signal.aborted) {
            setRows((prev) => prev.filter((r) => r.localId !== localId));
            return;
          }
          const msg = oysterunHostPageErrorText(err, { isUpload: true });
          setRows((prev) =>
            prev.map((r) =>
              r.localId === localId
                ? {
                    localId,
                    status: 'error',
                    file,
                    filename,
                    sizeBytes: file.size,
                    errorMessage: msg,
                  }
                : r
            )
          );
        });
      return true;
    },
    [rows]
  );

  const enqueueFiles = useCallback(
    (incoming: FileList | File[]) => {
      const files = Array.from(incoming || []);
      if (files.length === 0) return;
      const availableSlots = Math.max(0, MAX_FILES - rows.length);
      if (availableSlots === 0) {
        showOysterunShellNotice('Maximum of 5 attachments per bug report.', {
          error: true,
          dedupeKey: 'bug-report-max-files',
        });
        return;
      }
      if (files.length > availableSlots) {
        showOysterunShellNotice(`Only ${availableSlots} more file(s) can be attached (5 files max).`, {
          error: true,
          dedupeKey: 'bug-report-max-files',
        });
      }
      let runningBytes = rows.reduce((sum, r) => {
        if (r.status === 'uploaded') return sum + r.attachment.size_bytes;
        if (r.status === 'uploading') return sum + r.totalBytes;
        return sum;
      }, 0);
      for (const file of files.slice(0, availableSlots)) {
        const accepted = startFileUpload(file, undefined, runningBytes);
        if (accepted) {
          markUserEdited('attachments');
          runningBytes += file.size;
        }
      }
    },
    [rows, startFileUpload, markUserEdited]
  );

  const handleRemoveRow = useCallback(
    (row: UploadRow) => {
      markUserEdited('attachments');
      if (row.status === 'uploading') {
        row.controller.abort();
        setRows((prev) => prev.filter((r) => r.localId !== row.localId));
        return;
      }
      if (row.status === 'error') {
        setRows((prev) => prev.filter((r) => r.localId !== row.localId));
        return;
      }
      setRows((prev) => prev.filter((r) => r.localId !== row.localId));
      void deleteOysterunBugReportUpload(row.attachment.upload_id).catch(() => undefined);
    },
    [markUserEdited]
  );

  const handleClear = useCallback(async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    for (const row of rows) {
      if (row.status === 'uploading') row.controller.abort();
    }
    try {
      await clearOysterunBugReportDraft();
    } catch {
      // Clear local UI state regardless so user isn't stuck
    }
    userEditedSinceOpenRef.current = false;
    userEditedFieldsRef.current.clear();
    latestPayloadRef.current = null;
    setRows([]);
    applyDraftToForm(null);
  }, [rows, applyDraftToForm]);

  const handleOpenAttachmentPreview = useCallback((attachment: OysterunBugReportAttachment) => {
    setPreview({
      kind: 'attachment',
      attachment,
      loading: true,
      objectUrl: null,
      textContent: null,
      error: null,
    });
    void fetchOysterunBugReportUploadBlob(attachment.upload_id)
      .then(async (blob) => {
        if (attachment.kind === 'text') {
          const text = await blob.text();
          setPreview((cur) =>
            cur?.kind === 'attachment' && cur.attachment.upload_id === attachment.upload_id
              ? { ...cur, loading: false, textContent: text }
              : cur
          );
        } else {
          const url = URL.createObjectURL(blob);
          setPreview((cur) => {
            if (cur?.kind === 'attachment' && cur.attachment.upload_id === attachment.upload_id) {
              return { ...cur, loading: false, objectUrl: url };
            }
            URL.revokeObjectURL(url);
            return cur;
          });
        }
      })
      .catch((err) => {
        setPreview((cur) =>
          cur?.kind === 'attachment' && cur.attachment.upload_id === attachment.upload_id
            ? { ...cur, loading: false, error: oysterunHostPageErrorText(err) }
            : cur
        );
      });
  }, []);

  const handleOpenDiagnosticsPreview = useCallback(() => {
    if (diagnosticsJsonText) {
      setPreview({
        kind: 'diagnostics',
        loading: false,
        text: diagnosticsJsonText,
        sizeBytes: diagnosticsSizeBytes,
        error: null,
      });
      return;
    }
    setPreview({
      kind: 'diagnostics',
      loading: true,
      text: '',
      sizeBytes: 0,
      error: null,
    });
    void fetchOysterunBugReportDiagnosticsPreview(collectClientDiagnostics(sidebarOpen, phone))
      .then(({ diagnostics, size_bytes }) => {
        const formatted = JSON.stringify(diagnostics, null, 2);
        setDiagnosticsJsonText(formatted);
        setDiagnosticsSizeBytes(size_bytes);
        setPreview({
          kind: 'diagnostics',
          loading: false,
          text: formatted,
          sizeBytes: size_bytes,
          error: null,
        });
      })
      .catch((err) => {
        setPreview({
          kind: 'diagnostics',
          loading: false,
          text: '',
          sizeBytes: 0,
          error: oysterunHostPageErrorText(err),
        });
      });
  }, [diagnosticsJsonText, diagnosticsSizeBytes, sidebarOpen, phone]);

  const handleSubmit = useCallback(async () => {
    if (!canSubmit) return;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    setSubmitting(true);
    try {
      const res = await submitOysterunBugReport({
        title: title.trim(),
        affected_surface: affectedSurface,
        what_happened: whatHappened.trim(),
        steps_to_reproduce: stepsToReproduce.trim(),
        expected_behavior: expectedBehavior.trim(),
        contact_email: contactEmail.trim(),
        environment_notes: environmentNotes.trim(),
        include_diagnostics: includeDiagnostics,
        attachments: uploadedAttachments.map((a) => a.upload_id),
        source: draftSource,
        client_diagnostics: collectClientDiagnostics(sidebarOpen, phone),
      });
      const reportId = res.report_id || res.reference_id;
      userEditedSinceOpenRef.current = false;
      userEditedFieldsRef.current.clear();
      latestPayloadRef.current = null;
      setRows([]);
      applyDraftToForm(null);
      closePreview();
      onClose();
      showOysterunShellNotice(
        <>
          <strong>Bug report submitted</strong>
          <div style={{ marginTop: 2 }}>
            Reference ID: {reportId}. Thank you for helping improve Oysterun.
          </div>
        </>,
        { dedupeKey: `bug-report-submitted:${reportId}` }
      );
    } catch (err) {
      showOysterunShellNotice(oysterunHostPageErrorText(err), {
        error: true,
        dedupeKey: `bug-report-submit-error:${Date.now()}`,
      });
    } finally {
      setSubmitting(false);
    }
  }, [
    canSubmit,
    title,
    affectedSurface,
    whatHappened,
    stepsToReproduce,
    expectedBehavior,
    contactEmail,
    environmentNotes,
    includeDiagnostics,
    uploadedAttachments,
    draftSource,
    sidebarOpen,
    phone,
    applyDraftToForm,
    closePreview,
    onClose,
  ]);

  const handlePaste = useCallback(
    (event: React.ClipboardEvent) => {
      const items = event.clipboardData?.files;
      if (items && items.length > 0) {
        enqueueFiles(items);
      }
    },
    [enqueueFiles]
  );

  const clearButton = (
    <button
      type="button"
      className="oysterun-bug-clear-btn"
      data-testid="oysterun-bug-report-clear"
      disabled={!hasAnyContent || submitting}
      onClick={() => void handleClear()}
    >
      Clear
    </button>
  );

  const footer = (
    <div className="oysterun-bug-footer">
      <div className="oysterun-bug-draft-status" data-testid="oysterun-bug-report-draft-status">
        {draftSaved && hasAnyContent ? (
          <>
            <span className="oysterun-bug-draft-status-check" aria-hidden="true">
              ✓
            </span>
            <span>Draft saved</span>
          </>
        ) : null}
      </div>
      <button
        type="button"
        className="oysterun-bug-submit-btn"
        data-testid="oysterun-bug-report-submit"
        disabled={!canSubmit}
        onClick={() => void handleSubmit()}
      >
        Submit Report
      </button>
    </div>
  );

  const previewTitle = preview
    ? preview.kind === 'diagnostics'
      ? 'diagnostics-summary.json'
      : preview.attachment.filename
    : '';
  const previewSubtitle = preview
    ? preview.kind === 'diagnostics'
      ? `Auto-collected · ${formatFileSize(preview.sizeBytes)} · Sanitized (no chats, paths, or secrets)`
      : `${preview.attachment.uploaded_by === 'agent' ? 'Uploaded by Agent' : 'Uploaded by you'} · ${formatFileSize(
          preview.attachment.size_bytes
        )} · ${preview.attachment.mime_type}`
    : '';

  return (
    <>
      <OysterunOverlay
        open={open}
        title="Report a Bug"
        headerBadge={
          draftSource === 'agent' ? (
            <span className="oysterun-bug-agent-pill" data-testid="oysterun-bug-drafted-by-agent">
              Drafted by Agent
            </span>
          ) : undefined
        }
        headerAction={clearButton}
        footer={footer}
        onClose={handleSilentClose}
        closeLabel="Close Report a Bug"
        labelledBy="oysterun-bug-report-title"
        testId="oysterun-bug-report-modal"
        dialogClassName="oysterun-bug-report-dialog"
      >
        <div className="oysterun-bug-form" onPaste={handlePaste}>
          {draftSource === 'agent' && (
            <div className="oysterun-bug-agent-banner" data-testid="oysterun-bug-agent-banner">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v5l3 2" />
              </svg>
              <span>
                Drafted by <strong>{draftedBySessionName || 'Agent Session'}</strong> via{' '}
                <code>oysterun-bug-report</code> into your single Host draft. Review or edit anytime
                — changes auto-save and Agents never auto-submit.
              </span>
            </div>
          )}

          <div className="oysterun-bug-row-two">
            <label className="oysterun-bug-field">
              <span className="oysterun-bug-label">
                Title<span className="oysterun-bug-required">*</span>
              </span>
              <input
                type="text"
                className="oysterun-bug-input"
                data-testid="oysterun-bug-title"
                value={title}
                maxLength={160}
                placeholder="Short summary of the bug"
                onChange={(e) => {
                  markUserEdited('title');
                  setTitle(e.target.value);
                }}
              />
            </label>

            <label className="oysterun-bug-field">
              <span className="oysterun-bug-label">Affected surface</span>
              <select
                className="oysterun-bug-select"
                data-testid="oysterun-bug-surface"
                value={affectedSurface}
                onChange={(e) => {
                  markUserEdited('affected_surface');
                  setAffectedSurface(e.target.value);
                }}
              >
                {BUG_REPORT_SURFACES.map((surface) => (
                  <option key={surface} value={surface}>
                    {surface}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="oysterun-bug-field">
            <span className="oysterun-bug-label">
              What happened<span className="oysterun-bug-required">*</span>
            </span>
            <textarea
              className="oysterun-bug-textarea"
              data-testid="oysterun-bug-what-happened"
              rows={3}
              maxLength={4000}
              placeholder="Describe what went wrong"
              value={whatHappened}
              onChange={(e) => {
                markUserEdited('what_happened');
                setWhatHappened(e.target.value);
              }}
            />
          </label>

          <label className="oysterun-bug-field">
            <span className="oysterun-bug-label-row">
              <span className="oysterun-bug-label">Steps to reproduce</span>
              <span className="oysterun-bug-hint">Optional</span>
            </span>
            <textarea
              className="oysterun-bug-textarea"
              data-testid="oysterun-bug-steps"
              rows={3}
              maxLength={4000}
              placeholder="1. Open …"
              value={stepsToReproduce}
              onChange={(e) => {
                markUserEdited('steps_to_reproduce');
                setStepsToReproduce(e.target.value);
              }}
            />
          </label>

          <label className="oysterun-bug-field">
            <span className="oysterun-bug-label-row">
              <span className="oysterun-bug-label">Expected behavior</span>
              <span className="oysterun-bug-hint">Optional</span>
            </span>
            <textarea
              className="oysterun-bug-textarea"
              data-testid="oysterun-bug-expected"
              rows={2}
              maxLength={2000}
              placeholder="What you expected to happen"
              value={expectedBehavior}
              onChange={(e) => {
                markUserEdited('expected_behavior');
                setExpectedBehavior(e.target.value);
              }}
            />
          </label>

          <label className="oysterun-bug-field">
            <span className="oysterun-bug-label-row">
              <span className="oysterun-bug-label">Contact email</span>
              <span className="oysterun-bug-hint">Optional · only if you want follow-up</span>
            </span>
            <input
              type="email"
              className={`oysterun-bug-input ${emailInvalid ? 'is-invalid' : ''}`.trim()}
              data-testid="oysterun-bug-email"
              value={contactEmail}
              maxLength={254}
              autoComplete="off"
              placeholder="name@example.com"
              onChange={(e) => {
                markUserEdited('contact_email');
                setContactEmail(e.target.value);
              }}
            />
            {emailInvalid && (
              <span className="oysterun-bug-field-error">
                Enter a valid email address or leave this field blank.
              </span>
            )}
          </label>

          <div
            className={`oysterun-bug-section-card ${dragOver ? 'is-drag-over' : ''}`.trim()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              enqueueFiles(e.dataTransfer.files);
            }}
          >
            <div className="oysterun-bug-attachments-head">
              <div className="oysterun-bug-attachments-title-wrap">
                <span className="oysterun-bug-label">Attachments</span>
                <span className="oysterun-bug-hint">
                  {rows.length} / {MAX_FILES} files · up to 25 MiB each (50 MiB total)
                </span>
              </div>
              <button
                type="button"
                className="oysterun-bug-add-btn"
                data-testid="oysterun-bug-add-files"
                disabled={rows.length >= MAX_FILES || submitting}
                onClick={() => fileInputRef.current?.click()}
              >
                + Add files
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".png,.jpg,.jpeg,.webp,.mp4,.mov,.webm,.log,.txt,.json,.md"
                style={{ display: 'none' }}
                onChange={(e) => {
                  if (e.target.files) enqueueFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </div>

            {rows.length === 0 ? (
              <div className="oysterun-bug-dropzone">
                Drop, paste, or add screenshots, recordings, or logs. Click any uploaded file to
                preview.
              </div>
            ) : (
              <div className="oysterun-bug-file-list" data-testid="oysterun-bug-file-list">
                {rows.map((row) => {
                  if (row.status === 'uploading') {
                    const pct =
                      row.totalBytes > 0
                        ? Math.min(100, Math.round((row.loadedBytes / row.totalBytes) * 100))
                        : 0;
                    return (
                      <div
                        key={row.localId}
                        className="oysterun-bug-file-row is-uploading"
                        data-testid="oysterun-bug-uploading-row"
                      >
                        <div className="oysterun-bug-upload-top">
                          <AttachmentIcon kind="text" />
                          <div className="oysterun-bug-file-info">
                            <span className="oysterun-bug-file-name">{row.filename}</span>
                          </div>
                          <button
                            type="button"
                            className="oysterun-bug-file-remove"
                            aria-label={`Cancel uploading ${row.filename}`}
                            onClick={() => handleRemoveRow(row)}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M6 6l12 12M18 6L6 18" />
                            </svg>
                          </button>
                        </div>
                        <div className="oysterun-bug-upload-track">
                          <div className="oysterun-bug-upload-fill" style={{ width: `${pct}%` }} />
                        </div>
                        <div className="oysterun-bug-upload-meta">
                          <span className="oysterun-bug-upload-status">
                            <span className="oysterun-bug-upload-spinner" aria-hidden="true" />
                            <span>Uploading · {pct}%</span>
                          </span>
                          <span className="oysterun-bug-hint">
                            {formatFileSize(row.loadedBytes)} / {formatFileSize(row.totalBytes)}
                          </span>
                        </div>
                      </div>
                    );
                  }

                  if (row.status === 'error') {
                    return (
                      <div
                        key={row.localId}
                        className="oysterun-bug-file-row is-error"
                        data-testid="oysterun-bug-error-row"
                      >
                        <div className="oysterun-bug-file-name">{row.filename}</div>
                        <div style={{ fontSize: 12.5 }}>{row.errorMessage}</div>
                        <div className="oysterun-bug-error-actions">
                          <button
                            type="button"
                            className="oysterun-bug-error-btn"
                            onClick={() => startFileUpload(row.file, row.localId)}
                          >
                            Retry
                          </button>
                          <button
                            type="button"
                            className="oysterun-bug-error-btn"
                            onClick={() => handleRemoveRow(row)}
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    );
                  }

                  const att = row.attachment;
                  return (
                    <div
                      key={row.localId}
                      className="oysterun-bug-file-row is-clickable"
                      data-testid="oysterun-bug-uploaded-row"
                    >
                      <button
                        type="button"
                        className="oysterun-bug-file-main-btn"
                        onClick={() => handleOpenAttachmentPreview(att)}
                      >
                        <AttachmentIcon kind={att.kind} />
                        <div className="oysterun-bug-file-info">
                          <div className="oysterun-bug-file-name-line">
                            <span className="oysterun-bug-file-name">{att.filename}</span>
                            {att.uploaded_by === 'agent' && (
                              <span className="oysterun-bug-file-agent-tag">Agent</span>
                            )}
                          </div>
                          <span className="oysterun-bug-file-sub">
                            {formatFileSize(att.size_bytes)} · Click to preview
                          </span>
                        </div>
                      </button>
                      <button
                        type="button"
                        className="oysterun-bug-file-remove"
                        aria-label={`Remove ${att.filename}`}
                        onClick={() => handleRemoveRow(row)}
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M6 6l12 12M18 6L6 18" />
                        </svg>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="oysterun-bug-section-card">
            <label className="oysterun-bug-diag-toggle">
              <input
                type="checkbox"
                data-testid="oysterun-bug-include-diagnostics"
                checked={includeDiagnostics}
                onChange={(e) => {
                  markUserEdited('include_diagnostics');
                  setIncludeDiagnostics(e.target.checked);
                }}
              />
              <span className="oysterun-bug-diag-copy">
                <span className="oysterun-bug-label">Include sanitized diagnostic report</span>
                <span className="oysterun-bug-diag-desc">
                  Host version, OS/arch, Node version, route, viewport, and sanitized error codes.
                  Zero chat messages, local paths, source code, or secrets.
                </span>
              </span>
            </label>

            {includeDiagnostics && (
              <div className="oysterun-bug-file-row is-clickable">
                <button
                  type="button"
                  className="oysterun-bug-file-main-btn"
                  data-testid="oysterun-bug-diagnostics-row"
                  onClick={handleOpenDiagnosticsPreview}
                >
                  <AttachmentIcon kind="text" />
                  <div className="oysterun-bug-file-info">
                    <span className="oysterun-bug-file-name">diagnostics-summary.json</span>
                    <span className="oysterun-bug-file-sub">
                      {diagnosticsSizeBytes > 0 ? `${formatFileSize(diagnosticsSizeBytes)} · ` : ''}
                      Click to preview
                    </span>
                  </div>
                </button>
              </div>
            )}
          </div>
        </div>
      </OysterunOverlay>

      <OysterunOverlay
        open={Boolean(preview)}
        title={previewTitle}
        subtitle={previewSubtitle}
        onClose={closePreview}
        closeLabel="Close preview"
        labelledBy="oysterun-bug-preview-title"
        testId="oysterun-bug-preview-modal"
        dialogClassName="oysterun-bug-preview-dialog"
        backdropClassName="oysterun-bug-preview-backdrop"
        footer={
          <div className="oysterun-bug-preview-footer">
            <button
              type="button"
              className="oysterun-bug-back-btn"
              data-testid="oysterun-bug-preview-back"
              onClick={closePreview}
            >
              Back to Bug Report
            </button>
          </div>
        }
      >
        <div className="oysterun-bug-preview-stage">
          {preview?.loading && <span className="oysterun-bug-hint">Loading preview…</span>}
          {!preview?.loading && preview?.error && (
            <span className="oysterun-bug-field-error">{preview.error}</span>
          )}
          {!preview?.loading && !preview?.error && preview?.kind === 'diagnostics' && (
            <pre className="oysterun-bug-preview-code" data-testid="oysterun-bug-diagnostics-json">
              {preview.text}
            </pre>
          )}
          {!preview?.loading &&
            !preview?.error &&
            preview?.kind === 'attachment' &&
            preview.attachment.kind === 'image' &&
            preview.objectUrl && <img src={preview.objectUrl} alt={preview.attachment.filename} />}
          {!preview?.loading &&
            !preview?.error &&
            preview?.kind === 'attachment' &&
            preview.attachment.kind === 'video' &&
            preview.objectUrl && <video controls playsInline src={preview.objectUrl} />}
          {!preview?.loading &&
            !preview?.error &&
            preview?.kind === 'attachment' &&
            preview.attachment.kind === 'text' && (
              <pre className="oysterun-bug-preview-code">{preview.textContent ?? ''}</pre>
            )}
        </div>
      </OysterunOverlay>
    </>
  );
}
