import React, { createContext, useCallback, useContext, useEffect, useId, useRef } from 'react';
import { type BlockerFunction, type Location, useBlocker, useLocation } from 'react-router-dom';

type DraftBlockerEntry = {
  shouldBlock: BlockerFunction;
  confirmLeave: () => Promise<boolean>;
  onLeaveConfirmed?: () => void;
};

type TransitionBlockedArgs = {
  commit: () => void;
  rollback: () => void;
  location: Location;
};

type TransitionBlockerEntry = {
  shouldBlock: BlockerFunction;
  onBlocked: (args: TransitionBlockedArgs) => void;
};

type ConfirmedBypass = {
  pathname: string;
  expiresAt: number;
};

type BlockerRegistry = {
  drafts: Map<string, DraftBlockerEntry>;
  transitions: Map<string, TransitionBlockerEntry>;
  confirmDraftLeave: (nextPathname: string, nextSearch?: string) => Promise<boolean>;
};

const NavigationBlockerHostContext = createContext<BlockerRegistry | null>(null);

const BYPASS_TTL_MS = 5_000;

export function OysterunNavigationBlockerHost({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const locationRef = useRef(location);
  locationRef.current = location;

  const draftsRef = useRef(new Map<string, DraftBlockerEntry>());
  const transitionsRef = useRef(new Map<string, TransitionBlockerEntry>());
  const confirmedBypassRef = useRef<ConfirmedBypass | null>(null);
  const pendingConfirmRef = useRef<Promise<boolean> | null>(null);
  const matchedRef = useRef<{
    draftId: string | null;
    transitionId: string | null;
  }>({ draftId: null, transitionId: null });

  const confirmDraftLeave = useCallback(
    async (nextPathname: string, nextSearch = ''): Promise<boolean> => {
      if (pendingConfirmRef.current) return pendingConfirmRef.current;
      const run = (async () => {
        const currentLocation = locationRef.current;
        const syntheticNext: Location = {
          pathname: nextPathname,
          search: nextSearch,
          hash: '',
          state: null,
          key: `imperative:${Date.now()}`,
        };
        const args = {
          currentLocation,
          nextLocation: syntheticNext,
          historyAction: 'PUSH' as const,
        };
        let matchedEntry: DraftBlockerEntry | undefined;
        for (const entry of draftsRef.current.values()) {
          if (entry.shouldBlock(args)) {
            matchedEntry = entry;
            break;
          }
        }
        if (!matchedEntry) return true;
        const leave = await matchedEntry.confirmLeave();
        if (!leave) return false;
        matchedEntry.onLeaveConfirmed?.();
        confirmedBypassRef.current = {
          pathname: nextPathname,
          expiresAt: Date.now() + BYPASS_TTL_MS,
        };
        return true;
      })();
      pendingConfirmRef.current = run;
      try {
        return await run;
      } finally {
        if (pendingConfirmRef.current === run) {
          pendingConfirmRef.current = null;
        }
      }
    },
    []
  );

  const registryRef = useRef<BlockerRegistry>({
    drafts: draftsRef.current,
    transitions: transitionsRef.current,
    confirmDraftLeave,
  });
  registryRef.current.confirmDraftLeave = confirmDraftLeave;

  const blockerFn = useCallback<BlockerFunction>((args) => {
    const bypass = confirmedBypassRef.current;
    let skipDrafts = false;
    if (bypass) {
      if (Date.now() <= bypass.expiresAt && bypass.pathname === args.nextLocation.pathname) {
        skipDrafts = true;
        confirmedBypassRef.current = null;
      } else if (Date.now() > bypass.expiresAt) {
        confirmedBypassRef.current = null;
      }
    }

    let draftId: string | null = null;
    if (!skipDrafts) {
      for (const [id, entry] of draftsRef.current) {
        if (entry.shouldBlock(args)) {
          draftId = id;
          break;
        }
      }
    }

    let transitionId: string | null = null;
    for (const [id, entry] of transitionsRef.current) {
      if (entry.shouldBlock(args)) {
        transitionId = id;
        break;
      }
    }
    matchedRef.current = { draftId, transitionId };
    return Boolean(draftId || transitionId);
  }, []);

  const blocker = useBlocker(blockerFn);
  const handledKeyRef = useRef('');

  useEffect(() => {
    if (blocker.state !== 'blocked') {
      handledKeyRef.current = '';
      return;
    }
    const key = blocker.location.key;
    if (handledKeyRef.current === key) return;
    handledKeyRef.current = key;

    const { draftId, transitionId } = matchedRef.current;
    const draftEntry = draftId ? draftsRef.current.get(draftId) : undefined;
    const transitionEntry = transitionId
      ? transitionsRef.current.get(transitionId)
      : undefined;

    const runTransitionOrProceed = () => {
      if (transitionEntry) {
        transitionEntry.onBlocked({
          commit: blocker.proceed,
          rollback: blocker.reset,
          location: blocker.location,
        });
      } else {
        blocker.proceed();
      }
    };

    if (draftEntry) {
      void draftEntry.confirmLeave().then((leave) => {
        if (leave) {
          draftEntry.onLeaveConfirmed?.();
          runTransitionOrProceed();
        } else {
          blocker.reset();
        }
      });
      return;
    }

    runTransitionOrProceed();
  }, [blocker]);

  return (
    <NavigationBlockerHostContext.Provider value={registryRef.current}>
      {children}
    </NavigationBlockerHostContext.Provider>
  );
}

function StandaloneDraftBlocker({
  shouldBlock,
  confirmLeave,
  onLeaveConfirmed,
}: {
  shouldBlock: BlockerFunction;
  confirmLeave: () => Promise<boolean>;
  onLeaveConfirmed?: () => void;
}) {
  const blocker = useBlocker(shouldBlock);
  const handledKeyRef = useRef('');
  const latestConfirmRef = useRef(confirmLeave);
  latestConfirmRef.current = confirmLeave;
  const latestOnLeaveRef = useRef(onLeaveConfirmed);
  latestOnLeaveRef.current = onLeaveConfirmed;

  useEffect(() => {
    if (blocker.state !== 'blocked') {
      handledKeyRef.current = '';
      return;
    }
    const key = blocker.location.key;
    if (handledKeyRef.current === key) return;
    handledKeyRef.current = key;
    void latestConfirmRef.current().then((leave) => {
      if (leave) {
        latestOnLeaveRef.current?.();
        blocker.proceed();
      } else {
        blocker.reset();
      }
    });
  }, [blocker]);
  return null;
}

export function OysterunDraftBlockerGuard({
  when,
  confirmLeave,
  onLeaveConfirmed,
}: {
  when: boolean | BlockerFunction;
  confirmLeave: () => Promise<boolean>;
  onLeaveConfirmed?: () => void;
}) {
  const registry = useContext(NavigationBlockerHostContext);
  const id = useId();
  const shouldBlock = useCallback<BlockerFunction>(
    (args) => (typeof when === 'function' ? when(args) : when),
    [when]
  );
  const latestRef = useRef<DraftBlockerEntry>({
    shouldBlock,
    confirmLeave,
    onLeaveConfirmed,
  });
  latestRef.current = { shouldBlock, confirmLeave, onLeaveConfirmed };

  useEffect(() => {
    if (!registry) return undefined;
    registry.drafts.set(id, {
      shouldBlock: (args) => latestRef.current.shouldBlock(args),
      confirmLeave: () => latestRef.current.confirmLeave(),
      onLeaveConfirmed: () => latestRef.current.onLeaveConfirmed?.(),
    });
    return () => {
      registry.drafts.delete(id);
    };
  }, [id, registry]);

  if (registry) return null;
  return (
    <StandaloneDraftBlocker
      shouldBlock={shouldBlock}
      confirmLeave={confirmLeave}
      onLeaveConfirmed={onLeaveConfirmed}
    />
  );
}

export function useOysterunTransitionBlocker(
  shouldBlock: BlockerFunction,
  onBlocked: (args: TransitionBlockedArgs) => void
) {
  const registry = useContext(NavigationBlockerHostContext);
  const id = useId();
  const latestRef = useRef<TransitionBlockerEntry>({ shouldBlock, onBlocked });
  latestRef.current = { shouldBlock, onBlocked };

  useEffect(() => {
    if (!registry) return undefined;
    registry.transitions.set(id, {
      shouldBlock: (args) => latestRef.current.shouldBlock(args),
      onBlocked: (args) => latestRef.current.onBlocked(args),
    });
    return () => {
      registry.transitions.delete(id);
    };
  }, [id, registry]);
}

export function useConfirmOysterunDraftLeave() {
  const registry = useContext(NavigationBlockerHostContext);
  return useCallback(
    (nextPathname: string, nextSearch = ''): Promise<boolean> => {
      if (!registry) return Promise.resolve(true);
      return registry.confirmDraftLeave(nextPathname, nextSearch);
    },
    [registry]
  );
}
