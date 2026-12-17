// P702: tests whose subject is not Host route verification reach their fetch
// stub through the CLI's in-process route seam. Route verification itself is
// covered by test-p702-host-target-route.mjs against real listeners.
export const FETCH_ROUTE = Object.freeze({
  route: async (target, { fetchFn }) => ({
    hostId: target.profile?.host_id || target.binding?.host_id || null,
    permanent: target.origin,
    request: (path, init) => fetchFn(target.origin + path, init),
  }),
});
