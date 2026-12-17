function normalizeContext(value) {
  const source = value && typeof value === "object" ? value : {};
  return {
    scope: typeof source.scope === "string" ? source.scope : "",
    collectionId:
      typeof source.collectionId === "string" ? source.collectionId : "",
    sessionId:
      typeof source.sessionId === "string" ? source.sessionId : "",
  };
}

function contextKey(context) {
  return [context.scope, context.collectionId, context.sessionId].join("\u001f");
}

export function createSessionProfileDetailController({
  readDetail,
  getContext,
  onStateChange = () => {},
}) {
  if (typeof readDetail !== "function") {
    throw new TypeError("readDetail must be a function");
  }
  if (typeof getContext !== "function") {
    throw new TypeError("getContext must be a function");
  }

  let generation = 0;
  let activeKey = "";
  let inFlight = null;
  let state = Object.freeze({
    status: "idle",
    error: "",
    scope: "",
    collectionId: "",
    sessionId: "",
    generation,
  });

  function publish(next) {
    state = Object.freeze({ ...next });
    onStateChange(state);
    return state;
  }

  function select(rawContext, { canonical = false } = {}) {
    const context = normalizeContext(rawContext);
    const nextKey = contextKey(context);
    if (nextKey !== activeKey) {
      generation += 1;
      activeKey = nextKey;
      inFlight = null;
      publish({
        ...context,
        status: canonical ? "ready" : "idle",
        error: "",
        generation,
      });
    } else if (canonical && state.status !== "ready") {
      generation += 1;
      inFlight = null;
      publish({
        ...context,
        status: "ready",
        error: "",
        generation,
      });
    }
    return state;
  }

  function invalidate() {
    generation += 1;
    activeKey = "";
    inFlight = null;
    return publish({
      status: "idle",
      error: "",
      scope: "",
      collectionId: "",
      sessionId: "",
      generation,
    });
  }

  function acceptCanonical(rawContext) {
    const context = normalizeContext(rawContext);
    if (!context.scope || !context.collectionId || !context.sessionId) {
      return state;
    }
    if (contextKey(context) !== activeKey) return state;
    generation += 1;
    inFlight = null;
    return publish({
      ...context,
      status: "ready",
      error: "",
      generation,
    });
  }

  async function ensure({ force = false } = {}) {
    const context = normalizeContext(getContext());
    select(context);
    if (!context.scope || !context.collectionId || !context.sessionId) {
      return { accepted: false, reason: "incomplete_context" };
    }
    if (!force && state.status === "ready") {
      return { accepted: true, reused: true, payload: null };
    }
    if (inFlight) return inFlight;

    generation += 1;
    const requestGeneration = generation;
    const requestKey = contextKey(context);
    publish({
      ...context,
      status: "loading",
      error: "",
      generation: requestGeneration,
    });

    const request = Promise.resolve()
      .then(() => readDetail(context.sessionId))
      .then((payload) => {
        const currentContext = normalizeContext(getContext());
        if (
          requestGeneration !== generation ||
          requestKey !== activeKey ||
          requestKey !== contextKey(currentContext)
        ) {
          return { accepted: false, reason: "stale_response" };
        }
        inFlight = null;
        publish({
          ...context,
          status: "ready",
          error: "",
          generation: requestGeneration,
        });
        return { accepted: true, reused: false, payload };
      })
      .catch((error) => {
        const currentContext = normalizeContext(getContext());
        if (
          requestGeneration !== generation ||
          requestKey !== activeKey ||
          requestKey !== contextKey(currentContext)
        ) {
          return { accepted: false, reason: "stale_error", error };
        }
        inFlight = null;
        publish({
          ...context,
          status: "error",
          error: error?.message || String(error),
          generation: requestGeneration,
        });
        return { accepted: false, reason: "request_failed", error };
      });
    inFlight = request;
    return request;
  }

  return Object.freeze({
    acceptCanonical,
    ensure,
    getState: () => state,
    invalidate,
    select,
  });
}
