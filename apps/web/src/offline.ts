import type { SyncOrderInput, SyncOrderResult } from '@barpos/shared';
import { apiFetch, describeError, isNetworkError } from './api';

export interface QueuedOrder {
  id: string;
  business_id: string;
  local_receipt: string;
  queued_at: string;
  status: 'pending' | 'failed';
  attempts: number;
  last_error: string | null;
  total: number;
  line_count: number;
  input: SyncOrderInput;
}

export interface OutboxFlushResult {
  synced: SyncOrderResult[];
  failed: QueuedOrder[];
  offline: boolean;
}

const OUTBOX_PREFIX = 'barpos.outbox.';
const LOCAL_RECEIPT_PREFIX = 'barpos.local-receipt.';

function outboxKey(businessId: string): string {
  return `${OUTBOX_PREFIX}${businessId}`;
}

function localReceiptKey(registerId: string): string {
  return `${LOCAL_RECEIPT_PREFIX}${registerId}`;
}

export function readOutbox(businessId: string): QueuedOrder[] {
  const raw = window.localStorage.getItem(outboxKey(businessId));
  if (raw === null) {
    return [];
  }
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) {
      return [];
    }
    return value as QueuedOrder[];
  } catch {
    window.localStorage.removeItem(outboxKey(businessId));
    return [];
  }
}

function writeOutbox(businessId: string, orders: QueuedOrder[]): void {
  window.localStorage.setItem(outboxKey(businessId), JSON.stringify(orders));
}

function nextLocalReceipt(registerId: string): string {
  const key = localReceiptKey(registerId);
  const current = Number(window.localStorage.getItem(key) ?? '0');
  const next = Number.isSafeInteger(current) && current >= 0 ? current + 1 : 1;
  window.localStorage.setItem(key, String(next));
  const register = registerId.slice(0, 4).toUpperCase();
  return `L-${register}-${String(next).padStart(4, '0')}`;
}

export function enqueuePaidOrder(
  businessId: string,
  registerId: string,
  input: SyncOrderInput,
  total: number,
  lineCount: number,
): QueuedOrder {
  const orders = readOutbox(businessId);
  const existing = orders.find((order) => order.id === input.order.id);
  if (existing !== undefined) {
    return existing;
  }

  const queued: QueuedOrder = {
    id: input.order.id,
    business_id: businessId,
    local_receipt: nextLocalReceipt(registerId),
    queued_at: new Date().toISOString(),
    status: 'pending',
    attempts: 0,
    last_error: null,
    total,
    line_count: lineCount,
    input,
  };
  writeOutbox(businessId, [...orders, queued]);
  return queued;
}

export function retryQueuedOrder(businessId: string, orderId: string): void {
  const orders = readOutbox(businessId).map((order) =>
    order.id === orderId ? { ...order, status: 'pending' as const, last_error: null } : order,
  );
  writeOutbox(businessId, orders);
}

let activeFlush: Promise<OutboxFlushResult> | null = null;
let activeBusinessId: string | null = null;

export function flushOutbox(businessId: string): Promise<OutboxFlushResult> {
  if (activeFlush !== null && activeBusinessId === businessId) {
    return activeFlush;
  }

  activeBusinessId = businessId;
  activeFlush = (async () => {
    const synced: SyncOrderResult[] = [];
    const failed: QueuedOrder[] = [];
    let offline = false;
    let queue = readOutbox(businessId);

    for (const queued of [...queue]) {
      if (queued.status !== 'pending') {
        continue;
      }
      try {
        const result = await apiFetch<SyncOrderResult>('/orders/sync', {
          method: 'POST',
          body: queued.input,
        });
        if (result.order.status !== 'paid') {
          const problem: QueuedOrder = {
            ...queued,
            status: 'failed',
            attempts: queued.attempts + 1,
            last_error: `Server saved ${result.order.receipt_no ?? 'the order'} but it still needs payment.`,
          };
          queue = queue.map((order) => (order.id === queued.id ? problem : order));
          writeOutbox(businessId, queue);
          failed.push(problem);
          continue;
        }
        queue = queue.filter((order) => order.id !== queued.id);
        writeOutbox(businessId, queue);
        synced.push(result);
      } catch (error) {
        if (isNetworkError(error)) {
          offline = true;
          break;
        }
        const problem: QueuedOrder = {
          ...queued,
          status: 'failed',
          attempts: queued.attempts + 1,
          last_error: describeError(error),
        };
        queue = queue.map((order) => (order.id === queued.id ? problem : order));
        writeOutbox(businessId, queue);
        failed.push(problem);
      }
    }

    return { synced, failed, offline };
  })().finally(() => {
    activeFlush = null;
    activeBusinessId = null;
  });

  return activeFlush;
}
