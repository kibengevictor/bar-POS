# 025 - IndexedDB offline queue, sync recovery and service-worker updates

- Status: Accepted
- Date: 2026-12-14
- Supersedes: [ADR-021](021-offline-outbox-and-shell-cache.md)

## Context

ADR-021 introduced a paid-sale outbox in `localStorage`. That kept a sale through a short outage, but
the browser quota and synchronous API are a poor fit for receipt mappings, sync problems and local
catalogue/open-order copies. The service worker also activated updates immediately without telling
the operator, which risks reloading a till in the middle of a sale. M10 needs a durable local queue,
ordered retry with backoff, a manager-facing sync problems list and explicit update control.

## Decision

- Use a small in-repo IndexedDB adapter (`barpos-offline`) rather than adding a runtime dependency.
  It has stores for the outbox, receipt mappings, archived sync problems and cached local data.
- Keep the existing synchronous `localStorage` cache as a fast startup mirror. Every cache write is
  also written to IndexedDB, and the cached session can be restored from IndexedDB when the local
  mirror is missing. Catalogue, payment methods, tables, settings, registers, sessions and open
  orders therefore remain available offline.
- Queue fully paid sales only, with stable client UUIDs and the complete `orders/sync` payload. The
  queue is read in `queued_at` order and flushed sequentially. Network failures stop the flush and
  leave entries untouched. HTTP 408/429/5xx responses schedule an exponential retry (5 seconds up
  to 5 minutes); other 4xx responses become failed sync problems that need a manager or owner.
- Persist the local-receipt to official-receipt mapping on successful sync and delete only that
  outbox entry. A manager can retry a failed item or archive it with a mandatory note; archived
  items stay in IndexedDB in the sync-problems store rather than being silently dropped.
- Run automatic sync globally from the shell (on reconnect and every 30 seconds), not only while
  the Sell screen is mounted. Manual **Sync now** forces a due item immediately. A successful sync
  invalidates catalogue and session queries so the client checks catalogue freshness.
- Block opening and closing a session without connectivity, and block closing while the local outbox
  has unsent or failed items.
- Change the service worker to wait after install. The page detects the waiting worker, shows an
  explicit **Reload update** action and only sends `SKIP_WAITING` after the operator confirms. The
  shell never reloads automatically.
- Out of scope remains partial payments, refunds and back-office writes, which still require a
  reachable API. Open-tab edits are not queued offline; only fully paid sales enter the outbox.

## Consequences

- Paid sales survive reloads and outages, sync in order and are never silently discarded.
- Operators get a visible online/offline and queue/problem indicator; managers get a review path
  without blocking the shift forever on a permanently rejected sale.
- IndexedDB is still per browser profile and can be cleared by the operator, so it is not a backup
  or a cross-device sync mechanism.
- The local cache and outbox add browser storage code that must remain migration-compatible with
  existing `localStorage` entries (handled automatically on first read).
