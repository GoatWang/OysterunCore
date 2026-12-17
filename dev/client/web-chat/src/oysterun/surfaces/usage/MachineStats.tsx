// P602 (Owner 2026-11-17, design post usage-machine-tab-design-20261117): the
// Usage page's fourth tab "Machine": CPU, memory, swap and processes of the
// computer running this Host, like htop. Read only. Updates every 2 s while the
// tab is open and the page is in the foreground; Pause stops it.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { requestOysterunSessionSurface } from '../../OysterunHostClient';
import { formatOysterunBytes } from '../../formatOysterunBytes';
import { isOysterunTrafficLimitError } from '../../oysterunTrafficLimit';
import { oysterunTranslateUserError } from '../../oysterunUserError';
import { OysterunTrafficLimitCard } from './OysterunTrafficLimitCard';

type Core = { user_percent: number; system_percent: number };
type Mark = { kind: 'host' | 'session' | 'session_tool' | 'host_child'; session_id: string | null; session_name: string | null; provider: string | null } | null;
type ProcessRow = { pid: number; ppid: number; name: string; cpu_percent: number | null; rss_bytes: number; oysterun: Mark };
type Failure = { error: string };
type Memory = { total: number; used: number; app: number | null; wired: number | null; compressed: number | null; cache: number; free: number; available: number };
type Volume = { path: string; name: string; total: number; used: number; available: number };
type OysterunData = { bytes: number; measured_at: string } | { measuring: true } | Failure | null;
type Disk = { internal: Volume; external: Volume[]; read_at: string; oysterun_data: OysterunData } | Failure;
export type MachineSample = {
  sampled_at: string; interval_ms: number; platform: string; os_name: string; cpu_model: string | null;
  core_count: number; uptime_s: number; load: number[]; total_memory: number; session_count: number;
  cpu: { total_percent: number; cores: Core[] } | null | Failure;
  memory: Memory | Failure; swap: { total: number; used: number } | Failure;
  processes: { total: number; sort: 'cpu' | 'memory'; rows: ProcessRow[] } | Failure;
  disk?: Disk;
};
type Request = <T>(path: string, init?: RequestInit) => Promise<T>;

const failed = (value: unknown): value is Failure => Boolean(value && typeof value === 'object' && 'error' in (value as object));
const narrowNow = () => typeof window !== 'undefined' && window.innerWidth < 800;
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const bytes = (value: number) => formatOysterunBytes(value);
const percent = (value: number) => `${Math.round(value)}%`;
const PROVIDER_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', xai: 'Grok', agy: 'Antigravity', opencode: 'OpenCode' };

export function formatUptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days} d ${hours} h`;
  if (hours) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

function CpuCard({ sample }: { sample: MachineSample }) {
  const cpu = sample.cpu;
  return <section className="usage-panel machine-card" data-machine-card="cpu">
    <div className="machine-card-head"><strong>CPU</strong><span className="machine-card-total">{cpu && !failed(cpu) ? percent(cpu.total_percent) : ''}</span></div>
    <div className="usage-muted machine-load">Load {sample.load.map((value) => value.toFixed(2)).join(' · ')} <span>(1 / 5 / 15 min, {sample.core_count} cores)</span></div>
    {failed(cpu) ? <div className="tt-notice gap">CPU usage could not be read ({cpu.error}).</div>
      : !cpu ? <div className="usage-muted" data-machine-cpu="measuring">Measuring…</div>
      : <div className="machine-cores">
        {cpu.cores.map((core, index) => <div className="machine-core" key={index}>
          <span className="machine-core-label">{index + 1}</span>
          <span className="machine-bar" aria-hidden="true"><span className="machine-bar-user" style={{ width: `${Math.min(100, core.user_percent)}%` }} /><span className="machine-bar-system" style={{ width: `${Math.min(100 - Math.min(100, core.user_percent), core.system_percent)}%` }} /></span>
          <span className="machine-core-value">{percent(core.user_percent + core.system_percent)}</span>
        </div>)}
      </div>}
  </section>;
}

function MemoryCard({ sample }: { sample: MachineSample }) {
  const { memory, swap } = sample;
  return <section className="usage-panel machine-card" data-machine-card="memory">
    <div className="machine-card-head"><strong>Memory</strong>{!failed(memory) ? <span className="machine-card-total">{bytes(memory.used)} of {bytes(memory.total)}</span> : null}</div>
    {failed(memory) ? <div className="tt-notice gap">Memory could not be read ({memory.error}).</div> : <>
      <span className="machine-bar machine-memory-bar" aria-hidden="true">
        {memory.app !== null ? <span className="machine-seg-app" style={{ width: `${(memory.app / memory.total) * 100}%` }} /> : <span className="machine-seg-app" style={{ width: `${(memory.used / memory.total) * 100}%` }} />}
        {memory.wired !== null ? <span className="machine-seg-wired" style={{ width: `${(memory.wired / memory.total) * 100}%` }} /> : null}
        {memory.compressed !== null ? <span className="machine-seg-compressed" style={{ width: `${(memory.compressed / memory.total) * 100}%` }} /> : null}
        <span className="machine-seg-cache" style={{ width: `${(memory.cache / memory.total) * 100}%` }} />
      </span>
      <dl className="machine-memory-list">
        {memory.app !== null ? <><dt>Apps</dt><dd>{bytes(memory.app)}</dd></> : null}
        {memory.wired !== null ? <><dt>Wired</dt><dd>{bytes(memory.wired)}</dd></> : null}
        {memory.compressed !== null ? <><dt>Compressed</dt><dd>{bytes(memory.compressed)}</dd></> : null}
        <dt>Cache</dt><dd>{bytes(memory.cache)}</dd>
        <dt>Free</dt><dd>{bytes(memory.free)}</dd>
        <dt>Available for new work</dt><dd data-machine-available>{bytes(memory.available)}</dd>
      </dl>
    </>}
    <div className="machine-swap" data-machine-swap>{failed(swap) ? '' : swap.total ? `Swap ${bytes(swap.used)} of ${bytes(swap.total)}` : 'No swap'}</div>
  </section>;
}

// P670 (Owner 2026-11-24): disks are read about every 60 s; the bar turns to the warning colour below 10% free.
export const DISK_LOW_FREE_RATIO = 0.1;
// Disk sizes in decimal units, as Finder and System Settings show them (memory keeps binary units, as Activity Monitor).
export const diskBytes = (value: number): string => {
  const units: [number, string, number][] = [[1e12, 'TB', 2], [1e9, 'GB', 1], [1e6, 'MB', 1], [1e3, 'KB', 1]];
  const unit = units.find(([size]) => value >= size);
  return unit ? `${(value / unit[0]).toFixed(unit[2])} ${unit[1]}` : `${value} B`;
};
function VolumeRow({ volume, label }: { volume: Volume; label: string }) {
  const low = volume.available < volume.total * DISK_LOW_FREE_RATIO;
  return <div className="machine-disk-row" data-machine-disk={volume.path} data-machine-disk-low={low ? 'true' : 'false'}>
    <div className="machine-disk-line"><span>{label}</span><span className="machine-num">{diskBytes(volume.used)} of {diskBytes(volume.total)}</span></div>
    <span className="machine-bar" aria-hidden="true"><span className={low ? 'machine-seg-disk-low' : 'machine-seg-disk'} style={{ width: `${Math.min(100, (volume.used / volume.total) * 100)}%` }} /></span>
    <div className="usage-muted machine-disk-free">{diskBytes(volume.available)} free</div>
  </div>;
}

function DiskCard({ disk }: { disk: Disk | undefined }) {
  if (!disk) return null;
  const data = failed(disk) ? null : disk.oysterun_data;
  return <section className="usage-panel machine-card machine-disk-card" data-machine-card="disk">
    <div className="machine-card-head"><strong>Disk</strong>{!failed(disk) ? <span className="usage-muted">updated {clock(disk.read_at)}</span> : null}</div>
    {failed(disk) ? <div className="tt-notice gap">Disk usage could not be read ({disk.error}).</div> : <>
      <VolumeRow volume={disk.internal} label={disk.internal.name} />
      {disk.external.map((volume) => <VolumeRow key={volume.path} volume={volume} label={volume.name} />)}
      <div className="machine-disk-line machine-disk-oysterun" data-machine-oysterun-data>
        <span>Oysterun data</span>
        <span className="machine-num">{!data ? '' : failed(data) ? `could not be measured (${data.error})` : 'measuring' in data ? 'Measuring…' : `${diskBytes(data.bytes)} · measured ${clock(data.measured_at)}`}</span>
      </div>
    </>}
  </section>;
}

function Label({ mark }: { mark: Mark }) {
  if (!mark) return null;
  if (mark.kind === 'host') return <span className="machine-tag machine-tag-host">Oysterun Host</span>;
  if (mark.kind === 'host_child') return <span className="machine-tag machine-tag-host-child">Host</span>;
  const provider = PROVIDER_NAMES[mark.provider || ''] || mark.provider || '';
  if (mark.kind === 'session') return <span className={`machine-tag machine-tag-session machine-provider-${mark.provider}`}>{provider} · {mark.session_name}</span>;
  return <span className="machine-tag machine-tag-tool">tool of {mark.session_name}</span>;
}

function ProcessList({ sample, sort, onSort, showAll, onShowAll, narrow }: {
  sample: MachineSample; sort: 'cpu' | 'memory'; onSort: (sort: 'cpu' | 'memory') => void; showAll: boolean; onShowAll: () => void; narrow: boolean;
}) {
  const processes = sample.processes;
  return <section className="usage-panel machine-card machine-processes" data-machine-card="processes">
    <div className="machine-card-head"><strong>Processes</strong>
      <div className="usage-segment" role="group" aria-label="Sort processes">
        <button type="button" aria-pressed={sort === 'cpu'} onClick={() => onSort('cpu')}>CPU</button>
        <button type="button" aria-pressed={sort === 'memory'} onClick={() => onSort('memory')}>Memory</button>
      </div>
    </div>
    {failed(processes) ? <div className="tt-notice gap" data-machine-processes="error">The process list could not be read ({processes.error}). CPU and memory are still current.</div> : <>
      {sample.session_count === 0 ? <div className="usage-muted" data-machine-no-session>No Session is running now; only the Oysterun Host is marked.</div> : null}
      <table className="machine-process-table">
        <thead><tr><th>Program</th>{narrow ? null : <th>PID</th>}<th>CPU</th><th>Memory</th></tr></thead>
        <tbody>
          {processes.rows.map((row) => <tr key={row.pid} className={`${row.oysterun ? 'machine-row-oysterun' : ''}${row.oysterun?.kind === 'session_tool' ? ' machine-row-tool' : ''}`} data-machine-pid={row.pid}>
            <td><span className="machine-name">{row.name}</span>{narrow ? <div><Label mark={row.oysterun} /></div> : <> <Label mark={row.oysterun} /></>}</td>
            {narrow ? null : <td className="machine-num">{row.pid}</td>}
            <td className="machine-num">{row.cpu_percent === null ? '…' : `${row.cpu_percent.toFixed(1)}%`}</td>
            <td className="machine-num">{bytes(row.rss_bytes)}</td>
          </tr>)}
        </tbody>
      </table>
      {processes.total > processes.rows.length || showAll ? <button className="btn-ghost machine-show-all" type="button" onClick={onShowAll}>{showAll ? 'Show fewer' : `Show all (${processes.total})`}</button> : null}
    </>}
  </section>;
}

export function MachineStats({ request = requestOysterunSessionSurface as Request }: { request?: Request }) {
  const [sample, setSample] = useState<MachineSample | null>(null);
  const [error, setError] = useState('');
  // P781: the Relay refused the read because the Oysterun traffic is used up.
  const [trafficLimited, setTrafficLimited] = useState(false);
  const [paused, setPaused] = useState(false);
  const [sort, setSort] = useState<'cpu' | 'memory'>('cpu');
  const [showAll, setShowAll] = useState(false);
  const [narrow, setNarrow] = useState(narrowNow);
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
  const live = useRef(true);
  const loadSeqRef = useRef(0);
  const limit = showAll ? 'all' : narrow ? 12 : 15;
  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const next = await request<MachineSample>(`/usage/machine?sort=${sort}&limit=${limit}`, { method: 'GET' });
      if (!live.current || seq !== loadSeqRef.current) return;
      setSample(next);
      setError('');
      setTrafficLimited(false);
    } catch (err) {
      if (!live.current || seq !== loadSeqRef.current) return;
      setTrafficLimited(isOysterunTrafficLimitError(err));
      setError(oysterunTranslateUserError(err, { isUpload: false }));
    }
  }, [request, sort, limit]);
  useEffect(() => {
    live.current = true;
    const onResize = () => setNarrow(narrowNow());
    const onVisibility = () => setVisible(document.visibilityState !== 'hidden');
    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      live.current = false;
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  // Reads only while open, in the foreground and not paused; the first CPU
  // figure needs a second read, so it follows after about a second.
  useEffect(() => {
    if (paused || !visible) return undefined;
    let timer = 0;
    let cancelled = false;
    const tick = async (delay: number) => {
      await load();
      if (!cancelled) timer = window.setTimeout(() => void tick(2000), delay);
    };
    void tick(sample?.cpu ? 2000 : 1000);
    return () => { cancelled = true; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused, visible, load]);

  const allFailed = sample && failed(sample.memory) && failed(sample.processes) && (failed(sample.cpu) || sample.cpu === null);
  const partialMemoryError = sample && failed(sample.memory)
    ? oysterunTranslateUserError(sample.memory.error, { isUpload: false })
    : '';
  if (trafficLimited && !sample) return <OysterunTrafficLimitCard tab="machine" />;
  if (error && !sample || allFailed) {
    return <div className="tt-notice over" role="alert" data-machine-state="error">
      <strong>Machine status could not be read.</strong> {error || partialMemoryError} No change was made to this machine.
      <div><button className="btn-ghost" type="button" onClick={() => void load()}>Try again</button></div>
    </div>;
  }
  if (!sample) return <p className="usage-muted">Loading…</p>;
  const updateErrorSentence = error && /[.!?]$/.test(error) ? error : `${error}.`;
  return <div className="machine-view" data-machine-state={paused ? 'paused' : 'live'}>
    <div className="machine-status-row">
      <span className="usage-muted" role="status" aria-live="off" data-machine-status>{paused ? `Paused · showing ${clock(sample.sampled_at)}` : `Live · every 2 s · updated ${clock(sample.sampled_at)}`}</span>
      <button className="btn-ghost" type="button" data-machine-pause onClick={() => setPaused(!paused)}>{paused ? 'Resume' : 'Pause'}</button>
    </div>
    <div className="usage-muted machine-summary" data-machine-summary>{[sample.cpu_model, `${sample.core_count} cores`, bytes(sample.total_memory), sample.os_name, `up ${formatUptime(sample.uptime_s)}`].filter(Boolean).join(' · ')}</div>
    {error ? <div className="tt-notice gap" role="alert">Update failed: {updateErrorSentence} Showing {clock(sample.sampled_at)}.</div> : null}
    <div className="machine-cards"><CpuCard sample={sample} /><MemoryCard sample={sample} /><DiskCard disk={sample.disk} /></div>
    <ProcessList sample={sample} sort={sort} onSort={setSort} showAll={showAll} onShowAll={() => setShowAll(!showAll)} narrow={narrow} />
  </div>;
}
