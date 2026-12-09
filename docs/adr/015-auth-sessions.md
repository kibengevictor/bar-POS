# ADR-015: Opaque revocable sessions, Argon2id and PIN lockout

- Status: accepted
- Date: 2026-12-09
- Requirement: FR-AUTH-01 to FR-AUTH-05, NFR-SEC-01

## Context

The API needs username/password login, optional PIN login on trusted tills, server-side role checks,
expiry and revocation. The project must never store plaintext passwords or PINs. A stolen database
must not contain directly usable login tokens, and repeated PIN guesses must be limited even if the
API has more than one process.

## Decision

- Hash passwords and PINs with Argon2id using 19 MiB memory, two passes and one lane.
- Issue a random 32-byte opaque bearer token on login. Store only an HMAC-SHA256 of the token,
  keyed with `SESSION_SECRET`, in `auth_sessions`; return the raw token once to the client.
- Expire sessions after `TOKEN_TTL_MINUTES`. Logout sets `revoked_at`; changing a password or PIN,
  deactivating a user, or otherwise revoking access revokes all of that user's live sessions.
- Persist failed PIN attempts on the user row. Lock PIN login for 15 minutes after
  `PIN_MAX_ATTEMPTS` failures, reset on a successful password or PIN login, and clear expired
  lockouts. Password login is not counted as a PIN attempt.
- Resolve the bearer token on every protected request, join it to the active user, and read the
  current role from the database. Apply the permission matrix in server middleware; never trust
  roles embedded in a token or supplied by the client.
- Accept an optional `business_id` at login when a username exists in more than one business. With
  exactly one match, the business is inferred; ambiguous matches fail without revealing which
  accounts exist.
- Audit successful and failed logins, lockouts, logouts and user changes. Never log passwords, PINs,
  raw tokens or full payment references.

## Consequences

Every authenticated request performs one indexed database lookup, which is cheap at the target
scale and keeps revocation immediate. Rotating `SESSION_SECRET` invalidates every existing session.
A shared username's PIN lockout applies across devices; the user can wait 15 minutes or an owner can
reset the PIN. Opaque sessions require a database row per login, so expired sessions will need a
periodic cleanup job later.
