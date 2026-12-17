import React, { FormEvent, useEffect, useRef, useState } from 'react';

// P401 (Owner 1A-5A): the Session Profile tag picker, the same design as the Session Setup
// editor in dev/client/web/src/index.template.html. Selected tags sit in one box you can type
// into (Enter or comma adds a tag); up to 10 recently used tags not yet selected are listed
// below. Click order is the saved order; the first tag is the primary category.
const MAX_TAGS = 10;
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;
// P401 v3: the Host rule (host-service/session-tags.mjs): case matters, NFKC width forms do not.
const identity = (value: string) => value.normalize('NFKC');

type Focus = 'input' | { kind: 'candidate' | 'selected'; index: number } | null;

type Props = {
  tags: string[];
  recent: string[];
  // The shared tag rules (normalizeProfileTags); throws with the reason.
  normalize: (tags: string[]) => string[];
  // A problem with the current list (for example from a resumed Session), shown until fixed.
  stateError: string;
  onChange: (tags: string[]) => void;
  // Changes when the list is replaced from the Host, so half-typed text is cleared.
  resetKey: number;
  // P401 v2: the Profile Save button is available while text is typed.
  onTypedChange?: (typed: string) => void;
  // P401 v2: Save adds text still in the typing field first; null means it broke a rule.
  commitRef?: React.MutableRefObject<(() => string[] | null) | null>;
  // beta.32 hint markup per page: Session Setup <div class="field-hint">, Session Profile <p>.
  hintMarkup?: 'field-hint' | 'paragraph';
};

let pointerPressed = false;
if (typeof document !== 'undefined') {
  document.addEventListener(
    'pointerdown',
    () => {
      pointerPressed = true;
    },
    true
  );
  ['pointerup', 'pointercancel'].forEach((type) =>
    document.addEventListener(
      type,
      () => {
        pointerPressed = false;
      },
      true
    )
  );
}

type Drag = {
  from: number;
  slot: number | null;
  ghost: HTMLElement;
  bar: HTMLElement;
  item: HTMLElement;
  others: HTMLElement[];
  offsetX: number;
  offsetY: number;
  originX: number;
  originY: number;
};

// P401 v3: on a touch screen a long press on a selected tag lifts it for dragging. Moving the
// finger before then is a scroll; lifting it before then is a tap (which removes the tag).
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 10;

// The click that ends a long press must not also remove the tag under the finger. A press that
// ends without a click (cancelled) leaves it to the next press, which clears it.
const swallowPressClick = () => {
  const done = () => {
    document.removeEventListener('click', swallow, true);
    document.removeEventListener('pointerdown', done, true);
  };
  const swallow = (click: MouseEvent) => {
    click.preventDefault();
    click.stopPropagation();
    done();
  };
  document.addEventListener('click', swallow, true);
  document.addEventListener('pointerdown', done, true);
};

// P401 v3.2: a finger tap on a tag's x or on a Recent tag acts when the finger lifts (touchend) and cancels
// the browser's own handling of that tap. Otherwise iOS completes the tap after the tags have moved and can
// focus the typing field that is now under the finger (opening the keyboard). A finger that moved more than
// the long-press slop (a scroll) or a tag lifted by a long press does nothing here.
const fingerTapStarts = new WeakMap<Element, { x: number; y: number } | null>();
const fingerTapHandlers = (action: () => void) => ({
  onTouchStart: (event: React.TouchEvent<HTMLButtonElement>) => {
    const touch = event.touches.length === 1 ? event.touches[0] : null;
    fingerTapStarts.set(event.currentTarget, touch ? { x: touch.clientX, y: touch.clientY } : null);
    delete event.currentTarget.dataset.sessionTagLifted;
  },
  onTouchMove: (event: React.TouchEvent<HTMLButtonElement>) => {
    const start = fingerTapStarts.get(event.currentTarget);
    const touch = event.touches[0];
    if (
      start &&
      touch &&
      Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > LONG_PRESS_SLOP
    ) {
      fingerTapStarts.set(event.currentTarget, null);
    }
  },
  onTouchCancel: (event: React.TouchEvent<HTMLButtonElement>) => {
    fingerTapStarts.set(event.currentTarget, null);
  },
  onTouchEnd: (event: React.TouchEvent<HTMLButtonElement>) => {
    const start = fingerTapStarts.get(event.currentTarget);
    fingerTapStarts.set(event.currentTarget, null);
    if (!start || event.currentTarget.disabled) return;
    event.preventDefault();
    if (event.currentTarget.dataset.sessionTagLifted) return;
    action();
  },
});

const placeholderFor = (count: number, candidates: number) => {
  if (count >= MAX_TAGS) return '';
  if (!count) return candidates ? 'Tap a tag below or type one' : 'Type a tag';
  return count === 1 ? 'Type another tag' : 'Type a tag, or drag to reorder';
};

export function SessionTagPicker({
  tags,
  recent,
  normalize,
  stateError,
  onChange,
  resetKey,
  onTypedChange,
  commitRef,
  hintMarkup = 'paragraph',
}: Props) {
  const [typed, setTyped] = useState('');
  const [inputError, setInputError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const focusRef = useRef<Focus>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const full = tags.length >= MAX_TAGS;
  const chosen = new Set(tags.map(identity));
  const candidates = recent.filter((tag) => !chosen.has(identity(tag))).slice(0, MAX_TAGS);
  const error = inputError || stateError;

  useEffect(() => {
    setTyped('');
    setInputError('');
  }, [resetKey]);

  useEffect(() => {
    onTypedChange?.(typed);
  }, [typed, onTypedChange]);

  useEffect(() => {
    const focus = focusRef.current;
    focusRef.current = null;
    const root = rootRef.current;
    if (!focus || !root) return;
    const input = inputRef.current;
    const toInput = () => {
      if (input && !input.disabled) input.focus();
    };
    if (focus === 'input') {
      toInput();
      return;
    }
    // Design: focus moves to the next tag in the same list, or back to the typing field.
    const list = root.querySelectorAll<HTMLButtonElement>(
      focus.kind === 'candidate' ? '[data-session-tag-candidate]' : '[data-session-tag-remove]'
    );
    const next = list[focus.index];
    if (next && !next.disabled) next.focus();
    else toInput();
  });

  const announce = (text: string) => {
    setAnnouncement('');
    setTimeout(() => setAnnouncement(text), 30);
  };

  // The same rules as the whole list, for the tag that would be added next.
  const validateAddition = (raw: string): string => {
    if (tags.length >= MAX_TAGS) throw new Error(`A Session may contain at most ${MAX_TAGS} tags.`);
    const position = tags.length + 1;
    let tag: string;
    try {
      [tag] = normalize([raw]);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      throw new Error(message.replace(/^Session tag 1 /, `Session tag ${position} `));
    }
    if (tags.some((existing) => identity(existing) === identity(tag))) {
      throw new Error(`Session tag ${position} duplicates an earlier tag.`);
    }
    return tag;
  };

  const add = (raw: string, focus: Focus): boolean => {
    // A typed tag that matches a recent one (ignoring width forms) uses the recent spelling.
    const match = recent.find((tag) => identity(tag) === identity(raw.trim()));
    let tag: string;
    try {
      tag = validateAddition(match ?? raw);
    } catch (failure) {
      setInputError(failure instanceof Error ? failure.message : String(failure));
      // Leaving the field (focus null) does not pull the focus back.
      focusRef.current = focus === null ? null : 'input';
      return false;
    }
    setInputError('');
    focusRef.current = focus;
    onChange([...tags, tag]);
    const count = tags.length + 1;
    announce(
      `Added ${tag}. ${count} of ${MAX_TAGS} tags.${count === 1 ? ' Primary category.' : ''}`
    );
    return true;
  };

  if (commitRef) {
    commitRef.current = () => {
      const value = typed;
      if (!value.trim()) return tags;
      const match = recent.find((tag) => identity(tag) === identity(value.trim()));
      try {
        const tag = validateAddition(match ?? value);
        setTyped('');
        setInputError('');
        onChange([...tags, tag]);
        return [...tags, tag];
      } catch (failure) {
        setInputError(failure instanceof Error ? failure.message : String(failure));
        return null;
      }
    };
  }

  // `focus` null (a finger tap, P401 v3) leaves the focus and the on-screen keyboard as they were.
  const remove = (index: number, focus: Focus = { kind: 'selected', index }) => {
    const removed = tags[index];
    setInputError('');
    focusRef.current = focus;
    onChange(tags.filter((_, candidate) => candidate !== index));
    announce(`Removed ${removed}. ${tags.length - 1} of ${MAX_TAGS} tags.`);
  };

  const move = (from: number, to: number) => {
    if (to < 0 || to >= tags.length || from === to) return;
    const next = [...tags];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setInputError('');
    focusRef.current = { kind: 'selected', index: to };
    onChange(next);
    announce(
      `Moved ${moved} to position ${to + 1} of ${next.length}.${
        to === 0 ? ' Primary category.' : ''
      }`
    );
  };

  // P401 v2 drag: press the handle (mouse or finger) and move; the bar shows where it lands.
  // Follows one pointer on `source` (the handle, or the tag after a long press). A handle drag
  // lifts the tag once the pointer moves 4 px; a long press lifts it at once (`lifted`).
  const beginDrag = (
    source: HTMLElement,
    from: number,
    pointerId: number,
    start: { x: number; y: number },
    lifted: boolean
  ) => {
    const item = source.closest<HTMLElement>('[data-session-tag-item]');
    const box = rootRef.current?.querySelector<HTMLElement>('[data-session-tag-selected]');
    if (!item || !box) return;
    let drag: Drag | null = null;
    source.setPointerCapture(pointerId);
    const update = (x: number, y: number) => {
      if (!drag) return;
      drag.ghost.style.left = `${x - drag.offsetX - drag.originX}px`;
      drag.ghost.style.top = `${y - drag.offsetY - drag.originY}px`;
      let best: { distance: number; slot: number; rect: DOMRect; after: boolean } | null = null;
      drag.others.forEach((other, slot) => {
        const r = other.getBoundingClientRect();
        const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        const distance = dy * 1000 + dx;
        if (!best || distance < best.distance) {
          best = { distance, slot, rect: r, after: x > (r.left + r.right) / 2 };
        }
      });
      const found = best as {
        distance: number;
        slot: number;
        rect: DOMRect;
        after: boolean;
      } | null;
      if (!found) return;
      drag.slot = found.slot + (found.after ? 1 : 0);
      const boxRect = box.getBoundingClientRect();
      const edge = found.after ? found.rect.right + 3 : found.rect.left - 3;
      drag.bar.style.left = `${edge - boxRect.left - 1.5}px`;
      drag.bar.style.top = `${found.rect.top - boxRect.top}px`;
      drag.bar.hidden = false;
    };
    // A lifted tag owns the finger: the page does not scroll under it.
    const holdPage = (touch: TouchEvent) => {
      if (drag && touch.cancelable) touch.preventDefault();
    };
    const finish = (commit: boolean) => {
      source.removeEventListener('pointermove', onMove);
      source.removeEventListener('pointerup', onUp);
      source.removeEventListener('pointercancel', onCancel);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('touchmove', holdPage, { capture: true });
      if (!drag) return;
      drag.ghost.remove();
      drag.bar.remove();
      drag.item.classList.remove('is-drag-source');
      document.body.classList.remove('session-tag-dragging');
      if (commit && drag.slot !== null) move(drag.from, drag.slot);
    };
    const lift = () => {
      const rect = item.getBoundingClientRect();
      const ghost = item.cloneNode(true) as HTMLElement;
      ghost.classList.add('session-tag-drag-ghost');
      ghost.removeAttribute('data-session-tag-item');
      ghost.style.width = `${rect.width}px`;
      const bar = document.createElement('span');
      bar.className = 'session-tag-drop-indicator';
      bar.hidden = true;
      box.append(bar, ghost);
      // A page container may move fixed positioning; measure where 0,0 lands.
      ghost.style.transform = 'none';
      const origin = ghost.getBoundingClientRect();
      ghost.style.transform = '';
      item.classList.add('is-drag-source');
      document.body.classList.add('session-tag-dragging');
      drag = {
        from,
        slot: null,
        ghost,
        bar,
        item,
        offsetX: start.x - rect.left,
        offsetY: start.y - rect.top,
        originX: origin.left,
        originY: origin.top,
        others: Array.from(
          rootRef.current?.querySelectorAll<HTMLElement>('[data-session-tag-item]') ?? []
        ).filter((other) => other !== item),
      };
      return drag;
    };
    const onMove = (pointer: PointerEvent) => {
      if (!drag) {
        if (Math.hypot(pointer.clientX - start.x, pointer.clientY - start.y) < 4) return;
        lift();
      }
      update(pointer.clientX, pointer.clientY);
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (key: KeyboardEvent) => {
      if (key.key !== 'Escape') return;
      key.preventDefault();
      key.stopPropagation();
      finish(false);
    };
    source.addEventListener('pointermove', onMove);
    source.addEventListener('pointerup', onUp);
    source.addEventListener('pointercancel', onCancel);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('touchmove', holdPage, { capture: true, passive: false });
    if (lifted) {
      // The tag rises where it is; the drop line appears once the finger moves.
      const lifting = lift();
      lifting.ghost.style.left = `${start.x - lifting.offsetX - lifting.originX}px`;
      lifting.ghost.style.top = `${start.y - lifting.offsetY - lifting.originY}px`;
    }
  };

  const startDrag = (event: React.PointerEvent<HTMLSpanElement>, from: number) => {
    if (event.button !== 0) return;
    event.preventDefault();
    beginDrag(
      event.currentTarget,
      from,
      event.pointerId,
      { x: event.clientX, y: event.clientY },
      false
    );
  };

  // P401 v3: a finger press on a selected tag keeps the focus where it is (no cursor in the typing
  // field, no keyboard change) and starts the long-press timer.
  const fingerPressRef = useRef(false);
  const pressSelected = (event: React.PointerEvent<HTMLButtonElement>, from: number) => {
    keepTypingFocus(event);
    fingerPressRef.current = event.pointerType !== 'mouse';
    if (!fingerPressRef.current || event.button !== 0) return;
    event.preventDefault();
    const chip = event.currentTarget;
    const { pointerId } = event;
    const first = { x: event.clientX, y: event.clientY };
    let last = first;
    chip.dataset.sessionTagPress = '1';
    let timer = 0;
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      last = { x: move.clientX, y: move.clientY };
      if (Math.hypot(last.x - first.x, last.y - first.y) > LONG_PRESS_SLOP) stop();
    };
    const stop = () => {
      window.clearTimeout(timer);
      chip.removeEventListener('pointermove', onMove);
      chip.removeEventListener('pointerup', stop);
      chip.removeEventListener('pointercancel', stop);
      delete chip.dataset.sessionTagPress;
    };
    timer = window.setTimeout(() => {
      stop();
      if (!chip.isConnected) return;
      chip.dataset.sessionTagLifted = '1';
      swallowPressClick();
      beginDrag(chip, from, pointerId, last, true);
    }, LONG_PRESS_MS);
    chip.addEventListener('pointermove', onMove);
    chip.addEventListener('pointerup', stop);
    chip.addEventListener('pointercancel', stop);
  };

  // Pressing a tag keeps the focus in the typing field, so leaving the field does not rebuild
  // the tags under the pointer before the click lands.
  const keepTypingFocus = (event: React.PointerEvent) => {
    if (document.activeElement === inputRef.current) event.preventDefault();
  };

  // A single-line input otherwise discards pasted line breaks before the rules see them.
  const rejectControl = (value: string, preventDefault: () => void) => {
    if (!CONTROL.test(value)) return;
    preventDefault();
    setInputError('Session tags must not contain line breaks or control characters.');
  };

  return (
    <div className="session-tag-picker" ref={rootRef}>
      {/* A click on the empty part of the box focuses the typing field (mouse convenience; the
          field itself is in the Tab order). */}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div
        className={`session-tag-selected${error ? ' has-error' : ''}`}
        data-session-tag-selected
        onClick={(event) => {
          if (event.target === event.currentTarget && !full) inputRef.current?.focus();
        }}
      >
        <ul className="session-tag-selected-list" aria-label="Selected tags">
          {tags.map((tag, index) => (
            // A list from the Host may hold duplicates until fixed, so the position is part of the key.
            // eslint-disable-next-line react/no-array-index-key
            <li key={`${index}:${tag}`} className="session-tag-item" data-session-tag-item={index}>
              <span
                className="session-tag-handle"
                data-session-tag-handle={index}
                aria-hidden="true"
                title="Drag to reorder"
                onPointerDown={(event) => startDrag(event, index)}
              />
              <button
                type="button"
                className="session-tag-chip is-selected has-handle"
                data-session-tag-remove={index}
                title={tag}
                aria-label={`Remove tag ${tag}${index === 0 ? ', primary category' : ''}`}
                aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
                aria-description="Alt+Left or Alt+Right moves it"
                onPointerDown={(event) => pressSelected(event, index)}
                onContextMenu={(event) => {
                  if (event.currentTarget.dataset.sessionTagPress) event.preventDefault();
                }}
                onClick={(event) =>
                  remove(index, fingerPressRef.current && event.detail ? null : undefined)
                }
                {...fingerTapHandlers(() => remove(index, null))}
                onKeyDown={(event) => {
                  if (
                    event.altKey &&
                    ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(event.key)
                  ) {
                    event.preventDefault();
                    move(
                      index,
                      index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1)
                    );
                    return;
                  }
                  if (event.key === 'Backspace' || event.key === 'Delete') {
                    event.preventDefault();
                    remove(index);
                  }
                }}
              >
                <span className="session-tag-chip-text">{tag}</span>
                <span className="session-tag-chip-x" aria-hidden="true">
                  ×
                </span>
              </button>
            </li>
          ))}
        </ul>
        <input
          ref={inputRef}
          className={`session-tag-type${tags.length >= 2 ? ' has-long-hint' : ''}`}
          type="text"
          enterKeyHint="done"
          autoComplete="off"
          aria-label="New Session tag"
          data-session-tag-new
          placeholder={placeholderFor(tags.length, candidates.length)}
          value={typed}
          disabled={full}
          onBeforeInput={(event: FormEvent<HTMLInputElement>) =>
            rejectControl((event.nativeEvent as InputEvent).data || '', () =>
              event.preventDefault()
            )
          }
          onPaste={(event) =>
            rejectControl(event.clipboardData.getData('text/plain'), () => event.preventDefault())
          }
          onDrop={(event) =>
            rejectControl(event.dataTransfer.getData('text/plain'), () => event.preventDefault())
          }
          onChange={(event) => {
            setInputError('');
            setTyped(event.target.value);
          }}
          onBlur={(event) => {
            // P401 v2: typed text is added when the field loses focus, same rules. A
            // press (for example on Save) waits until it ends, so the button stays under it.
            if (!typed.trim()) return;
            if (event.relatedTarget && rootRef.current?.contains(event.relatedTarget)) return;
            const commit = () => {
              const value = inputRef.current?.value ?? '';
              if (value.trim() && add(value, null)) setTyped('');
            };
            if (!pointerPressed) return commit();
            const after = () => {
              document.removeEventListener('pointerup', after, true);
              document.removeEventListener('pointercancel', after, true);
              setTimeout(commit, 0);
            };
            document.addEventListener('pointerup', after, true);
            document.addEventListener('pointercancel', after, true);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter' || event.key === ',') {
              event.preventDefault();
              if (!typed.trim()) return;
              if (add(typed, 'input')) setTyped('');
              return;
            }
            if (event.key === 'Backspace' && !typed && tags.length) {
              // The first Backspace moves to the last tag; removing it needs a second press.
              event.preventDefault();
              const chips = rootRef.current?.querySelectorAll<HTMLButtonElement>(
                '[data-session-tag-remove]'
              );
              chips?.[chips.length - 1]?.focus();
            }
          }}
        />
      </div>
      {candidates.length ? (
        <div className="session-tag-candidates" role="group" aria-label="Recently used tags">
          <span className="field-hint">Recent</span>
          {candidates.map((tag, index) => (
            <button
              key={tag}
              type="button"
              className="session-tag-chip"
              data-session-tag-candidate={tag}
              title={tag}
              aria-label={`Add tag ${tag}`}
              disabled={full}
              onPointerDown={(event) => {
                // R1025-F17: like the x (P401 v3), a finger tap keeps the focus where it is.
                keepTypingFocus(event);
                fingerPressRef.current = event.pointerType !== 'mouse';
                if (fingerPressRef.current) event.preventDefault();
              }}
              onClick={(event) =>
                add(
                  tag,
                  fingerPressRef.current && event.detail ? null : { kind: 'candidate', index }
                )
              }
              {...fingerTapHandlers(() => add(tag, null))}
            >
              <span className="session-tag-chip-text">{tag}</span>
            </button>
          ))}
        </div>
      ) : null}
      {hintMarkup === 'field-hint' ? (
        <div className="field-hint">Up to 10 tags. The first tag is the primary category.</div>
      ) : (
        <p>Up to 10 tags. The first tag is the primary category.</p>
      )}
      {error ? (
        <div className="oysterun-profile-error" role="alert">
          {error}
        </div>
      ) : null}
      <div className="session-tag-live" aria-live="polite">
        {announcement}
      </div>
    </div>
  );
}
