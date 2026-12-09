-- 003_auth_sessions.sql: server-side login sessions and PIN lockout.
-- Tokens are random opaque values; only an HMAC of each token is stored, so a
-- database leak does not expose usable bearer tokens. Revocation is an update,
-- which keeps the history of when a session ended.

CREATE TABLE auth_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses (id),
  user_id       uuid NOT NULL,
  token_hash    text NOT NULL,
  device        text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  CONSTRAINT auth_sessions_token_hash_uq UNIQUE (token_hash),
  CONSTRAINT auth_sessions_user_fk FOREIGN KEY (business_id, user_id)
    REFERENCES users (business_id, id),
  CONSTRAINT auth_sessions_token_hash_check CHECK (length(token_hash) = 64),
  CONSTRAINT auth_sessions_expiry_check CHECK (expires_at > created_at)
);
CREATE INDEX auth_sessions_user_idx ON auth_sessions (business_id, user_id);
CREATE INDEX auth_sessions_expiry_idx ON auth_sessions (expires_at);

ALTER TABLE users
  ADD COLUMN failed_pin_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN pin_locked_until timestamptz;
ALTER TABLE users
  ADD CONSTRAINT users_failed_pin_attempts_check CHECK (failed_pin_attempts >= 0);

-- FR-AUTH-05: users are deactivated, never deleted. The trigger preserves the
-- attribution of every order, payment and audit entry.
CREATE TRIGGER users_no_delete
  BEFORE DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
