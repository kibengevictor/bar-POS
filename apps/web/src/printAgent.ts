import type {
  PrintAgentHealth,
  PrintDrawerJob,
  PrintJobResult,
  PrintReceiptJob,
} from '@barpos/shared';

const SETTINGS_KEY = 'barpos.print-agent';
const REQUEST_TIMEOUT_MS = 8_000;

export interface PrintAgentSettings {
  enabled: boolean;
  url: string;
  token: string;
  auto_print: boolean;
  open_drawer: boolean;
}

export const DEFAULT_PRINT_AGENT_SETTINGS: PrintAgentSettings = {
  enabled: false,
  url: 'http://127.0.0.1:9101',
  token: '',
  auto_print: false,
  open_drawer: true,
};

export class PrintAgentError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 0,
  ) {
    super(message);
    this.name = 'PrintAgentError';
  }
}

export function validatePrintAgentUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return 'Enter the print agent address.';
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return 'The print agent address must start with http:// or https://.';
    }
    if (url.username.length > 0 || url.password.length > 0) {
      return 'Do not put credentials in the print agent address.';
    }
  } catch {
    return 'Enter a valid print agent address, for example http://127.0.0.1:9101.';
  }
  return null;
}

export function readPrintAgentSettings(): PrintAgentSettings {
  const fallback = { ...DEFAULT_PRINT_AGENT_SETTINGS };
  const raw = window.localStorage.getItem(SETTINGS_KEY);
  if (raw === null) {
    return fallback;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return fallback;
    }
    const value = parsed as Record<string, unknown>;
    return {
      enabled: typeof value.enabled === 'boolean' ? value.enabled : fallback.enabled,
      url: typeof value.url === 'string' ? value.url : fallback.url,
      token: typeof value.token === 'string' ? value.token : fallback.token,
      auto_print: typeof value.auto_print === 'boolean' ? value.auto_print : fallback.auto_print,
      open_drawer:
        typeof value.open_drawer === 'boolean' ? value.open_drawer : fallback.open_drawer,
    };
  } catch {
    return fallback;
  }
}

export function writePrintAgentSettings(settings: PrintAgentSettings): void {
  window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

function baseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

async function agentRequest<T>(
  settings: PrintAgentSettings,
  path: string,
  init: { method: 'GET' | 'POST'; body?: unknown },
): Promise<T> {
  const invalid = validatePrintAgentUrl(settings.url);
  if (invalid !== null) {
    throw new PrintAgentError('INVALID_URL', invalid);
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {};
    if (settings.token.trim().length > 0) {
      headers.authorization = `Bearer ${settings.token.trim()}`;
    }
    if (init.body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    const response = await fetch(`${baseUrl(settings.url)}${path}`, {
      method: init.method,
      headers,
      body: init.body === undefined ? null : JSON.stringify(init.body),
      signal: controller.signal,
    });
    const text = await response.text();
    let payload: unknown = null;
    if (text.length > 0) {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        payload = null;
      }
    }
    if (!response.ok) {
      const error =
        typeof payload === 'object' && payload !== null
          ? (payload as { error?: { code?: unknown; message?: unknown } }).error
          : undefined;
      throw new PrintAgentError(
        typeof error?.code === 'string' ? error.code : 'PRINT_AGENT_ERROR',
        typeof error?.message === 'string'
          ? error.message
          : `The print agent returned status ${response.status}.`,
        response.status,
      );
    }
    return payload as T;
  } catch (error) {
    if (error instanceof PrintAgentError) {
      throw error;
    }
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new PrintAgentError('TIMEOUT', 'The print agent did not respond in time.');
    }
    throw new PrintAgentError(
      'UNREACHABLE',
      'Could not reach the print agent. Check that it is running and allows this app address.',
    );
  } finally {
    window.clearTimeout(timeout);
  }
}

export function checkPrintAgent(
  settings: PrintAgentSettings = readPrintAgentSettings(),
): Promise<PrintAgentHealth> {
  return agentRequest<PrintAgentHealth>(settings, '/health', { method: 'GET' });
}

export function printReceiptToAgent(
  job: PrintReceiptJob,
  settings: PrintAgentSettings = readPrintAgentSettings(),
): Promise<PrintJobResult> {
  if (!settings.enabled) {
    return Promise.reject(
      new PrintAgentError('PRINTER_DISABLED', 'Enable the receipt printer in Register and cash.'),
    );
  }
  return agentRequest<PrintJobResult>(settings, '/print/receipt', {
    method: 'POST',
    body: job,
  });
}

export function openCashDrawer(
  reason: PrintDrawerJob['reason'],
  receiptNo: string | null,
  settings: PrintAgentSettings = readPrintAgentSettings(),
): Promise<PrintJobResult> {
  if (!settings.enabled) {
    return Promise.reject(
      new PrintAgentError('PRINTER_DISABLED', 'Enable the receipt printer in Register and cash.'),
    );
  }
  const body: PrintDrawerJob = { version: 1, reason, receipt_no: receiptNo };
  return agentRequest<PrintJobResult>(settings, '/drawer/open', {
    method: 'POST',
    body,
  });
}

export function orderHasCashPayment(order: {
  payments: Array<{ is_change: boolean; payment_method_kind: string; amount: number }>;
}): boolean {
  return order.payments.some(
    (payment) => !payment.is_change && payment.payment_method_kind === 'cash' && payment.amount > 0,
  );
}
