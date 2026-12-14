import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { flushOutbox, readOutbox, type QueuedOrder } from './offline';

export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() => window.navigator.onLine);

  useEffect(() => {
    function handleOnline(): void {
      setOnline(true);
    }
    function handleOffline(): void {
      setOnline(false);
    }
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return online;
}

export function useOutbox(businessId: string) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['outbox', businessId],
    queryFn: () => readOutbox(businessId),
    enabled: businessId.length > 0,
    staleTime: 5_000,
  });

  useEffect(() => {
    if (businessId.length === 0) {
      return;
    }
    function refresh(): void {
      void queryClient.invalidateQueries({ queryKey: ['outbox', businessId] });
    }
    window.addEventListener('barpos:outbox', refresh);
    window.addEventListener('online', refresh);
    return () => {
      window.removeEventListener('barpos:outbox', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [businessId, queryClient]);

  return query;
}

export interface OutboxCounts {
  waiting: number;
  failed: number;
  total: number;
}

export function countOutbox(orders: QueuedOrder[] | undefined): OutboxCounts {
  const current = orders ?? [];
  const failed = current.filter((order) => order.status === 'failed').length;
  return {
    waiting: current.length - failed,
    failed,
    total: current.length,
  };
}

export function useOfflineSync(businessId: string): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (businessId.length === 0) {
      return;
    }
    let running = false;

    async function sync(): Promise<void> {
      if (running || !window.navigator.onLine) {
        return;
      }
      running = true;
      try {
        const result = await flushOutbox(businessId);
        if (result.synced.length > 0) {
          void queryClient.invalidateQueries({ queryKey: ['catalog'] });
          void queryClient.invalidateQueries({ queryKey: ['orders-open'] });
          void queryClient.invalidateQueries({ queryKey: ['session-current'] });
          void queryClient.invalidateQueries({ queryKey: ['session-preview'] });
          void queryClient.invalidateQueries({ queryKey: ['reports'] });
        }
      } catch {
        // The queue remains in IndexedDB and the next retry will try again.
      } finally {
        running = false;
      }
    }

    void sync();
    function handleOnline(): void {
      void sync();
    }
    window.addEventListener('online', handleOnline);
    const timer = window.setInterval(() => {
      void sync();
    }, 30_000);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.clearInterval(timer);
    };
  }, [businessId, queryClient]);
}
