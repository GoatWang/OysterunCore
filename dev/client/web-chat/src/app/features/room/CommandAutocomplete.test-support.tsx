// P402 component-test boundary for CommandAutocomplete: plain stand-ins for folds, Matrix, the
// Host client and the send adapter. Slate and the editor range/insert helpers are the real ones.
import React from 'react';
import { translateHostErrorToUserMessage } from '../../../../../../../host-service/user-error-translation.mjs';

export const oysterunTranslateUserError = (
  reason: unknown,
  options?: { isUpload?: boolean; fallback?: string }
) => translateHostErrorToUserMessage(reason, options);

export {
  OYSTERUN_P185_STALE_AUTOCOMPLETE_RANGE_GUARD,
  asOwnUndoStep,
  createCommandElement,
  isAutocompleteRangeCurrent,
  moveCursor,
  replaceWithElement,
} from '../../components/editor/utils';
export { AutocompletePrefix } from '../../components/editor/autocomplete/autocompleteQuery';

type Props = Record<string, unknown> & { children?: React.ReactNode };

const tokenProxy = (name: string): unknown =>
  new Proxy(() => name, { get: (_target, key) => tokenProxy(`${name}.${String(key)}`) });

export const color = tokenProxy('color');
export const config = tokenProxy('config');

const strip = ({
  as: _as,
  grow: _grow,
  radii: _radii,
  size: _size,
  priority: _priority,
  truncate: _truncate,
  direction: _direction,
  gap: _gap,
  justifyContent: _justify,
  alignItems: _align,
  ...rest
}: Props) => rest;

export function Box(props: Props) {
  return <div {...strip(props)}>{props.children}</div>;
}
export function Text(props: Props) {
  return <span {...strip(props)}>{props.children}</span>;
}
export function MenuItem(props: Props) {
  return (
    <button type="button" {...strip(props)}>
      {props.children}
    </button>
  );
}

export function AutocompleteMenu({
  headerContent,
  children,
}: {
  headerContent?: React.ReactNode;
  children?: React.ReactNode;
  requestClose?: () => void;
}) {
  return (
    <div data-testid="autocomplete-menu">
      {headerContent}
      {children}
    </div>
  );
}

export const MsgType = { Text: 'm.text' };
export class Room {}

export const useMatrixClient = () => ({});
export const useCommands = () => ({});
export const useAsyncSearch = () => [undefined, () => undefined, () => undefined];
export const useKeyDown = () => undefined;
export const onTabPress = () => undefined;

export const supportState = {
  productSkillRoot: '/agent/.claude/skills/Oysterun' as string | undefined,
  promptShortcuts: [] as Array<{ name: string; title: string; insert_path: string }>,
  // P647 Q3 B: the provider's declared command names returned with the prompt shortcuts.
  providerCommands: [] as string[],
  sends: [] as Array<{ roomId: string; body: unknown }>,
  // P500 follow-up: the Host's answers that produce each status row (default: skills installed, prompts read).
  skillStatus: 'installed' as 'installed' | 'not_installed' | 'loading' | 'error' | 'unsupported' | 'unowned',
  promptStatus: 'ready' as 'ready' | 'loading' | 'error',
};

const never = () => new Promise<never>(() => undefined);
export const getOysterunBootstrappedProductSkillRoot = () => supportState.productSkillRoot;
export const getOysterunRouteCProviderSkillStatus = async () => {
  switch (supportState.skillStatus) {
    case 'loading':
      return never();
    case 'error':
      throw new Error('skill status failed');
    case 'not_installed':
      return { provider: 'claude', provider_supported: true, installed: false, ownership_marker_valid: false };
    case 'unsupported':
      return { provider: 'claude', provider_supported: false, installed: false, ownership_marker_valid: false };
    case 'unowned':
      return { provider: 'claude', provider_supported: true, installed: true, ownership_marker_valid: false };
    default:
      return { provider: 'claude', installed: true, ownership_marker_valid: true };
  }
};
export const listOysterunRouteCPromptShortcuts = async () => {
  if (supportState.promptStatus === 'loading') return never();
  if (supportState.promptStatus === 'error') throw new Error('prompt files failed');
  return {
    provider: 'claude',
    shortcuts: supportState.promptShortcuts,
    provider_commands: supportState.providerCommands,
  };
};

export const sendOysterunMatrixMessage = async (_mx: unknown, roomId: string, body: unknown) => {
  supportState.sends.push({ roomId, body });
};
