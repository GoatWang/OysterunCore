import { useCallback, DragEventHandler, RefObject, useState, useEffect, useRef } from 'react';
import { getDataTransferFiles } from '../utils/dom';

export const useFileDropHandler = (onDrop: (file: File[]) => void): DragEventHandler =>
  useCallback(
    (evt) => {
      const files = getDataTransferFiles(evt.dataTransfer);
      if (files) onDrop(files);
    },
    [onDrop]
  );

// While a drag of files is over the zone the browser sends dragover again and again (the HTML drag-and-drop
// heartbeat). W10A (Owner, iPhone App): after a drop from another app the overlay stayed although the file was
// staged - an end of the drag reached no handler. The overlay therefore also closes on a drop or dragend anywhere,
// and when the heartbeat stops for this long.
export const FILE_DROP_ZONE_IDLE_MS = 1000;

export const useFileDropZone = (
  zoneRef: RefObject<HTMLElement>,
  onDrop: (file: File[]) => void
): boolean => {
  const dragStateRef = useRef<'start' | 'leave' | 'over'>();
  const idleTimerRef = useRef<number>();
  const [active, setActive] = useState(false);

  const clear = useCallback(() => {
    window.clearTimeout(idleTimerRef.current);
    idleTimerRef.current = undefined;
    dragStateRef.current = undefined;
    setActive(false);
  }, []);
  const keepAlive = useCallback(() => {
    window.clearTimeout(idleTimerRef.current);
    idleTimerRef.current = window.setTimeout(clear, FILE_DROP_ZONE_IDLE_MS);
  }, [clear]);

  useEffect(() => {
    const target = zoneRef.current;
    const handleDrop = (evt: DragEvent) => {
      evt.preventDefault();
      clear();
      if (!evt.dataTransfer) return;
      const files = getDataTransferFiles(evt.dataTransfer);
      if (files) onDrop(files);
    };

    target?.addEventListener('drop', handleDrop);
    return () => {
      target?.removeEventListener('drop', handleDrop);
    };
  }, [zoneRef, onDrop, clear]);

  useEffect(() => {
    const target = zoneRef.current;
    const handleDragEnter = (evt: DragEvent) => {
      if (evt.dataTransfer?.types.includes('Files')) {
        dragStateRef.current = 'start';
        setActive(true);
        keepAlive();
      }
    };
    const handleDragLeave = () => {
      if (dragStateRef.current !== 'over') return;
      dragStateRef.current = 'leave';
      clear();
    };
    const handleDragOver = (evt: DragEvent) => {
      evt.preventDefault();
      dragStateRef.current = 'over';
      if (evt.dataTransfer?.types.includes('Files')) {
        setActive(true);
        keepAlive();
      }
    };

    target?.addEventListener('dragenter', handleDragEnter);
    target?.addEventListener('dragleave', handleDragLeave);
    target?.addEventListener('dragover', handleDragOver);
    // A drop outside the zone or the end of an in-page drag also ends this drag.
    window.addEventListener('drop', clear, true);
    window.addEventListener('dragend', clear, true);
    return () => {
      target?.removeEventListener('dragenter', handleDragEnter);
      target?.removeEventListener('dragleave', handleDragLeave);
      target?.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('drop', clear, true);
      window.removeEventListener('dragend', clear, true);
      clear();
    };
  }, [zoneRef, clear, keepAlive]);

  return active;
};
