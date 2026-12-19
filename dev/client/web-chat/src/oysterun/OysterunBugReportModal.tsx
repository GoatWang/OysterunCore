import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clearOysterunBugReportDraft,
  deleteOysterunBugReportUpload,
  fetchOysterunBugReportContext,
  fetchOysterunBugReportDiagnosticsPreview,
  fetchOysterunBugReportDraftWithMeta,
  fetchOysterunBugReportUploadBlob,
  oysterunHostPageErrorText,
  saveOysterunBugReportDraftWithMeta,
  submitOysterunBugReport,
  uploadOysterunBugReportFile,
  type OysterunBugReportAttachment,
  type OysterunBugReportDraft,
  type OysterunBugReportDraftEvent,
} from './OysterunHostClient';
import {
  createDraftPersistenceController,
  type DraftPersistenceController,
} from './draftPersistenceController';
import {
  getOysterunTabClientId,
  mergeExternalDraftAttachments,
  mergeExternalDraftFields,
  shouldIgnoreExternalDraftEvent,
} from './oysterunHostDraftSync';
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

type EditableFieldKey =
  | 'title'
  | 'affected_surface'
  | 'what_happened'
  | 'steps_to_reproduce'
  | 'expected_behavior'
  | 'contact_email'
  | 'include_diagnostics';

type DraftFieldKey = EditableFieldKey | 'attachments';

type DraftPayload = {
  title: string;
  affected_surface: string;
  what_happened: string;
  steps_to_reproduce: string;
  expected_behavior: string;
  contact_email: string;
  environment_notes: string;
  include_diagnostics: boolean;
  attachments: string[];
};

type EditableFieldsSnapshot = {
  title: string;
  affected_surface: string;
  what_happened: string;
  steps_to_reproduce: string;
  expected_behavior: string;
  contact_email: string;
  include_diagnostics: boolean;
};

type Props = {
  open: boolean;
  externalEvent?: OysterunBugReportDraftEvent | null;
  /** @deprecated kept optional for backward compatibility */
  syncVersion?: number;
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

export const OysterunBugReportModal = React.memo(function OysterunBugReportModal({
  open,
  externalEvent = null,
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
  // P849 §2.6 (Design B, Default ON): bound Host email toggle + optional override link.
  const [boundAccountEmail, setBoundAccountEmail] = useState<string | null>(null);
  const [includeAccountEmail, setIncludeAccountEmail] = useState(true);
  const [useDifferentEmail, setUseDifferentEmail] = useState(false);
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

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const hydratedRef = useRef(false);
  const wasOpenRef = useRef(false);
  const lastHandledExternalEventRef = useRef<OysterunBugReportDraftEvent | null>(externalEvent);
  const lastLegacySyncVersionRef = useRef(syncVersion);
  const earlyUserEditedRef = useRef(false);
  const dirtyFieldsRef = useRef<Set<DraftFieldKey>>(new Set());
  const fieldEditSeqRef = useRef<Partial<Record<DraftFieldKey, number>>>({});
  const focusedFieldRef = useRef<EditableFieldKey | null>(null);
  const isComposingRef = useRef(false);
  const deletedUploadIdsRef = useRef<Set<string>>(new Set());
  const lastKnownRevisionRef = useRef(0);
  const opGenerationRef = useRef(0);
  const pendingExternalDraftRef = useRef<OysterunBugReportDraft | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onDraftPresenceChangeRef = useRef(onDraftPresenceChange);
  onDraftPresenceChangeRef.current = onDraftPresenceChange;
  const lastReportedDraftPresenceRef = useRef<boolean | null>(null);

  const reportDraftPresence = useCallback((hasDraft: boolean) => {
    if (lastReportedDraftPresenceRef.current === hasDraft) return;
    lastReportedDraftPresenceRef.current = hasDraft;
    onDraftPresenceChangeRef.current(hasDraft);
  }, []);

  const uploadedAttachments = useMemo(
    () =>
      rows
        .filter((row): row is Extract<UploadRow, { status: 'uploaded' }> => row.status === 'uploaded')
        .map((row) => row.attachment),
    [rows]
  );

  const localFieldsRef = useRef<EditableFieldsSnapshot>({
    title,
    affected_surface: affectedSurface,
    what_happened: whatHappened,
    steps_to_reproduce: stepsToReproduce,
    expected_behavior: expectedBehavior,
    contact_email: contactEmail,
    include_diagnostics: includeDiagnostics,
  });
  localFieldsRef.current = {
    title,
    affected_surface: affectedSurface,
    what_happened: whatHappened,
    steps_to_reproduce: stepsToReproduce,
    expected_behavior: expectedBehavior,
    contact_email: contactEmail,
    include_diagnostics: includeDiagnostics,
  };

  const latestPayloadRef = useRef<DraftPayload>({
    title,
    affected_surface: affectedSurface,
    what_happened: whatHappened,
    steps_to_reproduce: stepsToReproduce,
    expected_behavior: expectedBehavior,
    contact_email: contactEmail,
    environment_notes: environmentNotes,
    include_diagnostics: includeDiagnostics,
    attachments: uploadedAttachments.map((a) => a.upload_id),
  });
  latestPayloadRef.current = {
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

  const persistenceRef = useRef<DraftPersistenceController | null>(null);
  if (!persistenceRef.current) {
    persistenceRef.current = createDraftPersistenceController<
      DraftPayload,
      { draft: OysterunBugReportDraft | null; revision: number; stale: boolean }
    >(
      {
        getSnapshot: () => ({
          ...latestPayloadRef.current,
          attachments: [...latestPayloadRef.current.attachments],
        }),
        save: (snapshot, { signal }) => saveOysterunBugReportDraftWithMeta(snapshot, { signal }),
        onSaved: (result, { seq, isSynced }) => {
          if (result.revision > lastKnownRevisionRef.current) {
            lastKnownRevisionRef.current = result.revision;
          }
          for (const field of Array.from(dirtyFieldsRef.current)) {
            if ((fieldEditSeqRef.current[field] ?? 0) <= seq) {
              dirtyFieldsRef.current.delete(field);
            }
          }
          const serverAttachmentIds = new Set(
            (result.draft?.attachments || []).map((att) => att.upload_id)
          );
          for (const deletedId of Array.from(deletedUploadIdsRef.current)) {
            if (!serverAttachmentIds.has(deletedId)) {
              deletedUploadIdsRef.current.delete(deletedId);
            }
          }
          const present = Boolean(result.draft);
          // Push-only invariant: NEVER write PUT responses back into form inputs.
          setDraftSaved(present && isSynced);
          reportDraftPresence(present);
        },
        onError: () => {
          // Keep local editor state 100% untouched; Layer 1 handles bounded retry.
          setDraftSaved(false);
        },
      },
      { debounceMs: AUTO_SAVE_DEBOUNCE_MS }
    );
  }

  useEffect(() => {
    return () => {
      persistenceRef.current?.dispose();
    };
  }, []);

  const markUserEdited = useCallback((field: DraftFieldKey) => {
    dirtyFieldsRef.current.add(field);
    const persistence = persistenceRef.current;
    if (!persistence) return;
    if (hydratedRef.current) {
      persistence.markDirty();
      fieldEditSeqRef.current[field] = persistence.getEditSeq();
    } else {
      earlyUserEditedRef.current = true;
      fieldEditSeqRef.current[field] = persistence.getEditSeq() + 1;
    }
  }, []);

  const applyDraftToForm = useCallback(
    (
      draft: OysterunBugReportDraft | null,
      options?: {
        dirtyFields?: ReadonlySet<DraftFieldKey>;
        focusedField?: EditableFieldKey | null;
      }
    ) => {
      if (!draft) {
        setTitle('');
        setAffectedSurface('Chat');
        setWhatHappened('');
        setStepsToReproduce('');
        setExpectedBehavior('');
        setContactEmail('');
        setIncludeAccountEmail(true);
        setUseDifferentEmail(false);
        setEnvironmentNotes('');
        setIncludeDiagnostics(true);
        setDraftSource('manual');
        setDraftedBySessionName(null);
        setRows((prev) => prev.filter((r) => r.status === 'uploading' || r.status === 'error'));
        setDraftSaved(false);
        reportDraftPresence(false);
        return;
      }

      const dirtyEditable = new Set<EditableFieldKey>();
      if (options?.dirtyFields) {
        for (const key of options.dirtyFields) {
          if (key !== 'attachments') dirtyEditable.add(key);
        }
      }
      const serverEditable: EditableFieldsSnapshot = {
        title: draft.title || '',
        affected_surface: draft.affected_surface || 'Chat',
        what_happened: draft.what_happened || '',
        steps_to_reproduce: draft.steps_to_reproduce || '',
        expected_behavior: draft.expected_behavior || '',
        contact_email: draft.contact_email || '',
        include_diagnostics: draft.include_diagnostics !== false,
      };
      const { merged, changedKeys } = mergeExternalDraftFields(
        localFieldsRef.current,
        serverEditable,
        {
          dirtyFields: dirtyEditable,
          focusedField: options?.focusedField ?? null,
        }
      );

      for (const key of changedKeys) {
        if (key === 'title') setTitle(merged.title);
        else if (key === 'affected_surface') setAffectedSurface(merged.affected_surface);
        else if (key === 'what_happened') setWhatHappened(merged.what_happened);
        else if (key === 'steps_to_reproduce') setStepsToReproduce(merged.steps_to_reproduce);
        else if (key === 'expected_behavior') setExpectedBehavior(merged.expected_behavior);
        else if (key === 'contact_email') setContactEmail(merged.contact_email);
        else if (key === 'include_diagnostics') setIncludeDiagnostics(merged.include_diagnostics);
      }

      setEnvironmentNotes(draft.environment_notes || '');
      setDraftSource(draft.source === 'agent' ? 'agent' : 'manual');
      setDraftedBySessionName(draft.drafted_by_session_name || null);

      const keepLocalAttachments = Boolean(options?.dirtyFields?.has('attachments'));
      setRows((prev) => {
        const activeTransient = prev.filter((r) => r.status === 'uploading' || r.status === 'error');
        const localUploaded = prev
          .filter((r): r is Extract<UploadRow, { status: 'uploaded' }> => r.status === 'uploaded')
          .map((r) => r.attachment);
        const serverAttachments = draft.attachments || [];
        const mergedAttachments = keepLocalAttachments
          ? mergeExternalDraftAttachments(
              localUploaded,
              serverAttachments,
              deletedUploadIdsRef.current
            )
          : serverAttachments.filter((att) => !deletedUploadIdsRef.current.has(att.upload_id));
        const uploadedRows: UploadRow[] = mergedAttachments.map((att) => ({
          localId: att.upload_id,
          status: 'uploaded',
          attachment: att,
        }));
        return [...uploadedRows, ...activeTransient];
      });

      const hasProtectedDirty = Boolean(options?.dirtyFields && options.dirtyFields.size > 0);
      setDraftSaved(!hasProtectedDirty);
      reportDraftPresence(true);
    },
    [reportDraftPresence]
  );

  // Initial open hydration: wait for any in-flight close flush from this tab first,
  // then fetch once and merge non-destructively (never clobbering early edits).
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      hydratedRef.current = false;
      focusedFieldRef.current = null;
      pendingExternalDraftRef.current = null;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    lastHandledExternalEventRef.current = externalEvent;
    lastLegacySyncVersionRef.current = syncVersion;

    const gen = opGenerationRef.current;
    earlyUserEditedRef.current = false;
    dirtyFieldsRef.current.clear();
    fieldEditSeqRef.current = {};
    deletedUploadIdsRef.current.clear();
    hydratedRef.current = false;

    let cancelled = false;
    void (async () => {
      try {
        await persistenceRef.current?.waitForIdle();
        if (cancelled || opGenerationRef.current !== gen) return;
        const { draft, revision } = await fetchOysterunBugReportDraftWithMeta();
        if (cancelled || opGenerationRef.current !== gen) return;
        if (revision > lastKnownRevisionRef.current) {
          lastKnownRevisionRef.current = revision;
        }
        if (earlyUserEditedRef.current) {
          if (draft) {
            applyDraftToForm(draft, {
              dirtyFields: dirtyFieldsRef.current,
              focusedField: focusedFieldRef.current,
            });
          }
        } else {
          applyDraftToForm(draft);
        }
        hydratedRef.current = true;
        if (earlyUserEditedRef.current) {
          earlyUserEditedRef.current = false;
          persistenceRef.current?.markDirty();
          const seq = persistenceRef.current?.getEditSeq() ?? 0;
          for (const f of dirtyFieldsRef.current) {
            fieldEditSeqRef.current[f] = seq;
          }
        }
      } catch {
        if (cancelled || opGenerationRef.current !== gen) return;
        hydratedRef.current = true;
        if (earlyUserEditedRef.current) {
          earlyUserEditedRef.current = false;
          persistenceRef.current?.markDirty();
          const seq = persistenceRef.current?.getEditSeq() ?? 0;
          for (const f of dirtyFieldsRef.current) {
            fieldEditSeqRef.current[f] = seq;
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, applyDraftToForm]); // eslint-disable-line react-hooks/exhaustive-deps

  // Handle genuine EXTERNAL WS updates while modal is open (Option A: non-destructive
  // field-level merge; self-echoes and stale revisions are ignored completely).
  useEffect(() => {
    if (!open) {
      lastHandledExternalEventRef.current = externalEvent;
      lastLegacySyncVersionRef.current = syncVersion;
      return;
    }

    const eventChanged = externalEvent && externalEvent !== lastHandledExternalEventRef.current;
    const legacyChanged =
      !externalEvent &&
      syncVersion !== undefined &&
      syncVersion !== lastLegacySyncVersionRef.current;

    lastHandledExternalEventRef.current = externalEvent;
    lastLegacySyncVersionRef.current = syncVersion;

    if (!eventChanged && !legacyChanged) return;

    if (eventChanged && externalEvent) {
      if (
        externalEvent.is_self ||
        shouldIgnoreExternalDraftEvent(externalEvent, {
          clientId: getOysterunTabClientId(),
          lastKnownRevision: lastKnownRevisionRef.current,
        })
      ) {
        return;
      }

      if (
        externalEvent.kind === 'bug_report.draft_cleared' ||
        externalEvent.kind === 'bug_report.submitted'
      ) {
        if (
          typeof externalEvent.revision === 'number' &&
          externalEvent.revision > lastKnownRevisionRef.current
        ) {
          lastKnownRevisionRef.current = externalEvent.revision;
        }
        const hasActiveLocalEdits =
          dirtyFieldsRef.current.size > 0 ||
          focusedFieldRef.current !== null ||
          Boolean(persistenceRef.current?.isDirty());
        if (!hasActiveLocalEdits) {
          applyDraftToForm(null);
          if (externalEvent.kind === 'bug_report.submitted') {
            onCloseRef.current();
          }
        } else {
          // User is actively typing new edits: preserve their text, only drop deleted server attachments.
          setRows((prev) => prev.filter((r) => r.status !== 'uploaded'));
        }
        return;
      }
    }

    const gen = opGenerationRef.current;
    let cancelled = false;
    void fetchOysterunBugReportDraftWithMeta()
      .then(({ draft, revision }) => {
        if (cancelled || opGenerationRef.current !== gen) return;
        if (revision > 0 && revision <= lastKnownRevisionRef.current) return;
        if (revision > lastKnownRevisionRef.current) {
          lastKnownRevisionRef.current = revision;
        }
        if (!draft) {
          const hasActiveLocalEdits =
            dirtyFieldsRef.current.size > 0 ||
            focusedFieldRef.current !== null ||
            Boolean(persistenceRef.current?.isDirty());
          if (!hasActiveLocalEdits) {
            applyDraftToForm(null);
          }
          return;
        }
        if (isComposingRef.current) {
          pendingExternalDraftRef.current = draft;
          return;
        }
        applyDraftToForm(draft, {
          dirtyFields: dirtyFieldsRef.current,
          focusedField: focusedFieldRef.current,
        });
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [open, externalEvent, syncVersion, applyDraftToForm]);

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

  // P849 §2.6: Fetch authenticated Host binding context for Design B contact email toggle.
  // Fail-soft to null (unbound / empty email) so the manual Contact email box always works.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void fetchOysterunBugReportContext()
      .then((ctx) => {
        if (cancelled) return;
        const nextEmail = ctx.bound && ctx.bound_email_display ? ctx.bound_email_display : null;
        setBoundAccountEmail(nextEmail);
        if (nextEmail) {
          const existingManual = localFieldsRef.current.contact_email.trim();
          if (existingManual && existingManual !== nextEmail) {
            setUseDifferentEmail(true);
          }
        } else {
          setUseDifferentEmail(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBoundAccountEmail(null);
          setUseDifferentEmail(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const hasBoundAccountEmail = Boolean(boundAccountEmail);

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
    if (hasBoundAccountEmail && !useDifferentEmail) return false;
    const trimmed = contactEmail.trim();
    return Boolean(trimmed) && (trimmed.length > 254 || !BASIC_EMAIL_RE.test(trimmed));
  }, [contactEmail, hasBoundAccountEmail, useDifferentEmail]);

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

  const flushDraftIfDirty = useCallback((force = false) => {
    const persistence = persistenceRef.current;
    if (!persistence) return;
    if (earlyUserEditedRef.current && !hydratedRef.current) {
      earlyUserEditedRef.current = false;
      persistence.markDirty();
      const seq = persistence.getEditSeq();
      for (const f of dirtyFieldsRef.current) {
        fieldEditSeqRef.current[f] = seq;
      }
    }
    if (persistence.isDirty()) {
      void persistence.flush({ force });
    }
  }, []);

  // Flush dirty edits before iOS Safari / WKWebView suspends the WebRTC DataChannel.
  useEffect(() => {
    if (!open) return;
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushDraftIfDirty(true);
      }
    };
    const handlePageHide = () => {
      flushDraftIfDirty(true);
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [open, flushDraftIfDirty]);

  const closePreview = useCallback(() => {
    setPreview((current) => {
      if (current?.kind === 'attachment' && current.objectUrl) {
        URL.revokeObjectURL(current.objectUrl);
      }
      return null;
    });
  }, []);

  const handleSilentClose = useCallback(() => {
    flushDraftIfDirty(true);
    closePreview();
    onCloseRef.current();
  }, [closePreview, flushDraftIfDirty]);

  const handleSilentCloseRef = useRef(handleSilentClose);
  handleSilentCloseRef.current = handleSilentClose;
  const closePreviewRef = useRef(closePreview);
  closePreviewRef.current = closePreview;
  const hasPreview = Boolean(preview);

  // Escape closes preview first, otherwise silently closes Bug Report modal.
  // Refs keep listener stable across parent re-renders and iOS viewport resizes.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (hasPreview) {
        closePreviewRef.current();
      } else {
        handleSilentCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, hasPreview]);

  const handleFieldFocus = useCallback((field: EditableFieldKey) => {
    focusedFieldRef.current = field;
  }, []);

  const handleFieldBlur = useCallback(
    (field: EditableFieldKey) => {
      if (focusedFieldRef.current === field) {
        focusedFieldRef.current = null;
      }
      if (hydratedRef.current && persistenceRef.current?.isDirty()) {
        void persistenceRef.current.flush();
      }
    },
    []
  );

  const handleCompositionStart = useCallback(() => {
    isComposingRef.current = true;
    persistenceRef.current?.setComposing(true);
  }, []);

  const handleCompositionEnd = useCallback(() => {
    isComposingRef.current = false;
    persistenceRef.current?.setComposing(false);
    const pending = pendingExternalDraftRef.current;
    if (pending) {
      pendingExternalDraftRef.current = null;
      applyDraftToForm(pending, {
        dirtyFields: dirtyFieldsRef.current,
        focusedField: focusedFieldRef.current,
      });
    }
  }, [applyDraftToForm]);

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
          deletedUploadIdsRef.current.delete(attachment.upload_id);
          if (!latestPayloadRef.current.attachments.includes(attachment.upload_id)) {
            latestPayloadRef.current = {
              ...latestPayloadRef.current,
              attachments: [...latestPayloadRef.current.attachments, attachment.upload_id],
            };
          }
          setRows((prev) =>
            prev.map((r) =>
              r.localId === localId
                ? { localId: attachment.upload_id, status: 'uploaded', attachment }
                : r
            )
          );
          markUserEdited('attachments');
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
    [rows, markUserEdited]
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
      if (row.status === 'uploading') {
        row.controller.abort();
        setRows((prev) => prev.filter((r) => r.localId !== row.localId));
        markUserEdited('attachments');
        return;
      }
      if (row.status === 'error') {
        setRows((prev) => prev.filter((r) => r.localId !== row.localId));
        return;
      }
      const removedId = row.attachment.upload_id;
      deletedUploadIdsRef.current.add(removedId);
      latestPayloadRef.current = {
        ...latestPayloadRef.current,
        attachments: latestPayloadRef.current.attachments.filter((id) => id !== removedId),
      };
      setRows((prev) => prev.filter((r) => r.localId !== row.localId));
      markUserEdited('attachments');
      void deleteOysterunBugReportUpload(removedId)
        .then((res) => {
          if (res.revision > lastKnownRevisionRef.current) {
            lastKnownRevisionRef.current = res.revision;
          }
        })
        .catch(() => undefined);
    },
    [markUserEdited]
  );

  const handleClear = useCallback(async () => {
    opGenerationRef.current += 1;
    persistenceRef.current?.invalidate();
    earlyUserEditedRef.current = false;
    dirtyFieldsRef.current.clear();
    fieldEditSeqRef.current = {};
    deletedUploadIdsRef.current.clear();
    pendingExternalDraftRef.current = null;
    for (const row of rows) {
      if (row.status === 'uploading') row.controller.abort();
    }
    try {
      const res = await clearOysterunBugReportDraft();
      if (res.revision > lastKnownRevisionRef.current) {
        lastKnownRevisionRef.current = res.revision;
      }
    } catch {
      // Clear local UI state regardless so user isn't stuck
    }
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
    opGenerationRef.current += 1;
    persistenceRef.current?.invalidate();
    setSubmitting(true);
    try {
      const effectiveContactEmail = hasBoundAccountEmail
        ? useDifferentEmail
          ? contactEmail.trim()
          : includeAccountEmail
            ? boundAccountEmail || ''
            : ''
        : contactEmail.trim();
      const res = await submitOysterunBugReport({
        title: title.trim(),
        affected_surface: affectedSurface,
        what_happened: whatHappened.trim(),
        steps_to_reproduce: stepsToReproduce.trim(),
        expected_behavior: expectedBehavior.trim(),
        contact_email: effectiveContactEmail,
        environment_notes: environmentNotes.trim(),
        include_diagnostics: includeDiagnostics,
        attachments: uploadedAttachments.map((a) => a.upload_id),
        source: draftSource,
        client_diagnostics: collectClientDiagnostics(sidebarOpen, phone),
      });
      if (typeof res.revision === 'number' && res.revision > lastKnownRevisionRef.current) {
        lastKnownRevisionRef.current = res.revision;
      }
      const reportId = res.report_id || res.reference_id;
      earlyUserEditedRef.current = false;
      dirtyFieldsRef.current.clear();
      fieldEditSeqRef.current = {};
      deletedUploadIdsRef.current.clear();
      pendingExternalDraftRef.current = null;
      setRows([]);
      applyDraftToForm(null);
      closePreview();
      onCloseRef.current();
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
    hasBoundAccountEmail,
    boundAccountEmail,
    includeAccountEmail,
    useDifferentEmail,
    environmentNotes,
    includeDiagnostics,
    uploadedAttachments,
    draftSource,
    sidebarOpen,
    phone,
    applyDraftToForm,
    closePreview,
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
        <div
          className="oysterun-bug-form"
          onPaste={handlePaste}
          onCompositionStart={handleCompositionStart}
          onCompositionEnd={handleCompositionEnd}
        >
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
                onFocus={() => handleFieldFocus('title')}
                onBlur={() => handleFieldBlur('title')}
                onChange={(e) => {
                  const next = e.target.value;
                  localFieldsRef.current = { ...localFieldsRef.current, title: next };
                  latestPayloadRef.current = { ...latestPayloadRef.current, title: next };
                  markUserEdited('title');
                  setTitle(next);
                }}
              />
            </label>

            <label className="oysterun-bug-field">
              <span className="oysterun-bug-label">Affected surface</span>
              <select
                className="oysterun-bug-select"
                data-testid="oysterun-bug-surface"
                value={affectedSurface}
                onFocus={() => handleFieldFocus('affected_surface')}
                onBlur={() => handleFieldBlur('affected_surface')}
                onChange={(e) => {
                  const next = e.target.value;
                  localFieldsRef.current = { ...localFieldsRef.current, affected_surface: next };
                  latestPayloadRef.current = { ...latestPayloadRef.current, affected_surface: next };
                  markUserEdited('affected_surface');
                  setAffectedSurface(next);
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
              onFocus={() => handleFieldFocus('what_happened')}
              onBlur={() => handleFieldBlur('what_happened')}
              onChange={(e) => {
                const next = e.target.value;
                localFieldsRef.current = { ...localFieldsRef.current, what_happened: next };
                latestPayloadRef.current = { ...latestPayloadRef.current, what_happened: next };
                markUserEdited('what_happened');
                setWhatHappened(next);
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
              onFocus={() => handleFieldFocus('steps_to_reproduce')}
              onBlur={() => handleFieldBlur('steps_to_reproduce')}
              onChange={(e) => {
                const next = e.target.value;
                localFieldsRef.current = { ...localFieldsRef.current, steps_to_reproduce: next };
                latestPayloadRef.current = { ...latestPayloadRef.current, steps_to_reproduce: next };
                markUserEdited('steps_to_reproduce');
                setStepsToReproduce(next);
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
              onFocus={() => handleFieldFocus('expected_behavior')}
              onBlur={() => handleFieldBlur('expected_behavior')}
              onChange={(e) => {
                const next = e.target.value;
                localFieldsRef.current = { ...localFieldsRef.current, expected_behavior: next };
                latestPayloadRef.current = { ...latestPayloadRef.current, expected_behavior: next };
                markUserEdited('expected_behavior');
                setExpectedBehavior(next);
              }}
            />
          </label>

          {hasBoundAccountEmail ? (
            <div className="oysterun-bug-section-card oysterun-bug-email-toggle-card" data-testid="oysterun-bug-email-toggle-card">
              <div className="oysterun-bug-email-toggle-row">
                <label className="oysterun-bug-diag-toggle oysterun-bug-email-toggle-label">
                  <input
                    type="checkbox"
                    data-testid="oysterun-bug-email-toggle"
                    checked={!useDifferentEmail && includeAccountEmail}
                    disabled={useDifferentEmail}
                    onChange={(e) => {
                      setIncludeAccountEmail(e.target.checked);
                    }}
                  />
                  <span className="oysterun-bug-diag-copy">
                    <span className="oysterun-bug-label">
                      Include account email for follow-up ({boundAccountEmail})
                    </span>
                    <span className="oysterun-bug-diag-desc">
                      {useDifferentEmail
                        ? 'Using the custom email entered below for this submission.'
                        : includeAccountEmail
                          ? 'Your bound account email will be included with this report.'
                          : 'Turned off — this report will be submitted anonymously without an email.'}
                    </span>
                  </span>
                </label>
              </div>
              <div className="oysterun-bug-email-override-bar">
                <button
                  type="button"
                  className="oysterun-bug-link-btn"
                  data-testid="oysterun-bug-use-different-email"
                  onClick={() => {
                    if (useDifferentEmail) {
                      setUseDifferentEmail(false);
                      localFieldsRef.current = { ...localFieldsRef.current, contact_email: '' };
                      latestPayloadRef.current = { ...latestPayloadRef.current, contact_email: '' };
                      setContactEmail('');
                      markUserEdited('contact_email');
                    } else {
                      setUseDifferentEmail(true);
                    }
                  }}
                >
                  {useDifferentEmail ? 'Use account email instead' : 'Use a different email'}
                </button>
              </div>
              {useDifferentEmail && (
                <label className="oysterun-bug-field">
                  <span className="oysterun-bug-label-row">
                    <span className="oysterun-bug-label">Different contact email</span>
                    <span className="oysterun-bug-hint">Overrides account email for this report</span>
                  </span>
                  <input
                    type="email"
                    className={`oysterun-bug-input ${emailInvalid ? 'is-invalid' : ''}`.trim()}
                    data-testid="oysterun-bug-email"
                    value={contactEmail}
                    maxLength={254}
                    autoComplete="off"
                    placeholder="name@example.com"
                    onFocus={() => handleFieldFocus('contact_email')}
                    onBlur={() => handleFieldBlur('contact_email')}
                    onChange={(e) => {
                      const next = e.target.value;
                      localFieldsRef.current = { ...localFieldsRef.current, contact_email: next };
                      latestPayloadRef.current = { ...latestPayloadRef.current, contact_email: next };
                      markUserEdited('contact_email');
                      setContactEmail(next);
                    }}
                  />
                  {emailInvalid && (
                    <span className="oysterun-bug-field-error">
                      Enter a valid email address or leave this field blank.
                    </span>
                  )}
                </label>
              )}
            </div>
          ) : (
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
                onFocus={() => handleFieldFocus('contact_email')}
                onBlur={() => handleFieldBlur('contact_email')}
                onChange={(e) => {
                  const next = e.target.value;
                  localFieldsRef.current = { ...localFieldsRef.current, contact_email: next };
                  latestPayloadRef.current = { ...latestPayloadRef.current, contact_email: next };
                  markUserEdited('contact_email');
                  setContactEmail(next);
                }}
              />
              {emailInvalid && (
                <span className="oysterun-bug-field-error">
                  Enter a valid email address or leave this field blank.
                </span>
              )}
            </label>
          )}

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
                onFocus={() => handleFieldFocus('include_diagnostics')}
                onBlur={() => handleFieldBlur('include_diagnostics')}
                onChange={(e) => {
                  const next = e.target.checked;
                  localFieldsRef.current = { ...localFieldsRef.current, include_diagnostics: next };
                  latestPayloadRef.current = { ...latestPayloadRef.current, include_diagnostics: next };
                  markUserEdited('include_diagnostics');
                  setIncludeDiagnostics(next);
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
});
