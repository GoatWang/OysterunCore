// The native picker can return after its composer unmounts (P712). Keep the
// open input and callback together until the chooser reports selection or cancel.
// P811: mount a fresh <input type="file"> on every pick() and clean up any
// leftover unfinished input from an earlier pick() so iOS WKWebView never wedges
// when a previous chooser misses its change/cancel event.
export function createRoomFilePicker(accept: (files: File[]) => void) {
  let activeInput: HTMLInputElement | null = null;
  let abandonActive: (() => void) | null = null;
  let disposed = false;

  const cleanupInput = (input: HTMLInputElement) => {
    if (activeInput === input) {
      activeInput = null;
      abandonActive = null;
    }
    input.remove();
  };

  const createInput = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.tabIndex = -1;
    input.setAttribute('aria-hidden', 'true');
    Object.assign(input.style, {
      position: 'fixed',
      width: '1px',
      height: '1px',
      opacity: '0',
      pointerEvents: 'none',
    });
    input.dataset.oysterunRoutecMediaFileInput = 'dom_attached_for_ios_wkwebview';
    input.dataset.oysterunCleanSessionMediaFileInput = 'dom_attached_for_ios_wkwebview';

    let settled = false;
    const settle = () => {
      if (settled) return false;
      settled = true;
      cleanupInput(input);
      return true;
    };

    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? []);
      input.value = '';
      if (!settle()) return;
      if (files.length > 0) accept(files);
    });
    input.addEventListener('cancel', () => {
      settle();
    });

    return {
      input,
      abandon: () => {
        settled = true;
        cleanupInput(input);
      },
    };
  };

  return {
    pick() {
      if (disposed) return;
      if (abandonActive) {
        abandonActive();
      }
      const next = createInput();
      activeInput = next.input;
      abandonActive = next.abandon;
      document.body.append(next.input);
      next.input.click();
    },
    dispose() {
      disposed = true;
      // P712: if a chooser is currently open, leave its input attached so a late
      // change/cancel event still delivers to the opening room and cleans up.
      if (!activeInput) {
        abandonActive = null;
      }
    },
  };
}
