# ADR-003: Money as integer UGX

- Status: accepted
- Date: 2026-12-08
- Requirement: BR-04, BR-01

## Context

UGX has no practical minor unit, and floating-point money produces reconciliation errors.

## Decision

Money is a whole number of shillings. The database uses `bigint`, the wire format uses a JSON
number, and TypeScript uses `number` constrained to `Number.isSafeInteger`. Intermediate products
(discount and inclusive tax) are computed with `BigInt` and rounded half away from zero.

## Consequences

`parseFloat`, `toFixed`, and floating division are banned for money. Values beyond JavaScript's
safe integer range are rejected instead of silently rounded. The shared helpers are the only place
where tax and discount arithmetic lives.
