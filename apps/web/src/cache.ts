import { deleteOfflineRecord, getOfflineRecord, putOfflineRecord } from './idb';

interface IndexedCacheRecord<T> {
  key: string;
  value: T;
  updated_at: string;
}

export function readCache<T>(key: string): T | null {
  const raw = window.localStorage.getItem(key);
  if (raw === null) {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    window.localStorage.removeItem(key);
    return null;
  }
}

export async function readCacheAsync<T>(key: string): Promise<T | null> {
  const local = readCache<T>(key);
  if (local !== null) {
    return local;
  }
  try {
    const record = await getOfflineRecord<IndexedCacheRecord<T>>('cache', key);
    if (record === null) {
      return null;
    }
    window.localStorage.setItem(key, JSON.stringify(record.value));
    return record.value;
  } catch {
    return null;
  }
}

export function writeCache<T>(key: string, value: T): void {
  window.localStorage.setItem(key, JSON.stringify(value));
  void putOfflineRecord<IndexedCacheRecord<T>>('cache', {
    key,
    value,
    updated_at: new Date().toISOString(),
  }).catch(() => undefined);
}

export function removeCache(key: string): void {
  window.localStorage.removeItem(key);
  void deleteOfflineRecord('cache', key).catch(() => undefined);
}

export const CACHE_KEYS = {
  user: 'barpos.user',
  catalog: (businessId: string) => `barpos.catalog.${businessId}`,
  registers: (businessId: string) => `barpos.registers.${businessId}`,
  session: (businessId: string, registerId: string) => `barpos.session.${businessId}.${registerId}`,
  openOrders: (businessId: string, sessionId: string) =>
    `barpos.open-orders.${businessId}.${sessionId}`,
} as const;
