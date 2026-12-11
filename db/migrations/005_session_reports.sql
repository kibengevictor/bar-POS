-- 005_session_reports.sql: stored closing reports and session cash guards.
-- A closing report is a JSON snapshot so later catalogue or user changes do not
-- rewrite the history shown at the close of a shift.

ALTER TABLE sessions ADD COLUMN closing_report jsonb;

ALTER TABLE sessions
  ADD CONSTRAINT sessions_closing_report_check CHECK (
    status <> 'closed' OR (
      closing_report IS NOT NULL AND
      jsonb_typeof(closing_report) = 'object'
    )
  );

CREATE OR REPLACE FUNCTION require_open_session() RETURNS trigger AS $$
DECLARE
  session_status text;
BEGIN
  SELECT status INTO session_status
    FROM sessions
   WHERE business_id = NEW.business_id AND id = NEW.session_id;

  IF session_status IS DISTINCT FROM 'open' THEN
    RAISE EXCEPTION 'session is not open';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER cash_movements_open_session
  BEFORE INSERT ON cash_movements
  FOR EACH ROW EXECUTE FUNCTION require_open_session();

CREATE OR REPLACE FUNCTION protect_closed_session() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'closed' AND (
    NEW.business_id IS DISTINCT FROM OLD.business_id OR
    NEW.register_id IS DISTINCT FROM OLD.register_id OR
    NEW.number IS DISTINCT FROM OLD.number OR
    NEW.status IS DISTINCT FROM OLD.status OR
    NEW.opened_by IS DISTINCT FROM OLD.opened_by OR
    NEW.closed_by IS DISTINCT FROM OLD.closed_by OR
    NEW.opened_at IS DISTINCT FROM OLD.opened_at OR
    NEW.closed_at IS DISTINCT FROM OLD.closed_at OR
    NEW.opening_cash IS DISTINCT FROM OLD.opening_cash OR
    NEW.expected_cash IS DISTINCT FROM OLD.expected_cash OR
    NEW.counted_cash IS DISTINCT FROM OLD.counted_cash OR
    NEW.cash_difference IS DISTINCT FROM OLD.cash_difference OR
    NEW.closing_report IS DISTINCT FROM OLD.closing_report
  ) THEN
    RAISE EXCEPTION 'closed sessions are immutable except for notes';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER sessions_closed_immutable
  BEFORE UPDATE ON sessions
  FOR EACH ROW EXECUTE FUNCTION protect_closed_session();
