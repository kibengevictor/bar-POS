# 018 - Session cash reconciliation and stored closing reports

- Status: Accepted
- Date: 2026-12-09

## Context

Sessions are the accounting boundary for a shift. Cash in and cash out must affect the drawer
expectation, closing must be blocked while orders are still open, and the closing report must remain
stable after catalogue or staff changes. The report is shown at close and must also be retrievable
later.

## Decision

- A register can have at most one session in `open` or `closing` status. The existing partial unique
  index enforces this, and opening locks the register row before checking.
- Session numbers come from the per-business `session` counter inside the opening transaction.
- Expected cash is calculated as `opening_cash + confirmed cash payments + cash in - cash out`.
  Only payment methods flagged `is_cash` contribute to cash payments.
- Closing is blocked while any orders in the session are still `open`. The error includes those
  orders so the client can show them.
- The closing report is stored as a JSON object on `sessions.closing_report` at close time. It
  contains the session summary, cash reconciliation, order totals, payment totals and references,
  voided lines and a generated timestamp.
- Cash differences are flagged when nonzero and at or above `CASH_DIFF_ALERT_UGX`.
- `cash_movements` inserts require an open session. Closed sessions cannot change their financial
  fields, report, times or actors; only notes remain editable.
- Cash movements accept client UUIDs and treat a repeated id with identical data as idempotent.

## Consequences

- Closing reports are readable without replaying later changes to products, users or payment
  methods.
- Clients can recover from a lost open-session response by asking for the register's current session.
- The report schema is a versioned application contract and can grow additively without changing
  the session table.
- Corrections after close are made as new records in the next session, preserving the audit trail.
