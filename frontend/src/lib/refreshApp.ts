/** Refresh this app without removing login state or other applications' caches. */
export async function refreshApp(): Promise<void> {
  try {
    if ("serviceWorker" in navigator) {
      await Promise.race([
        navigator.serviceWorker.getRegistration("/").then((registration) => registration?.update()),
        new Promise((resolve) => window.setTimeout(resolve, 2000)),
      ]);
    }
  } catch {
    // A failed update should never prevent a normal reload.
  } finally {
    window.location.reload();
  }
}
