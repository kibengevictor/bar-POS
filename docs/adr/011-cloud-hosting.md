# ADR-011: Hosting for the pilot: cloud server

- Status: accepted
- Date: 2026-12-08
- Requirement: section 23, NFR-REL-02
- Supersedes: the open hosting question

## Context

The owner wants remote reports, and maintaining a server in the bar in v1 adds operational risk.
Power and internet outages are normal.

## Decision

Host the pilot on a small cloud VPS with Docker Compose, HTTPS through a reverse proxy and scheduled
off-site backups. The register keeps selling from IndexedDB and syncs when connectivity returns.
Opening and closing a session require connectivity.

## Consequences

The offline path is a first-class requirement, not an optional extra. A future local or hybrid
server remains possible behind the same API. Backup restore must be tested before the pilot.
