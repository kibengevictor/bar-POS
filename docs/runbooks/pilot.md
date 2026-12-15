# One-week pilot runbook

The pilot starts only after deployment, backups and the M11 hardware checklist pass. The goal is one
week of real trading without lost sales or unexplained cash or stock differences.

## Go/no-go checklist

- [ ] DNS, TLS, `/health` and `/ready` pass from outside the server.
- [ ] Bootstrap created the real business, owner and first register.
- [ ] Manager and cashier accounts exist; password and PIN login work.
- [ ] Payment methods, catalogue, stock items and recipes match the bar's opening list.
- [ ] A paid test sale, refund, split payment and session close reconcile.
- [ ] A backup ran today and an archive exists off the server.
- [ ] A restore drill into `*_restore` passed.
- [ ] ESC/POS printer and cash drawer pass the M11 hardware checklist.
- [ ] Staff know browser print is the fallback if the print agent fails.
- [ ] Each staff member has a PIN; development accounts are removed.
- [ ] Payment method names match what staff say at the counter.
- [ ] UPS and backup internet were tested with a power/network pull.
- [ ] Each staff member received a 10-minute walkthrough and a printed
      [till quick guide](till-quick-guide.md).
- [ ] The paper fallback sheet and a pen are at the till.
- [ ] External monitoring alerts on `/health`, `/ready` or a stale backup.

## Every trading day

- Open the shift on the correct register and check the opening float.
- Confirm the online/offline indicator and that no sync problems are pending.
- At close, count the drawer, close the session and check the stored reconciliation report.
- Review refunds, voids and discounts in Reports.
- Confirm the nightly backup succeeded and the off-site copy is current.
- Record any support issue, time and workaround in the [pilot log](pilot-log.md).

## Weekly checks

- Reconcile cash, mobile money and bank deposits against sales by payment method.
- Compare stock on hand with physical counts for high-value items.
- Review audit events, sync problems, failed logins and low-stock alerts.
- Check disk space, certificate validity, container restarts and backup age.
- Run `deploy/scripts/check-health.sh https://<site-name>`.
- Run a restore drill and record it.

## Acceptance evidence

Collect these before declaring the pilot successful:

- Seven consecutive days of sales with reconciled day closes.
- No lost paid sales; outbox queue empty or every problem reviewed and resolved.
- Receipt and drawer behaviour verified on the physical printer for cash, mobile money and refunds.
- At least one successful restore drill and one confirmed off-site backup.
- Documented response to any incident and the owner's sign-off on cash and stock differences.

## Rollback

- Printer problem: switch to browser print and keep selling.
- Network or API outage: paid sales queue in the browser outbox; do not clear browser storage.
- Bad deployment: take a fresh backup, redeploy the last known-good commit, then verify health.
- Data corruption: stop writes, restore the chosen archive into `barpos_restore`, verify, then use
  the disaster swap only with owner approval.
