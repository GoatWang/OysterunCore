import { MessageActionTrailing } from './MessageActionTrailing';
import React, { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { MenuItem, Text } from 'folds';
import type { PromptRelation } from '../../../../oysterun/OysterunMessageReference';
import { writeOysterunRouteCMessageTextToClipboard } from './oysterunClipboard';
import { isOysterunTouchWebBrowser } from '../../../../oysterun/OysterunComposerKeyboardHandoff';
import { useReferenceComposer } from '../../../../oysterun/OysterunReferenceComposer';
import { showOysterunShellNotice } from '../../../../oysterun/OysterunShellNotice';

type Props = {
  pin: React.ReactNode;
  reference?: string;
  body: string;
  relation: PromptRelation;
  onClose: () => void;
  onPrompt: (eventId: string) => Promise<boolean>;
  /** P398 (Owner Q8 A): a stopped Session's read-only Chat keeps only reading actions. */
  readOnly?: boolean;
};
/** One five-row source used by ellipsis and desktop contextmenu, including local echoes. */
export function MessageReferenceMenu({
  pin,
  reference,
  body,
  relation,
  onClose,
  onPrompt,
  readOnly = false,
}: Props) {
  const composer = useReferenceComposer();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (error) showOysterunShellNotice(error, { error: true });
  }, [error]);
  const copy = async (text: string, element: HTMLElement) => {
    try {
      await writeOysterunRouteCMessageTextToClipboard(text, {
        copyRoot: element.closest<HTMLElement>('[data-oysterun-routec-copy-root]'),
      });
      onClose();
    } catch {
      setError('Copy unavailable. Try again from the message menu.');
    }
  };
  return (
    <>
      {!readOnly && pin}
      {!readOnly && (
        <MenuItem
          size="300"
          radii="300"
          disabled={!reference || !composer}
          aria-disabled={!reference || !composer}
          after={<MessageActionTrailing action="refer_message" />}
          data-oysterun-message-operation="refer_message"
          onClick={() => {
            if (!reference || !composer) return;
            try {
              if (isOysterunTouchWebBrowser()) {
                composer.insert(reference, {
                  beforeFocus: () => flushSync(() => onClose()),
                });
              } else {
                composer.insert(reference);
                onClose();
              }
            } catch {
              setError('Reference insertion unavailable. Draft unchanged.');
            }
          }}
        >
          <Text as="span" size="T300">
            Refer Message
          </Text>
        </MenuItem>
      )}
      <MenuItem
        size="300"
        radii="300"
        disabled={!body}
        aria-disabled={!body}
        after={<MessageActionTrailing action="copy_message" />}
        data-oysterun-message-operation="copy_message"
        data-oysterun-copy-source="matrix_event_content_body"
        data-oysterun-copy-menu-label-exclusion="true"
        onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
          if (body) void copy(body, e.currentTarget);
        }}
      >
        <Text as="span" size="T300">
          Copy Message
        </Text>
      </MenuItem>
      <MenuItem
        size="300"
        radii="300"
        disabled={!reference}
        aria-disabled={!reference}
        after={<MessageActionTrailing action="copy_reference" />}
        data-oysterun-message-operation="copy_reference"
        onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
          if (reference) void copy(reference, e.currentTarget);
        }}
      >
        <Text as="span" size="T300">
          Copy Reference
        </Text>
      </MenuItem>
      <MenuItem
        size="300"
        radii="300"
        disabled={relation.kind !== 'exact' || loading}
        aria-disabled={relation.kind !== 'exact' || loading}
        aria-busy={loading}
        after={<MessageActionTrailing action="go_to_prompt" busy={loading} />}
        data-oysterun-message-operation="go_to_prompt"
        data-oysterun-prompt-relation={relation.kind}
        title={relation.kind === 'exact' ? undefined : relation.reason}
        onClick={async () => {
          if (relation.kind !== 'exact' || loading) return;
          setLoading(true);
          try {
            if (await onPrompt(relation.eventId)) onClose();
            else setError('Original prompt unavailable');
          } catch {
            setError('Original prompt unavailable');
          } finally {
            setLoading(false);
          }
        }}
      >
        <Text as="span" size="T300">
          {relation.kind === 'promptless' ? 'No originating prompt' : 'Go To Prompt'}
        </Text>
      </MenuItem>
      {relation.kind === 'defect' && (
        <Text size="T200" role="alert">
          {relation.reason}
        </Text>
      )}
    </>
  );
}
