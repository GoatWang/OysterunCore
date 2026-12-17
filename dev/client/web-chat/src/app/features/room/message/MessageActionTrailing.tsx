import React from 'react';
import { Spinner } from 'folds';
import pin from './action-icons/pin.svg';
import unpin from './action-icons/pin-off.svg';
import quote from './action-icons/quote.svg';
import copy from './action-icons/copy.svg';
import link from './action-icons/link.svg';
import prompt from './action-icons/corner-up-left.svg';

const icons = {
  pin,
  unpin,
  refer_message: quote,
  copy_message: copy,
  copy_reference: link,
  go_to_prompt: prompt,
};
type Props = { action: keyof typeof icons; busy?: boolean; secondary?: boolean };

/** Fixed decorative trailing slot; busy replaces the icon without changing row geometry. */
export function MessageActionTrailing({ action, busy = false, secondary = false }: Props) {
  return (
    <span
      aria-hidden="true"
      data-oysterun-message-trailing={busy ? 'spinner' : action}
      style={{
        width: 20,
        height: 20,
        flex: '0 0 20px',
        marginInlineStart: 'auto',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'flex-end',
      }}
    >
      {busy ? (
        <Spinner size="100" variant={secondary ? 'Secondary' : undefined} />
      ) : (
        <span
          data-oysterun-message-icon={action}
          style={{
            width: (20 * 2) / 3,
            height: (20 * 2) / 3,
            display: 'block',
            backgroundColor: 'currentColor',
            mask: `url("${icons[action]}") center / contain no-repeat`,
            WebkitMask: `url("${icons[action]}") center / contain no-repeat`,
          }}
        />
      )}
    </span>
  );
}
