-- 004_catalog_version.sql: monotonic catalogue versions for delta sync.
-- Every catalogue row carries the version at which it last changed. Clients ask
-- GET /catalog?since=<version> and receive only rows newer than that version.
-- The version lives in a separate table so it survives even when every row in a
-- catalogue table is archived.

CREATE TABLE catalog_versions (
  business_id uuid PRIMARY KEY,
  version     bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT catalog_versions_business_fk FOREIGN KEY (business_id)
    REFERENCES businesses (id)
);

INSERT INTO catalog_versions (business_id)
SELECT id FROM businesses
ON CONFLICT (business_id) DO NOTHING;

ALTER TABLE categories
  ADD COLUMN catalog_version bigint NOT NULL DEFAULT 1;
ALTER TABLE products
  ADD COLUMN catalog_version bigint NOT NULL DEFAULT 1;
ALTER TABLE payment_methods
  ADD COLUMN catalog_version bigint NOT NULL DEFAULT 1;
ALTER TABLE tables
  ADD COLUMN catalog_version bigint NOT NULL DEFAULT 1;

ALTER TABLE categories
  ADD CONSTRAINT categories_catalog_version_check CHECK (catalog_version > 0);
ALTER TABLE products
  ADD CONSTRAINT products_catalog_version_check CHECK (catalog_version > 0);
ALTER TABLE payment_methods
  ADD CONSTRAINT payment_methods_catalog_version_check CHECK (catalog_version > 0);
ALTER TABLE tables
  ADD CONSTRAINT tables_catalog_version_check CHECK (catalog_version > 0);

CREATE INDEX categories_catalog_version_idx
  ON categories (business_id, catalog_version);
CREATE INDEX products_catalog_version_idx
  ON products (business_id, catalog_version);
CREATE INDEX payment_methods_catalog_version_idx
  ON payment_methods (business_id, catalog_version);
CREATE INDEX tables_catalog_version_idx
  ON tables (business_id, catalog_version);

-- New businesses start empty at version 1. The bootstrap trigger makes the row
-- exist before the first category/product/payment method/table is inserted.
CREATE OR REPLACE FUNCTION ensure_catalog_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO catalog_versions (business_id)
  VALUES (NEW.id)
  ON CONFLICT (business_id) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER businesses_catalog_version
  AFTER INSERT ON businesses
  FOR EACH ROW EXECUTE FUNCTION ensure_catalog_version();

CREATE OR REPLACE FUNCTION bump_catalog_version() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  next_version bigint;
BEGIN
  INSERT INTO catalog_versions (business_id, version)
  VALUES (NEW.business_id, 1)
  ON CONFLICT (business_id) DO UPDATE
    SET version = catalog_versions.version + 1,
        updated_at = now()
  RETURNING version INTO next_version;

  NEW.catalog_version := next_version;
  RETURN NEW;
END;
$$;

CREATE TRIGGER categories_catalog_version
  BEFORE INSERT OR UPDATE ON categories
  FOR EACH ROW EXECUTE FUNCTION bump_catalog_version();
CREATE TRIGGER products_catalog_version
  BEFORE INSERT OR UPDATE ON products
  FOR EACH ROW EXECUTE FUNCTION bump_catalog_version();
CREATE TRIGGER payment_methods_catalog_version
  BEFORE INSERT OR UPDATE ON payment_methods
  FOR EACH ROW EXECUTE FUNCTION bump_catalog_version();
CREATE TRIGGER tables_catalog_version
  BEFORE INSERT OR UPDATE ON tables
  FOR EACH ROW EXECUTE FUNCTION bump_catalog_version();

-- A cash method cannot require a reference, and each business has at most one
-- cash method. This is the database backstop for the service checks.
ALTER TABLE payment_methods
  ADD CONSTRAINT payment_methods_cash_reference_check
  CHECK (NOT is_cash OR NOT requires_reference);
CREATE UNIQUE INDEX payment_methods_one_cash_uq
  ON payment_methods (business_id) WHERE is_cash;

-- Catalogue history is archived, never deleted, so orders keep pointing at the
-- products and tables that were in use when they were sold.
CREATE TRIGGER catalog_versions_no_delete
  BEFORE DELETE ON catalog_versions
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER categories_no_delete
  BEFORE DELETE ON categories
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER products_no_delete
  BEFORE DELETE ON products
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER payment_methods_no_delete
  BEFORE DELETE ON payment_methods
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER tables_no_delete
  BEFORE DELETE ON tables
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
