// beta.51 browsers can keep the /sites/ worker active after its script disappears.
export async function unregisterLegacySiteWorker(serviceWorkers, origin) {
  const scope = new URL('/sites/', origin).href;
  const registration = await serviceWorkers.getRegistration(scope);
  if (registration?.scope !== scope) return;
  const scriptURL = new URL('/app/chat-assets/site-worker.js', origin).href;
  const workers = [registration.active, registration.waiting, registration.installing].filter(Boolean);
  if (workers.length && workers.every(worker => worker.scriptURL === scriptURL)) {
    await registration.unregister();
  }
}
