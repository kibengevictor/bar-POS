let registration: ServiceWorkerRegistration | null = null;
let waitingWorker: ServiceWorker | null = null;
let updateReady = false;
let applyingUpdate = false;
const listeners = new Set<() => void>();

function emitIfChanged(next: boolean): void {
  if (updateReady === next) {
    return;
  }
  updateReady = next;
  for (const listener of listeners) {
    listener();
  }
}

function markWaiting(worker: ServiceWorker | null): void {
  if (worker === null || navigator.serviceWorker.controller === null) {
    return;
  }
  waitingWorker = worker;
  emitIfChanged(true);
}

export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) {
    return;
  }

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (applyingUpdate) {
      window.location.reload();
    }
  });

  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((nextRegistration) => {
        registration = nextRegistration;
        markWaiting(nextRegistration.waiting);

        nextRegistration.addEventListener('updatefound', () => {
          const installing = nextRegistration.installing;
          if (installing === null) {
            return;
          }
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed') {
              markWaiting(installing);
            }
          });
        });

        const checkForUpdate = (): void => {
          void nextRegistration.update().catch(() => undefined);
        };
        window.setInterval(checkForUpdate, 60_000);
        window.addEventListener('focus', checkForUpdate);
      })
      .catch(() => undefined);
  });
}

export function applyServiceWorkerUpdate(): void {
  applyingUpdate = true;
  const worker = waitingWorker ?? registration?.waiting ?? null;
  if (worker === null) {
    window.location.reload();
    return;
  }
  worker.postMessage({ type: 'SKIP_WAITING' });
}

export function subscribeServiceWorkerUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getServiceWorkerUpdateSnapshot(): boolean {
  return updateReady;
}
