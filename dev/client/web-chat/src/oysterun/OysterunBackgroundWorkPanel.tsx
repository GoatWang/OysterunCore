// P348 R4: Claude's background work panel in the typing-row position (confirmed design v3). The main row says
// "Claude is typing…" while Claude replies and "Claude is working…" plus Stop all when only background work is
// left. One row per background subagent, command and Monitor (type, short description, elapsed time, expand
// arrow, ×); at most one row open, read-only; more than 3 rows collapse to "N more"; × stops only that task and
// its row stays marked about 6 s; on a phone the panel starts collapsed as "Claude is working… · N tasks · Stop
// all". All data comes from the Host snapshot (bridge 0.93 messages). P423: an agy snapshot has stop_mode
// "none": rows without × and no Stop all; users ask agy in the Chat to stop a subagent.
import React, { useEffect, useRef, useState } from 'react';
import { Box, Icon, IconButton, Icons, Text } from 'folds';
import { TypingIndicator } from '../app/components/typing-indicator';
import { ScreenSize, useScreenSizeContext } from '../app/hooks/useScreenSize';
import * as css from './OysterunBackgroundWorkPanel.css';
import { OysterunChevron } from './OysterunControls';
import type {
  OysterunClaudeBackgroundTask,
  OysterunClaudeBackgroundTaskKind,
  OysterunClaudeBackgroundWork,
} from './OysterunHostClient';
import { showOysterunShellNotice } from './OysterunShellNotice';
import { oysterunHostActionErrorText } from './oysterunUserError';

export const OYSTERUN_BACKGROUND_PANEL_COLLAPSED_ROWS = 3;

const KIND_LABEL: Record<OysterunClaudeBackgroundTaskKind, string> = {
  agent: 'Agent',
  command: 'Command',
  monitor: 'Monitor',
};

const KIND_ICON: Record<OysterunClaudeBackgroundTaskKind, typeof Icons.Terminal> = {
  agent: Icons.User,
  command: Icons.Terminal,
  monitor: Icons.Eye,
};

export const formatOysterunElapsed = (totalSec: number): string => {
  const sec = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mmss = `${h > 0 ? String(m).padStart(2, '0') : m}:${String(s).padStart(2, '0')}`;
  return h > 0 ? `${h}:${mmss}` : mmss;
};

const useNowMs = (): number => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
};

function TaskDetail({ task, showDescription, agentName }: { task: OysterunClaudeBackgroundTask; showDescription: boolean; agentName: string }) {
  const description = showDescription && task.description && (
    <Text size="T300">
      <b>{task.description}</b>
    </Text>
  );
  if (task.kind === 'agent') {
    const header = [
      task.detail.subagent_type ? `${task.detail.subagent_type} agent` : 'Agent',
      typeof task.detail.tool_uses === 'number'
        ? `${task.detail.tool_uses} tool ${task.detail.tool_uses === 1 ? 'use' : 'uses'}`
        : null,
    ]
      .filter(Boolean)
      .join(' · ');
    return (
      <div className={css.Detail} data-testid="oysterun-p348-task-detail" data-kind="agent">
        {description}
        <Text size="T200" className={css.DetailLabel}>
          {header}
        </Text>
        {task.detail.current && (
          <Box direction="Column" gap="100">
            <Text size="T200" className={css.DetailLabel}>
              Now
            </Text>
            <Text size="T300">{task.detail.current}</Text>
          </Box>
        )}
        {task.detail.task && (
          <Box direction="Column" gap="100">
            <Text size="T200" className={css.DetailLabel}>
              Task from {agentName}
            </Text>
            <Text size="T300" className={css.ProseBlock}>
              {task.detail.task}
            </Text>
          </Box>
        )}
      </div>
    );
  }
  return (
    <div className={css.Detail} data-testid="oysterun-p348-task-detail" data-kind={task.kind}>
      {description}
      <Box direction="Column" gap="100">
        <Text size="T200" className={css.DetailLabel}>
          {task.kind === 'monitor' ? 'Watching' : 'Command'}
        </Text>
        <pre className={css.CodeBlock}>{task.detail.command || ''}</pre>
      </Box>
    </div>
  );
}

export type OysterunBackgroundWorkPanelProps = {
  work: OysterunClaudeBackgroundWork;
  agentName?: string;
  onStopAll: () => Promise<unknown> | void;
  onStopTask: (taskId: string) => Promise<unknown>;
};

export function OysterunBackgroundWorkPanel({
  work,
  agentName = 'Claude',
  onStopAll,
  onStopTask,
}: OysterunBackgroundWorkPanelProps) {
  const nowMs = useNowMs();
  const screenSize = useScreenSizeContext();
  const mobile = screenSize === ScreenSize.Mobile;
  const [openTaskId, setOpenTaskId] = useState<string>();
  const [showAll, setShowAll] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [stopping, setStopping] = useState<Record<string, true>>({});
  const [stopAllPending, setStopAllPending] = useState(false);
  const mountedRef = useRef(true);
  const stopAllRequestIdRef = useRef(0);
  const runningTaskIdsRef = useRef<Set<string>>(new Set());

  const rows = work.tasks.map((task) =>
    stopping[task.task_id] && task.status === 'running' ? { ...task, status: 'stopped' as const } : task
  );
  const runningRows = rows.filter((row) => row.status === 'running');
  const runningCount = runningRows.length;
  runningTaskIdsRef.current = new Set(runningRows.map((row) => row.task_id));

  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    []
  );
  useEffect(() => {
    if (runningCount === 0) setStopAllPending(false);
  }, [runningCount]);
  if (!work.replying && rows.length === 0) return null;

  const working = !work.replying && runningCount > 0;
  const stopControls = work.stop_mode !== 'none';
  const stopOne = (taskId: string) => {
    setStopping((current) => ({ ...current, [taskId]: true }));
    if (openTaskId === taskId) setOpenTaskId(undefined);
    onStopTask(taskId).catch(() =>
      setStopping((current) => {
        const next = { ...current };
        delete next[taskId];
        return next;
      })
    );
  };
  const stopAll = () => {
    const requestId = ++stopAllRequestIdRef.current;
    const requestedTaskIds = new Set(runningTaskIdsRef.current);
    setStopAllPending(true);
    let pending: unknown;
    try {
      pending = onStopAll();
    } catch (reason) {
      pending = Promise.reject(reason);
    }
    Promise.resolve(pending).catch((reason) => {
      if (!mountedRef.current || stopAllRequestIdRef.current !== requestId) return;
      const stillRunningOriginalTask = [...requestedTaskIds].some((taskId) =>
        runningTaskIdsRef.current.has(taskId)
      );
      if (!stillRunningOriginalTask) return;
      setStopAllPending(false);
      showOysterunShellNotice(
        oysterunHostActionErrorText("Couldn't stop background tasks", reason, { isUpload: false }),
        { error: true }
      );
    });
  };

  const visibleRows = stopAllPending ? [] : rows;
  const listVisible = visibleRows.length > 0 && (!mobile || mobileOpen);
  const shownRows = showAll ? visibleRows : visibleRows.slice(0, OYSTERUN_BACKGROUND_PANEL_COLLAPSED_ROWS);
  const hiddenCount = visibleRows.length - shownRows.length;

  return (
    <div
      className={css.Panel}
      data-testid="oysterun-p348-background-work-panel"
      data-oysterun-p348-state={work.replying ? 'replying' : 'working'}
      data-oysterun-p348-mobile={String(mobile)}
    >
      <Box className={css.MainRow} alignItems="Center" gap="300">
        <TypingIndicator />
        <Text className={css.MainText} size="T300" truncate data-testid="oysterun-p348-main-text">
          <b>{agentName}</b>
          <Text as="span" size="Inherit" priority="300">
            {work.replying ? ' is typing…' : ' is working…'}
          </Text>
        </Text>
        {mobile && visibleRows.length > 0 && (
          <button
            type="button"
            className={css.CountToggle}
            aria-expanded={mobileOpen}
            data-testid="oysterun-p348-mobile-toggle"
            onClick={() => setMobileOpen((open) => !open)}
          >
            <OysterunChevron variant="inline" size={14} expanded={mobileOpen} />
            <Text as="span" size="T300">
              {`${runningCount} ${runningCount === 1 ? 'task' : 'tasks'}`}
            </Text>
          </button>
        )}
        {working && stopControls && !stopAllPending && (
          <button
            type="button"
            className={css.StopAllLink}
            data-testid="oysterun-p348-stop-all"
            onClick={stopAll}
          >
            <Text as="span" size="B300">
              Stop all
            </Text>
          </button>
        )}
      </Box>
      {listVisible && (
        <div className={css.TaskList} data-testid="oysterun-p348-task-list">
          {shownRows.map((task) => {
            const stopped = task.status === 'stopped';
            const open = !stopped && openTaskId === task.task_id;
            const startedMs = task.started_at ? Date.parse(task.started_at) : NaN;
            return (
              <div
                key={task.task_id}
                data-testid="oysterun-p348-task-row"
                data-task-id={task.task_id}
                data-task-kind={task.kind}
                data-task-status={task.status}
              >
                <Box className={css.TaskRow} alignItems="Center" gap="200">
                  <button
                    type="button"
                    className={css.TaskToggle}
                    aria-expanded={open}
                    disabled={stopped}
                    data-testid="oysterun-p348-task-toggle"
                    onClick={() => setOpenTaskId(open ? undefined : task.task_id)}
                  >
                    <span className={css.KindChip} title={KIND_LABEL[task.kind]}>
                      <Icon size="50" src={KIND_ICON[task.kind]} />
                      {mobile ? (
                        <span className={css.VisuallyHidden}>{KIND_LABEL[task.kind]}</span>
                      ) : (
                        <Text as="span" size="T200">
                          {KIND_LABEL[task.kind]}
                        </Text>
                      )}
                    </span>
                    <Text
                      as="span"
                      size="T300"
                      truncate
                      className={css.TaskDescription}
                      priority={stopped ? '300' : undefined}
                    >
                      {task.description || KIND_LABEL[task.kind]}
                    </Text>
                    {stopped ? (
                      <Text as="span" size="T200" className={css.StoppedLabel}>
                        Stopped
                      </Text>
                    ) : (
                      <Text as="span" size="T200" priority="300" className={css.Elapsed}>
                        {Number.isFinite(startedMs) ? formatOysterunElapsed((nowMs - startedMs) / 1000) : ''}
                      </Text>
                    )}
                    {!stopped && <OysterunChevron variant="dropdown" size={14} expanded={open} />}
                  </button>
                  {!stopped && stopControls && (
                    <IconButton
                      className={css.TouchButton}
                      size="300"
                      radii="300"
                      aria-label={`Stop ${task.description || KIND_LABEL[task.kind]}`}
                      title="Stop this task"
                      data-testid="oysterun-p348-task-stop"
                      onClick={() => stopOne(task.task_id)}
                    >
                      <Icon size="100" src={Icons.Cross} />
                    </IconButton>
                  )}
                </Box>
                {open && <TaskDetail task={task} showDescription={mobile} agentName={agentName} />}
              </div>
            );
          })}
          {(hiddenCount > 0 || showAll) && visibleRows.length > OYSTERUN_BACKGROUND_PANEL_COLLAPSED_ROWS && (
            <button
              type="button"
              className={css.MoreToggle}
              aria-expanded={showAll}
              data-testid="oysterun-p348-more-toggle"
              onClick={() => setShowAll((all) => !all)}
            >
              <OysterunChevron variant="inline" size={14} expanded={showAll} />
              <Text as="span" size="T300">
                {showAll ? 'Show fewer' : `${hiddenCount} more`}
              </Text>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
