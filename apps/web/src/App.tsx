import type { CatalogResponse } from '@barpos/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { apiFetch, describeError } from './api';
import { useAuth, type SessionUser } from './auth';
import { CACHE_KEYS, readCache, writeCache } from './cache';
import { CategoriesScreen } from './screens/CategoriesScreen';
import { LoginPage } from './screens/LoginPage';
import { PaymentMethodsScreen } from './screens/PaymentMethodsScreen';
import { ProductsScreen } from './screens/ProductsScreen';
import { RefundsScreen } from './screens/RefundsScreen';
import { ReportsScreen } from './screens/ReportsScreen';
import { RegisterScreen } from './screens/RegisterScreen';
import { SaleScreen } from './screens/SaleScreen';
import { StockScreen } from './screens/StockScreen';
import { TablesScreen } from './screens/TablesScreen';
import {
  applyServiceWorkerUpdate,
  getServiceWorkerUpdateSnapshot,
  subscribeServiceWorkerUpdate,
} from './sw-update';
import { countOutbox, useOfflineSync, useOnlineStatus, useOutbox } from './useOutbox';
import { EmptyState, ErrorBanner } from './ui';

const SECTIONS = [
  'sell',
  'refunds',
  'register',
  'products',
  'categories',
  'payment-methods',
  'tables',
  'stock',
  'reports',
] as const;
type Section = (typeof SECTIONS)[number];

const NAV_ITEMS: ReadonlyArray<{ id: Section; label: string; managerOnly?: boolean }> = [
  { id: 'sell', label: 'Sell' },
  { id: 'refunds', label: 'Refunds', managerOnly: true },
  { id: 'register', label: 'Register and cash' },
  { id: 'products', label: 'Products' },
  { id: 'categories', label: 'Categories' },
  { id: 'payment-methods', label: 'Payment methods' },
  { id: 'tables', label: 'Tables' },
  { id: 'stock', label: 'Stock and recipes', managerOnly: true },
  { id: 'reports', label: 'Reports', managerOnly: true },
];

function isSection(value: string): value is Section {
  return (SECTIONS as readonly string[]).includes(value);
}

function readSection(): Section {
  const hash = window.location.hash.replace(/^#/, '');
  return isSection(hash) ? hash : 'sell';
}

export function App(): ReactNode {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="splash">
        <div className="spinner" />
        <p>Loading back office...</p>
      </div>
    );
  }

  if (user === null) {
    return <LoginPage />;
  }

  return <BackOfficeShell user={user} />;
}

function BackOfficeShell({ user }: { user: SessionUser }): ReactNode {
  const { logout } = useAuth();
  const queryClient = useQueryClient();
  const [section, setSection] = useState<Section>(readSection);
  const online = useOnlineStatus();
  const outboxQuery = useOutbox(user.business_id);
  const outbox = countOutbox(outboxQuery.data);
  const updateReady = useSyncExternalStore(
    subscribeServiceWorkerUpdate,
    getServiceWorkerUpdateSnapshot,
    () => false,
  );
  useOfflineSync(user.business_id);

  useEffect(() => {
    function syncSection(): void {
      setSection(readSection());
    }
    window.addEventListener('hashchange', syncSection);
    return () => window.removeEventListener('hashchange', syncSection);
  }, []);

  const catalogCacheKey = CACHE_KEYS.catalog(user.business_id);
  const [cachedCatalog] = useState(() =>
    readCache<CatalogResponse>(CACHE_KEYS.catalog(user.business_id)),
  );
  const catalogQuery = useQuery({
    queryKey: ['catalog', user.business_id],
    queryFn: () => apiFetch<CatalogResponse>('/catalog?since=0'),
    initialData: cachedCatalog ?? undefined,
    staleTime: 15_000,
  });

  useEffect(() => {
    if (catalogQuery.data !== undefined) {
      writeCache(catalogCacheKey, catalogQuery.data);
    }
  }, [catalogCacheKey, catalogQuery.data]);

  function navigate(next: Section): void {
    window.location.hash = next;
    setSection(next);
  }

  function reloadData(): void {
    void queryClient.invalidateQueries();
  }

  function reloadForUpdate(): void {
    const warning =
      outbox.total > 0
        ? `${outbox.total} sale(s) are still queued on this device. Reload now?`
        : 'Reload to use the new version of the app?';
    if (window.confirm(warning)) {
      applyServiceWorkerUpdate();
    }
  }

  const canManage = user.role !== 'cashier';
  const catalog = catalogQuery.data;
  const navItems = NAV_ITEMS.filter((item) => item.managerOnly !== true || canManage);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark brand-mark-small" aria-hidden="true">
            BP
          </div>
          <div>
            <strong>{catalog?.settings.name ?? 'Bar POS'}</strong>
            <span>Back office</span>
          </div>
        </div>

        <nav className="nav" aria-label="Back office sections">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={section === item.id ? 'nav-item nav-item-active' : 'nav-item'}
              onClick={() => navigate(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          {catalog === undefined ? null : (
            <span className="muted">Catalogue v{catalog.version}</span>
          )}
        </div>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <div className="topbar-user">
            <strong>{user.name}</strong>
            <span className="muted">
              @{user.username} · <span className="capitalize">{user.role}</span>
            </span>
          </div>
          <div className="topbar-actions">
            <div
              className={
                online ? 'sync-status sync-status-online' : 'sync-status sync-status-offline'
              }
              title={
                outboxQuery.isError
                  ? 'The local queue could not be read.'
                  : 'Sales are saved locally before they sync.'
              }
            >
              <span className="sync-dot" aria-hidden="true" />
              <span>{online ? 'Online' : 'Offline'}</span>
              <span className="sync-divider">·</span>
              <span>
                {outboxQuery.isError
                  ? 'Queue unavailable'
                  : outbox.failed > 0
                    ? `${outbox.failed} sync problem${outbox.failed === 1 ? '' : 's'}`
                    : outbox.total > 0
                      ? `${outbox.total} queued`
                      : 'All sales synced'}
              </span>
            </div>
            <button type="button" className="button button-small" onClick={reloadData}>
              Reload data
            </button>
            {updateReady ? (
              <button type="button" className="button button-small" onClick={reloadForUpdate}>
                Reload update
              </button>
            ) : null}
            <button type="button" className="button button-small" onClick={() => void logout()}>
              Sign out
            </button>
          </div>
        </header>

        <main className="main">
          {canManage ? null : (
            <div className="alert alert-info">
              Signed in as a cashier. Catalogue changes are read-only.
            </div>
          )}

          {catalogQuery.isLoading ? (
            <div className="loading-panel">
              <div className="spinner" />
              <p>Loading catalogue...</p>
            </div>
          ) : catalogQuery.isError && catalog === undefined ? (
            <div className="stack">
              <ErrorBanner message={describeError(catalogQuery.error)} />
              <button type="button" className="button" onClick={() => void catalogQuery.refetch()}>
                Try again
              </button>
            </div>
          ) : catalog === undefined ? null : (
            <>
              {catalogQuery.isError ? (
                <div className="alert alert-info">
                  Showing the cached catalogue while the server is unreachable.
                </div>
              ) : null}
              {section === 'sell' ? <SaleScreen catalog={catalog} /> : null}
              {section === 'refunds' ? (
                canManage ? (
                  <RefundsScreen catalog={catalog} />
                ) : (
                  <EmptyState>Refunds are available to managers and owners.</EmptyState>
                )
              ) : null}
              {section === 'register' ? <RegisterScreen catalog={catalog} /> : null}
              {section === 'products' ? (
                <ProductsScreen catalog={catalog} canManage={canManage} />
              ) : null}
              {section === 'categories' ? (
                <CategoriesScreen catalog={catalog} canManage={canManage} />
              ) : null}
              {section === 'payment-methods' ? (
                <PaymentMethodsScreen catalog={catalog} canManage={canManage} />
              ) : null}
              {section === 'tables' ? (
                <TablesScreen catalog={catalog} canManage={canManage} />
              ) : null}
              {section === 'stock' ? (
                canManage ? (
                  <StockScreen catalog={catalog} />
                ) : (
                  <EmptyState>Stock and recipes are available to managers and owners.</EmptyState>
                )
              ) : null}
              {section === 'reports' ? (
                canManage ? (
                  <ReportsScreen />
                ) : (
                  <EmptyState>Reports are available to managers and owners.</EmptyState>
                )
              ) : null}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
