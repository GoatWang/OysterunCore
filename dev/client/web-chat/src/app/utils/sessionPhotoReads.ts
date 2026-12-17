import type { MatrixClient } from 'matrix-js-sdk';

type PhotoRead = (signal: AbortSignal) => Promise<void>;

// Each mounted image owns its demand, including one opened manually. A pending
// navigation can withdraw active reads while keeping that demand for rollback.
class SessionPhotoReads {
  private waiting = new Set<PhotoRead>();
  private active = new Map<PhotoRead, AbortController>();
  private paused = false;

  request(read: PhotoRead) {
    this.waiting.add(read);
    this.dispatch();
    return () => {
      this.waiting.delete(read);
      this.active.get(read)?.abort();
    };
  }

  setPaused(paused: boolean) {
    this.paused = paused;
    if (paused) {
      for (const [read, controller] of this.active) {
        if (!controller.signal.aborted) this.waiting.add(read);
        controller.abort();
      }
    } else {
      this.dispatch();
    }
  }

  private dispatch() {
    for (const read of this.waiting) {
      if (this.paused || this.active.size >= 3) break;
      if (this.active.has(read)) continue;
      this.waiting.delete(read);
      const controller = new AbortController();
      this.active.set(read, controller);
      void read(controller.signal).finally(() => {
        this.active.delete(read);
        this.dispatch();
      });
    }
  }
}

const views = new WeakMap<MatrixClient, SessionPhotoReads>();

export function sessionPhotoReads(mx: MatrixClient) {
  let view = views.get(mx);
  if (!view) {
    view = new SessionPhotoReads();
    views.set(mx, view);
  }
  return view;
}
