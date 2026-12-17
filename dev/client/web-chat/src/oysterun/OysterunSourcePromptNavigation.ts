import { isPromptTarget } from './OysterunMessageReference';

type SourcePromptEvent = {
  getId(): string | undefined;
  getRoomId(): string | undefined;
  getContent(): Record<string, unknown>;
  isRedacted(): boolean;
};

/** P223/P345: accept a loaded Go To Prompt target only by its exact event id, in this room, and by the shared
 * prompt-target rule (`isPromptTarget`, also used by the menu). Throws `Original prompt unavailable` otherwise. */
export function resolveSourcePromptTarget<E extends SourcePromptEvent>({
  linkedTimelines,
  index,
  evtId,
  roomId,
  isUserText,
}: {
  linkedTimelines: { getEvents(): E[] }[];
  index: number | null | undefined;
  evtId: string;
  roomId: string;
  isUserText: (event: E) => boolean;
}): E {
  let exact: E | undefined;
  linkedTimelines.forEach((item) => {
    const found = item.getEvents().find((event) => event.getId() === evtId);
    if (found) exact = found;
  });
  if (typeof index !== 'number' || !exact || exact.getRoomId() !== roomId)
    throw new Error('Original prompt unavailable');
  if (
    !isPromptTarget({
      content: exact.getContent(),
      userPrompt: isUserText(exact),
      redacted: exact.isRedacted(),
    })
  )
    throw new Error('Original prompt unavailable');
  return exact;
}

/** Narrow P223 operation: retain the current view until exact materialization succeeds. */
export async function navigateSourcePrompt<T, Target>({
  capture,
  load,
  apply,
  restore,
  current,
  timeoutMs = 15000,
}: {
  capture: () => T;
  load: () => Promise<Target>;
  apply: (target: Target) => void;
  restore: (snapshot: T) => void;
  current: () => boolean;
  timeoutMs?: number;
}): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const target = await Promise.race([
      load(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Original prompt unavailable')), timeoutMs);
      }),
    ]);
    if (!current()) return false;
    // Loading is read-only for this view. Snapshot only our mutation boundary so
    // a failed read never restores stale state over live events or user scrolling.
    const snapshot = capture();
    try {
      apply(target);
      return true;
    } catch {
      if (current()) restore(snapshot);
      return false;
    }
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
