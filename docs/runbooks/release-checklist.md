# Release checklist

Use this before every pilot release. Do not deploy on a trading day without a successful backup and a
rollback path.

## Code and automated checks

- [ ] `pnpm install --frozen-lockfile`
- [ ] `pnpm format:check`
- [ ] `pnpm lint`
- [ ] `pnpm typecheck`
- [ ] `pnpm build`
- [ ] `pnpm db:migrate` and `pnpm db:check` against a copy of production data
- [ ] `pnpm test`
- [ ] `docker compose --env-file .env.production -f docker-compose.prod.yml config --quiet`
- [ ] `bash -n deploy/scripts/*.sh`

## Release preparation

- [ ] CHANGELOG entry written and version/tag chosen.
- [ ] Migrations reviewed; applied migrations were not edited.
- [ ] Migration ran successfully on a recent production data copy.
- [ ] Fresh encrypted backup taken and copied off the server.
- [ ] `.env.production` changes reviewed; no demo seed or bootstrap credentials remain.
- [ ] Rollback commit and image tags identified.
- [ ] Owner knows the maintenance window and who is on call.

## Acceptance re-run

Record the result and any exception. API tests cover most server rules; repeat the till steps manually
on the pilot deployment.

| ID    | Scenario                         | Expected result                                               |
| ----- | -------------------------------- | ------------------------------------------------------------- |
| AT-01 | Cash sale with change            | Paid; change is a negative cash payment; drawer expected up   |
| AT-02 | Split cash and MoMo payment      | Both stored; order paid; reports show both methods            |
| AT-03 | Open a tab and pay later         | One order; lines not lost; paid once                          |
| AT-04 | Re-send the same paid order      | No second order or stock deduction                            |
| AT-05 | Close with an open tab           | Rejected and the open orders are listed                       |
| AT-06 | Refund one item                  | New refund order; original untouched; quantity limit enforced |
| AT-07 | Cashier voids a sent line        | Manager approval required; audit row; total excludes line     |
| AT-08 | Cash in 5,000 and cash out 3,000 | Expected cash reflects both movements                         |
| AT-09 | Drawer short by 2,000            | Difference shows -2,000 and is flagged                        |
| AT-10 | Sell a cocktail with a recipe    | Ingredient stock deducted in the same transaction             |
| AT-11 | Lose network, make three sales   | All three sync once with official receipt numbers             |
| AT-12 | Cashier calls a manager endpoint | Server returns 403                                            |
| AT-13 | Cross-business order lookup      | Server returns not found                                      |

## Deploy and verify

- [ ] Follow [deployment.md](deployment.md), including a pre-update backup.
- [ ] Migration exits 0; API and web containers are healthy.
- [ ] `check-health.sh https://<site-name>` passes.
- [ ] Owner signs in; one test cash sale, refund and shift close reconcile.
- [ ] Local printer and drawer work, or browser print fallback is confirmed.
- [ ] Sync queue is empty and no sync problems are listed.
- [ ] Watch logs for the first 15 minutes and record any error request ids.

## After release

- [ ] Confirm the next scheduled backup succeeds and `check-backups.sh` passes.
- [ ] Update the pilot log with version, time, tester and result.
- [ ] If rollback was used, keep the failed release notes and the backed-up data until reviewed.
