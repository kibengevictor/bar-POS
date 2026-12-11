import { z } from 'zod';

const moneySchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positiveMoneySchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const noteSchema = z.string().trim().max(500).nullable().optional();

export const openSessionSchema = z
  .object({
    register_id: z.uuid(),
    opening_cash: moneySchema,
    opening_note: noteSchema,
  })
  .strict();
export type OpenSessionInput = z.infer<typeof openSessionSchema>;

export const currentSessionQuerySchema = z
  .object({
    register_id: z.uuid(),
  })
  .strict();
export type CurrentSessionQuery = z.infer<typeof currentSessionQuerySchema>;

export const cashMovementSchema = z
  .object({
    id: z.uuid().optional(),
    kind: z.enum(['in', 'out']),
    amount: positiveMoneySchema,
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type CashMovementInput = z.infer<typeof cashMovementSchema>;

export const closeSessionSchema = z
  .object({
    counted_cash: moneySchema,
    closing_note: noteSchema,
  })
  .strict();
export type CloseSessionInput = z.infer<typeof closeSessionSchema>;

export type SessionStatus = 'open' | 'closing' | 'closed';
export type CashMovementKind = 'in' | 'out';

export interface RegisterSummary {
  id: string;
  business_id: string;
  name: string;
  active: boolean;
}

export interface SessionSummary {
  id: string;
  business_id: string;
  register_id: string;
  register_name: string;
  number: string;
  status: SessionStatus;
  opened_by: string;
  opened_by_name: string;
  closed_by: string | null;
  closed_by_name: string | null;
  opened_at: string;
  closed_at: string | null;
  opening_cash: number;
  expected_cash: number | null;
  counted_cash: number | null;
  cash_difference: number | null;
  opening_note: string | null;
  closing_note: string | null;
}

export interface CashMovementSummary {
  id: string;
  business_id: string;
  session_id: string;
  kind: CashMovementKind;
  amount: number;
  reason: string;
  created_by: string;
  created_by_name: string;
  created_at: string;
}

export interface CashBreakdown {
  opening_cash: number;
  cash_payments: number;
  cash_in: number;
  cash_out: number;
  expected_cash: number;
}

export interface OpenOrderSummary {
  id: string;
  receipt_no: string | null;
  tab_name: string | null;
  table_id: string | null;
  total: number;
  created_at: string;
}

export interface ClosePreview {
  session: SessionSummary;
  cash: CashBreakdown;
  cash_movements: CashMovementSummary[];
  open_orders: OpenOrderSummary[];
  can_close: boolean;
}

export interface SessionOrderTotals {
  paid_count: number;
  cancelled_count: number;
  refund_count: number;
  gross_sales: number;
  discounts: number;
  refunds: number;
  net_sales: number;
  tax_total: number;
}

export interface SessionPaymentReference {
  reference: string;
  amount: number;
  receipt_no: string | null;
}

export interface SessionPaymentMethodSummary {
  payment_method_id: string;
  name: string;
  kind: string;
  count: number;
  total: number;
  references: SessionPaymentReference[];
}

export interface SessionVoidedLine {
  order_id: string;
  receipt_no: string | null;
  line_id: string;
  name: string;
  qty: number;
  reason: string;
  voided_by_name: string;
  voided_at: string;
}

export interface SessionCashReconciliation extends CashBreakdown {
  counted_cash: number;
  cash_difference: number;
  flagged: boolean;
  alert_threshold: number;
}

export interface SessionReport {
  session: SessionSummary;
  cash: SessionCashReconciliation;
  orders: SessionOrderTotals;
  payments: SessionPaymentMethodSummary[];
  voided_lines: SessionVoidedLine[];
  open_orders: OpenOrderSummary[];
  generated_at: string;
}

export interface CloseSessionResult {
  session: SessionSummary;
  report: SessionReport;
}
