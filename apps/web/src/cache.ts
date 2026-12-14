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

export function writeCache<T>(key: string, value: T): void {
  window.localStorage.setItem(key, JSON.stringify(value));
}

export function removeCache(key: string): void {
  window.localStorage.removeItem(key);
}

export const CACHE_KEYS = {
  user: 'barpos.user',
  catalog: (businessId: string) => `barpos.catalog.${businessId}`,
  registers: (businessId: string) => `barpos.registers.${businessId}`,
  session: (businessId: string, registerId: string) => `barpos.session.${businessId}.${registerId}`,
} as const;
