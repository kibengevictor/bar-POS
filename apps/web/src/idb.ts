export type OfflineStore = 'outbox' | 'receipts' | 'sync_problems' | 'cache';

const DB_NAME = 'barpos-offline';
const DB_VERSION = 1;

let databasePromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (!('indexedDB' in window)) {
    return Promise.reject(new Error('This browser does not support IndexedDB.'));
  }

  databasePromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains('outbox')) {
        const outbox = database.createObjectStore('outbox', { keyPath: 'key' });
        outbox.createIndex('business_id', 'business_id');
      }
      if (!database.objectStoreNames.contains('receipts')) {
        const receipts = database.createObjectStore('receipts', { keyPath: 'key' });
        receipts.createIndex('business_id', 'business_id');
      }
      if (!database.objectStoreNames.contains('sync_problems')) {
        const problems = database.createObjectStore('sync_problems', { keyPath: 'key' });
        problems.createIndex('business_id', 'business_id');
      }
      if (!database.objectStoreNames.contains('cache')) {
        database.createObjectStore('cache', { keyPath: 'key' });
      }
    };

    request.onerror = () => {
      databasePromise = null;
      reject(request.error ?? new Error('Could not open the offline database.'));
    };
    request.onblocked = () => {
      reject(new Error('The offline database is blocked by another tab. Close it and try again.'));
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        databasePromise = null;
      };
      resolve(database);
    };
  });

  return databasePromise;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('The offline database request failed.'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('The offline database transaction failed.'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('The offline database transaction was aborted.'));
  });
}

export async function getAllForBusiness<T>(
  storeName: OfflineStore,
  businessId: string,
): Promise<T[]> {
  const database = await openDatabase();
  const transaction = database.transaction(storeName, 'readonly');
  const index = transaction.objectStore(storeName).index('business_id');
  return requestResult(index.getAll(businessId)) as Promise<T[]>;
}

export async function getOfflineRecord<T>(storeName: OfflineStore, key: string): Promise<T | null> {
  const database = await openDatabase();
  const transaction = database.transaction(storeName, 'readonly');
  const result = await requestResult(transaction.objectStore(storeName).get(key));
  return (result as T | undefined) ?? null;
}

export async function putOfflineRecord<T extends { key: string }>(
  storeName: OfflineStore,
  value: T,
): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction(storeName, 'readwrite');
  transaction.objectStore(storeName).put(value);
  await transactionDone(transaction);
}

export async function deleteOfflineRecord(storeName: OfflineStore, key: string): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction(storeName, 'readwrite');
  transaction.objectStore(storeName).delete(key);
  await transactionDone(transaction);
}
