// P408: warm (background) Session clients keep a /sync long-poll open. On a
// Direct Host address (plain HTTP/1.1 from the browser) Chrome opens at most 6
// connections per origin, so 5 warm clients plus the shown one would hold all
// of them for up to 30 s and every other request of the page (sending, the
// notification sound, Host calls) would wait. Background /sync requests
// therefore take turns in two slots there; the shown Session's client is
// never held back. A background client waiting for a slot is "behind": when the
// page switches to it, its request goes at once and the switch waits for that
// one answer. A client that is parked while its own long-poll is open (it was
// the shown Session) gets that long-poll ended at once with "nothing new since
// <its own since token>", so it frees its connection instead of holding it for
// up to 30 s; its next request takes its background turn and misses nothing.
// The Managed transport (WebRTC) has no such limit.
// P784 F1: the P655 return-to-page ending of the shown Session's long-poll is not
// about that limit, so it applies to the Managed transport as well: a long-poll
// sent before the App went to sleep otherwise waits up to 30-45 s on a dead path.

const MATRIX_SYNC_PATH = /\/_matrix\/client\/[^/]+\/sync(?:\?|$)/;

// A waiting request goes as an immediate catch-up when its Session is shown:
// with its long-poll timeout the Host would hold it until the next event.
function withoutLongPoll(input) {
  if (typeof input === "string") return input.replace(/([?&]timeout=)\d+/, "$10");
  if (input instanceof URL) {
    const url = new URL(input.href);
    if (url.searchParams.has("timeout")) url.searchParams.set("timeout", "0");
    return url;
  }
  throw new Error("Background sync request has an unsupported URL form.");
}
export const DIRECT_BACKGROUND_SYNC_SLOTS = 2;
// P655: the first /sync after a long-poll was ended for a possible silent network loss is a catch-up (no long-poll)
// with a short deadline. No answer means it sat on another dropped keep-alive connection (the browser reuses idle
// ones, up to 6 per origin): then up to 5 catch-ups go at once, so the dropped connections are used up together and
// the first answer wins; aborting the others closes their connections. If every connection was a dropped one, the
// aborts closed them and further catch-ups (one at a time, each ending one more dropped connection) reach a fresh one.
// A healthy return sends one request.
export const RECOVERY_SYNC_DEADLINE_MS = 1_000;
export const RECOVERY_SYNC_PARALLEL = 5;
export const RECOVERY_SYNC_FOLLOW_UPS = 8;

// P784 F2: coming back to the page, a shown client whose sync failed while away
// waits out matrix-js-sdk's 2-7 s RECONNECTING back-off. It retries at once, as a
// Session switch does (ClientRoot); clients in any other state are left alone.
export function retryReconnectingClientsOnReturn(clients) {
  let retried = 0;
  for (const mx of clients) {
    if (mx.getSyncState() !== "RECONNECTING") continue;
    mx.retryImmediately();
    retried += 1;
  }
  return retried;
}

export function createBackgroundSyncGate({ maxConcurrent = DIRECT_BACKGROUND_SYNC_SLOTS } = {}) {
  if (!(maxConcurrent === Infinity || (Number.isInteger(maxConcurrent) && maxConcurrent > 0))) {
    throw new Error("Background sync gate needs a positive slot count.");
  }
  let active = 0;
  const waiting = [];
  // P655: every shown Session's open long-poll, with when it started (P784 F1: on Managed too).
  const foregroundPolls = new Set();

  const releaseSlot = () => {
    active -= 1;
    while (active < maxConcurrent && waiting.length) {
      const next = waiting.shift();
      active += 1;
      next.start(true);
    }
  };

  /** One Matrix client's view of the gate. */
  function client() {
    let background = false;
    let queued = null;
    let foregroundPoll = null;
    // P655: the next /sync follows a long-poll ended for a possible silent network loss.
    let recoverNext = false;

    async function recoverySync(fetchFn, input, init) {
      const url = withoutLongPoll(input);
      const outer = init?.signal;
      const attempt = (deadlineMs) => {
        const controller = new AbortController();
        const onOuterAbort = () => controller.abort(outer.reason);
        if (outer?.aborted) controller.abort(outer.reason);
        outer?.addEventListener?.("abort", onOuterAbort, { once: true });
        const timer = setTimeout(() => controller.abort(), deadlineMs);
        const done = () => {
          clearTimeout(timer);
          outer?.removeEventListener?.("abort", onOuterAbort);
        };
        const promise = Promise.resolve()
          .then(() => fetchFn(url, { ...init, signal: controller.signal }))
          .finally(done);
        return { promise, abort: () => controller.abort() };
      };
      try {
        return await attempt(RECOVERY_SYNC_DEADLINE_MS).promise;
      } catch (error) {
        if (outer?.aborted) throw error;
      }
      const attempts = Array.from({ length: RECOVERY_SYNC_PARALLEL }, () => attempt(RECOVERY_SYNC_DEADLINE_MS));
      let winner = null;
      try {
        const won = await Promise.any(attempts.map((entry) => entry.promise.then((response) => ({ entry, response }))));
        winner = won.entry;
        return won.response;
      } catch (error) {
        if (outer?.aborted) throw error.errors?.[0] || error;
      } finally {
        // The winner's body is still to be read; only the others are ended.
        attempts.forEach((entry) => {
          if (entry !== winner) entry.abort();
        });
      }
      for (let followUp = 1; ; followUp += 1) {
        try {
          return await attempt(RECOVERY_SYNC_DEADLINE_MS).promise;
        } catch (error) {
          if (outer?.aborted || followUp >= RECOVERY_SYNC_FOLLOW_UPS) throw error;
        }
      }
    }

    // The shown Session's long-poll, which parking or a return to the page can end early.
    function foregroundLongPoll(fetchFn, input, init, since) {
      return new Promise((resolve, reject) => {
        const controller = new AbortController();
        const outer = init?.signal;
        const onOuterAbort = () => controller.abort(outer.reason);
        if (outer?.aborted) controller.abort(outer.reason);
        outer?.addEventListener?.("abort", onOuterAbort, { once: true });
        let settled = false;
        const settle = (finish) => {
          if (settled) return;
          settled = true;
          if (foregroundPoll === entry) foregroundPoll = null;
          foregroundPolls.delete(entry);
          outer?.removeEventListener?.("abort", onOuterAbort);
          finish();
        };
        const entry = {
          startedAt: Date.now(),
          endNow({ recover = false } = {}) {
            if (recover) recoverNext = true;
            settle(() => {
              controller.abort();
              resolve(
                new Response(
                  JSON.stringify({ next_batch: since, rooms: { join: {}, invite: {}, leave: {} } }),
                  { status: 200, headers: { "content-type": "application/json" } }
                )
              );
            });
          },
        };
        foregroundPoll = entry;
        foregroundPolls.add(entry);
        Promise.resolve()
          .then(() => fetchFn(input, { ...init, signal: controller.signal }))
          .then(
            (response) => settle(() => resolve(response)),
            (error) => settle(() => reject(error))
          );
      });
    }

    function wrapFetch(fetchFn) {
      return (input, init) => {
        const url = typeof input === "string" ? input : input?.url || String(input);
        if (!MATRIX_SYNC_PATH.test(url)) return fetchFn(input, init);
        if (!background && recoverNext) {
          recoverNext = false;
          // P784 (Pixel HP): the 1 s deadline burst is for dropped keep-alive connections on a Direct address. On the
          // Managed transport a dead path is the transport's job (P654/P776 move the request), and a phone that just
          // woke can take seconds for its first Tunnel answer, so the catch-up goes once, without a short deadline.
          return maxConcurrent === Infinity ? fetchFn(withoutLongPoll(input), init) : recoverySync(fetchFn, input, init);
        }
        if (!background) {
          // P784 F1: registered on every transport, Managed (no slot limit) included; only the slot count is Direct-only.
          const since = new URL(String(url), "http://x").searchParams.get("since");
          return since ? foregroundLongPoll(fetchFn, input, init, since) : fetchFn(input, init);
        }
        return new Promise((resolve, reject) => {
          const run = (slotted, promoted = false) => {
            queued = null;
            Promise.resolve()
              .then(() => fetchFn(promoted ? withoutLongPoll(input) : input, init))
              .then(resolve, reject)
              .finally(() => {
                if (slotted) releaseSlot();
              });
          };
          if (active < maxConcurrent) {
            active += 1;
            run(true);
            return;
          }
          queued = { start: run };
          waiting.push(queued);
        });
      };
    }

    return {
      wrapFetch,
      /** Parked: its /sync waits for a slot. Shown again: a waiting request goes at once. */
      setBackground(value) {
        background = value === true;
        if (background) foregroundPoll?.endNow();
        if (!background && queued) {
          const entry = queued;
          const index = waiting.indexOf(entry);
          if (index >= 0) waiting.splice(index, 1);
          entry.start(false, true);
        }
      },
      /** A background client whose /sync is waiting for a slot has not seen the latest events. */
      isBehind() {
        return Boolean(queued);
      },
    };
  }

  return {
    client,
    /**
     * P655: after the page was in the background or the network changed, a long-poll that started before then may
     * sit on a connection the network dropped without a word (it would end only by its own deadline, about a minute,
     * and new messages wait for it). Each such long-poll ends now with "nothing new since <its own since token>", so
     * the next request opens a fresh connection and misses nothing. A long-poll started afterwards is kept.
     */
    endForegroundLongPollsStartedBefore(at) {
      for (const entry of [...foregroundPolls]) {
        if (entry.startedAt < at) entry.endNow({ recover: true });
      }
    },
    status() {
      return { active, waiting: waiting.length, maxConcurrent };
    },
  };
}
