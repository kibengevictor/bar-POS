# ADR-008: Manual mobile money first, provider API later

- Status: accepted
- Date: 2026-12-08
- Requirement: FR-PAY-03, section 16

## Context

MoMo and Airtel Money are primary payment channels, but automatic collection needs provider or
aggregator access and a public callback URL.

## Decision

Version 1 records mobile money as a manual payment with the amount and the provider transaction
reference from the confirmation SMS. The server rejects a reference already used in the business.
The closing report lists references for reconciliation. Pending/confirmed payment states and
idempotent provider callbacks are reserved for the later integration.

## Consequences

The bar can reconcile MoMo today. Staff must check the confirmation on the till phone. The later
provider integration can add pending payments and callbacks without changing the ledger shape.
