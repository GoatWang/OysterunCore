// P340 8b: an "open Chat" request failed with managed_host_unavailable, either
// refused in the browser while the Managed Host was marked unavailable or
// answered by the Relay's "Host unavailable" page (managed-host-browser.mjs
// performFetch). The Relay page may follow a request that reached the Host,
// but opening the Chat again repeats nothing a user tap would not: an
// idempotent room set-up and one more short-lived sign-in token. When the Host
// is reachable again, open the Chat again once.
export const MANAGED_HOST_UNAVAILABLE_ERROR_CODE = "managed_host_unavailable";

export function watchManagedHostReopen({ error, subscribe, reopen }) {
  if (error?.code !== MANAGED_HOST_UNAVAILABLE_ERROR_CODE) return () => {};
  let done = false;
  let unsubscribe = null;
  unsubscribe = subscribe((status) => {
    if (done || status?.managed_host_unavailable !== false) return;
    done = true;
    if (unsubscribe) unsubscribe();
    reopen();
  });
  if (done) unsubscribe();
  return () => {
    done = true;
    unsubscribe();
  };
}
