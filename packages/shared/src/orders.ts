import { z } from 'zod';
import type { PaymentMethodKind } from './catalog.js';

const positiveMoneySchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const noteSchema = z.string().trim().max(500).nullable().optional();
const lineNoteSchema = z.string().trim().max(200).nullable().optional();

export const orderStatusSchema = z.enum(['open', 'paid', 'cancelled']);
export type OrderStatus = z.infer<typeof orderStatusSchema>;

export const orderLineInputSchema = z
  .object({
    id: z.uuid(),
    product_id: z.uuid(),
    qty: z.number().int().min(1).max(1000),
    discount_bp: z.number().int().min(0).max(10_000).default(0),
    note: lineNoteSchema,
  })
  .strict();
export type OrderLineInput = z.infer<typeof orderLineInputSchema>;

export const orderInputSchema = z
  .object({
    id: z.uuid(),
    session_id: z.uuid(),
    table_id: z.uuid().nullable().optional(),
    tab_name: z.string().trim().max(100).nullable().optional(),
    note: noteSchema,
    version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
    lines: z.array(orderLineInputSchema).min(1).max(200),
  })
  .strict()
  .refine((value) => new Set(value.lines.map((line) => line.id)).size === value.lines.length, {
    message: 'Line ids must be unique',
    path: ['lines'],
  });
export type OrderInput = z.infer<typeof orderInputSchema>;

export const orderPaymentInputSchema = z
  .object({
    id: z.uuid(),
    payment_method_id: z.uuid(),
    amount: positiveMoneySchema,
    reference: z.string().trim().max(100).nullable().optional(),
  })
  .strict();
export type OrderPaymentInput = z.infer<typeof orderPaymentInputSchema>;

export const syncOrderSchema = z
  .object({
    order: orderInputSchema,
    payments: z.array(orderPaymentInputSchema).max(20).default([]),
  })
  .strict();
export type SyncOrderInput = z.infer<typeof syncOrderSchema>;

export const cancelOrderSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type CancelOrderInput = z.infer<typeof cancelOrderSchema>;

export const approvalSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .regex(/^[a-zA-Z0-9._-]+$/)
      .transform((value) => value.toLowerCase()),
    pin: z.string().regex(/^\d{4,6}$/),
  })
  .strict();
export type ApprovalInput = z.infer<typeof approvalSchema>;

export const voidOrderLineSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
    approval: approvalSchema.optional(),
  })
  .strict();
export type VoidOrderLineInput = z.infer<typeof voidOrderLineSchema>;

const orderVersionSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional();

export const moveOrderSchema = z
  .object({
    table_id: z.uuid().nullable().optional(),
    tab_name: z.string().trim().max(100).nullable().optional(),
    version: orderVersionSchema,
  })
  .strict()
  .refine((value) => value.table_id !== undefined || value.tab_name !== undefined, {
    message: 'Provide a table or tab name to move the order.',
    path: ['table_id'],
  });
export type MoveOrderInput = z.infer<typeof moveOrderSchema>;

export const mergeOrdersSchema = z
  .object({
    source_order_id: z.uuid(),
    version: orderVersionSchema,
  })
  .strict();
export type MergeOrdersInput = z.infer<typeof mergeOrdersSchema>;

export const splitOrderLineSchema = z
  .object({
    line_id: z.uuid(),
    qty: z.number().int().min(1).max(1000),
  })
  .strict();
export type SplitOrderLineInput = z.infer<typeof splitOrderLineSchema>;

export const splitOrderSchema = z
  .object({
    id: z.uuid(),
    table_id: z.uuid().nullable().optional(),
    tab_name: z.string().trim().max(100).nullable().optional(),
    version: orderVersionSchema,
    lines: z.array(splitOrderLineSchema).min(1).max(200),
  })
  .strict()
  .refine((value) => new Set(value.lines.map((line) => line.line_id)).size === value.lines.length, {
    message: 'Line ids must be unique',
    path: ['lines'],
  });
export type SplitOrderInput = z.infer<typeof splitOrderSchema>;

export const refundLineSchema = z
  .object({
    original_line_id: z.uuid(),
    qty: z.number().int().positive().max(1000),
    restock: z.boolean().default(true),
  })
  .strict();
export type RefundLineInput = z.infer<typeof refundLineSchema>;

export const refundOrderSchema = z
  .object({
    id: z.uuid(),
    session_id: z.uuid(),
    payment_method_id: z.uuid(),
    reference: z.string().trim().max(100).nullable().optional(),
    reason: z.string().trim().min(1).max(500),
    lines: z.array(refundLineSchema).min(1).max(200),
  })
  .strict()
  .refine(
    (value) =>
      new Set(value.lines.map((line) => line.original_line_id)).size === value.lines.length,
    {
      message: 'Original line ids must be unique',
      path: ['lines'],
    },
  );
export type RefundOrderInput = z.infer<typeof refundOrderSchema>;

export const orderLookupQuerySchema = z
  .object({
    receipt_no: z.string().trim().min(1).max(50),
  })
  .strict();
export type OrderLookupQuery = z.infer<typeof orderLookupQuerySchema>;

export const openOrdersQuerySchema = z
  .object({
    session_id: z.uuid().optional(),
    register_id: z.uuid().optional(),
  })
  .strict();
export type OpenOrdersQuery = z.infer<typeof openOrdersQuerySchema>;

export interface OrderLineSummary {
  id: string;
  order_id: string;
  product_id: string;
  name_snapshot: string;
  unit_price: number;
  qty: number;
  discount_bp: number;
  tax_rate_bp: number;
  line_total: number;
  line_tax: number;
  note: string | null;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  refunded_line_id: string | null;
  refunded_qty: number;
}

export interface OrderPaymentSummary {
  id: string;
  payment_method_id: string;
  payment_method_name: string;
  payment_method_kind: PaymentMethodKind;
  amount: number;
  is_change: boolean;
  reference: string | null;
  status: 'pending' | 'confirmed' | 'failed';
  created_by: string;
  created_by_name: string;
  created_at: string;
}

export interface OrderSummary {
  id: string;
  business_id: string;
  session_id: string;
  session_number: string;
  register_id: string;
  register_name: string;
  receipt_no: string | null;
  status: OrderStatus;
  table_id: string | null;
  table_name: string | null;
  tab_name: string | null;
  note: string | null;
  total: number;
  tax_total: number;
  discount_total: number;
  paid_total: number;
  change_total: number;
  refund_of_order_id: string | null;
  created_by: string;
  created_by_name: string;
  paid_by: string | null;
  paid_by_name: string | null;
  created_at: string;
  paid_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  version: number;
  lines: OrderLineSummary[];
  payments: OrderPaymentSummary[];
}

export interface SyncOrderResult {
  order: OrderSummary;
}

export interface OpenOrdersResult {
  orders: OrderSummary[];
}

export interface CancelOrderResult {
  order: OrderSummary;
}

export interface RefundOrderResult {
  order: OrderSummary;
}

export interface OrderLookupResult {
  order: OrderSummary;
}

export interface VoidOrderLineResult {
  order: OrderSummary;
}

export interface MoveOrderResult {
  order: OrderSummary;
}

export interface MergeOrdersResult {
  order: OrderSummary;
}

export interface SplitOrderResult {
  order: OrderSummary;
  split_order: OrderSummary;
}
