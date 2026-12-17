import { oysterunRestoreFailureTag } from '../../OysterunRestoreFailureText';
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { getProviderAvatar } from '../../../../../provider-avatars/provider-avatar.mjs';
import { oysterunHostPageErrorText, requestOysterunSessionSurface } from '../../OysterunHostClient';
import { SharedHostFrame } from '../shared/SharedHostFrame';
import { showOysterunShellNotice } from '../../OysterunShellNotice';
import { SessionActionIcon } from '../../sessionRowActions';
import {
  folderName as rowFolderName,
  relativeTime,
  resumeUnavailableReason,
  runtimeLabel,
} from './SessionsSurface';

type FolderValidation = { path?: string };
type CollectionRow = {
  kind?: string;
  session_id: string;
  session_name?: string | null;
  agent_id?: string;
  agent_name?: string | null;
  agent_folder?: string | null;
  agent_folder_real_path?: string | null;
  runtime?: string | null;
  model?: string | null;
  started_at?: string | null;
  created_at?: string | null;
  last_active_at?: string | null;
  resume_supported?: boolean;
  resume_unavailable_reason?: string | null;
  restore_failed?: boolean;
  restore_failed_reason?: string | null;
  restore_failed_oom_confirmed?: boolean;
};
type FolderHistoryResponse = { sessions?: CollectionRow[] };
type PreviewResponse = {
  previews?: Array<{ session_id: string; last_message_preview?: string | null }>;
};

// Same History row as the Sessions page, with the beta.32 inline Resume and
// Duplicate Setup icon actions (the History menu items) instead of a menu.
export function folderSessionResumeAction({
  supported,
  reason,
  onResume,
  showReason,
}: {
  supported: boolean;
  reason: string;
  onResume: () => void;
  showReason: (reason: string) => void;
}): void {
  if (!supported) {
    showReason(reason);
    return;
  }
  onResume();
}

function FolderSessionRow({
  row,
  preview,
  onResume,
  onDuplicate,
}: {
  row: CollectionRow;
  preview: string | null | undefined;
  onResume: () => void;
  onDuplicate: () => void;
}) {
  const avatar = getProviderAvatar(row.runtime ?? null);
  const title = row.session_name || row.agent_name || row.agent_id || row.session_id;
  const previewText =
    (preview === undefined ? 'Loading latest message...' : preview) ||
    `${runtimeLabel(row.runtime ?? null)} · ${row.model || 'default model'} · ${rowFolderName(
      row.agent_folder || null
    )}`;
  const resumeLabel = row.resume_supported
    ? 'Resume Chat'
    : resumeUnavailableReason({
        resume_unavailable_reason: row.resume_unavailable_reason,
      } as Parameters<typeof resumeUnavailableReason>[0]);
  return (
    <article
      className="collection-row session-list-row session-list-row-history session-list-row-inline-actions"
      data-history-session-id={row.session_id}
      data-agent-id={row.agent_id}
      data-session-preview-status={preview === undefined ? 'loading' : 'ready'}
      data-completed-session-unread="false"
    >
      <div className="collection-row-main session-row-main">
        <span className="session-row-unread-slot" aria-hidden="true" />
        <span
          className="collection-row-avatar session-row-avatar"
          aria-hidden="true"
          style={avatar.background ? { background: avatar.background } : undefined}
        >
          <img
            src={avatar.src}
            alt=""
            className={`session-provider-avatar${
              avatar.background
                ? avatar.bakedRim
                  ? ' provider-icon-rim'
                  : ' provider-icon-inset'
                : ''
            }`}
          />
        </span>
        <span className="collection-row-copy session-row-copy">
          <span className="collection-row-title-line session-row-title-line">
            <strong title={title}>{title}</strong>
            <span className="session-row-meta">
              <span>{relativeTime(row.last_active_at || row.started_at || null)}</span>
            </span>
          </span>
          <span className="session-row-preview-line">
            <span className="collection-row-preview session-row-preview">{previewText}</span>
            {row.restore_failed ? (
              <span className="session-row-status-tag session-row-restore-failed-tag" role="status">
                {oysterunRestoreFailureTag(row.restore_failed_reason, row.restore_failed_oom_confirmed)}
              </span>
            ) : null}
          </span>
        </span>
      </div>
      <div className="session-row-inline-actions">
        <button
          className="session-row-inline-action"
          type="button"
          data-folder-sessions-action="resume"
          aria-label={resumeLabel}
          title={resumeLabel}
          aria-disabled={!row.resume_supported}
          onClick={() => {
            folderSessionResumeAction({
              supported: row.resume_supported === true,
              reason: resumeLabel,
              onResume,
              showReason: (reason) => showOysterunShellNotice(reason, { error: true }),
            });
          }}
        >
          <SessionActionIcon name="resume" />
        </button>
        <button
          className="session-row-inline-action"
          type="button"
          data-folder-sessions-action="duplicate"
          aria-label="Duplicate Setup"
          title="Duplicate Setup"
          aria-disabled="false"
          onClick={onDuplicate}
        >
          <SessionActionIcon name="duplicate" />
        </button>
      </div>
    </article>
  );
}

function folderName(path: string): string {
  return path.split('/').filter(Boolean).pop() || path || 'Folder Sessions';
}

export function FolderSessionsSurface() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const folder = params.get('folder')?.trim() ?? '';
  const returnPath = params.get('return_path')?.trim() || '/app/explorer';
  const [rows, setRows] = useState<CollectionRow[] | null>(null);
  const [previews, setPreviews] = useState<Map<string, string | null> | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (error) showOysterunShellNotice(error, { error: true });
  }, [error]);

  useEffect(() => {
    let live = true;
    setRows(null);
    setPreviews(null);
    setError('');
    void requestOysterunSessionSurface<FolderValidation>('/dev/folders/validate', {
      method: 'POST',
      body: JSON.stringify({ path: folder }),
    })
      .then(async (validation) => {
        const realPath = validation.path?.trim();
        if (!realPath) throw new Error('Folder validation did not return a real path.');
        const history = await requestOysterunSessionSurface<FolderHistoryResponse>(
          `/sessions/history?folder=${encodeURIComponent(realPath)}&include_previews=0`,
          { method: 'GET' }
        );
        if (!Array.isArray(history.sessions)) {
          throw new Error('Folder session history did not return sessions.');
        }
        if (!live) return null;
        const normalizedRows = history.sessions.map((row) => ({
          ...row,
          kind: 'history',
          started_at: row.started_at || row.created_at || null,
        }));
        setRows(normalizedRows);
        if (normalizedRows.length === 0) {
          setPreviews(new Map());
          return null;
        }
        // Previews only decorate the rows, as on the Sessions page: without them
        // a row shows its runtime, model and folder.
        return requestOysterunSessionSurface<PreviewResponse>(
          `/sessions/previews?folder=${encodeURIComponent(realPath)}`
        ).catch(() => ({ previews: [] }) as PreviewResponse);
      })
      .then((decoration) => {
        if (!live || !decoration) return;
        setPreviews(
          new Map(
            (decoration.previews || []).map((preview) => [
              preview.session_id,
              preview.last_message_preview || null,
            ])
          )
        );
      })
      .catch((reason) => {
        if (live) setError(oysterunHostPageErrorText(reason));
      });
    return () => {
      live = false;
    };
  }, [folder]);

  const setupPath = useMemo(() => {
    const setup = new URLSearchParams();
    if (folder) setup.set('folder', folder);
    const query = setup.toString();
    return `/app/session-setup${query ? `?${query}` : ''}`;
  }, [folder]);

  return (
    <SharedHostFrame title={folderName(folder)} backPath={returnPath} collectionWorkspace>
      <section
        className="view view-page-scroll active"
        data-oysterun-folder-sessions-page="true"
        data-oysterun-folder-sessions-frontend="react"
      >
        <div className="collection-layout sessions-collection-layout">
          <div className="collection-shell sessions-collection-shell">
            <section className="panel collection-panel sessions-collection-panel">
              <div className="collection-list sessions-collection-list">
                <div className="folder-sessions-intro">
                  <div className="surface-action-row">
                    <button
                      className="btn-primary"
                      type="button"
                      data-oysterun-normal-session-start-action="true"
                      onClick={() => navigate(setupPath)}
                    >
                      ＋ New Session
                    </button>
                  </div>
                  {rows?.length ? (
                    <div className="meta-text folder-sessions-label">Previous Sessions</div>
                  ) : null}
                </div>
                {rows === null && !error ? (
                  <div className="empty-state">Loading sessions...</div>
                ) : null}
                {rows?.length === 0 ? (
                  <div className="empty-state sessions-empty-state">
                    <div className="sessions-empty-icon" aria-hidden="true" />
                    <strong>No previous Sessions in this folder.</strong>
                  </div>
                ) : null}
                {rows?.length ? (
                  <div className="session-section-rows">
                    {rows.map((row) => (
                      <FolderSessionRow
                        key={row.session_id}
                        row={row}
                        preview={previews ? previews.get(row.session_id) ?? null : undefined}
                        onResume={() =>
                          navigate(
                            `/app/session-setup?source_session_id=${encodeURIComponent(
                              row.session_id
                            )}&resume=1`
                          )
                        }
                        onDuplicate={() =>
                          navigate(
                            `/app/session-setup?source_session_id=${encodeURIComponent(
                              row.session_id
                            )}`
                          )
                        }
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            </section>
          </div>
        </div>
      </section>
    </SharedHostFrame>
  );
}
