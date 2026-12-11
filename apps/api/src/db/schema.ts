import type { ColumnType, Generated } from 'kysely';

// pg is configured in this package to parse int8 (OID 20) as a safe integer, so
// money and counters are numbers here. numeric columns stay strings because
// stock quantities must remain exact decimals.
type Timestamp = Generated<Date>;
type NullableTimestamp = ColumnType<
  Date | null,
  Date | string | null | undefined,
  Date | string | null
>;
type Money = number;
type StockQuantity = ColumnType<string, number | string, number | string>;
type GeneratedStockQuantity = ColumnType<string, number | string | undefined, number | string>;
type NullableJson = ColumnType<unknown, unknown | undefined, unknown>;

export interface BusinessTable {
  id: Generated<string>;
  name: string;
  address: string | null;
  phone: string | null;
  tin: string | null;
  currency: Generated<string>;
  timezone: Generated<string>;
  receipt_header: string | null;
  receipt_footer: string | null;
  logo_url: string | null;
  created_at: Timestamp;
}

export interface UserTable {
  id: Generated<string>;
  business_id: string;
  name: string;
  username: string;
  password_hash: string;
  pin_hash: string | null;
  role: 'owner' | 'manager' | 'cashier';
  max_discount_bp: Generated<number>;
  active: Generated<boolean>;
  created_at: Timestamp;
  last_login_at: NullableTimestamp;
  failed_pin_attempts: Generated<number>;
  pin_locked_until: NullableTimestamp;
}

export interface AuthSessionTable {
  id: Generated<string>;
  business_id: string;
  user_id: string;
  token_hash: string;
  device: string | null;
  created_at: Timestamp;
  expires_at: Date;
  revoked_at: NullableTimestamp;
}

export interface CatalogVersionTable {
  business_id: string;
  version: Generated<number>;
  updated_at: Timestamp;
}

export interface RegisterTable {
  id: Generated<string>;
  business_id: string;
  name: string;
  active: Generated<boolean>;
}

export interface TableTable {
  id: Generated<string>;
  business_id: string;
  name: string;
  floor_name: string | null;
  sort_order: Generated<number>;
  active: Generated<boolean>;
  catalog_version: Generated<number>;
}

export interface PaymentMethodTable {
  id: Generated<string>;
  business_id: string;
  name: string;
  kind: 'cash' | 'mobile_money' | 'card' | 'other';
  is_cash: Generated<boolean>;
  requires_reference: Generated<boolean>;
  sort_order: Generated<number>;
  active: Generated<boolean>;
  catalog_version: Generated<number>;
}

export interface RegisterPaymentMethodTable {
  business_id: string;
  register_id: string;
  payment_method_id: string;
  enabled: Generated<boolean>;
}

export interface CategoryTable {
  id: Generated<string>;
  business_id: string;
  parent_id: string | null;
  name: string;
  sort_order: Generated<number>;
  color: string | null;
  image_url: string | null;
  active: Generated<boolean>;
  catalog_version: Generated<number>;
}

export interface ProductTable {
  id: Generated<string>;
  business_id: string;
  category_id: string;
  name: string;
  family: string | null;
  price: Money;
  tax_rate_bp: Generated<number>;
  barcode: string | null;
  track_stock: Generated<boolean>;
  color: string | null;
  image_url: string | null;
  sort_order: Generated<number>;
  active: Generated<boolean>;
  created_at: Timestamp;
  updated_at: Timestamp;
  catalog_version: Generated<number>;
}

export interface StockItemTable {
  id: Generated<string>;
  business_id: string;
  name: string;
  base_unit: 'ml' | 'g' | 'unit';
  on_hand: GeneratedStockQuantity;
  reorder_level: GeneratedStockQuantity;
  active: Generated<boolean>;
}

export interface RecipeItemTable {
  id: Generated<string>;
  business_id: string;
  product_id: string;
  stock_item_id: string;
  quantity: StockQuantity;
}

export interface SessionTable {
  id: Generated<string>;
  business_id: string;
  register_id: string;
  number: string;
  status: 'open' | 'closing' | 'closed';
  opened_by: string;
  closed_by: string | null;
  opened_at: Timestamp;
  closed_at: NullableTimestamp;
  opening_cash: Money;
  expected_cash: Money | null;
  counted_cash: Money | null;
  cash_difference: Money | null;
  opening_note: string | null;
  closing_note: string | null;
  closing_report: NullableJson;
}

export interface OrderTable {
  id: string;
  business_id: string;
  session_id: string;
  register_id: string;
  receipt_no: string | null;
  status: 'open' | 'paid' | 'cancelled';
  table_id: string | null;
  tab_name: string | null;
  note: string | null;
  total: Generated<Money>;
  tax_total: Generated<Money>;
  discount_total: Generated<Money>;
  paid_total: Generated<Money>;
  change_total: Generated<Money>;
  refund_of_order_id: string | null;
  created_by: string;
  paid_by: string | null;
  created_at: Timestamp;
  paid_at: NullableTimestamp;
  cancelled_at: NullableTimestamp;
  cancel_reason: string | null;
  version: Generated<number>;
}

export interface OrderLineTable {
  id: string;
  business_id: string;
  order_id: string;
  product_id: string;
  name_snapshot: string;
  unit_price: Money;
  qty: number;
  discount_bp: Generated<number>;
  tax_rate_bp: Generated<number>;
  line_total: Generated<Money>;
  line_tax: Generated<Money>;
  note: string | null;
  sent_at: NullableTimestamp;
  voided_at: NullableTimestamp;
  voided_by: string | null;
  void_reason: string | null;
  refunded_line_id: string | null;
}

export interface PaymentTable {
  id: string;
  business_id: string;
  order_id: string;
  session_id: string;
  payment_method_id: string;
  amount: Money;
  is_change: Generated<boolean>;
  reference: string | null;
  status: Generated<'pending' | 'confirmed' | 'failed'>;
  created_by: string;
  created_at: Timestamp;
}

export interface CashMovementTable {
  id: string;
  business_id: string;
  session_id: string;
  kind: 'in' | 'out';
  amount: Money;
  reason: string;
  created_by: string;
  created_at: Timestamp;
}

export interface StockMovementTable {
  id: Generated<string>;
  business_id: string;
  stock_item_id: string;
  kind: 'opening' | 'receipt' | 'sale' | 'refund_return' | 'adjustment' | 'wastage';
  quantity: StockQuantity;
  order_line_id: string | null;
  reason: string | null;
  created_by: string | null;
  created_at: Timestamp;
}

export interface AuditLogTable {
  id: Generated<string>;
  business_id: string;
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
  device: string | null;
  created_at: Timestamp;
}

export interface CounterTable {
  business_id: string;
  name: string;
  next_value: Generated<number>;
}

export interface SchemaMigrationTable {
  name: string;
  checksum: string;
  applied_at: Timestamp;
}

export interface Database {
  businesses: BusinessTable;
  users: UserTable;
  auth_sessions: AuthSessionTable;
  catalog_versions: CatalogVersionTable;
  registers: RegisterTable;
  tables: TableTable;
  payment_methods: PaymentMethodTable;
  register_payment_methods: RegisterPaymentMethodTable;
  categories: CategoryTable;
  products: ProductTable;
  stock_items: StockItemTable;
  recipe_items: RecipeItemTable;
  sessions: SessionTable;
  orders: OrderTable;
  order_lines: OrderLineTable;
  payments: PaymentTable;
  cash_movements: CashMovementTable;
  stock_movements: StockMovementTable;
  audit_log: AuditLogTable;
  counters: CounterTable;
  schema_migrations: SchemaMigrationTable;
}
