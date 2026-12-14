import type { SyncOrderInput, SyncOrderResult } from '@barpos/shared';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type OfflineModule = typeof import('./offline');

let offline: OfflineModule;
let local: Storage;
let dispatched: Event[];

function makeInput(orderId: string): SyncOrderInput {
  return {
    order: {
      id: orderId,
      session_id: 'session-1',
      table_id: null,
      tab_name: null,
      note: null,
      lines: [],
    },
    payments: [],
  } as unknown as SyncOrderInput;
}

function syncResult(orderId: string, receiptNo: string): SyncOrderResult {
  return {
    order: {
      id: orderId,
      status: 'paid',
      receipt_no: receiptNo,
    },
  } as unknown as SyncOrderResult;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, String(value));
    },
  };
}

beforeEach(async () => {
  vi.resetModules();
  local = makeStorage();
  dispatched = [];
  const fakeWindow = {
    indexedDB: new IDBFactory(),
    localStorage: local,
    dispatchEvent: (event: Event) => {
      dispatched.push(event);
      return true;
    },
  } as unknown as Window & typeof globalThis;
  vi.stubGlobal('window', fakeWindow);
  vi.stubGlobal('navigator', { onLine: true });
  offline = await import('./offline');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('offline outbox', () => {
  it('keeps a queued sale when the network is down', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );

    const queued = await offline.enqueuePaidOrder('biz', 'reg1', makeInput('order-1'), 5000, 1);
    const result = await offline.flushOutbox('biz');
    const queue = await offline.readOutbox('biz');

    expect(queued.local_receipt).toBe('L-REG1-0001');
    expect(result.offline).toBe(true);
    expect(result.synced).toHaveLength(0);
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ id: 'order-1', status: 'pending', attempts: 0 });
  });

  it('syncs in queue order and stores the official receipt mapping', async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as SyncOrderInput;
        requests.push(body.order.id);
        return jsonResponse(syncResult(body.order.id, `R-${body.order.id}`));
      }),
    );

    await offline.enqueuePaidOrder('biz', 'reg1', makeInput('order-1'), 1000, 1);
    await offline.enqueuePaidOrder('biz', 'reg1', makeInput('order-2'), 2000, 1);
    const result = await offline.flushOutbox('biz');

    expect(requests).toEqual(['order-1', 'order-2']);
    expect(result.synced.map((sale) => sale.local_receipt)).toEqual(['L-REG1-0001', 'L-REG1-0002']);
    expect(await offline.readOutbox('biz')).toHaveLength(0);
    expect(await offline.lookupOfficialReceipt('biz', 'L-REG1-0001')).toBe('R-order-1');
    expect(await offline.lookupOfficialReceipt('biz', 'L-REG1-0002')).toBe('R-order-2');
  });

  it('backs off after a temporary server error and retries later', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'INTERNAL', message: 'Try later' } }, 503),
      )
      .mockResolvedValueOnce(jsonResponse(syncResult('order-1', 'R-0001')));
    vi.stubGlobal('fetch', fetchMock);

    await offline.enqueuePaidOrder('biz', 'reg1', makeInput('order-1'), 5000, 1);
    const first = await offline.flushOutbox('biz');
    const afterFirst = await offline.readOutbox('biz');

    expect(first.retrying).toHaveLength(1);
    expect(first.failed).toHaveLength(0);
    expect(afterFirst[0]?.status).toBe('pending');
    expect(afterFirst[0]?.attempts).toBe(1);
    expect(afterFirst[0]?.next_attempt_at).not.toBeNull();

    await offline.flushOutbox('biz');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await offline.retryQueuedOrder('biz', 'order-1');
    const retried = await offline.flushOutbox('biz', { force: true });
    expect(retried.synced).toHaveLength(1);
    expect(await offline.readOutbox('biz')).toHaveLength(0);
  });

  it('keeps rejected sales as reviewable sync problems', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ error: { code: 'VALIDATION', message: 'Session was force-closed' } }, 400),
      ),
    );

    await offline.enqueuePaidOrder('biz', 'reg1', makeInput('order-1'), 5000, 1);
    const result = await offline.flushOutbox('biz');
    const queue = await offline.readOutbox('biz');

    expect(result.failed).toHaveLength(1);
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      status: 'failed',
      last_error: 'Session was force-closed',
    });

    await offline.archiveQueuedOrder('biz', 'order-1', 'Handled by the manager');
    expect(await offline.readOutbox('biz')).toHaveLength(0);
    expect(dispatched.some((event) => event.type === 'barpos:outbox')).toBe(true);
  });

  it('migrates the earlier localStorage outbox into IndexedDB', async () => {
    const legacy = {
      id: 'legacy-1',
      business_id: 'biz',
      local_receipt: 'L-OLD-0001',
      queued_at: '2026-12-14T10:00:00.000Z',
      status: 'pending',
      attempts: 0,
      last_error: null,
      total: 5000,
      line_count: 1,
      input: makeInput('legacy-1'),
    };
    local.setItem('barpos.outbox.biz', JSON.stringify([legacy]));

    const queue = await offline.readOutbox('biz');

    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      id: 'legacy-1',
      status: 'pending',
      next_attempt_at: null,
    });
    expect(local.getItem('barpos.outbox.biz')).toBeNull();
  });
});
