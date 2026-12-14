import type { SyncOrderInput, SyncOrderResult } from '@barpos/shared';
import { ApiError, apiFetch, describeError, isNetworkError } from './api';
import { deleteOfflineRecord, getAllForBusiness, getOfflineRecord, putOfflineRecord } from './idb';

export interface QueuedOrder {
  id: string;
  business_id: string;
  local_receipt: string;
  queued_at: string;
  status: 'pending' | 'failed';
  attempts: number;
  next_attempt_at: string | null;
  last_error: string | null;
  total: number;
  line_count: number;
  input: SyncOrderInput;
}

export interface SyncedQueuedSale {
  local_receipt: string;
  result: SyncOrderResult;
}

export interface OutboxFlushResult {
  synced: SyncedQueuedSale[];
  failed: QueuedOrder[];
  retrying: QueuedOrder[];
  offline: boolean;
}

export interface OutboxFlushOptions {
  force?: boolean;
}

interface StoredQueuedOrder extends QueuedOrder {
  key: string;
}

interface ReceiptMapping {
  key: string;
  business_id: string;
  order_id: string;
  local_receipt: string;
  official_receipt: string | null;
  synced_at: string;
}

interface ArchivedSyncProblem {
  key: string;
  business_id: string;
  order: QueuedOrder;
  archived_at: string;
  note: string | null;
}

const LEGACY_OUTBOX_PREFIX = 'barpos.outbox.';
const LOCAL_RECEIPT_PREFIX = 'barpos.local-receipt.';
const MAX_BACKOFF_MS = 5 * 60_000;

function outboxKey(businessId: string, orderId: string): string {
  return `${businessId}:${orderId}`;
}

function legacyOutboxKey(businessId: string): string {
  return `${LEGACY_OUTBOX_PREFIX}${businessId}`;
}

function localReceiptKey(registerId: string): string {
  return `${LOCAL_RECEIPT_PREFIX}${registerId}`;
}

function withoutKey(record: StoredQueuedOrder): QueuedOrder {
  const { key: _key, ...order } = record;
  return order;
}

function notifyOutboxChanged(): void {
  window.dispatchEvent(new Event('barpos:outbox'));
}

function notifyOutboxSynced(businessId: string, sales: SyncedQueuedSale[]): void {
  if (sales.length === 0) {
    return;
  }
  window.dispatchEvent(
    new CustomEvent('barpos:outbox-synced', {
      detail: { businessId, sales },
    }),
  );
}

async function migrateLegacyOutbox(businessId: string): Promise<void> {
  const key = legacyOutboxKey(businessId);
  const raw = window.localStorage.getItem(key);
  if (raw === null) {
    return;
  }

  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    window.localStorage.removeItem(key);
    return;
  }
  if (!Array.isArray(value)) {
    window.localStorage.removeItem(key);
    return;
  }

  for (const item of value) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const queued = item as Partial<QueuedOrder>;
    if (
      typeof queued.id !== 'string' ||
      typeof queued.business_id !== 'string' ||
      queued.input === undefined
    ) {
      continue;
    }
    const migrated: StoredQueuedOrder = {
      ...(queued as QueuedOrder),
      key: outboxKey(businessId, queued.id),
      next_attempt_at: queued.next_attempt_at ?? null,
    };
    await putOfflineRecord('outbox', migrated);
  }
  window.localStorage.removeItem(key);
}

function nextLocalReceipt(registerId: string): string {
  const key = localReceiptKey(registerId);
  const current = Number(window.localStorage.getItem(key) ?? '0');
  const next = Number.isSafeInteger(current) && current >= 0 ? current + 1 : 1;
  window.localStorage.setItem(key, String(next));
  const register = registerId.slice(0, 4).toUpperCase();
  return `L-${register}-${String(next).padStart(4, '0')}`;
}

function backoffDelay(attempts: number): number {
  const exponent = Math.min(Math.max(attempts - 1, 0), 6);
  return Math.min(MAX_BACKOFF_MS, 5_000 * 2 ** exponent);
}

function isTransient(error: unknown): boolean {
  if (!(error instanceof ApiError)) {
    return false;
  }
  return error.status === 408 || error.status === 429 || error.status >= 500;
}

export async function readOutbox(businessId: string): Promise<QueuedOrder[]> {
  await migrateLegacyOutbox(businessId);
  const records = await getAllForBusiness<StoredQueuedOrder>('outbox', businessId);
  return records
    .map(withoutKey)
    .sort(
      (left, right) =>
        left.queued_at.localeCompare(right.queued_at) ||
        left.local_receipt.localeCompare(right.local_receipt),
    );
}

export async function enqueuePaidOrder(
  businessId: string,
  registerId: string,
  input: SyncOrderInput,
  total: number,
  lineCount: number,
): Promise<QueuedOrder> {
  await migrateLegacyOutbox(businessId);
  const key = outboxKey(businessId, input.order.id);
  const existing = await getOfflineRecord<StoredQueuedOrder>('outbox', key);
  if (existing !== null) {
    return withoutKey(existing);
  }

  const queued: StoredQueuedOrder = {
    key,
    id: input.order.id,
    business_id: businessId,
    local_receipt: nextLocalReceipt(registerId),
    queued_at: new Date().toISOString(),
    status: 'pending',
    attempts: 0,
    next_attempt_at: null,
    last_error: null,
    total,
    line_count: lineCount,
    input,
  };
  await putOfflineRecord('outbox', queued);
  notifyOutboxChanged();
  return withoutKey(queued);
}

export async function retryQueuedOrder(businessId: string, orderId: string): Promise<void> {
  const key = outboxKey(businessId, orderId);
  const existing = await getOfflineRecord<StoredQueuedOrder>('outbox', key);
  if (existing === null) {
    return;
  }
  await putOfflineRecord('outbox', {
    ...existing,
    status: 'pending',
    attempts: 0,
    next_attempt_at: null,
    last_error: null,
  });
  notifyOutboxChanged();
}

export async function archiveQueuedOrder(
  businessId: string,
  orderId: string,
  note: string | null,
): Promise<void> {
  const key = outboxKey(businessId, orderId);
  const existing = await getOfflineRecord<StoredQueuedOrder>('outbox', key);
  if (existing === null) {
    return;
  }

  const archived: ArchivedSyncProblem = {
    key,
    business_id: businessId,
    order: withoutKey(existing),
    archived_at: new Date().toISOString(),
    note,
  };
  await putOfflineRecord('sync_problems', archived);
  await deleteOfflineRecord('outbox', key);
  notifyOutboxChanged();
}

export async function lookupOfficialReceipt(
  businessId: string,
  localReceipt: string,
): Promise<string | null> {
  const mapping = await getOfflineRecord<ReceiptMapping>(
    'receipts',
    `${businessId}:${localReceipt}`,
  );
  return mapping?.official_receipt ?? null;
}

async function markFailed(queued: QueuedOrder, message: string): Promise<QueuedOrder> {
  const failed: StoredQueuedOrder = {
    ...queued,
    key: outboxKey(queued.business_id, queued.id),
    status: 'failed',
    attempts: queued.attempts + 1,
    next_attempt_at: null,
    last_error: message,
  };
  await putOfflineRecord('outbox', failed);
  notifyOutboxChanged();
  return withoutKey(failed);
}

async function scheduleRetry(queued: QueuedOrder, message: string): Promise<QueuedOrder> {
  const attempts = queued.attempts + 1;
  const retrying: StoredQueuedOrder = {
    ...queued,
    key: outboxKey(queued.business_id, queued.id),
    status: 'pending',
    attempts,
    next_attempt_at: new Date(Date.now() + backoffDelay(attempts)).toISOString(),
    last_error: message,
  };
  await putOfflineRecord('outbox', retrying);
  notifyOutboxChanged();
  return withoutKey(retrying);
}

let activeFlush: Promise<OutboxFlushResult> | null = null;
let activeBusinessId: string | null = null;

export function flushOutbox(
  businessId: string,
  options: OutboxFlushOptions = {},
): Promise<OutboxFlushResult> {
  if (activeFlush !== null && activeBusinessId === businessId) {
    return activeFlush;
  }

  activeBusinessId = businessId;
  activeFlush = (async () => {
    const synced: SyncedQueuedSale[] = [];
    const failed: QueuedOrder[] = [];
    const retrying: QueuedOrder[] = [];
    let offline = false;
    const queue = await readOutbox(businessId);

    for (const queued of queue) {
      if (queued.status !== 'pending') {
        continue;
      }
      if (
        options.force !== true &&
        queued.next_attempt_at !== null &&
        Date.parse(queued.next_attempt_at) > Date.now()
      ) {
        continue;
      }

      try {
        const result = await apiFetch<SyncOrderResult>('/orders/sync', {
          method: 'POST',
          body: queued.input,
        });
        if (result.order.status !== 'paid') {
          failed.push(
            await markFailed(
              queued,
              `Server saved ${result.order.receipt_no ?? 'the order'} but it still needs payment.`,
            ),
          );
          continue;
        }

        await putOfflineRecord<ReceiptMapping>('receipts', {
          key: `${businessId}:${queued.local_receipt}`,
          business_id: businessId,
          order_id: result.order.id,
          local_receipt: queued.local_receipt,
          official_receipt: result.order.receipt_no,
          synced_at: new Date().toISOString(),
        });
        await deleteOfflineRecord('outbox', outboxKey(businessId, queued.id));
        notifyOutboxChanged();
        synced.push({ local_receipt: queued.local_receipt, result });
      } catch (error) {
        if (isNetworkError(error)) {
          offline = true;
          break;
        }
        if (isTransient(error)) {
          retrying.push(await scheduleRetry(queued, describeError(error)));
          break;
        }
        failed.push(await markFailed(queued, describeError(error)));
      }
    }

    notifyOutboxSynced(businessId, synced);
    return { synced, failed, retrying, offline };
  })().finally(() => {
    activeFlush = null;
    activeBusinessId = null;
  });

  return activeFlush;
}
