import React, { CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Editor, Range } from 'slate';
import { ReactEditor } from 'slate-react';
import { Box, MenuItem, Text, color, config } from 'folds';

import {
  autocompleteKeyDecision,
  filterLiveSessionCandidates,
  getSessionReferenceInsertion,
  moveActiveCandidateId,
  reconcileActiveCandidateId,
  shouldStopSessionReferenceQuery,
} from '../../../../../session-data/composer-autocomplete-controller.mjs';
import {
  getOysterunSessionDataSnapshot,
  getOysterunBootstrappedProductSkillRoot,
  refreshOysterunSessionMetadata,
  subscribeOysterunSessionData,
  type OysterunSessionDataView,
  type OysterunSessionSwitcherRow,
} from '../../../oysterun/OysterunHostClient';
import {
  AutocompleteMenu,
  AutocompleteQuery,
  isAutocompleteRangeCurrent,
} from '../../components/editor';
import { getRouteCComposerAutocompleteQuery } from '../../components/editor/autocomplete/autocompleteQuery';
import { getSessionReferenceController } from './sessionReferenceController';

type Props = {
  editor: Editor;
  query: AutocompleteQuery<string>;
  requestClose: () => void;
};

const optionStyle = (active: boolean): CSSProperties => ({
  minHeight: 44,
  backgroundColor: active ? color.SurfaceVariant.ContainerActive : undefined,
  boxShadow: active ? `inset 0 0 0 ${config.borderWidth.B400} ${color.Primary.Main}` : undefined,
  outline: 'none',
});

const optionId = (sessionId: string): string =>
  `oysterun-session-reference-option-${sessionId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;

export function SessionReferenceAutocomplete({ editor, query, requestClose }: Props) {
  const [view, setView] = useState<OysterunSessionDataView>(() => getOysterunSessionDataSnapshot());
  const [activeId, setActiveId] = useState<string | null>(null);
  const previousIndexRef = useRef(0);
  const candidates = useMemo(
    () => filterLiveSessionCandidates(view.session_rows, query.text),
    [query.text, view.session_rows]
  );
  const activeCandidate =
    candidates.find((candidate) => candidate.session_id === activeId) ?? candidates[0];

  useEffect(() => {
    if (
      shouldStopSessionReferenceQuery({
        status: view.core_status,
        query: query.text,
        candidateCount: candidates.length,
        composing: ReactEditor.isComposing(editor),
      })
    ) {
      requestClose();
    }
  }, [candidates.length, editor, query.text, requestClose, view.core_status]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (ReactEditor.isComposing(editor)) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      const editable = ReactEditor.toDOMNode(editor, editor);
      if (
        editable.contains(target) ||
        (target instanceof Element &&
          target.closest('[data-oysterun-routec-autocomplete-focus-owner="editor"]'))
      )
        return;
      // Capture before blur; closure deliberately does not refocus the editor.
      requestClose();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [editor, requestClose]);

  useEffect(() => {
    const unsubscribe = subscribeOysterunSessionData(setView);
    const snapshot = getOysterunSessionDataSnapshot();
    setView(snapshot);
    if (snapshot.core_status === 'idle' || snapshot.core_status === 'error') {
      refreshOysterunSessionMetadata().catch(() => undefined);
    }
    return unsubscribe;
  }, []);

  useEffect(() => {
    setActiveId((current) =>
      reconcileActiveCandidateId({
        candidates,
        activeId: current,
        previousIndex: previousIndexRef.current,
      })
    );
  }, [candidates]);

  useEffect(() => {
    const editable = ReactEditor.toDOMNode(editor, editor);
    editable.setAttribute('role', 'combobox');
    editable.setAttribute('aria-autocomplete', 'list');
    editable.setAttribute('aria-expanded', 'true');
    editable.setAttribute('aria-controls', 'oysterun-session-reference-listbox');
    if (activeCandidate) {
      editable.setAttribute('aria-activedescendant', optionId(activeCandidate.session_id));
    } else {
      editable.removeAttribute('aria-activedescendant');
    }
    return () => {
      editable.removeAttribute('role');
      editable.removeAttribute('aria-autocomplete');
      editable.removeAttribute('aria-expanded');
      editable.removeAttribute('aria-controls');
      editable.removeAttribute('aria-activedescendant');
    };
  }, [activeCandidate, editor]);

  const acceptCandidate = useCallback(
    (candidate: OysterunSessionSwitcherRow) => {
      const current = getRouteCComposerAutocompleteQuery(editor);
      const latest = getOysterunSessionDataSnapshot();
      const stillLive =
        latest.core_status === 'ready' &&
        filterLiveSessionCandidates(latest.session_rows, query.text).some(
          (row) =>
            row.session_id === candidate.session_id && row.session_name === candidate.session_name
        );
      if (
        ReactEditor.isComposing(editor) ||
        !stillLive ||
        current?.text !== query.text ||
        !Range.equals(current.range, query.range) ||
        !isAutocompleteRangeCurrent(editor, query.range, '@@')
      ) {
        requestClose();
        return;
      }
      const renderedName = candidate.session_name;
      const insertion = getSessionReferenceInsertion(renderedName);
      const fullReferenceEnd = Editor.after(editor, query.range.anchor, {
        distance: insertion.length,
        unit: 'offset',
      });
      const replacementRange =
        fullReferenceEnd &&
        Editor.string(editor, { anchor: query.range.anchor, focus: fullReferenceEnd }) === insertion
          ? { anchor: query.range.anchor, focus: fullReferenceEnd }
          : query.range;
      const skillRoot = getOysterunBootstrappedProductSkillRoot();
      if (skillRoot) getSessionReferenceController(editor).insert(insertion, replacementRange, skillRoot);
      requestClose();
      ReactEditor.focus(editor);
    },
    [editor, query.range, requestClose]
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const decision = autocompleteKeyDecision({
        key: event.key,
        open: true,
        composing: event.isComposing || ReactEditor.isComposing(editor),
        candidateAvailable: Boolean(activeCandidate),
      });
      if (decision === 'pass') return;
      event.preventDefault();
      event.stopPropagation();
      if (decision === 'close') {
        requestClose();
        return;
      }
      if (decision === 'next' || decision === 'previous') {
        const nextId = moveActiveCandidateId({
          candidates,
          activeId: activeCandidate?.session_id ?? null,
          delta: decision === 'next' ? 1 : -1,
        });
        const nextIndex = candidates.findIndex((candidate) => candidate.session_id === nextId);
        previousIndexRef.current = Math.max(0, nextIndex);
        setActiveId(nextId);
        document
          .getElementById(nextId ? optionId(nextId) : '')
          ?.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (decision === 'accept' && activeCandidate) acceptCandidate(activeCandidate);
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [acceptCandidate, activeCandidate, candidates, requestClose]);

  let status = `${candidates.length} Live Session${candidates.length === 1 ? '' : 's'}.`;
  if (candidates.length === 0) status = 'No matching Live Sessions.';
  if (view.core_status === 'error') status = 'Live Sessions are unavailable.';
  if (view.core_status === 'loading' || view.core_status === 'idle') {
    status = 'Loading Live Sessions…';
  }

  return (
    <AutocompleteMenu
      headerContent={
        <Box grow="Yes" direction="Column" gap="100">
          <Text size="L400">Reference a Live Session</Text>
          <Text size="T200" priority="300" role="status" aria-live="polite">
            {status}
          </Text>
        </Box>
      }
      requestClose={requestClose}
    >
      <div
        role="listbox"
        id="oysterun-session-reference-listbox"
        aria-label="Live Sessions"
        data-testid="oysterun-session-reference-autocomplete"
        data-oysterun-session-reference-query={query.text}
        data-oysterun-session-reference-core-status={view.core_status}
        data-oysterun-session-reference-active-id={activeCandidate?.session_id}
        data-oysterun-session-reference-focus-owner="editor"
      >
        {candidates.map((candidate, index) => {
          const active = activeCandidate?.session_id === candidate.session_id;
          return (
            <MenuItem
              key={candidate.session_id}
              id={optionId(candidate.session_id)}
              as="button"
              role="option"
              radii="300"
              style={optionStyle(active)}
              aria-selected={active}
              data-testid="oysterun-session-reference-option"
              data-oysterun-session-reference-session-id={candidate.session_id}
              onMouseEnter={() => {
                previousIndexRef.current = index;
                setActiveId(candidate.session_id);
              }}
              onMouseDown={(event) => {
                event.preventDefault();
                previousIndexRef.current = index;
                setActiveId(candidate.session_id);
                acceptCandidate(candidate);
              }}
            >
              <Box style={{ padding: `${config.space.S200} 0` }} direction="Column" gap="100">
                <Text size="B400">{candidate.session_name}</Text>
                <Text size="T200" priority="300">
                  Live Session
                </Text>
              </Box>
            </MenuItem>
          );
        })}
      </div>
    </AutocompleteMenu>
  );
}
