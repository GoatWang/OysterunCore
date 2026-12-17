import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Menu, Box, lightTheme, configClass, varsClass } from 'folds';
import 'folds/dist/style.css';
import '../../src/index.css';
import { darkTheme } from '../../src/colors.css';
import { MessageReferenceMenu } from '../../src/app/features/room/message/MessageReferenceMenu';
import { ReferenceComposerProvider } from '../../src/oysterun/OysterunReferenceComposer';
import { MessagePinItem, FixturePinContext } from 'p287-pin';
import * as css from '../../src/app/features/room/message/styles.css';
function Fixture() {
  const [dark, setDark] = useState(false),
    [state, setState] = useState('normal'),
    [pinned, setPinned] = useState<string[]>([]),
    [open, setOpen] = useState(false),
    [feedback, setFeedback] = useState('No fixture action yet');
  const [pinResolve, setPinResolve] = useState<(() => void) | null>(null),
    [promptResolve, setPromptResolve] = useState<((v: boolean) => void) | null>(null);
  const local = state === 'local';
  const room = { roomId: '!p287-synthetic', pinned };
  const event = { getId: () => '$source' };
  const mx = {
    sendStateEvent: async (_r: any, _s: any, c: any) => {
      await new Promise<void>((r) => setPinResolve(() => r));
      setPinned(c.pinned);
      setFeedback('Synthetic pin state saved');
      setPinResolve(null);
    },
  };
  const reference = local ? undefined : 'Synthetic reference';
  const relation: any = local
    ? { kind: 'precommit', reason: 'Message not committed' }
    : state === 'promptless'
    ? { kind: 'promptless', reason: 'No originating prompt' }
    : { kind: 'exact', eventId: '$prompt' };
  return (
    <main
      className={`${configClass} ${varsClass} ${dark ? darkTheme : lightTheme}`}
      style={{
        minHeight: '100vh',
        padding: 24,
        fontFamily: 'system-ui',
        background: dark ? '#151515' : '#fff',
        color: dark ? '#fff' : '#111',
      }}
    >
      <h1 style={{ fontSize: 20 }}>P287 actual shared component fixture</h1>
      <p>Isolated synthetic data. No Host, credentials, Matrix network or Owner data.</p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button id="theme" onClick={() => setDark(!dark)}>
          Theme: {dark ? 'dark' : 'light'}
        </button>
        <button
          id="normal"
          onClick={() => {
            setState('normal');
            setOpen(false);
          }}
        >
          Normal
        </button>
        <button
          id="local"
          onClick={() => {
            setState('local');
            setOpen(false);
          }}
        >
          Local uncommitted
        </button>
        <button
          id="promptless"
          onClick={() => {
            setState('promptless');
            setOpen(false);
          }}
        >
          Promptless
        </button>
        <button id="open" onClick={() => setOpen(!open)}>
          Message menu
        </button>
      </div>
      <p role="status">{feedback}</p>
      {open && (
        <FixturePinContext.Provider value={{ mx, pinned }}>
          <ReferenceComposerProvider
            value={{ insert: () => setFeedback('Reference inserted into synthetic draft') } as any}
          >
            <Menu style={{ width: 260, marginTop: 20 }}>
              <Box
                direction="Column"
                gap="100"
                className={css.MessageMenuGroup}
                data-oysterun-routec-copy-root="message-menu"
              >
                <MessageReferenceMenu
                  pin={
                    <MessagePinItem
                      room={room as any}
                      mEvent={event as any}
                      disabled={local}
                      onClose={() => setFeedback('Synthetic pin menu closed')}
                    />
                  }
                  reference={reference}
                  body="Synthetic local text"
                  relation={relation}
                  onClose={() => setFeedback('Synthetic action closed menu')}
                  onPrompt={() => new Promise<boolean>((r) => setPromptResolve(() => r))}
                />
              </Box>
            </Menu>
          </ReferenceComposerProvider>
        </FixturePinContext.Provider>
      )}
      {pinResolve && (
        <button id="finish-pin" onClick={() => pinResolve()}>
          Finish synthetic pin
        </button>
      )}
      {promptResolve && (
        <button
          id="finish-prompt"
          onClick={() => {
            promptResolve(false);
            setPromptResolve(null);
          }}
        >
          Finish synthetic prompt failure
        </button>
      )}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
