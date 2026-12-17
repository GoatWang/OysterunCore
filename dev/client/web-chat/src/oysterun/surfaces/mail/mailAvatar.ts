import { getProviderAvatar } from '../../../../../provider-avatars/provider-avatar.mjs';
import OysterunAvatarUrl from '../../../../public/res/oysterun/avatars/oysterun.png';

export type MailAvatar = {
  kind: 'provider' | 'oysterun';
  src: string;
  label: string;
  background: string | null;
  /** How the provider icon sits in its circle (the Chat sidebar sizing); null fills the circle. */
  fit: 'rim' | 'inset' | null;
};

type MailSender = {
  session_id?: unknown;
  schedule_id?: unknown;
  source_type?: unknown;
  source_name?: unknown;
  events?: { event_type?: string; actor_type?: string }[];
};

export function hostMailAuthor(mail: MailSender): string | undefined {
  const author = mail.events?.find(event => event.event_type === 'created')?.actor_type;
  if (author) return author === 'system' || author === 'scheduler' ? author : undefined;
  if (mail.source_type === 'scheduler' && mail.source_name === 'Oysterun Scheduler') return 'scheduler';
  return mail.source_type === 'system' ? 'system' : undefined;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Provider recorded in a Scheduler row's target (the same fields the Scheduler page reads). */
export function scheduleProvider(row: Record<string, unknown>): string {
  const target = (row.editable_target_binding ?? {}) as Record<string, Record<string, unknown> | null>;
  return (
    text(target.setup_snapshot?.provider) ||
    text(target.session_setup_fields?.provider) ||
    text(target.session_setup_payload?.provider)
  );
}

/**
 * P587 (Owner 2026-11-16/17): a Mail row shows the provider logo of the Scheduler or Session that sent it, from the
 * Chat sidebar's icon set. A Host-written notice uses the Oysterun icon even when it refers to a schedule.
 * No Session or Scheduler, or one that no longer exists: the Oysterun icon (the Chat's Host-message avatar).
 * An unknown provider shows its first two letters, as in the sidebar.
 */
export function resolveMailAvatar(
  mail: MailSender,
  sessionProviders: ReadonlyMap<string, string | null>,
  scheduleProviders: ReadonlyMap<string, string>
): MailAvatar {
  const provider =
    !hostMailAuthor(mail) && (scheduleProviders.get(text(mail.schedule_id)) || sessionProviders.get(text(mail.session_id)));
  if (!provider) {
    return { kind: 'oysterun', src: OysterunAvatarUrl, label: 'Oysterun', background: null, fit: null };
  }
  const avatar = getProviderAvatar(provider);
  return {
    kind: 'provider',
    src: avatar.src,
    label: avatar.label,
    background: avatar.background,
    fit: avatar.background ? (avatar.bakedRim ? 'rim' : 'inset') : null,
  };
}
