/* eslint-disable no-await-in-loop -- each poll waits for the prior Host state */
export type BackgroundSearchJob<T> = {
  contract: 'oysterun.background_message_search.v1';
  job_id: string;
  state: 'running' | 'complete' | 'failed' | 'cancelled';
  poll_after_ms?: number;
  result?: T;
  error?: string;
};

export const isBackgroundSearchJob = <T>(
  value: T | BackgroundSearchJob<T>
): value is BackgroundSearchJob<T> =>
  Boolean(
    value &&
      typeof value === 'object' &&
      (value as BackgroundSearchJob<T>).contract === 'oysterun.background_message_search.v1'
  );

const stoppedError = () =>
  Object.assign(new Error('Search stopped'), {
    name: 'AbortError',
    code: 'SEARCH_ABORTED',
  });

export const isExpectedBackgroundSearchStop = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === 'AbortError' ||
    (error as Error & { code?: string }).code === 'SEARCH_ABORTED');

const defaultWait = (delay: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(resolve, delay);
    signal?.addEventListener(
      'abort',
      () => {
        window.clearTimeout(timer);
        reject(signal.reason ?? new DOMException('Search stopped', 'AbortError'));
      },
      { once: true }
    );
  });

export async function collectBackgroundSearch<T>({
  initial,
  read,
  cancel,
  signal,
  onBackground,
  wait = defaultWait,
}: {
  initial: T | BackgroundSearchJob<T>;
  read: (jobId: string, signal?: AbortSignal) => Promise<BackgroundSearchJob<T>>;
  cancel: (jobId: string) => void;
  signal?: AbortSignal;
  onBackground?: (active: boolean) => void;
  wait?: (delay: number, signal?: AbortSignal) => Promise<void>;
}): Promise<T> {
  if (!isBackgroundSearchJob(initial)) return initial;
  const jobId = initial.job_id;
  const stop = () => cancel(jobId);
  signal?.addEventListener('abort', stop, { once: true });
  onBackground?.(true);
  try {
    let job = initial;
    while (job.state === 'running') {
      await wait(job.poll_after_ms ?? 1_000, signal);
      job = await read(jobId, signal);
    }
    if (job.state === 'complete' && job.result !== undefined) return job.result;
    if (job.state === 'cancelled') throw stoppedError();
    throw new Error(job.error || 'Search stopped');
  } finally {
    signal?.removeEventListener('abort', stop);
    onBackground?.(false);
  }
}
