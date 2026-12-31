// P610 (Owner 2026-11-19): the Host Preferences "Oysterun Skills" card and the
// one-time reminder after a Host upgrade. Rows are grouped per Agent folder and
// collapsed by default; Update all runs on the Host and this card polls its progress.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { OysterunChevron } from '../../OysterunControls';
import { showOysterunShellNotice } from '../../OysterunShellNotice';
import { oysterunTranslateUserError } from '../../oysterunUserError';

type SkillState = 'up_to_date' | 'outdated' | 'not_installed' | 'not_owned' | 'modified' | 'unreadable';
type SkillRow = { root: string; providers: string[]; target: string; state: SkillState; reason?: string; files_differ?: number };
type SkillFolder = { path: string; name: string; skills: SkillRow[] };
type JobEntry = { folder: string; root: string; providers: string[]; reason?: string; state?: string };
type SkillJob = {
  state: 'running' | 'finished'; total?: number; done?: number; current?: JobEntry; error?: string;
  updated: JobEntry[]; failed: JobEntry[]; skipped: JobEntry[]; finished_at?: string;
};
export type OysterunSkillsStatus = {
  browse_root: string; folders: SkillFolder[]; updatable: number; checked_at: string; host_version: string;
  totals: Record<SkillState, number>; job: SkillJob | null; reminder: { visible: boolean; version: string };
};
export type OysterunSkillsRequest = <T>(path: string, init?: RequestInit) => Promise<T>;

export const OYSTERUN_SKILLS_SECTION_ID = 'host-oysterun-skills-section';
const POLL_MS = 1000;
const FOLDERS_SHOWN = 8;

const aiName = (providers: string[]) => providers.map((id) => ({ claude: 'Claude', codex: 'Codex', xai: 'Grok', agy: 'agy', opencode: 'OpenCode' }[id] || id)).join(' / ');
const time = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const key = (folder: string, root: string) => `${folder}\n${root}`;
const differ = (count?: number) => (count ? (count === 1 ? '1 file differs' : `${count} files differ`) : '');

export function useOysterunSkills(request: OysterunSkillsRequest) {
  const [status, setStatus] = useState<OysterunSkillsStatus | null>(null);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);
  const live = useRef(true);
  const load = useCallback(async () => {
    try {
      const next = await request<OysterunSkillsStatus>('/skills/status');
      if (!live.current) return;
      setStatus(next);
      setError('');
    } catch (err) {
      if (!live.current) return;
      setStatus(null);
      setError(oysterunTranslateUserError(err));
    }
  }, [request]);
  useEffect(() => {
    live.current = true;
    void load();
    return () => { live.current = false; };
  }, [load]);
  const running = status?.job?.state === 'running';
  useEffect(() => {
    if (!running) return undefined;
    const timer = window.setTimeout(() => void load(), POLL_MS);
    return () => window.clearTimeout(timer);
  }, [running, status, load]);
  const updateAll = useCallback(async () => {
    setStarting(true);
    try {
      await request('/skills/update-all', { method: 'POST', body: '{}' });
    } catch (err) {
      if (live.current) {
        showOysterunShellNotice(oysterunTranslateUserError(err), { error: true });
      }
    } finally {
      await load();
      if (live.current) setStarting(false);
    }
  }, [request, load]);
  const dismissReminder = useCallback(async () => {
    setStatus((current) => (current ? { ...current, reminder: { ...current.reminder, visible: false } } : current));
    await request('/skills/reminder/dismiss', { method: 'POST', body: '{}' }).catch(() => undefined);
  }, [request]);
  return { status, error, starting, running, load, updateAll, dismissReminder };
}

type SkillsModel = ReturnType<typeof useOysterunSkills>;

export function OysterunSkillsReminder({ skills }: { skills: SkillsModel }) {
  const { status } = skills;
  if (!status?.reminder.visible || skills.running) return null;
  return <div className="table-panel oysterun-skills-reminder" id="host-oysterun-skills-reminder" role="status">
    <div className="oysterun-skills-reminder-text">
      Oysterun updated to {status.reminder.version}. {plural(status.totals.outdated, 'project Skill')} {status.totals.outdated === 1 ? 'is' : 'are'} older than this version.
    </div>
    <div className="oysterun-skills-reminder-actions">
      <button className="btn-primary" type="button" id="host-oysterun-skills-review-btn" onClick={() => {
        document.getElementById(OYSTERUN_SKILLS_SECTION_ID)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }}>Review Skills</button>
      <button className="btn-ghost" type="button" id="host-oysterun-skills-dismiss-btn" onClick={() => void skills.dismissReminder()}>Dismiss</button>
    </div>
  </div>;
}

function rowStatus(folder: string, row: SkillRow, job: SkillJob | null) {
  const id = (entry: JobEntry) => entry.root === row.root && entry.folder === folder;
  if (job) {
    const failedList = Array.isArray(job.failed) ? job.failed : [];
    const updatedList = Array.isArray(job.updated) ? job.updated : [];
    // A job result shows only while it still matches the current files.
    const failed = failedList.find(id);
    if (failed && row.state === 'outdated') {
      const reasonText = failed.reason ? oysterunTranslateUserError(failed.reason, { fallback: 'Update failed' }) : 'Update failed';
      return { label: 'Failed', detail: `${reasonText} — old copy kept`, tone: 'error' };
    }
    if (updatedList.some(id) && row.state === 'up_to_date') return { label: 'Updated', detail: '', tone: 'ok' };
    if (job.state === 'running' && row.state === 'outdated') {
      return { label: job.current && id(job.current) ? 'Updating…' : 'Waiting', detail: differ(row.files_differ), tone: 'busy' };
    }
  }
  switch (row.state) {
    case 'up_to_date': return { label: 'Up to date', detail: '', tone: 'ok' };
    case 'outdated': return { label: 'Older version', detail: differ(row.files_differ), tone: 'warn' };
    case 'not_installed': return { label: 'Not installed', detail: 'Not changed by Update all', tone: 'muted' };
    case 'not_owned': return { label: 'Not from Oysterun', detail: 'Skipped: no Oysterun marker', tone: 'muted' };
    case 'modified': return { label: 'Changed by you', detail: 'Skipped: edited after Oysterun installed it', tone: 'muted' };
    default: {
      const reasonText = row.reason ? oysterunTranslateUserError(row.reason, { fallback: 'unreadable' }) : 'unreadable';
      return { label: 'Could not read', detail: `Skipped: ${reasonText}`, tone: 'error' };
    }
  }
}

// Owner walk 2026-11-19: name the AI tools instead of "N AIs".
const SUMMARY_STATES: Array<[string, string[]]> = [
  ['failed', ['Failed']],
  ['updated', ['Updated']],
  ['older', ['Older version', 'Waiting', 'Updating…']],
  ['skipped', ['Not from Oysterun', 'Changed by you', 'Could not read']],
  ['up to date', ['Up to date']],
];

function folderSummary(folder: SkillFolder, job: SkillJob | null) {
  const installed = folder.skills.filter((row) => row.state !== 'not_installed');
  if (!installed.length) return { text: 'No Oysterun Skills', flagged: false };
  const groups = SUMMARY_STATES.map(([word, labels]) => [
    word,
    installed.filter((row) => labels.includes(rowStatus(folder.path, row, job).label)).map((row) => aiName(row.providers)),
  ] as const).filter(([, names]) => names.length);
  const text = groups.length === 1
    ? `${groups[0][1].join(', ')} · ${groups[0][0]}`
    : groups.map(([word, names]) => `${names.join(', ')} ${word}`).join(' · ');
  return { text, flagged: groups.some(([word]) => word === 'failed' || word === 'skipped') };
}

function folderOrder(folder: SkillFolder) {
  const states = folder.skills.map((row) => row.state);
  if (states.includes('outdated')) return 0;
  if (states.some((state) => ['not_owned', 'modified', 'unreadable'].includes(state))) return 1;
  if (states.includes('up_to_date')) return 2;
  return 3;
}

export function OysterunSkillsSection({ skills, titleInfo }: { skills: SkillsModel; titleInfo?: React.ReactNode }) {
  const { status, error, starting, running } = skills;
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [showAll, setShowAll] = useState(false);
  // Owner walk 2026-11-19: the folder list stays collapsed behind one summary row.
  const [listOpen, setListOpen] = useState(false);
  const [hiddenResult, setHiddenResult] = useState('');
  const job = status?.job && !(status.job.state === 'finished' && status.job.finished_at === hiddenResult) ? status.job : null;
  const finished = job?.state === 'finished' ? job : null;
  const finishedUpdated = Array.isArray(finished?.updated) ? finished.updated : [];
  const finishedSkipped = Array.isArray(finished?.skipped) ? finished.skipped : [];
  const finishedFailed = Array.isArray(finished?.failed) ? finished.failed : [];
  const finishedError = typeof finished?.error === 'string' && finished.error.trim()
    ? oysterunTranslateUserError(finished.error)
    : '';
  const folders = [...(status?.folders || [])].sort((a, b) => folderOrder(a) - folderOrder(b) || a.name.localeCompare(b.name));
  const anyInstalled = folders.some((folder) => folder.skills.some((row) => row.state !== 'not_installed'));
  const shown = showAll ? folders : folders.slice(0, FOLDERS_SHOWN);
  const listStatuses = folders.flatMap((folder) => folder.skills.filter((row) => row.state !== 'not_installed').map((row) => rowStatus(folder.path, row, job)));
  const listCount = (labels: string[]) => listStatuses.filter((entry) => labels.includes(entry.label)).length;
  const listSkipped = folders.reduce((sum, folder) => sum + folder.skills.filter((row) => ['not_owned', 'modified', 'unreadable'].includes(row.state)).length, 0);
  const listSummary = [
    plural(folders.length, 'folder'),
    listCount(['Failed']) ? `${listCount(['Failed'])} failed` : '',
    listCount(['Updated']) ? `${listCount(['Updated'])} updated` : '',
    listCount(['Older version', 'Waiting', 'Updating…']) ? `${listCount(['Older version', 'Waiting', 'Updating…'])} older` : '',
    listSkipped ? `${listSkipped} skipped` : '',
  ].filter(Boolean).join(' · ');

  let summary = 'Every Oysterun Skill is up to date';
  if (error) { summary = 'Could not read the Skill status'; }
  else if (!status) { summary = 'Checking project folders…'; }
  else if (running) { summary = `Updating ${Math.min((job?.done || 0) + 1, job?.total || 0)} of ${job?.total || 0}…`; }
  else if (finished && finishedError && !finishedUpdated.length && !finishedFailed.length && !finishedSkipped.length) {
    summary = 'Could not update Oysterun Skills';
  }
  else if (finished) { summary = `Updated ${finishedUpdated.length} · Skipped ${finishedSkipped.length} · Failed ${finishedFailed.length}`; }
  else if (!anyInstalled) { summary = 'No Oysterun Skills found under this Browser Root'; }
  else if (status.updatable) { summary = `${plural(status.updatable, 'project Skill')} ${status.updatable === 1 ? 'is' : 'are'} older than this Host version`; }

  let action: React.ReactNode;
  let hint: React.ReactNode = !titleInfo && status ? `Updates only Skill folders installed by Oysterun to this Host version (${status.host_version}). Folders without Oysterun Skills are not changed.` : '';
  if (error) {
    action = <button className="btn-primary" type="button" id="host-oysterun-skills-action-btn" onClick={() => void skills.load()}>Retry</button>;
    hint = error;
  } else if (running || starting) {
    action = <button className="btn-primary" type="button" id="host-oysterun-skills-action-btn" disabled>Updating…</button>;
    hint = 'You can leave this page; the update keeps running on the Host.';
  } else if (finished && finishedError && !finishedUpdated.length && !finishedFailed.length) {
    action = <button className="btn-primary" type="button" id="host-oysterun-skills-action-btn" onClick={() => void skills.updateAll()}>Retry</button>;
    hint = finishedError;
  } else if (finished && !finishedFailed.length && !status?.updatable) {
    action = <button className="btn-primary" type="button" id="host-oysterun-skills-action-btn" onClick={() => { setHiddenResult(finished.finished_at || ''); void skills.load(); }}>Check again</button>;
  } else if (finishedFailed.length) {
    action = <button className="btn-primary" type="button" id="host-oysterun-skills-action-btn" onClick={() => void skills.updateAll()}>{`Retry failed (${finishedFailed.length})`}</button>;
  } else {
    const count = status?.updatable || 0;
    action = <button className="btn-primary" type="button" id="host-oysterun-skills-action-btn" disabled={!count} onClick={() => void skills.updateAll()}>{count ? `Update all (${count})` : 'Update all'}</button>;
    if (status && !anyInstalled) hint = 'Oysterun Skills are installed when you start a Session with “Install/Overwrite Oysterun Skills” checked.';
  }
  if (finished && !running && !(finishedError && !finishedUpdated.length && !finishedFailed.length)) {
    const skipped = finishedSkipped.map((entry) => `${entry.folder.split('/').pop()} (${aiName(entry.providers)})`).join(', ');
    hint = <>{`Finished ${time(finished.finished_at)}`}{skipped ? ` · Skipped: ${skipped}` : ''}. Running Sessions use the new Skill on their next turn.</>;
  }

  const toggle = (path: string) => setOpen((current) => {
    const next = new Set(current);
    if (next.has(path)) next.delete(path); else next.add(path);
    return next;
  });

  return <section className="table-panel" id={OYSTERUN_SKILLS_SECTION_ID} data-oysterun-p610-skills="host-preferences">
    <div className="table-title"><div className="table-title-main"><span className="hp-title-with-info"><strong>Oysterun Skills</strong>{titleInfo}</span>{!titleInfo ? <div className="table-title-copy">Oysterun Skills tell each AI how to use this Host. Older copies in project folders can give outdated instructions.</div> : null}</div></div>
    <div className="kv-table">
      <div className="kv-label">Status</div>
      <div className="kv-value"><div className="value-stack">
        <strong id="host-oysterun-skills-summary">{summary}</strong>
        {!titleInfo && status ? <div className="field-hint">Browser Root <span className="mono-path">{status.browse_root}</span> · checked {time(status.checked_at)}</div> : null}
        {running && job?.total ? <progress className="oysterun-skills-progress" max={job.total} value={job.done || 0} /> : null}
      </div></div>
      <div className="kv-label">Action</div>
      <div className="kv-value"><div className="value-stack">{action}{hint ? <div className="field-hint" id="host-oysterun-skills-hint" role="status" aria-live="polite">{hint}</div> : null}</div></div>
      {!error && status && anyInstalled ? <>
        <div className="kv-label">Folders</div>
        <div className="kv-value"><div className="value-stack">
          <button className="oysterun-skills-list-toggle" type="button" id="host-oysterun-skills-list-toggle" aria-expanded={listOpen} aria-controls="host-oysterun-skills-folders" onClick={() => setListOpen(!listOpen)}>
            <OysterunChevron variant="inline" size={16} expanded={listOpen} className="oysterun-skills-chevron" />
            <span className={listSkipped || listCount(['Failed']) ? 'oysterun-skills-flagged' : ''}>{listSummary}</span>
          </button>
          {listOpen ? <div className="oysterun-skills-folders" id="host-oysterun-skills-folders">
      {shown.map((folder) => {
        const expanded = open.has(folder.path);
        const folderSummaryValue = folderSummary(folder, job);
        return <div className="oysterun-skills-folder" key={folder.path} data-skills-folder={folder.path}>
          <button className="oysterun-skills-folder-row" type="button" aria-expanded={expanded} onClick={() => toggle(folder.path)}>
            <span className="oysterun-skills-folder-name"><strong>{folder.name}</strong><span className="mono-path">{folder.path}</span></span>
            <span className={`oysterun-skills-folder-summary${folderSummaryValue.flagged ? ' oysterun-skills-flagged' : ''}`}>{folderSummaryValue.text}</span>
            <OysterunChevron variant="dropdown" size={16} expanded={expanded} className="oysterun-skills-chevron" />
          </button>
          {expanded ? <div className="oysterun-skills-ai-rows">
            {folder.skills.filter((row) => row.state !== 'not_installed').map((row) => {
              const value = rowStatus(folder.path, row, job);
              return <div className="oysterun-skills-ai-row" key={key(folder.path, row.root)} data-skills-root={row.root}>
                <span><strong>{aiName(row.providers)}</strong> <span className="mono-path">{row.root}</span></span>
                <span className={`oysterun-skills-state oysterun-skills-${value.tone}`}><strong>{value.label}</strong>{value.detail ? <span className="field-hint"> {value.detail}</span> : null}</span>
              </div>;
            })}
          </div> : null}
        </div>;
      })}
      {folders.length > FOLDERS_SHOWN ? <button className="btn-ghost oysterun-skills-show-all" type="button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}><OysterunChevron variant="inline" size={16} expanded={showAll} /><span>{showAll ? 'Show fewer' : `Show all (${folders.length})`}</span></button> : null}
          </div> : null}
        </div></div>
      </> : null}
    </div>
  </section>;
}
