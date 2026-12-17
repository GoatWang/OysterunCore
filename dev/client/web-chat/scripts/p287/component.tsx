import assert from 'node:assert/strict';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { MessageReferenceMenu } from 'p287-menu';
import { MessagePinItem, FixturePinContext } from 'p287-pin';
import { ReferenceComposerProvider } from '../../src/oysterun/OysterunReferenceComposer';
import { OysterunShellNoticeRegion } from '../../src/oysterun/OysterunShellNotice';
export async function run() {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  let pinned: string[] = [],
    calls = 0,
    complete: any,
    fail = false,
    close = 0;
  const mx = {
    sendStateEvent: async (_r: any, _s: any, content: any) => {
      calls++;
      await new Promise<void>((r) => {
        complete = r;
      });
      if (fail) throw Error('synthetic pin denial');
      pinned = content.pinned;
    },
  };
  const room: any = { roomId: '!task', pinned: [] };
  const event: any = { getId: () => '$source' };
  let promptResolve: any;
  const render = async (local = false, promptless = false) => {
    room.pinned = pinned;
    await act(async () => {
      root.render(
        <FixturePinContext.Provider value={{ mx, pinned }}>
          <ReferenceComposerProvider value={{ insert: () => {} } as any}>
            <OysterunShellNoticeRegion className="" errorClassName="" />
            <MessageReferenceMenu
              pin={
                <MessagePinItem
                  room={room}
                  mEvent={event}
                  disabled={local}
                  onClose={() => close++}
                />
              }
              reference={local ? undefined : 'reference'}
              body="local text"
              relation={
                local
                  ? { kind: 'precommit', reason: 'Message not committed' }
                  : promptless
                  ? { kind: 'promptless', reason: 'No originating prompt' }
                  : { kind: 'exact', eventId: '$prompt' }
              }
              onClose={() => close++}
              onPrompt={() =>
                new Promise<boolean>((r) => {
                  promptResolve = r;
                })
              }
            />
          </ReferenceComposerProvider>
        </FixturePinContext.Provider>
      );
    });
  };
  const buttons = () => Array.from(host.querySelectorAll('button'));
  const click = async (i: number) => {
    await act(async () => {
      buttons()[i].click();
      await new Promise((r) => setTimeout(r, 0));
    });
  };
  const finish = async () => {
    await act(async () => {
      complete();
      await new Promise((r) => setTimeout(r, 550));
    });
  };
  let n = 0;
  const pass = (name: string) => {
    n++;
    console.log('PASS ' + name);
  };
  try {
    await render();
    assert.deepEqual(
      buttons().map((b) => b.textContent),
      ['Pin Message', 'Refer Message', 'Copy Message', 'Copy Reference', 'Go To Prompt']
    );
    assert.deepEqual(
      Array.from(host.querySelectorAll('[data-oysterun-message-icon]')).map((e) =>
        e.getAttribute('data-oysterun-message-icon')
      ),
      ['pin', 'refer_message', 'copy_message', 'copy_reference', 'go_to_prompt']
    );
    for (const slot of host.querySelectorAll<HTMLElement>('[data-oysterun-message-trailing]')) {
      assert.equal(slot.getAttribute('aria-hidden'), 'true');
      assert.equal(slot.style.width, '20px');
      assert.equal(slot.style.flex, '0 0 20px');
      assert.equal(slot.style.justifyContent, 'flex-end');
      assert.equal(slot.style.alignItems, 'center');
      const glyph = slot.querySelector<HTMLElement>('[data-oysterun-message-icon]');
      assert.ok(glyph);
      assert.ok(Math.abs(parseFloat(glyph.style.width) - 20 * 2 / 3) < 0.0001);
      assert.equal(glyph.style.height, glyph.style.width);
    }
    pass('five ordered labels, 13⅓px decorative glyphs in right-centered 20px slots');
    await click(0);
    assert.equal(
      host.querySelector('[data-oysterun-pin-pending]')?.getAttribute('data-oysterun-pin-pending'),
      'true'
    );
    assert.equal(host.querySelectorAll('[data-oysterun-message-icon="pin"]').length, 0);
    assert.equal(host.querySelectorAll('[data-oysterun-message-trailing="spinner"]').length, 1);
    assert.equal(buttons()[0].disabled, true);
    await click(0);
    assert.equal(calls, 1);
    await finish();
    await render();
    assert.equal(buttons()[0].textContent, 'Unpin Message');
    assert.ok(host.querySelector('[data-oysterun-message-icon="unpin"]'));
    assert.ok(Math.abs(parseFloat((host.querySelector('[data-oysterun-message-icon="unpin"]') as HTMLElement).style.width) - 20 * 2 / 3) < 0.0001);
    pass('actual extracted Pin busy replaces icon, duplicate blocked, unpin changes icon');
    fail = true;
    await click(0);
    await finish();
    await render();
    assert.equal(buttons()[0].textContent, 'Retry Unpin Message');
    assert.ok((globalThis as any).p287Notices?.includes('Unpin failed. Try again.'));
    assert.ok(host.querySelector('[data-oysterun-message-icon="unpin"]'));
    pass('Pin failure retains retry label and icon');
    await render(true);
    assert.deepEqual(
      buttons().map((b) => b.disabled),
      [true, true, false, true, true]
    );
    assert.equal(host.querySelectorAll('[data-oysterun-message-icon]').length, 5);
    pass('local uncommitted text Copy remains enabled; disabled icons retained');
    await render(false, true);
    assert.equal(buttons()[4].textContent, 'No originating prompt');
    assert.equal(buttons()[4].disabled, true);
    assert.ok(host.querySelector('[data-oysterun-message-icon="go_to_prompt"]'));
    pass('promptless reason and disabled arrow retained');
    await render();
    await click(4);
    assert.equal(buttons()[4].getAttribute('aria-busy'), 'true');
    assert.equal(host.querySelectorAll('[data-oysterun-message-icon="go_to_prompt"]').length, 0);
    assert.equal(
      buttons()[4].querySelectorAll('[data-oysterun-message-trailing="spinner"]').length,
      1
    );
    await act(async () => {
      promptResolve(false);
      await new Promise((r) => setTimeout(r, 0));
    });
    assert.ok(host.querySelector('[data-oysterun-message-icon="go_to_prompt"]'));
    assert.ok(
      Array.from(host.querySelectorAll('.oysterun-notice-message')).some(
        (notice) => notice.textContent === 'Original prompt unavailable'
      )
    );
    pass('Go To Prompt busy replacement and failure recovery');
    console.log(`${n}/${n} P287 component checks PASS`);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}
