import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

export type OysterunVoiceInputFocusPhase = 'idle' | 'requesting' | 'recording' | 'transcribing';

interface OysterunVoiceInputFocusRequest<TSelection> {
  transaction: number;
  selection: TSelection;
}

interface OysterunVoiceInputCommittedFocusOptions<TSelection> {
  phase: OysterunVoiceInputFocusPhase;
  transaction: number;
  commitFocus: (selection: TSelection) => void;
}

interface OysterunVoiceInputCommittedFocus<TSelection> {
  requestFocus: (transaction: number, selection: TSelection) => void;
  clearFocusRequest: () => void;
}

export function useOysterunVoiceInputCommittedFocus<TSelection>({
  phase,
  transaction,
  commitFocus,
}: OysterunVoiceInputCommittedFocusOptions<TSelection>): OysterunVoiceInputCommittedFocus<TSelection> {
  const pendingRequestRef = useRef<OysterunVoiceInputFocusRequest<TSelection>>();

  const requestFocus = useCallback((requestTransaction: number, selection: TSelection) => {
    pendingRequestRef.current = {
      transaction: requestTransaction,
      selection,
    };
  }, []);

  const clearFocusRequest = useCallback(() => {
    pendingRequestRef.current = undefined;
  }, []);

  useLayoutEffect(() => {
    if (phase !== 'idle') return;
    const request = pendingRequestRef.current;
    if (!request) return;
    pendingRequestRef.current = undefined;
    if (request.transaction !== transaction) return;
    commitFocus(request.selection);
  }, [commitFocus, phase, transaction]);

  useEffect(
    () => () => {
      pendingRequestRef.current = undefined;
    },
    []
  );

  return {
    requestFocus,
    clearFocusRequest,
  };
}
