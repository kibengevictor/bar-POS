# 021 - Offline outbox and app-shell cache

- Status: Superseded by [ADR-025](025-indexeddb-offline-sync.md)
- Date: 2026-12-14

## Context

Bars can lose connectivity while the till is open. A cash sale that has already been handed over
cannot be discarded just because the API is unreachable, but the browser must not invent official
receipt numbers or silently create duplicate sales when connectivity returns. The same client may
reload the page before the network is back.

## Decision

- Cache the signed-in user, catalogue, register list and each register's current session in
  `localStorage`. The UI may render cached data when a refresh fails with a network error, while the
  API remains the authority for prices, permissions and session state.
- Queue only fully paid sales when `orders/sync` fails with a network error, the order has no
  previously confirmed payments, and the local tenders cover the total. Store the complete sync
  payload in a per-business `localStorage` outbox.
- Give each queued sale a local receipt such as `L-AB12-0001`. Local receipts are not official
  numbers and are replaced with the server receipt after a successful sync.
- Replay through the same idempotent `orders/sync` contract, sequentially and with stable client
  UUIDs. Retry on the browser `online` event and every 30 seconds while online. Show a manual sync
  action and a retry action for sales that failed validation. Keep failed entries rather than
  discarding them.
- Do not queue partial payments, refunds or back-office writes. Those operations require a
  reachable API.
- Cache the production app shell with a service worker. API requests are never served from the
  shell cache. The service worker is registered in production builds only.

## Consequences

- A paid sale survives a refresh or a short outage and eventually reconciles exactly once.
- Operators can see what is waiting and what needs attention instead of guessing whether a sale
  reached the server.
- `localStorage` is per browser profile, can be cleared by the user, and is not shared across
  devices; the outbox is not a substitute for a server-side offline sync engine.
- Validation failures still require a person to retry or correct the sale after connectivity returns.
- The app shell remains available after the first online load, but the first load and uncached
  assets still need the network.
