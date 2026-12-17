export type ComposerAutocompleteParse =
  | { mode: "none"; caret: number }
  | {
      mode: "session" | "command" | "mention";
      prefix: "@@" | "@" | "/";
      triggerStart: number;
      queryStart: number;
      caret: number;
      replaceEnd: number;
      query: string;
    };

export function parseComposerAutocompleteText(input: {
  text: string;
  caret: number;
}): ComposerAutocompleteParse;

export function filterLiveSessionCandidates<
  TRow extends {
    kind: string;
    running: boolean;
    session_name: string;
  }
>(rows: TRow[], query: string): TRow[];

export function reconcileActiveCandidateId<
  TRow extends { session_id: string }
>(input: {
  candidates: TRow[];
  activeId: string | null;
  previousIndex?: number;
}): string | null;

export function moveActiveCandidateId<
  TRow extends { session_id: string }
>(input: {
  candidates: TRow[];
  activeId: string | null;
  delta: number;
}): string | null;

export function autocompleteKeyDecision(input: {
  key: string;
  open: boolean;
  composing: boolean;
  candidateAvailable: boolean;
}): "pass" | "next" | "previous" | "close" | "accept" | "consume";

export function getSessionReferenceInsertion(sessionName: string): string;
export function shouldStopSessionReferenceQuery(input: {
  status: string;
  query: string;
  candidateCount: number;
  composing: boolean;
}): boolean;
export function getCommittedSessionReferenceInsertion(sessionName: string): string;
