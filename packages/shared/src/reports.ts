import { z } from 'zod';
import type { PaymentMethodKind } from './catalog.js';

export const reportFormatSchema = z.enum(['json', 'csv']);
export type ReportFormat = z.infer<typeof reportFormatSchema>;

const rangeFields = {
  from: z.iso.date(),
  to: z.iso.date(),
};

function validRange(value: { from: string; to: string }): boolean {
  return value.from <= value.to;
}

export const reportRangeQuerySchema = z
  .object({
    ...rangeFields,
    format: reportFormatSchema.optional(),
  })
  .strict()
  .refine(validRange, {
    message: 'The start date must not be after the end date.',
    path: ['from'],
  });
export type ReportRangeQuery = z.infer<typeof reportRangeQuerySchema>;

export const auditReportQuerySchema = z
  .object({
    ...rangeFields,
    format: reportFormatSchema.optional(),
    action: z.string().trim().min(1).max(120).optional(),
    entity_type: z.string().trim().min(1).max(80).optional(),
  })
  .strict()
  .refine(validRange, {
    message: 'The start date must not be after the end date.',
    path: ['from'],
  });
export type AuditReportQuery = z.infer<typeof auditReportQuerySchema>;

export const openTabsQuerySchema = z
  .object({
    format: reportFormatSchema.optional(),
  })
  .strict();
export type OpenTabsQuery = z.infer<typeof openTabsQuerySchema>;

export interface ReportRange {
  from: string;
  to: string;
  generated_at: string;
}

export interface SalesSummaryTotals {
  paid_orders: number;
  refund_orders: number;
  gross_sales: number;
  refunds: number;
  net_sales: number;
  discounts: number;
  tax_total: number;
  items_sold: number;
}

export interface SalesDayRow extends SalesSummaryTotals {
  date: string;
}

export interface ProductSalesRow {
  product_id: string;
  product_name: string;
  category_name: string | null;
  qty_sold: number;
  revenue: number;
}

export interface CategorySalesRow {
  category_id: string | null;
  category_name: string;
  qty_sold: number;
  revenue: number;
}

export interface StaffSalesRow {
  staff_id: string;
  staff_name: string;
  paid_orders: number;
  gross_sales: number;
  refunds: number;
  discounts: number;
  void_lines: number;
  void_amount: number;
}

export interface HourSalesRow {
  hour: number;
  paid_orders: number;
  revenue: number;
}

export interface PaymentMethodSalesRow {
  payment_method_id: string;
  payment_method_name: string;
  kind: PaymentMethodKind;
  payment_count: number;
  amount: number;
}

export interface SalesReport {
  range: ReportRange;
  totals: SalesSummaryTotals;
  by_day: SalesDayRow[];
  by_product: ProductSalesRow[];
  by_category: CategorySalesRow[];
  by_staff: StaffSalesRow[];
  by_hour: HourSalesRow[];
  by_payment_method: PaymentMethodSalesRow[];
}

export interface OpenTabRow {
  order_id: string;
  tab_name: string | null;
  table_name: string | null;
  session_number: string;
  register_name: string;
  opened_at: string;
  age_minutes: number;
  total: number;
  paid_total: number;
  due: number;
  created_by_name: string;
}

export interface OpenTabsReport {
  generated_at: string;
  totals: {
    orders: number;
    total: number;
    paid_total: number;
    due: number;
  };
  rows: OpenTabRow[];
}

export type VoidRefundKind = 'void' | 'refund' | 'discount';

export interface VoidRefundRow {
  kind: VoidRefundKind;
  occurred_at: string;
  order_id: string;
  receipt_no: string | null;
  line_id: string | null;
  product_name: string | null;
  qty: number | null;
  amount: number;
  reason: string | null;
  actor_name: string;
}

export interface VoidRefundReport {
  range: ReportRange;
  totals: {
    voids: number;
    void_amount: number;
    refunds: number;
    refund_amount: number;
    discounts: number;
    discount_amount: number;
  };
  rows: VoidRefundRow[];
}

export interface StockLevelRow {
  stock_item_id: string;
  name: string;
  base_unit: string;
  on_hand: string;
  reorder_level: string | null;
  below_reorder: boolean;
  negative: boolean;
}

export interface StockVarianceRow {
  stock_item_id: string;
  name: string;
  base_unit: string;
  wastage_qty: string;
  adjustment_qty: string;
}

export interface StockReport {
  range: ReportRange;
  levels: StockLevelRow[];
  variance: StockVarianceRow[];
}

export interface AuditReportRow {
  id: string;
  created_at: string;
  actor_id: string | null;
  actor_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  reason: string | null;
  before: unknown;
  after: unknown;
}

export interface AuditReport {
  range: ReportRange;
  rows: AuditReportRow[];
}
