// @ts-check

/**
 * Owns the lifetime of one completed-message navigation request at a time.
 * Timeline movement is deliberately absent from this API: only click() reads.
 *
 * @template TResponse
 * @param {{ readNeighbors: (request: { roomId: string, anchorEventId?: string, anchorPosition?: "latest" }) => Promise<TResponse>, selectTarget: (response: TResponse, direction: "previous" | "next") => string | undefined }} options
 */
export function createCompletedMessageNeighborClickCoordinator(options) {
  /** @type {string | null} */
  let scope = null;
  let generation = 0;
  /** @type {{ generation: number, scope: string } | null} */
  let active = null;
  let disposed = false;

  /** @param {string} nextScope */
  function setScope(nextScope) {
    if (scope === nextScope) return;
    scope = nextScope;
    generation += 1;
    active = null;
  }

  return {
    setScope,
    dispose() {
      disposed = true;
      generation += 1;
      active = null;
    },
    isLoading() {
      return active !== null;
    },
    /**
     * @param {{ scope: string, roomId: string, direction: "previous" | "next", anchorEventId?: string, anchorPosition?: "latest" }} request
     */
    async click(request) {
      if (disposed || request.scope !== scope) return { status: "stale" };
      if (active !== null) return { status: "busy" };

      const transaction = { generation, scope: request.scope };
      active = transaction;
      try {
        const response = await options.readNeighbors({
          roomId: request.roomId,
          anchorEventId: request.anchorEventId,
          anchorPosition: request.anchorPosition,
        });
        if (
          disposed ||
          active !== transaction ||
          generation !== transaction.generation ||
          scope !== transaction.scope
        ) {
          return { status: "stale" };
        }
        const targetEventId = options.selectTarget(response, request.direction);
        return targetEventId
          ? { status: "target", response, targetEventId }
          : { status: "no_target", response };
      } catch (error) {
        if (
          disposed ||
          active !== transaction ||
          generation !== transaction.generation ||
          scope !== transaction.scope
        ) {
          return { status: "stale" };
        }
        return { status: "error", error };
      } finally {
        if (active === transaction) active = null;
      }
    },
  };
}
