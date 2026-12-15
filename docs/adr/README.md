# Architecture decision records

One short record per decision. Each record states its status, the context, the decision and the
consequences. Requirement and rule ids refer to `Bar_POS_Project_Documentation_v0.2.docx`.

Status values: **proposed**, **accepted**, **superseded**.

| ADR | Decision                                              | Status                |
| --- | ----------------------------------------------------- | --------------------- |
| 001 | TypeScript everywhere, strict mode                    | Accepted              |
| 002 | PostgreSQL as the only database                       | Accepted              |
| 003 | Money as integer UGX                                  | Accepted              |
| 004 | Client-generated UUIDs for orders, lines and payments | Accepted              |
| 005 | Measures as separate products with recipes            | Accepted              |
| 006 | No hard deletes on financial and stock data           | Accepted              |
| 007 | Browser print first, print agent second               | Accepted              |
| 008 | Manual mobile money first, provider API later         | Accepted              |
| 009 | API framework: Fastify                                | Accepted              |
| 010 | Database access layer: Kysely                         | Accepted              |
| 011 | Hosting for the pilot: cloud server                   | Accepted              |
| 012 | Checksummed SQL migrations with an advisory lock      | Accepted              |
| 013 | Tenant isolation with composite foreign keys          | Accepted              |
| 014 | Guarded, idempotent demo seed                         | Accepted              |
| 015 | Opaque revocable sessions, Argon2id and PIN lockout   | Accepted              |
| 016 | Versioned catalogue delta sync                        | Accepted              |
| 017 | CSV product import semantics                          | Accepted              |
| 018 | Session cash reconciliation and stored reports        | Accepted              |
| 019 | Order sync and payment settlement                     | Accepted              |
| 020 | Refunds as new negative orders                        | Accepted              |
| 021 | Offline outbox and app-shell cache                    | Superseded by ADR-025 |
| 022 | Transactional tab operations and approved line voids  | Accepted              |
| 023 | Manager reports from operational tables with CSV      | Accepted              |
| 024 | Stock items, recipes and append-only stock movements  | Accepted              |
| 025 | IndexedDB offline queue, sync recovery and SW updates | Accepted              |
| 026 | Local ESC/POS print agent and cash drawer             | Accepted              |
| 027 | Pilot deployment on Docker with encrypted backups     | Accepted              |

Add a new file using `000-template.md`. Do not rewrite accepted history; supersede it with a new
record that names the old one.
