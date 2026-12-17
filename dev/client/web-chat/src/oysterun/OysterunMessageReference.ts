/** P223: selected committed identity only; never timeline-neighbor inference.
 * P353 (Owner Q5a): the skill path follows the Session's provider through the Host-supplied
 * skill folder (`product_skill_root`, e.g. `.claude/skills/Oysterun`); the web keeps no table. */
import { formatOysterunComposerInsertion } from './OysterunComposerInsertion';

export function messageReferenceSkill(productSkillRoot: string): string {
  const root = productSkillRoot.trim().replace(/\/+$/, '');
  if (!root || root.startsWith('/') || root.split('/').includes('..') || /\s/.test(root))
    throw new Error('Message reference unavailable');
  return `@${root}/modules/oysterun-session-chat/SKILL.md`;
}
export const MESSAGE_REFERENCE_INSTRUCTION =
  "Use this skill's `messages-around` command to read the original message using the Session ID and `focus_event_id` from the link below before answering. If retrieval fails, explain the failure; do not guess the message content.";
export function committedMessageId(id: unknown, status?: unknown): string | undefined {
  return (status == null || status === 'sent') &&
    typeof id === 'string' &&
    /^\$[^\s\u0000-\u001f\u007f]+$/.test(id)
    ? id
    : undefined;
}
export function formatMessageReference(
  origin: string,
  sessionId: string,
  eventId: string,
  productSkillRoot: string | undefined
): string {
  const host = new URL(origin);
  if (
    !['http:', 'https:'].includes(host.protocol) ||
    host.username ||
    host.password ||
    host.origin !== origin ||
    !sessionId.trim() ||
    !committedMessageId(eventId)
  )
    throw new Error('Message reference unavailable');
  const encode = (value: string) =>
    encodeURIComponent(value).replace(
      /[!'()*]/g,
      (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
    );
  const url = `${host.origin}/app/sessions/${encode(sessionId)}/chat?focus_event_id=${encode(
    eventId
  )}`;
  return formatOysterunComposerInsertion(
    `${messageReferenceSkill(
      productSkillRoot ?? ''
    )}\n${MESSAGE_REFERENCE_INSTRUCTION}\n[Referenced message](${url})\n\nUser prompt:`
  );
}
/** P345: the one prompt-target rule. The menu's own-prompt relation and Go To Prompt's acceptance of a loaded
 * target both use it, so an enabled Go To Prompt row cannot always fail: an Oysterun `message.user` (typed, a
 * callback result, a cross-Session send, a scheduler run) or the signed-in user's own unannotated text. */
export function isPromptTarget({
  content,
  userPrompt,
  redacted,
}: {
  content: Record<string, unknown>;
  userPrompt: boolean;
  redacted: boolean;
}): boolean {
  const semantic = content['org.oysterun.semantic.v1'] as Record<string, unknown> | undefined;
  if (semantic && typeof semantic === 'object' && !Array.isArray(semantic))
    return String(semantic.semantic_type ?? semantic.semantic_category ?? '') === 'message.user';
  return userPrompt && !redacted;
}
export type PromptRelation =
  | { kind: 'exact'; eventId: string }
  | { kind: 'precommit' | 'promptless' | 'unavailable' | 'defect'; reason: string };
export function classifyPromptRelation({
  id,
  status,
  content,
  userPrompt,
  redacted,
  roomId,
  sessionId,
}: {
  id?: string;
  status?: unknown;
  content: Record<string, unknown>;
  userPrompt: boolean;
  redacted: boolean;
  roomId: string;
  sessionId: string;
}): PromptRelation {
  const committed = committedMessageId(id, status);
  if (!committed) return { kind: 'precommit', reason: 'Message not committed' };
  const semantic = content['org.oysterun.semantic.v1'] as Record<string, unknown> | undefined;
  if (semantic && typeof semantic === 'object' && !Array.isArray(semantic)) {
    const type = String(semantic.semantic_type ?? semantic.semantic_category ?? '');
    const provider =
      /^(message\.assistant|thinking\.|tool\.|turn\.|control\.)/.test(type) ||
      Boolean(semantic.provider_completion_marker) ||
      (type === 'session_lifecycle' && Boolean(semantic.provider_turn_id)) ||
      semantic.delivery_kind === 'callback_result';
    const source = committedMessageId(semantic.source_user_event_id);
    const bound =
      (!semantic.matrix_room_id || semantic.matrix_room_id === roomId) &&
      (!semantic.host_session_id || semantic.host_session_id === sessionId);
    if (!bound)
      return { kind: 'defect', reason: 'Original prompt relation does not match this Chat' };
    if (source) return { kind: 'exact', eventId: source };
    if (provider) return { kind: 'defect', reason: 'Original prompt relation missing or invalid' };
    if (isPromptTarget({ content, userPrompt, redacted }))
      return { kind: 'exact', eventId: committed };
    if (type === 'session_lifecycle' || type === 'host_lifecycle' || type === 'system')
      return { kind: 'promptless', reason: 'No originating prompt' };
  }
  if (isPromptTarget({ content, userPrompt, redacted }))
    return { kind: 'exact', eventId: committed };
  return { kind: 'unavailable', reason: 'Original prompt unavailable' };
}

/** React identity only: keep an open local-send menu through the SDK remote echo.
 * This transaction key is never a reference or a committed event identity. */
export function messageRenderKey(
  event: { getId(): string | undefined; getTxnId(): string | undefined },
  keepLocalSend: boolean
): string | undefined {
  const txnId = keepLocalSend && event.getTxnId();
  return txnId ? `local-send:${txnId}` : event.getId();
}
