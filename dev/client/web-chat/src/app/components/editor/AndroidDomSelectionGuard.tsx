import { useEffect, useLayoutEffect, useRef } from 'react';
import { BaseRange, Descendant, Editor } from 'slate';
import { IS_ANDROID } from 'slate-dom';
import { useSlate } from 'slate-react';
import {
  adoptAndroidDOMSelectionBeforeLayout,
  areOysterunSlateRangesEqual,
  cloneOysterunSlateRange,
  syncAndroidDOMSelectionChange,
} from './ime';

/**
 * P857: Mounted immediately before <Editable> inside <Slate> so its useLayoutEffect runs
 * synchronously BEFORE <Editable>'s useIsomorphicLayoutEffect on Android. Subscribes to
 * SlateContext via useSlate() so lastCommittedSelRef / lastCommittedChildrenRef stay in lockstep
 * with every Slate commit (not just parent re-renders), preventing Gboard spacebar-glide caret
 * snap-back during re-render storms while keeping iOS/desktop and programmatic selections intact.
 */
export function AndroidDomSelectionGuard({
  editor,
  android = IS_ANDROID,
}: {
  editor?: Editor;
  android?: boolean;
}) {
  const slateEditor = useSlate();
  const activeEditor = editor ?? slateEditor;
  const lastCommittedSelRef = useRef<BaseRange | null>(
    activeEditor.selection ? cloneOysterunSlateRange(activeEditor.selection) : null
  );
  const lastCommittedChildrenRef = useRef<Descendant[]>(activeEditor.children);
  const adoptedSilentlyRef = useRef<BaseRange | null>(null);

  useLayoutEffect(() => {
    if (!android) return;
    const { nextCommittedSelection, adopted } = adoptAndroidDOMSelectionBeforeLayout(
      activeEditor,
      lastCommittedSelRef.current,
      android,
      lastCommittedChildrenRef.current
    );
    lastCommittedSelRef.current = nextCommittedSelection;
    lastCommittedChildrenRef.current = activeEditor.children;
    if (adopted) {
      adoptedSilentlyRef.current = nextCommittedSelection;
    } else if (
      adoptedSilentlyRef.current &&
      !areOysterunSlateRangesEqual(adoptedSilentlyRef.current, nextCommittedSelection)
    ) {
      adoptedSilentlyRef.current = null;
    }
  });

  useEffect(() => {
    if (!android) return undefined;
    const onSelectionChange = () => {
      const pendingAdopted = adoptedSilentlyRef.current;
      const synced = syncAndroidDOMSelectionChange(activeEditor, android, pendingAdopted);
      if (synced) {
        adoptedSilentlyRef.current = null;
        if (activeEditor.selection) {
          lastCommittedSelRef.current = cloneOysterunSlateRange(activeEditor.selection);
        }
      }
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
  }, [activeEditor, android]);

  return null;
}
