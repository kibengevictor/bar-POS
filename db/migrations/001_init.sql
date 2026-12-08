-- 001_init.sql: core schema for the Bar POS (PostgreSQL 14+)
-- Money is bigint UGX. Primary keys are uuid. Every tenant table has business_id.

CREATE TABLE businesses (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  address         text,
  phone           text,
  tin             text,
  currency        text NOT NULL DEFAULT 'UGX',
  timezone        text NOT NULL DEFAULT 'Africa/Kampala',
  receipt_header  text,
  receipt_footer  text,
  logo_url        text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES businesses(id),
  name             text NOT NULL,
  username         text NOT NULL,
  password_hash    text NOT NULL,
  pin_hash         text,
  role             text NOT NULL CHECK (role IN ('owner', 'manager', 'cashier')),
  max_discount_bp  integer NOT NULL DEFAULT 0 CHECK (max_discount_bp BETWEEN 0 AND 10000),
  active           boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_login_at    timestamptz,
  UNIQUE (business_id, username)
);

CREATE TABLE registers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id),
  name         text NOT NULL,
  active       boolean NOT NULL DEFAULT true
);

CREATE TABLE tables (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id),
  name         text NOT NULL,
  floor_name   text,
  sort_order   integer NOT NULL DEFAULT 0,
  active       boolean NOT NULL DEFAULT true,
  UNIQUE (business_id, name)
);

CREATE TABLE payment_methods (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id),
  name                text NOT NULL,
  kind                text NOT NULL CHECK (kind IN ('cash', 'mobile_money', 'card', 'other')),
  is_cash             boolean NOT NULL DEFAULT false,
  requires_reference  boolean NOT NULL DEFAULT false,
  sort_order          integer NOT NULL DEFAULT 0,
  active              boolean NOT NULL DEFAULT true,
  UNIQUE (business_id, name)
);

CREATE TABLE categories (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id),
  parent_id    uuid REFERENCES categories(id),
  name         text NOT NULL,
  sort_order   integer NOT NULL DEFAULT 0,
  color        text,
  image_url    text,
  active       boolean NOT NULL DEFAULT true
);

CREATE TABLE products (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id),
  category_id  uuid NOT NULL REFERENCES categories(id),
  name         text NOT NULL,
  family       text,
  price        bigint NOT NULL CHECK (price >= 0),
  tax_rate_bp  integer NOT NULL DEFAULT 0 CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  barcode      text,
  track_stock  boolean NOT NULL DEFAULT false,
  color        text,
  image_url    text,
  sort_order   integer NOT NULL DEFAULT 0,
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX products_barcode_uq ON products (business_id, barcode) WHERE barcode IS NOT NULL;

CREATE TABLE stock_items (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id),
  name           text NOT NULL,
  base_unit      text NOT NULL CHECK (base_unit IN ('ml', 'g', 'unit')),
  on_hand        numeric(14,3) NOT NULL DEFAULT 0,
  reorder_level  numeric(14,3) NOT NULL DEFAULT 0,
  active         boolean NOT NULL DEFAULT true,
  UNIQUE (business_id, name)
);

CREATE TABLE recipe_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id    uuid NOT NULL REFERENCES products(id),
  stock_item_id uuid NOT NULL REFERENCES stock_items(id),
  quantity      numeric(14,3) NOT NULL CHECK (quantity > 0),
  UNIQUE (product_id, stock_item_id)
);

CREATE TABLE sessions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES businesses(id),
  register_id      uuid NOT NULL REFERENCES registers(id),
  number           text NOT NULL,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closing', 'closed')),
  opened_by        uuid NOT NULL REFERENCES users(id),
  closed_by        uuid REFERENCES users(id),
  opened_at        timestamptz NOT NULL DEFAULT now(),
  closed_at        timestamptz,
  opening_cash     bigint NOT NULL CHECK (opening_cash >= 0),
  expected_cash    bigint,
  counted_cash     bigint,
  cash_difference  bigint,
  opening_note     text,
  closing_note     text,
  UNIQUE (business_id, number)
);
CREATE UNIQUE INDEX one_active_session_per_register
  ON sessions (register_id) WHERE status IN ('open', 'closing');

CREATE TABLE orders (
  id                  uuid PRIMARY KEY,               -- generated by the client
  business_id         uuid NOT NULL REFERENCES businesses(id),
  session_id          uuid NOT NULL REFERENCES sessions(id),
  register_id         uuid NOT NULL REFERENCES registers(id),
  receipt_no          text,
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'cancelled')),
  table_id            uuid REFERENCES tables(id),
  tab_name            text,
  note                text,
  total               bigint NOT NULL DEFAULT 0,
  tax_total           bigint NOT NULL DEFAULT 0,
  discount_total      bigint NOT NULL DEFAULT 0,
  paid_total          bigint NOT NULL DEFAULT 0,
  change_total        bigint NOT NULL DEFAULT 0,
  refund_of_order_id  uuid REFERENCES orders(id),
  created_by          uuid NOT NULL REFERENCES users(id),
  paid_by             uuid REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  paid_at             timestamptz,
  cancelled_at        timestamptz,
  cancel_reason       text,
  version             integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX orders_receipt_uq ON orders (business_id, receipt_no) WHERE receipt_no IS NOT NULL;
CREATE INDEX orders_open_idx ON orders (business_id, status) WHERE status = 'open';
CREATE INDEX orders_session_idx ON orders (session_id);
CREATE INDEX orders_created_idx ON orders (business_id, created_at);
CREATE INDEX orders_table_open_idx ON orders (table_id) WHERE status = 'open';

CREATE TABLE order_lines (
  id                uuid PRIMARY KEY,                 -- generated by the client
  order_id          uuid NOT NULL REFERENCES orders(id),
  product_id        uuid NOT NULL REFERENCES products(id),
  name_snapshot     text NOT NULL,
  unit_price        bigint NOT NULL,
  qty               integer NOT NULL CHECK (qty <> 0),
  discount_bp       integer NOT NULL DEFAULT 0 CHECK (discount_bp BETWEEN 0 AND 10000),
  tax_rate_bp       integer NOT NULL DEFAULT 0 CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  line_total        bigint NOT NULL DEFAULT 0,
  line_tax          bigint NOT NULL DEFAULT 0,
  note              text,
  sent_at           timestamptz,
  voided_at         timestamptz,
  voided_by         uuid REFERENCES users(id),
  void_reason       text,
  refunded_line_id  uuid REFERENCES order_lines(id)
);
CREATE INDEX order_lines_order_idx ON order_lines (order_id);

CREATE TABLE payments (
  id                 uuid PRIMARY KEY,                -- generated by the client
  business_id        uuid NOT NULL REFERENCES businesses(id),
  order_id           uuid NOT NULL REFERENCES orders(id),
  session_id         uuid NOT NULL REFERENCES sessions(id),
  payment_method_id  uuid NOT NULL REFERENCES payment_methods(id),
  amount             bigint NOT NULL CHECK (amount <> 0),
  is_change          boolean NOT NULL DEFAULT false,
  reference          text,
  status             text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('pending', 'confirmed', 'failed')),
  created_by         uuid NOT NULL REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payments_order_idx ON payments (order_id);
CREATE INDEX payments_session_idx ON payments (session_id);

CREATE TABLE cash_movements (
  id           uuid PRIMARY KEY,                      -- generated by the client
  business_id  uuid NOT NULL REFERENCES businesses(id),
  session_id   uuid NOT NULL REFERENCES sessions(id),
  kind         text NOT NULL CHECK (kind IN ('in', 'out')),
  amount       bigint NOT NULL CHECK (amount > 0),
  reason       text NOT NULL,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stock_movements (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id),
  stock_item_id  uuid NOT NULL REFERENCES stock_items(id),
  kind           text NOT NULL CHECK (kind IN ('opening', 'receipt', 'sale', 'refund_return', 'adjustment', 'wastage')),
  quantity       numeric(14,3) NOT NULL CHECK (quantity <> 0),
  order_line_id  uuid REFERENCES order_lines(id),
  reason         text,
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_item_idx ON stock_movements (stock_item_id, created_at);

CREATE TABLE audit_log (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id),
  actor_id     uuid REFERENCES users(id),
  action       text NOT NULL,
  entity_type  text NOT NULL,
  entity_id    uuid,
  before       jsonb,
  after        jsonb,
  reason       text,
  device       text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_entity_idx ON audit_log (business_id, entity_type, entity_id);

CREATE TABLE counters (
  business_id  uuid NOT NULL REFERENCES businesses(id),
  name         text NOT NULL,
  next_value   bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (business_id, name)
);

-- Append-only tables: block UPDATE and DELETE.
CREATE FUNCTION forbid_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TRIGGER stock_movements_append_only
  BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
