# ADR-016: Versioned catalogue delta sync

- Status: accepted
- Date: 2026-12-09
- Requirement: FR-CAT-01 to FR-CAT-08, NFR-OFF-01

## Context

The register must keep working offline and refresh its menu without downloading the whole catalogue
on every connection. Products are archived rather than deleted, so a client could otherwise keep
selling hidden items. Wall-clock timestamps are unsuitable for sync because device and server clocks
are not ordered.

## Decision

- Keep one `catalog_versions` row per business with a monotonic `bigint` version.
- Stamp every category, product, payment method and table with the version at which it last changed.
- Bump the business version and stamp the changed row in the same trigger and transaction. New
  businesses get a version row automatically; existing data starts at version 1.
- Expose `GET /api/v1/catalog?since=<version>`. `since=0` returns everything; a positive value
  returns only rows whose `catalog_version` is greater than the supplied version. Return the new
  business version in the response.
- Always return business settings because M3 does not version settings changes. Return archived rows
  with `active: false`; clients decide what to show on the till.
- Archive rather than delete catalogue rows. A category with active products cannot be archived
  until those products are moved or archived.

## Consequences

Clients merge changed rows by id and store the response version atomically after applying the
response. Deletions are not possible, so an absent row means "unchanged", never "removed".
Catalogue writes are low-frequency and serialized per business through the version row, which is
acceptable for menu setup. The back office intentionally asks for `since=0`; the delta path is ready
for the register and offline clients.
