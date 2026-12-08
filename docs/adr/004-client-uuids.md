# ADR-004: Client-generated UUIDs for orders, lines and payments

- Status: accepted
- Date: 2026-12-08
- Requirement: BR-06, FR-ORD-04

## Context

A register may retry a sync after a timeout or sync the same offline sale more than once.

## Decision

The client generates UUIDs for orders, order lines and payments before saving them locally. The
server treats the UUID as the idempotency key: it creates a record if the id is new, updates it only
while the order is open, and ignores changes to a paid order.

## Consequences

A retry never duplicates a sale. Clients must never regenerate an id for the same logical record.
The server still validates that ids belong to the authenticated business.
