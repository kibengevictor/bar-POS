export const ERROR_CODES = [
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'INVALID_CREDENTIALS',
  'PIN_LOCKED',
  'FORBIDDEN',
  'APPROVAL_REQUIRED',
  'APPROVAL_FAILED',
  'NOT_FOUND',
  'VERSION_CONFLICT',
  'SESSION_CLOSED',
  'SESSION_ALREADY_OPEN',
  'OPEN_ORDERS_EXIST',
  'DUPLICATE_REFERENCE',
  'USERNAME_TAKEN',
  'NAME_TAKEN',
  'BARCODE_TAKEN',
  'CASH_METHOD_ALREADY_SET',
  'CATEGORY_HAS_ACTIVE_PRODUCTS',
  'ORDER_NOT_FULLY_PAID',
  'ORDER_NOT_PAID',
  'ORDER_FINAL',
  'ORDER_LOCKED',
  'PAYMENT_METHOD_UNAVAILABLE',
  'REFUND_EXCEEDS_SOLD',
  'REFUND_NOT_ALLOWED',
  'DISCOUNT_LIMIT_EXCEEDED',
  'CASH_METHOD_REQUIRED',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const ERROR_HTTP_STATUS: Readonly<Record<ErrorCode, number>> = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  PIN_LOCKED: 429,
  FORBIDDEN: 403,
  APPROVAL_REQUIRED: 403,
  APPROVAL_FAILED: 403,
  NOT_FOUND: 404,
  VERSION_CONFLICT: 409,
  SESSION_CLOSED: 409,
  SESSION_ALREADY_OPEN: 409,
  OPEN_ORDERS_EXIST: 409,
  DUPLICATE_REFERENCE: 409,
  USERNAME_TAKEN: 409,
  NAME_TAKEN: 409,
  BARCODE_TAKEN: 409,
  CASH_METHOD_ALREADY_SET: 409,
  CATEGORY_HAS_ACTIVE_PRODUCTS: 409,
  ORDER_NOT_FULLY_PAID: 422,
  ORDER_NOT_PAID: 422,
  ORDER_FINAL: 409,
  ORDER_LOCKED: 409,
  PAYMENT_METHOD_UNAVAILABLE: 422,
  REFUND_EXCEEDS_SOLD: 422,
  REFUND_NOT_ALLOWED: 409,
  DISCOUNT_LIMIT_EXCEEDED: 422,
  CASH_METHOD_REQUIRED: 422,
  INTERNAL: 500,
};

export const DEFAULT_ERROR_MESSAGE: Readonly<Record<ErrorCode, string>> = {
  VALIDATION_FAILED: 'The request did not match the expected shape.',
  UNAUTHENTICATED: 'Sign in to continue.',
  INVALID_CREDENTIALS: 'The username or credentials are incorrect.',
  PIN_LOCKED: 'Too many incorrect PIN attempts. Try again later.',
  FORBIDDEN: 'You do not have permission to do this.',
  APPROVAL_REQUIRED: 'A manager must approve this action.',
  APPROVAL_FAILED: 'Manager approval could not be verified.',
  NOT_FOUND: 'The requested record was not found.',
  VERSION_CONFLICT: 'This record changed on another device. Reload and try again.',
  SESSION_CLOSED: 'This session is not open.',
  SESSION_ALREADY_OPEN: 'This register already has an open session.',
  OPEN_ORDERS_EXIST: 'Close or cancel every open order before closing the session.',
  DUPLICATE_REFERENCE: 'This payment reference has already been used.',
  USERNAME_TAKEN: 'That username is already in use.',
  NAME_TAKEN: 'That name is already in use for this business.',
  BARCODE_TAKEN: 'That barcode is already assigned to another product.',
  CASH_METHOD_ALREADY_SET: 'This business already has a cash payment method.',
  CATEGORY_HAS_ACTIVE_PRODUCTS: 'Deactivate or move the active products in this category first.',
  ORDER_NOT_FULLY_PAID: 'The payments do not equal the order total.',
  ORDER_NOT_PAID: 'Only paid orders can be refunded.',
  ORDER_FINAL: 'Paid or cancelled orders cannot be changed.',
  ORDER_LOCKED: 'This order already has payments and its lines cannot be changed.',
  PAYMENT_METHOD_UNAVAILABLE: 'That payment method is not available at this register.',
  REFUND_EXCEEDS_SOLD: 'The refund is larger than the quantity still refundable.',
  REFUND_NOT_ALLOWED: 'Refund orders cannot be refunded again.',
  DISCOUNT_LIMIT_EXCEEDED: 'The discount is above your limit.',
  CASH_METHOD_REQUIRED: 'A cash payment method is required for this operation.',
  INTERNAL: 'Something went wrong. Quote the request id to support.',
};

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
    request_id?: string;
  };
}

export function isErrorCode(value: string): value is ErrorCode {
  return (ERROR_CODES as readonly string[]).includes(value);
}
