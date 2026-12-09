-- 002_schema_hardening.sql: tenant integrity, state checks and seed support.
-- Adds business_id to the two child tables that were missing it (BR-15), then
-- makes every tenant relationship composite so a row cannot point across
-- businesses. Existing rows are backfilled before the columns become NOT NULL.

ALTER TABLE order_lines ADD COLUMN business_id uuid;
UPDATE order_lines AS line
   SET business_id = orders.business_id
  FROM orders
 WHERE orders.id = line.order_id;
ALTER TABLE order_lines ALTER COLUMN business_id SET NOT NULL;
ALTER TABLE order_lines
  ADD CONSTRAINT order_lines_business_fk FOREIGN KEY (business_id) REFERENCES businesses (id);

ALTER TABLE recipe_items ADD COLUMN business_id uuid;
UPDATE recipe_items AS recipe
   SET business_id = products.business_id
  FROM products
 WHERE products.id = recipe.product_id;
ALTER TABLE recipe_items ALTER COLUMN business_id SET NOT NULL;
ALTER TABLE recipe_items
  ADD CONSTRAINT recipe_items_business_fk FOREIGN KEY (business_id) REFERENCES businesses (id);

-- Referenced keys for composite foreign keys.
ALTER TABLE users ADD CONSTRAINT users_business_id_uq UNIQUE (business_id, id);
ALTER TABLE registers ADD CONSTRAINT registers_business_id_uq UNIQUE (business_id, id);
ALTER TABLE tables ADD CONSTRAINT tables_business_id_uq UNIQUE (business_id, id);
ALTER TABLE payment_methods ADD CONSTRAINT payment_methods_business_id_uq UNIQUE (business_id, id);
ALTER TABLE categories ADD CONSTRAINT categories_business_id_uq UNIQUE (business_id, id);
ALTER TABLE products ADD CONSTRAINT products_business_id_uq UNIQUE (business_id, id);
ALTER TABLE stock_items ADD CONSTRAINT stock_items_business_id_uq UNIQUE (business_id, id);
ALTER TABLE sessions ADD CONSTRAINT sessions_business_id_uq UNIQUE (business_id, id);
ALTER TABLE orders ADD CONSTRAINT orders_business_id_uq UNIQUE (business_id, id);
ALTER TABLE order_lines ADD CONSTRAINT order_lines_business_id_uq UNIQUE (business_id, id);

-- Tenant-consistent relationships. MATCH SIMPLE (the default) skips nullable
-- optional columns, while business_id itself is always required.
ALTER TABLE categories
  ADD CONSTRAINT categories_parent_fk FOREIGN KEY (business_id, parent_id)
  REFERENCES categories (business_id, id);
ALTER TABLE products
  ADD CONSTRAINT products_category_fk FOREIGN KEY (business_id, category_id)
  REFERENCES categories (business_id, id);
ALTER TABLE recipe_items
  ADD CONSTRAINT recipe_items_product_fk FOREIGN KEY (business_id, product_id)
  REFERENCES products (business_id, id),
  ADD CONSTRAINT recipe_items_stock_item_fk FOREIGN KEY (business_id, stock_item_id)
  REFERENCES stock_items (business_id, id);
ALTER TABLE sessions
  ADD CONSTRAINT sessions_register_fk FOREIGN KEY (business_id, register_id)
  REFERENCES registers (business_id, id),
  ADD CONSTRAINT sessions_opened_by_fk FOREIGN KEY (business_id, opened_by)
  REFERENCES users (business_id, id),
  ADD CONSTRAINT sessions_closed_by_fk FOREIGN KEY (business_id, closed_by)
  REFERENCES users (business_id, id);
ALTER TABLE orders
  ADD CONSTRAINT orders_session_fk FOREIGN KEY (business_id, session_id)
  REFERENCES sessions (business_id, id),
  ADD CONSTRAINT orders_register_fk FOREIGN KEY (business_id, register_id)
  REFERENCES registers (business_id, id),
  ADD CONSTRAINT orders_table_fk FOREIGN KEY (business_id, table_id)
  REFERENCES tables (business_id, id),
  ADD CONSTRAINT orders_created_by_fk FOREIGN KEY (business_id, created_by)
  REFERENCES users (business_id, id),
  ADD CONSTRAINT orders_paid_by_fk FOREIGN KEY (business_id, paid_by)
  REFERENCES users (business_id, id),
  ADD CONSTRAINT orders_refund_of_fk FOREIGN KEY (business_id, refund_of_order_id)
  REFERENCES orders (business_id, id);
ALTER TABLE order_lines
  ADD CONSTRAINT order_lines_order_fk FOREIGN KEY (business_id, order_id)
  REFERENCES orders (business_id, id),
  ADD CONSTRAINT order_lines_product_fk FOREIGN KEY (business_id, product_id)
  REFERENCES products (business_id, id),
  ADD CONSTRAINT order_lines_voided_by_fk FOREIGN KEY (business_id, voided_by)
  REFERENCES users (business_id, id),
  ADD CONSTRAINT order_lines_refunded_line_fk FOREIGN KEY (business_id, refunded_line_id)
  REFERENCES order_lines (business_id, id);
ALTER TABLE payments
  ADD CONSTRAINT payments_order_fk FOREIGN KEY (business_id, order_id)
  REFERENCES orders (business_id, id),
  ADD CONSTRAINT payments_session_fk FOREIGN KEY (business_id, session_id)
  REFERENCES sessions (business_id, id),
  ADD CONSTRAINT payments_method_fk FOREIGN KEY (business_id, payment_method_id)
  REFERENCES payment_methods (business_id, id),
  ADD CONSTRAINT payments_created_by_fk FOREIGN KEY (business_id, created_by)
  REFERENCES users (business_id, id);
ALTER TABLE cash_movements
  ADD CONSTRAINT cash_movements_session_fk FOREIGN KEY (business_id, session_id)
  REFERENCES sessions (business_id, id),
  ADD CONSTRAINT cash_movements_created_by_fk FOREIGN KEY (business_id, created_by)
  REFERENCES users (business_id, id);
ALTER TABLE stock_movements
  ADD CONSTRAINT stock_movements_stock_item_fk FOREIGN KEY (business_id, stock_item_id)
  REFERENCES stock_items (business_id, id),
  ADD CONSTRAINT stock_movements_order_line_fk FOREIGN KEY (business_id, order_line_id)
  REFERENCES order_lines (business_id, id),
  ADD CONSTRAINT stock_movements_created_by_fk FOREIGN KEY (business_id, created_by)
  REFERENCES users (business_id, id);
ALTER TABLE audit_log
  ADD CONSTRAINT audit_log_actor_fk FOREIGN KEY (business_id, actor_id)
  REFERENCES users (business_id, id);

-- Per-register payment method availability (FR-PAY-05).
CREATE TABLE register_payment_methods (
  business_id        uuid NOT NULL REFERENCES businesses (id),
  register_id        uuid NOT NULL,
  payment_method_id  uuid NOT NULL,
  enabled            boolean NOT NULL DEFAULT true,
  PRIMARY KEY (business_id, register_id, payment_method_id),
  CONSTRAINT register_payment_methods_register_fk FOREIGN KEY (business_id, register_id)
    REFERENCES registers (business_id, id),
  CONSTRAINT register_payment_methods_method_fk FOREIGN KEY (business_id, payment_method_id)
    REFERENCES payment_methods (business_id, id)
);
CREATE INDEX register_payment_methods_business_idx ON register_payment_methods (business_id);

-- State and value checks. These are deliberately conservative: they enforce
-- fields that must be present, without guessing at later workflow rules.
ALTER TABLE order_lines
  ADD CONSTRAINT order_lines_unit_price_check CHECK (unit_price >= 0),
  ADD CONSTRAINT order_lines_qty_sign_check CHECK (
    (qty > 0 AND line_total >= 0 AND line_tax >= 0) OR
    (qty < 0 AND line_total <= 0 AND line_tax <= 0)
  ),
  ADD CONSTRAINT order_lines_void_check CHECK (
    voided_at IS NULL OR (
      voided_by IS NOT NULL AND
      void_reason IS NOT NULL AND
      length(btrim(void_reason)) > 0
    )
  );
ALTER TABLE orders
  ADD CONSTRAINT orders_receipt_status_check CHECK (receipt_no IS NULL OR status = 'paid'),
  ADD CONSTRAINT orders_receipt_not_blank_check CHECK (
    receipt_no IS NULL OR length(btrim(receipt_no)) > 0
  ),
  ADD CONSTRAINT orders_paid_fields_check CHECK (
    status <> 'paid' OR (
      receipt_no IS NOT NULL AND
      paid_at IS NOT NULL AND
      paid_by IS NOT NULL
    )
  ),
  ADD CONSTRAINT orders_cancelled_fields_check CHECK (
    status <> 'cancelled' OR (
      cancelled_at IS NOT NULL AND
      cancel_reason IS NOT NULL AND
      length(btrim(cancel_reason)) > 0
    )
  ),
  ADD CONSTRAINT orders_open_fields_check CHECK (
    status <> 'open' OR (
      paid_at IS NULL AND
      cancelled_at IS NULL AND
      receipt_no IS NULL
    )
  );
ALTER TABLE sessions
  ADD CONSTRAINT sessions_close_fields_check CHECK (
    status <> 'closed' OR (
      closed_at IS NOT NULL AND
      closed_by IS NOT NULL AND
      expected_cash IS NOT NULL AND
      counted_cash IS NOT NULL AND
      cash_difference IS NOT NULL
    )
  ),
  ADD CONSTRAINT sessions_cash_difference_check CHECK (
    cash_difference IS NULL OR (
      expected_cash IS NOT NULL AND
      counted_cash IS NOT NULL AND
      cash_difference = counted_cash - expected_cash
    )
  ),
  ADD CONSTRAINT sessions_time_check CHECK (closed_at IS NULL OR closed_at >= opened_at);
ALTER TABLE payments
  ADD CONSTRAINT payments_change_sign_check CHECK (NOT is_change OR amount < 0),
  ADD CONSTRAINT payments_reference_not_blank_check CHECK (
    reference IS NULL OR length(btrim(reference)) > 0
  );
ALTER TABLE cash_movements
  ADD CONSTRAINT cash_movements_reason_not_blank_check CHECK (length(btrim(reason)) > 0);
ALTER TABLE products
  ADD CONSTRAINT products_barcode_not_blank_check CHECK (
    barcode IS NULL OR length(btrim(barcode)) > 0
  );
ALTER TABLE users
  ADD CONSTRAINT users_username_not_blank_check CHECK (length(btrim(username)) > 0),
  ADD CONSTRAINT users_name_not_blank_check CHECK (length(btrim(name)) > 0);

-- A confirmed provider reference can only be used once per business (FR-PAY-03).
CREATE UNIQUE INDEX payments_reference_confirmed_uq
  ON payments (business_id, reference)
  WHERE reference IS NOT NULL AND status = 'confirmed';

CREATE INDEX order_lines_business_idx ON order_lines (business_id);
CREATE INDEX recipe_items_business_idx ON recipe_items (business_id);
CREATE INDEX sessions_business_status_idx ON sessions (business_id, status);
CREATE INDEX payments_business_created_idx ON payments (business_id, created_at);
CREATE INDEX cash_movements_session_idx ON cash_movements (session_id);
CREATE INDEX cash_movements_business_created_idx ON cash_movements (business_id, created_at);
CREATE INDEX stock_movements_business_item_idx
  ON stock_movements (business_id, stock_item_id, created_at);
CREATE INDEX audit_log_business_created_idx ON audit_log (business_id, created_at);

-- Financial rows are permanent. The application may change status fields, but
-- it may never remove the evidence. Audit and stock movement update/delete are
-- already blocked by 001_init.sql.
CREATE FUNCTION forbid_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows are permanent; use a status change instead', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER orders_no_delete
  BEFORE DELETE ON orders
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER order_lines_no_delete
  BEFORE DELETE ON order_lines
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER payments_no_delete
  BEFORE DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER cash_movements_no_delete
  BEFORE DELETE ON cash_movements
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER sessions_no_delete
  BEFORE DELETE ON sessions
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
