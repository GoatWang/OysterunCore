import React, {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Editor, Transforms } from 'slate';
import { Box, color, config, MenuItem, Text } from 'folds';
import { MsgType, Room } from 'matrix-js-sdk';
import { Command, useCommands } from '../../hooks/useCommands';
import { oysterunTranslateUserError } from '../../../oysterun/oysterunUserError';
import {
  AutocompleteMenu,
  AutocompletePrefix,
  AutocompleteQuery,
  OYSTERUN_P185_STALE_AUTOCOMPLETE_RANGE_GUARD,
  asOwnUndoStep,
  createCommandElement,
  isAutocompleteRangeCurrent,
  moveCursor,
  replaceWithElement,
} from '../../components/editor';
import { UseAsyncSearchOptions, useAsyncSearch } from '../../hooks/useAsyncSearch';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { useKeyDown } from '../../hooks/useKeyDown';
import { onTabPress } from '../../utils/keyboard';
import {
  getOysterunBootstrappedProductSkillRoot,
  getOysterunRouteCProviderSkillStatus,
  listOysterunRouteCPromptShortcuts,
  type OysterunRouteCPromptShortcut,
  type OysterunRouteCProviderSkillStatusResponse,
} from '../../../oysterun/OysterunHostClient';
import {
  formatOysterunComposerInsertion,
  insertOysterunComposerText,
} from '../../../oysterun/OysterunComposerInsertion';
import { sendOysterunMatrixMessage } from '../../../oysterun/OysterunSendAdapter';
import {
  getOysterunSkillPathInsertText,
  OYSTERUN_SKILL_SLASH_COMMANDS,
} from '../../../oysterun/OysterunSkillSlashCommand';

// P500: the composer takes Esc for an autocomplete query only when there is something to close; a / command query
// whose menu is hidden (a path such as /tmp/x at the end, /zzz) takes no Esc.
export const routeCComposerTakesEscape = (
  query: { prefix: string } | undefined,
  commandMenuVisible: boolean
): boolean => Boolean(query) && !(query?.prefix === AutocompletePrefix.Command && !commandMenuVisible);

// P647 Q3 B: a draft that is exactly a command the provider declared (`/loop`, `/schedule`) goes to the provider on
// Enter; the arrows or a click still choose an Oysterun item.
export const routeCDraftIsProviderCommand = (
  draft: string,
  providerCommands: readonly string[]
): boolean => {
  const match = /^\/(\S+)$/.exec(draft.trim());
  return Boolean(match) && providerCommands.includes(match![1]);
};

type CommandAutocompleteProps = {
  room: Room;
  editor: Editor;
  query: AutocompleteQuery<string>;
  requestClose: () => void;
  routeCActiveTokenMode?: boolean;
  // P500: tells the composer whether the / menu is shown, so a hidden query takes no key (Esc included).
  onRouteCMenuVisibleChange?: (visible: boolean) => void;
};

const SEARCH_OPTIONS: UseAsyncSearchOptions = {
  matchOptions: {
    contain: true,
  },
};

type RouteCSlashCommandSource = 'oysterun_builtin' | 'provider_prompt_file' | 'oysterun_status';

type RouteCSlashCommandCandidate = {
  name: string;
  displayName: string;
  description: string;
  source: RouteCSlashCommandSource;
  insertText?: string;
  skillName?: string;
  localCommand?: boolean;
  localActionText?: string;
  disabled?: boolean;
};

const ROUTE_C_PROVIDER_SKILL_HELPER_INSERT_ONLY_CONTRACT =
  'p88_provider_skill_helper_insert_only_visible_option_v1';
const ROUTE_C_LOCAL_PROVIDER_SKILL_INSTALL_COMMAND_CONTRACT =
  'p181_local_provider_skill_install_visible_composer_dispatch_v1';
const getRouteCAutocompleteOptionStyle = (active: boolean): CSSProperties => ({
  height: 'unset',
  backgroundColor: active ? color.SurfaceVariant.ContainerActive : undefined,
  boxShadow: active ? `inset 0 0 0 ${config.borderWidth.B400} ${color.Primary.Main}` : undefined,
  outline: 'none',
});

type RouteCSlashSourcesState = {
  provider: string | null;
  promptShortcuts: OysterunRouteCPromptShortcut[];
  providerCommands: string[];
  promptStatus: 'idle' | 'loading' | 'loaded' | 'error';
  promptErrorMessage?: string;
  providerSkillStatus: OysterunRouteCProviderSkillStatusResponse | null;
  providerSkillStatusState: 'idle' | 'loading' | 'loaded' | 'error';
  providerSkillErrorMessage?: string;
};

const ROUTE_C_INSTALL_OYSTERUN_SKILL_COMMAND = 'install_oysterun_skill';
const ROUTE_C_UPDATE_OYSTERUN_SKILL_COMMAND = 'update_oysterun_skill';

// P641: one list for the menu rows and for the same commands pasted or typed without the menu.
const ROUTE_C_OYSTERUN_SKILL_HELPERS = OYSTERUN_SKILL_SLASH_COMMANDS;

// P402 (Owner Q1 A, Q2 A): /loop and /search insert the session-chat skill path plus one fixed
// instruction; the user describes the Loop or the search after it.
const ROUTE_C_OYSTERUN_SKILL_INSTRUCTION_HELPERS = [
  [
    'loop',
    'oysterun-session-chat',
    'a Loop',
    'Use the Loop commands in this skill for this Session:',
  ],
  ['search', 'oysterun-session-chat', 'chat search', 'Use chat search in this skill to find:'],
] as const;

const ROUTE_C_BUILT_IN_COMMAND_NAMES = new Set<string>([
  ...ROUTE_C_OYSTERUN_SKILL_INSTRUCTION_HELPERS.map(([name]) => name),
  ROUTE_C_INSTALL_OYSTERUN_SKILL_COMMAND,
  ROUTE_C_UPDATE_OYSTERUN_SKILL_COMMAND,
  ...ROUTE_C_OYSTERUN_SKILL_HELPERS.map(([name]) => name),
]);

// P353 (Owner Q5a): the Host-supplied skill folder of this Session's provider; no web table.
const getOysterunSkillHelperCandidates = (
  productSkillRoot: string | undefined
): RouteCSlashCommandCandidate[] =>
  productSkillRoot
    ? ROUTE_C_OYSTERUN_SKILL_HELPERS.map(([name, skillName]) => ({
        name,
        displayName: `/${name}`,
        description: `Insert ${skillName} provider skill path.`,
        source: 'oysterun_builtin',
        skillName,
        insertText: getOysterunSkillPathInsertText(productSkillRoot, skillName),
      }))
    : [];

const getOysterunSkillInstructionCandidates = (
  productSkillRoot: string | undefined
): RouteCSlashCommandCandidate[] =>
  productSkillRoot
    ? ROUTE_C_OYSTERUN_SKILL_INSTRUCTION_HELPERS.map(([name, skillName, use, instruction]) => ({
        name,
        displayName: `/${name}`,
        description: `Insert ${skillName} provider skill path for ${use}.`,
        source: 'oysterun_builtin',
        skillName,
        insertText: `${getOysterunSkillPathInsertText(productSkillRoot, skillName)} ${instruction}`,
      }))
    : [];

const ROUTE_C_INSTALL_OYSTERUN_SKILL_CANDIDATE: RouteCSlashCommandCandidate = {
  name: ROUTE_C_INSTALL_OYSTERUN_SKILL_COMMAND,
  displayName: '/install_oysterun_skill',
  description: 'Install Oysterun skills through Host.',
  source: 'oysterun_builtin',
  localCommand: true,
  localActionText: '/install_oysterun_skill',
};

const ROUTE_C_UPDATE_OYSTERUN_SKILL_CANDIDATE: RouteCSlashCommandCandidate = {
  name: ROUTE_C_UPDATE_OYSTERUN_SKILL_COMMAND,
  displayName: '/update_oysterun_skill',
  description: 'Update the installed Oysterun skill set from the Host package.',
  source: 'oysterun_builtin',
  localCommand: true,
  localActionText: '/install_oysterun_skill --update',
};

const getRouteCCommandKey = (candidate: RouteCSlashCommandCandidate): string =>
  `${candidate.source}:${candidate.name}`;

const normalizeRouteCSlashCommandName = (name: string): string =>
  name.trim().replace(/^\/+/, '').toLocaleLowerCase();

const routeCCommandMatchesQuery = (
  candidate: RouteCSlashCommandCandidate,
  normalizedQuery: string
): boolean => {
  const terms = normalizedQuery.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const searchText = [
    candidate.name,
    candidate.displayName,
    candidate.description,
    candidate.skillName,
    candidate.insertText,
  ]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join(' ')
    .replace(/[_/.-]+/g, ' ')
    .toLocaleLowerCase();
  return terms.every((term) => searchText.includes(term.replace(/[_/.-]+/g, ' ')));
};

// P500 follow-up (Owner 2026-11-10): a bare / lists everything, the install row and the status rows included. With
// text after /, every row is matched against it like any command (/ins and /install show install; /tmp/x does not),
// and the non-selectable status rows are left out, so a menu of status rows alone never takes the keys.
const routeCCandidatesForQuery = (
  candidates: RouteCSlashCommandCandidate[],
  normalizedQuery: string
): RouteCSlashCommandCandidate[] =>
  normalizedQuery
    ? candidates.filter(
        (candidate) =>
          candidate.source !== 'oysterun_status' && routeCCommandMatchesQuery(candidate, normalizedQuery)
      )
    : candidates;

const getRouteCRejectedReasonMessage = (
  result: PromiseSettledResult<unknown>,
  fallback: string
): string | undefined => {
  if (result.status !== 'rejected') return undefined;
  return oysterunTranslateUserError(result.reason, { isUpload: false, fallback });
};

const toRouteCPromptShortcutCandidate = (
  shortcut: OysterunRouteCPromptShortcut
): RouteCSlashCommandCandidate | undefined => {
  const normalizedName = normalizeRouteCSlashCommandName(shortcut.name);
  if (!normalizedName) return undefined;
  return {
    name: normalizedName,
    displayName: `/${normalizedName}`,
    description: shortcut.title?.trim() || 'Insert provider prompt file.',
    source: 'provider_prompt_file',
    insertText: shortcut.insert_path,
  };
};

export function CommandAutocomplete({
  room,
  editor,
  query,
  requestClose,
  routeCActiveTokenMode = false,
  onRouteCMenuVisibleChange,
}: CommandAutocompleteProps) {
  const mx = useMatrixClient();
  const commands = useCommands(mx, room);
  const commandNames = useMemo(() => Object.keys(commands) as Command[], [commands]);
  const normalizedQuery = query.text.trim().toLocaleLowerCase();
  const [routeCSlashSourcesState, setRouteCSlashSourcesState] = useState<RouteCSlashSourcesState>({
    provider: null,
    promptShortcuts: [],
    providerCommands: [],
    promptStatus: 'idle',
    providerSkillStatus: null,
    providerSkillStatusState: 'idle',
  });
  const {
    provider: routeCProvider,
    promptShortcuts: routeCPromptShortcuts,
    providerCommands: routeCProviderCommands,
    promptStatus: routeCPromptStatus,
    promptErrorMessage: routeCPromptErrorMessage,
    providerSkillStatus: routeCProviderSkillStatus,
    providerSkillStatusState: routeCProviderSkillStatusState,
    providerSkillErrorMessage: routeCProviderSkillErrorMessage,
  } = routeCSlashSourcesState;
  const [selectedRouteCIndex, setSelectedRouteCIndex] = useState(0);
  const selectedRouteCKeyRef = useRef<string | null>(null);
  // P647 Q3 B: the arrows moved the selection for this query, so Enter chooses the Oysterun item.
  const routeCKeyboardMovedRef = useRef(false);
  useEffect(() => {
    routeCKeyboardMovedRef.current = false;
  }, [normalizedQuery]);
  const routeCLocalActionInFlightRef = useRef(false);

  const [result, search, resetSearch] = useAsyncSearch(
    commandNames,
    useCallback((commandName: string) => commandName, []),
    SEARCH_OPTIONS
  );

  const routeCAutoCompleteNames = useMemo(
    () =>
      commandNames.filter((commandName) => {
        const normalizedCommand = commandName.toLocaleLowerCase();
        if (normalizedQuery && normalizedCommand === normalizedQuery) return false;
        return normalizedCommand.startsWith(normalizedQuery);
      }),
    [commandNames, normalizedQuery]
  );

  const autoCompleteNames = useMemo(() => {
    if (routeCActiveTokenMode) return routeCAutoCompleteNames;
    if (result) return result.items;
    return commandNames;
  }, [commandNames, result, routeCActiveTokenMode, routeCAutoCompleteNames]);

  useEffect(() => {
    if (!routeCActiveTokenMode) {
      setRouteCSlashSourcesState({
        provider: null,
        promptShortcuts: [],
        providerCommands: [],
        promptStatus: 'idle',
        providerSkillStatus: null,
        providerSkillStatusState: 'idle',
      });
      return undefined;
    }

    let canceled = false;
    setRouteCSlashSourcesState((current) => ({
      provider: current.provider,
      promptShortcuts: current.promptShortcuts,
      providerCommands: current.providerCommands,
      promptStatus: 'loading',
      providerSkillStatus: current.providerSkillStatus,
      providerSkillStatusState: 'loading',
    }));
    Promise.allSettled([
      listOysterunRouteCPromptShortcuts(),
      getOysterunRouteCProviderSkillStatus(),
    ]).then(([promptResult, skillResult]) => {
      if (canceled) return;
      const promptResponse = promptResult.status === 'fulfilled' ? promptResult.value : null;
      const providerSkillStatus = skillResult.status === 'fulfilled' ? skillResult.value : null;
      setRouteCSlashSourcesState({
        provider: promptResponse?.provider || providerSkillStatus?.provider || null,
        promptShortcuts: promptResponse?.shortcuts || [],
        providerCommands: promptResponse?.provider_commands || [],
        promptStatus: promptResult.status === 'fulfilled' ? 'loaded' : 'error',
        promptErrorMessage: getRouteCRejectedReasonMessage(
          promptResult,
          'Could not read provider prompt files.'
        ),
        providerSkillStatus,
        providerSkillStatusState: skillResult.status === 'fulfilled' ? 'loaded' : 'error',
        providerSkillErrorMessage: getRouteCRejectedReasonMessage(
          skillResult,
          'Could not check provider skill status.'
        ),
      });
    });
    return () => {
      canceled = true;
    };
  }, [routeCActiveTokenMode]);

  const routeCBuiltInCandidatesAll = useMemo(() => {
    if (!routeCActiveTokenMode) return [];
    if (routeCProviderSkillStatusState === 'loading' || routeCProviderSkillStatusState === 'idle') {
      return [
        {
          name: 'oysterun_skill_status_loading',
          displayName: 'Loading Oysterun commands...',
          description: 'Checking the current agent folder skill installation.',
          source: 'oysterun_status' as const,
          disabled: true,
        },
      ];
    }
    if (routeCProviderSkillStatusState === 'error') {
      return [
        {
          name: 'oysterun_skill_status_error',
          displayName: 'Oysterun commands unavailable',
          description: routeCProviderSkillErrorMessage || 'Could not check provider skill status.',
          source: 'oysterun_status' as const,
          disabled: true,
        },
      ];
    }
    if (!routeCProviderSkillStatus) {
      return [ROUTE_C_INSTALL_OYSTERUN_SKILL_CANDIDATE];
    }
    if (routeCProviderSkillStatus.provider_supported === false) {
      return [
        {
          name: 'oysterun_skill_status_unsupported_provider',
          displayName: 'Oysterun skills unavailable',
          description: `Provider skill folder is unsupported for ${
            routeCProviderSkillStatus.provider || routeCProvider || 'this provider'
          }.`,
          source: 'oysterun_status' as const,
          disabled: true,
        },
      ];
    }
    if (!routeCProviderSkillStatus.installed) {
      return [ROUTE_C_INSTALL_OYSTERUN_SKILL_CANDIDATE];
    }
    if (!routeCProviderSkillStatus.ownership_marker_valid) {
      return [
        {
          name: 'oysterun_skill_status_unowned',
          displayName: 'Oysterun skill folder is not managed',
          description:
            'The existing Oysterun skill folder is not marker-owned; handle it manually before update.',
          source: 'oysterun_status' as const,
          disabled: true,
        },
      ];
    }
    const productSkillRoot = getOysterunBootstrappedProductSkillRoot();
    const candidates: RouteCSlashCommandCandidate[] = [
      ...getOysterunSkillInstructionCandidates(productSkillRoot),
      ROUTE_C_UPDATE_OYSTERUN_SKILL_CANDIDATE,
      ...getOysterunSkillHelperCandidates(productSkillRoot),
    ];
    return candidates.filter((candidate) => routeCCommandMatchesQuery(candidate, normalizedQuery));
  }, [
    normalizedQuery,
    routeCActiveTokenMode,
    routeCProvider,
    routeCProviderSkillErrorMessage,
    routeCProviderSkillStatus,
    routeCProviderSkillStatusState,
  ]);

  const routeCPromptCandidatesAll = useMemo(() => {
    if (!routeCActiveTokenMode) return [];
    if (routeCPromptStatus === 'loading' || routeCPromptStatus === 'idle') {
      return [
        {
          name: 'provider_prompt_shortcuts_loading',
          displayName: 'Loading prompt files...',
          description: 'Checking the current agent folder prompt files.',
          source: 'oysterun_status' as const,
          disabled: true,
        },
      ];
    }
    if (routeCPromptStatus === 'error') {
      return [
        {
          name: 'provider_prompt_shortcuts_error',
          displayName: 'Prompt files unavailable',
          description: routeCPromptErrorMessage || 'Could not read provider prompt files.',
          source: 'oysterun_status' as const,
          disabled: true,
        },
      ];
    }
    return routeCPromptShortcuts
      .map(toRouteCPromptShortcutCandidate)
      .filter((candidate): candidate is RouteCSlashCommandCandidate => Boolean(candidate))
      .filter((candidate) => !ROUTE_C_BUILT_IN_COMMAND_NAMES.has(candidate.name))
      .filter((candidate) => routeCCommandMatchesQuery(candidate, normalizedQuery));
  }, [
    normalizedQuery,
    routeCActiveTokenMode,
    routeCPromptErrorMessage,
    routeCPromptShortcuts,
    routeCPromptStatus,
  ]);

  const routeCBuiltInCandidates = useMemo(
    () => routeCCandidatesForQuery(routeCBuiltInCandidatesAll, normalizedQuery),
    [normalizedQuery, routeCBuiltInCandidatesAll]
  );
  const routeCPromptCandidates = useMemo(
    () => routeCCandidatesForQuery(routeCPromptCandidatesAll, normalizedQuery),
    [normalizedQuery, routeCPromptCandidatesAll]
  );

  const routeCSelectableCandidates = useMemo(
    () => [...routeCBuiltInCandidates, ...routeCPromptCandidates],
    [routeCBuiltInCandidates, routeCPromptCandidates]
  );
  const routeCEnabledCandidates = useMemo(
    () => routeCSelectableCandidates.filter((candidate) => !candidate.disabled),
    [routeCSelectableCandidates]
  );
  const selectedRouteCCandidate =
    routeCEnabledCandidates.find(
      (candidate) => getRouteCCommandKey(candidate) === selectedRouteCKeyRef.current
    ) ??
    routeCEnabledCandidates[selectedRouteCIndex] ??
    routeCEnabledCandidates[0];

  useEffect(() => {
    setSelectedRouteCIndex((currentIndex) => {
      if (routeCEnabledCandidates.length === 0) return 0;
      const stableIndex = routeCEnabledCandidates.findIndex(
        (candidate) => getRouteCCommandKey(candidate) === selectedRouteCKeyRef.current
      );
      if (stableIndex >= 0) return stableIndex;
      if (currentIndex < 0) return 0;
      const nextIndex = Math.min(currentIndex, routeCEnabledCandidates.length - 1);
      selectedRouteCKeyRef.current = getRouteCCommandKey(routeCEnabledCandidates[nextIndex]);
      return nextIndex;
    });
  }, [routeCEnabledCandidates]);

  const moveRouteCKeyboardSelection = useCallback(
    (delta: number) => {
      const candidateCount = routeCEnabledCandidates.length;
      if (candidateCount === 0) return;
      const currentIndex =
        selectedRouteCIndex >= 0 && selectedRouteCIndex < candidateCount ? selectedRouteCIndex : 0;
      const nextIndex = (currentIndex + delta + candidateCount) % candidateCount;
      selectedRouteCKeyRef.current = getRouteCCommandKey(routeCEnabledCandidates[nextIndex]);
      routeCKeyboardMovedRef.current = true;
      setSelectedRouteCIndex(nextIndex);
      window.requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(
            `[data-oysterun-routec-slash-command-enabled-index="${nextIndex}"]`
          )
          ?.scrollIntoView({ block: 'nearest' })
      );
    },
    [routeCEnabledCandidates, selectedRouteCIndex]
  );

  useEffect(() => {
    if (routeCActiveTokenMode) return;
    if (query.text) search(query.text);
    else resetSearch();
  }, [query.text, routeCActiveTokenMode, search, resetSearch]);

  const handleAutocomplete = useCallback(
    (commandNameOrCandidate: string | RouteCSlashCommandCandidate) => {
      if (!isAutocompleteRangeCurrent(editor, query.range, '/')) {
        requestClose();
        return;
      }
      const routeCCandidate =
        typeof commandNameOrCandidate === 'string' ? undefined : commandNameOrCandidate;
      const commandName =
        typeof commandNameOrCandidate === 'string'
          ? commandNameOrCandidate
          : commandNameOrCandidate.name;
      if (routeCCandidate?.disabled) return;
      if (routeCActiveTokenMode && routeCCandidate?.localActionText) {
        if (routeCLocalActionInFlightRef.current) return;
        routeCLocalActionInFlightRef.current = true;
        Transforms.select(editor, query.range);
        Transforms.delete(editor);
        Transforms.collapse(editor, { edge: 'end' });
        requestClose();
        sendOysterunMatrixMessage(
          mx,
          room.roomId,
          {
            msgtype: MsgType.Text,
            body: routeCCandidate.localActionText,
          },
          { sendSource: 'menu' }
        )
          .catch(() => undefined)
          .finally(() => {
            routeCLocalActionInFlightRef.current = false;
          });
        return;
      }
      if (routeCActiveTokenMode && routeCCandidate?.insertText) {
        const insertion =
          routeCCandidate.source === 'oysterun_builtin'
            ? formatOysterunComposerInsertion(routeCCandidate.insertText)
            : `${routeCCandidate.insertText} `;
        // P560: each pick below is its own undo step; one Undo keeps the text typed before the /.
        asOwnUndoStep(editor, () => {
          Transforms.select(editor, query.range);
          Transforms.delete(editor);
          insertOysterunComposerText(editor, insertion);
          Transforms.collapse(editor, { edge: 'end' });
        });
        requestClose();
        return;
      }
      const cmdEl = createCommandElement(commandName);
      if (
        routeCActiveTokenMode &&
        Editor.string(editor, {
          anchor: Editor.start(editor, []),
          focus: query.range.anchor,
        }).trim()
      ) {
        asOwnUndoStep(editor, () => {
          Transforms.select(editor, query.range);
          Transforms.delete(editor);
          Transforms.select(editor, Editor.start(editor, []));
          Transforms.insertNodes(editor, cmdEl);
          moveCursor(editor, true);
        });
        requestClose();
        return;
      }
      asOwnUndoStep(editor, () => {
        replaceWithElement(editor, query.range, cmdEl);
        moveCursor(editor, true);
      });
      requestClose();
    },
    [editor, mx, query.range, requestClose, room.roomId, routeCActiveTokenMode]
  );

  // P500: the menu shows only when there is something to choose. With no menu (a path such as `/tmp/x` at the end of
  // the draft, `/zzz`), no key is taken: Enter sends, Shift+Enter and touch Return add a newline (P492), Tab and the
  // arrows behave normally. With the menu shown, the keys are unchanged (P492 Q2).
  const routeCMenuVisible = routeCActiveTokenMode && routeCSelectableCandidates.length > 0;

  useEffect(() => {
    if (!routeCActiveTokenMode || !onRouteCMenuVisibleChange) return undefined;
    onRouteCMenuVisibleChange(routeCMenuVisible);
    // Gone with the query: the composer is back to its default (menu treated as shown).
    return () => onRouteCMenuVisibleChange(true);
  }, [onRouteCMenuVisibleChange, routeCActiveTokenMode, routeCMenuVisible]);

  useEffect(() => {
    if (!routeCMenuVisible) return undefined;
    const handleRouteCKeyDown = (evt: KeyboardEvent) => {
      if (evt.isComposing) return;
      if (evt.key === 'ArrowDown') {
        evt.preventDefault();
        evt.stopPropagation();
        moveRouteCKeyboardSelection(1);
        return;
      }
      if (evt.key === 'ArrowUp') {
        evt.preventDefault();
        evt.stopPropagation();
        moveRouteCKeyboardSelection(-1);
        return;
      }
      if (
        evt.key === 'Enter' &&
        !routeCKeyboardMovedRef.current &&
        routeCDraftIsProviderCommand(Editor.string(editor, []), routeCProviderCommands)
      ) {
        return;
      }
      if (evt.key === 'Enter' || evt.key === 'Tab') {
        evt.preventDefault();
        evt.stopPropagation();
        if (!selectedRouteCCandidate) return;
        handleAutocomplete(selectedRouteCCandidate);
      }
    };
    window.addEventListener('keydown', handleRouteCKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleRouteCKeyDown, true);
    };
  }, [
    editor,
    handleAutocomplete,
    moveRouteCKeyboardSelection,
    routeCMenuVisible,
    routeCProviderCommands,
    routeCEnabledCandidates.length,
    selectedRouteCCandidate,
  ]);

  useKeyDown(window, (evt: KeyboardEvent) => {
    if (routeCActiveTokenMode) return;
    onTabPress(evt, () => {
      const commandName = autoCompleteNames[0];
      if (!commandName) {
        return;
      }
      handleAutocomplete(commandName);
    });
  });

  if (routeCActiveTokenMode) {
    return !routeCMenuVisible ? null : (
      <AutocompleteMenu
        headerContent={
          <Box grow="Yes" direction="Column" gap="100">
            <Text size="L400">Commands and Prompts</Text>
          </Box>
        }
        requestClose={requestClose}
      >
        {routeCBuiltInCandidates.length > 0 && (
          <Box style={{ padding: `${config.space.S200} ${config.space.S300} 0` }}>
            <Text size="T200" priority="300">
              Oysterun
            </Text>
          </Box>
        )}
        {routeCBuiltInCandidates.map((candidate) => {
          const active = selectedRouteCCandidate
            ? getRouteCCommandKey(selectedRouteCCandidate) === getRouteCCommandKey(candidate)
            : false;
          const enabledIndex = routeCEnabledCandidates.findIndex(
            (enabledCandidate) =>
              getRouteCCommandKey(enabledCandidate) === getRouteCCommandKey(candidate)
          );
          return (
            <MenuItem
              key={getRouteCCommandKey(candidate)}
              as="button"
              radii="300"
              style={getRouteCAutocompleteOptionStyle(active)}
              aria-disabled={candidate.disabled || undefined}
              aria-selected={active}
              data-testid="oysterun-routec-slash-command-option"
              data-oysterun-routec-slash-command={candidate.name}
              data-oysterun-routec-slash-command-source={candidate.source}
              data-oysterun-routec-slash-command-insert-text={candidate.insertText}
              data-oysterun-routec-slash-command-active={String(active)}
              data-oysterun-routec-slash-command-enabled-index={
                enabledIndex >= 0 ? String(enabledIndex) : undefined
              }
              data-oysterun-routec-slash-command-disabled={String(Boolean(candidate.disabled))}
              data-oysterun-routec-provider-skill-status={
                routeCSlashSourcesState.providerSkillStatusState
              }
              data-oysterun-routec-provider-skill-installed={String(
                Boolean(routeCSlashSourcesState.providerSkillStatus?.installed)
              )}
              data-oysterun-routec-provider-skill-owned={String(
                Boolean(routeCSlashSourcesState.providerSkillStatus?.ownership_marker_valid)
              )}
              data-oysterun-routec-provider-skill-helper={
                candidate.insertText
                  ? ROUTE_C_PROVIDER_SKILL_HELPER_INSERT_ONLY_CONTRACT
                  : undefined
              }
              data-oysterun-routec-local-command-dispatch={
                candidate.localCommand
                  ? ROUTE_C_LOCAL_PROVIDER_SKILL_INSTALL_COMMAND_CONTRACT
                  : undefined
              }
              data-oysterun-routec-runtime-provider={routeCSlashSourcesState.provider ?? undefined}
              data-oysterun-routec-p185-stale-range-guard={
                OYSTERUN_P185_STALE_AUTOCOMPLETE_RANGE_GUARD
              }
              onMouseEnter={() => {
                if (candidate.disabled) return;
                const nextIndex = routeCEnabledCandidates.findIndex(
                  (enabledCandidate) =>
                    getRouteCCommandKey(enabledCandidate) === getRouteCCommandKey(candidate)
                );
                selectedRouteCKeyRef.current = getRouteCCommandKey(candidate);
                setSelectedRouteCIndex(Math.max(0, nextIndex));
              }}
              onFocus={() => {
                if (candidate.disabled) return;
                const nextIndex = routeCEnabledCandidates.findIndex(
                  (enabledCandidate) =>
                    getRouteCCommandKey(enabledCandidate) === getRouteCCommandKey(candidate)
                );
                selectedRouteCKeyRef.current = getRouteCCommandKey(candidate);
                setSelectedRouteCIndex(Math.max(0, nextIndex));
              }}
              onKeyDown={(evt: ReactKeyboardEvent<HTMLButtonElement>) =>
                onTabPress(evt, () => !candidate.disabled && handleAutocomplete(candidate))
              }
              onClick={() => !candidate.disabled && handleAutocomplete(candidate)}
            >
              <Box
                style={{ padding: `${config.space.S300} 0` }}
                grow="Yes"
                direction="Column"
                gap="100"
                justifyContent="SpaceBetween"
              >
                <Text style={{ flexGrow: 1 }} size="B400" truncate>
                  {candidate.displayName}
                </Text>
                <Text truncate priority="300" size="T200">
                  {candidate.description}
                </Text>
              </Box>
            </MenuItem>
          );
        })}
        {routeCPromptCandidates.length > 0 && (
          <Box style={{ padding: `${config.space.S200} ${config.space.S300} 0` }}>
            <Text size="T200" priority="300">
              Prompt Files
            </Text>
          </Box>
        )}
        {routeCPromptCandidates.map((candidate) => {
          const active = selectedRouteCCandidate
            ? getRouteCCommandKey(selectedRouteCCandidate) === getRouteCCommandKey(candidate)
            : false;
          const enabledIndex = routeCEnabledCandidates.findIndex(
            (enabledCandidate) =>
              getRouteCCommandKey(enabledCandidate) === getRouteCCommandKey(candidate)
          );
          return (
            <MenuItem
              key={getRouteCCommandKey(candidate)}
              as="button"
              radii="300"
              style={getRouteCAutocompleteOptionStyle(active)}
              aria-disabled={candidate.disabled || undefined}
              aria-selected={active}
              data-testid="oysterun-routec-slash-command-option"
              data-oysterun-routec-slash-command={candidate.name}
              data-oysterun-routec-slash-command-source={candidate.source}
              data-oysterun-routec-slash-command-insert-text={candidate.insertText}
              data-oysterun-routec-slash-command-active={String(active)}
              data-oysterun-routec-slash-command-enabled-index={String(enabledIndex)}
              data-oysterun-routec-runtime-provider={routeCSlashSourcesState.provider ?? undefined}
              data-oysterun-routec-prompt-shortcut-status={routeCSlashSourcesState.promptStatus}
              data-oysterun-routec-p185-stale-range-guard={
                OYSTERUN_P185_STALE_AUTOCOMPLETE_RANGE_GUARD
              }
              onMouseEnter={() => {
                if (candidate.disabled) return;
                const nextIndex = routeCEnabledCandidates.findIndex(
                  (enabledCandidate) =>
                    getRouteCCommandKey(enabledCandidate) === getRouteCCommandKey(candidate)
                );
                selectedRouteCKeyRef.current = getRouteCCommandKey(candidate);
                setSelectedRouteCIndex(Math.max(0, nextIndex));
              }}
              onFocus={() => {
                if (candidate.disabled) return;
                const nextIndex = routeCEnabledCandidates.findIndex(
                  (enabledCandidate) =>
                    getRouteCCommandKey(enabledCandidate) === getRouteCCommandKey(candidate)
                );
                selectedRouteCKeyRef.current = getRouteCCommandKey(candidate);
                setSelectedRouteCIndex(Math.max(0, nextIndex));
              }}
              onKeyDown={(evt: ReactKeyboardEvent<HTMLButtonElement>) =>
                onTabPress(evt, () => !candidate.disabled && handleAutocomplete(candidate))
              }
              onClick={() => !candidate.disabled && handleAutocomplete(candidate)}
            >
              <Box
                style={{ padding: `${config.space.S300} 0` }}
                grow="Yes"
                direction="Column"
                gap="100"
                justifyContent="SpaceBetween"
              >
                <Text style={{ flexGrow: 1 }} size="B400" truncate>
                  {candidate.displayName}
                </Text>
                <Text truncate priority="300" size="T200">
                  {candidate.description}
                </Text>
              </Box>
            </MenuItem>
          );
        })}
      </AutocompleteMenu>
    );
  }

  return autoCompleteNames.length === 0 ? null : (
    <AutocompleteMenu
      headerContent={
        <Box grow="Yes" direction="Row" gap="200" justifyContent="SpaceBetween">
          <Text size="L400">Commands</Text>
        </Box>
      }
      requestClose={requestClose}
    >
      {autoCompleteNames.map((commandName) => {
        const command = commands[commandName];
        if (!command) return null;

        return (
          <MenuItem
            key={commandName}
            as="button"
            radii="300"
            style={{ height: 'unset' }}
            onKeyDown={(evt: ReactKeyboardEvent<HTMLButtonElement>) =>
              onTabPress(evt, () => handleAutocomplete(commandName))
            }
            onClick={() => handleAutocomplete(commandName)}
          >
            <Box
              style={{ padding: `${config.space.S300} 0` }}
              grow="Yes"
              direction="Column"
              gap="100"
              justifyContent="SpaceBetween"
            >
              <Text style={{ flexGrow: 1 }} size="B400" truncate>
                {`/${commandName}`}
              </Text>
              <Text truncate priority="300" size="T200">
                {command.description}
              </Text>
            </Box>
          </MenuItem>
        );
      })}
    </AutocompleteMenu>
  );
}
