import { z } from 'zod';

const maxMoney = Number.MAX_SAFE_INTEGER;
const moneySchema = z.number().int().min(0).max(maxMoney);

const businessSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    address: z.string().trim().max(300).nullable(),
    phone: z.string().trim().max(80).nullable(),
    tin: z.string().trim().max(80).nullable(),
    receipt_header: z.string().trim().max(200).nullable(),
    receipt_footer: z.string().trim().max(200).nullable(),
    timezone: z.string().trim().min(1).max(80),
  })
  .strict();

const lineSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    qty: z.number().int().positive().max(100_000),
    unit_price: moneySchema,
    line_total: moneySchema,
    note: z.string().trim().max(200).nullable(),
  })
  .strict();

const totalsSchema = z
  .object({
    total: moneySchema,
    tax_total: moneySchema,
    discount_total: moneySchema,
    paid_total: moneySchema,
    change_total: moneySchema,
  })
  .strict();

const paymentSchema = z
  .object({
    method_name: z.string().trim().min(1).max(120),
    amount: moneySchema,
    reference: z.string().trim().max(120).nullable(),
    is_change: z.boolean(),
  })
  .strict();

export const printReceiptJobSchema = z
  .object({
    version: z.literal(1),
    kind: z.enum(['sale', 'refund', 'test']),
    business: businessSchema,
    receipt_no: z.string().trim().max(80).nullable(),
    register_name: z.string().trim().max(120),
    cashier_name: z.string().trim().max(120),
    table_label: z.string().trim().max(120).nullable(),
    created_at: z.string().trim().min(1).max(80),
    is_queued: z.boolean().default(false),
    original_receipt_no: z.string().trim().max(80).nullable().default(null),
    refund_reason: z.string().trim().max(500).nullable().default(null),
    lines: z.array(lineSchema).max(200),
    totals: totalsSchema,
    payments: z.array(paymentSchema).max(20),
  })
  .strict();
export type PrintReceiptJob = z.infer<typeof printReceiptJobSchema>;
export type PrintReceiptJobLine = PrintReceiptJob['lines'][number];
export type PrintReceiptJobPayment = PrintReceiptJob['payments'][number];

export const printDrawerJobSchema = z
  .object({
    version: z.literal(1),
    reason: z.enum(['cash_sale', 'manual']).default('manual'),
    receipt_no: z.string().trim().max(80).nullable().default(null),
  })
  .strict();
export type PrintDrawerJob = z.infer<typeof printDrawerJobSchema>;

export interface PrintJobResult {
  ok: true;
  printed_at: string;
  target: string;
}

export interface PrintAgentHealth {
  ok: true;
  version: string;
  printer: {
    configured: boolean;
    transport: 'network' | 'file' | 'none';
    description: string;
    width: number;
  };
}

export interface PrintAgentErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}
