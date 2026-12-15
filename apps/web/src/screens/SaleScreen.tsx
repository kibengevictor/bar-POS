import {
  calcLine,
  formatUgx,
  sumUgx,
  type CatalogProduct,
  type CatalogResponse,
  type MergeOrdersResult,
  type MoveOrderResult,
  type OpenOrdersResult,
  type OrderLineSummary,
  type OrderSummary,
  type RegisterSummary,
  type SessionSummary,
  type SplitOrderResult,
  type SyncOrderInput,
  type SyncOrderResult,
  type VoidOrderLineResult,
} from '@barpos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { apiFetch, describeError, isNetworkError } from '../api';
import { useAuth } from '../auth';
import { CACHE_KEYS, readCache, writeCache } from '../cache';
import { nullableText, wholeNumberOrNull } from '../forms';
import {
  archiveQueuedOrder,
  enqueuePaidOrder,
  flushOutbox,
  retryQueuedOrder,
  type QueuedOrder,
  type SyncedQueuedSale,
} from '../offline';
import {
  openCashDrawer,
  orderHasCashPayment,
  printReceiptToAgent,
  readPrintAgentSettings,
} from '../printAgent';
import { buildOrderPrintJob } from '../printing';
import { countOutbox, useOnlineStatus, useOutbox } from '../useOutbox';
import { EmptyState, ErrorBanner, PageHeader } from '../ui';

const REGISTER_KEY = 'barpos.registerId';
const NONE_TABLE = '';

interface CartLine {
  id: string;
  productId: string;
  name: string;
  unitPrice: number;
  taxRateBp: number;
  qty: number;
  discountBp: number;
  note: string;
}

interface TenderLine {
  id: string;
  methodId: string;
  amount: string;
  reference: string;
}

type SyncMutationResult =
  { kind: 'server'; result: SyncOrderResult } | { kind: 'queued'; queued: QueuedOrder };

function newId(): string {
  return crypto.randomUUID();
}

function moneyInput(value: number): string {
  return value === 0 ? '' : String(value);
}

function orderLabel(order: OrderSummary): string {
  return order.tab_name ?? order.table_name ?? order.receipt_no ?? 'Walk-in';
}

function lineFromOrder(line: OrderLineSummary): CartLine {
  return {
    id: line.id,
    productId: line.product_id,
    name: line.name_snapshot,
    unitPrice: line.unit_price,
    taxRateBp: line.tax_rate_bp,
    qty: line.qty,
    discountBp: line.discount_bp,
    note: line.note ?? '',
  };
}

function cartMath(lines: CartLine[]): { total: number; taxTotal: number; discountTotal: number } {
  let total = 0;
  let taxTotal = 0;
  let discountTotal = 0;
  for (const line of lines) {
    const result = calcLine({
      unitPrice: line.unitPrice,
      qty: line.qty,
      discountBp: line.discountBp,
      taxRateBp: line.taxRateBp,
    });
    total = sumUgx([total, result.lineTotal]);
    taxTotal = sumUgx([taxTotal, result.lineTax]);
    discountTotal = sumUgx([discountTotal, line.unitPrice * line.qty - result.lineTotal]);
  }
  return { total, taxTotal, discountTotal };
}

export function SaleScreen({ catalog }: { catalog: CatalogResponse }): ReactNode {
  const { user } = useAuth();
  const businessId = user?.business_id ?? '';
  const queryClient = useQueryClient();
  const online = useOnlineStatus();
  const outboxQuery = useOutbox(businessId);
  const queue = outboxQuery.data ?? [];
  const queueCounts = countOutbox(outboxQuery.data);
  const [syncingQueue, setSyncingQueue] = useState(false);
  const [receiptQueued, setReceiptQueued] = useState(false);
  const [registerId, setRegisterId] = useState(
    () => window.localStorage.getItem(REGISTER_KEY) ?? '',
  );
  const [categoryId, setCategoryId] = useState('all');
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [orderVersion, setOrderVersion] = useState<number | undefined>(undefined);
  const [serverLineIds, setServerLineIds] = useState<Set<string>>(() => new Set());
  const [actionBusy, setActionBusy] = useState(false);
  const [existingPaidTotal, setExistingPaidTotal] = useState(0);
  const [locked, setLocked] = useState(false);
  const [tableId, setTableId] = useState(NONE_TABLE);
  const [tabName, setTabName] = useState('');
  const [note, setNote] = useState('');
  const [paymentsOpen, setPaymentsOpen] = useState(false);
  const [tenders, setTenders] = useState<TenderLine[]>([]);
  const [receipt, setReceipt] = useState<OrderSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [printerBusy, setPrinterBusy] = useState(false);

  const registersCacheKey = CACHE_KEYS.registers(businessId);
  const registersQuery = useQuery({
    queryKey: ['registers', businessId],
    queryFn: () => apiFetch<{ registers: RegisterSummary[] }>('/registers'),
    initialData: () =>
      businessId.length === 0
        ? undefined
        : (readCache<{ registers: RegisterSummary[] }>(registersCacheKey) ?? undefined),
  });

  const registers = registersQuery.data?.registers ?? [];
  const activeRegisters = registers.filter((register) => register.active);

  useEffect(() => {
    if (registersQuery.data !== undefined && businessId.length > 0) {
      writeCache(registersCacheKey, registersQuery.data);
    }
  }, [businessId.length, registersCacheKey, registersQuery.data]);

  useEffect(() => {
    const data = registersQuery.data;
    if (data === undefined) {
      return;
    }
    const current = data.registers.find((register) => register.id === registerId);
    if (current?.active === true) {
      return;
    }
    const first = data.registers.find((register) => register.active);
    if (first !== undefined) {
      setRegisterId(first.id);
      window.localStorage.setItem(REGISTER_KEY, first.id);
    }
  }, [registerId, registersQuery.data]);

  const sessionCacheKey = CACHE_KEYS.session(businessId, registerId);
  const sessionQuery = useQuery({
    queryKey: ['session-current', registerId],
    queryFn: () =>
      apiFetch<{ session: SessionSummary | null }>(
        `/sessions/current?register_id=${encodeURIComponent(registerId)}`,
      ),
    initialData: () =>
      businessId.length === 0 || registerId.length === 0
        ? undefined
        : (readCache<{ session: SessionSummary | null }>(sessionCacheKey) ?? undefined),
    enabled: registerId.length > 0,
  });

  useEffect(() => {
    if (sessionQuery.data !== undefined && businessId.length > 0 && registerId.length > 0) {
      writeCache(sessionCacheKey, sessionQuery.data);
    }
  }, [businessId.length, registerId, sessionCacheKey, sessionQuery.data]);

  const session = sessionQuery.data?.session ?? null;

  const openOrdersCacheKey =
    businessId.length > 0 && session !== null ? CACHE_KEYS.openOrders(businessId, session.id) : '';
  const openOrdersQuery = useQuery({
    queryKey: ['orders-open', session?.id],
    queryFn: () =>
      apiFetch<OpenOrdersResult>(`/orders/open?session_id=${encodeURIComponent(session!.id)}`),
    initialData: () => {
      if (businessId.length === 0 || session === null) {
        return undefined;
      }
      return (
        readCache<OpenOrdersResult>(CACHE_KEYS.openOrders(businessId, session.id)) ?? undefined
      );
    },
    enabled: session !== null && session.status === 'open',
  });
  const openOrders = openOrdersQuery.data?.orders ?? [];

  useEffect(() => {
    if (openOrdersQuery.data !== undefined && openOrdersCacheKey.length > 0) {
      writeCache(openOrdersCacheKey, openOrdersQuery.data);
    }
  }, [openOrdersCacheKey, openOrdersQuery.data]);

  const receiptRef = useRef<{ order: OrderSummary | null; queued: boolean }>({
    order: null,
    queued: false,
  });
  const autoPrintedReceipt = useRef<string | null>(null);
  const autoDrawerReceipt = useRef<string | null>(null);
  useEffect(() => {
    receiptRef.current = { order: receipt, queued: receiptQueued };
  }, [receipt, receiptQueued]);

  useEffect(() => {
    if (receipt === null) {
      return;
    }
    const settings = readPrintAgentSettings();
    if (!settings.enabled) {
      return;
    }

    if (settings.auto_print && autoPrintedReceipt.current !== receipt.id) {
      autoPrintedReceipt.current = receipt.id;
      void printReceiptToAgent(
        buildOrderPrintJob(receipt, catalog.settings, { queued: receiptQueued }),
        settings,
      ).catch((printError: unknown) => {
        setError(
          printError instanceof Error ? printError.message : 'The receipt could not be printed.',
        );
      });
    }

    if (
      settings.open_drawer &&
      autoDrawerReceipt.current !== receipt.id &&
      orderHasCashPayment(receipt)
    ) {
      autoDrawerReceipt.current = receipt.id;
      void openCashDrawer('cash_sale', receipt.receipt_no, settings).catch(
        (drawerError: unknown) => {
          setError(
            drawerError instanceof Error
              ? drawerError.message
              : 'The cash drawer could not be opened.',
          );
        },
      );
    }
  }, [catalog.settings, receipt, receiptQueued]);

  async function flushQueue(force = false): Promise<void> {
    if (user === null || syncingQueue) {
      return;
    }
    setSyncingQueue(true);
    try {
      const result = await flushOutbox(user.business_id, { force });
      if (result.synced.length > 0) {
        void queryClient.invalidateQueries({ queryKey: ['orders-open', session?.id] });
        void queryClient.invalidateQueries({ queryKey: ['session-preview', session?.id] });
      }
      if (result.offline) {
        setNotice('Still offline. Paid sales stay queued on this device.');
      } else if (result.retrying.length > 0) {
        setNotice('The server is unavailable. Queued sales will retry automatically.');
      } else if (result.failed.length > 0) {
        setNotice(`${result.failed.length} queued sale(s) need manager review.`);
      }
    } catch (flushError) {
      setError(describeError(flushError));
    } finally {
      setSyncingQueue(false);
    }
  }

  async function retryProblem(orderId: string): Promise<void> {
    if (user === null) {
      return;
    }
    try {
      await retryQueuedOrder(user.business_id, orderId);
      await flushQueue(true);
    } catch (retryError) {
      setError(describeError(retryError));
    }
  }

  async function archiveProblem(queued: QueuedOrder): Promise<void> {
    if (user === null) {
      return;
    }
    const note = window.prompt(
      `Archive queued receipt ${queued.local_receipt}. Describe how this sale was handled.`,
    );
    if (note === null) {
      return;
    }
    if (note.trim().length === 0) {
      setError('A note is required before archiving a sync problem.');
      return;
    }
    try {
      await archiveQueuedOrder(user.business_id, queued.id, note.trim());
      setError(null);
      setNotice(`${queued.local_receipt} archived from the sync problems list.`);
    } catch (archiveError) {
      setError(describeError(archiveError));
    }
  }

  useEffect(() => {
    if (businessId.length === 0) {
      return;
    }
    function handleSynced(event: Event): void {
      const detail = (event as CustomEvent<{ businessId: string; sales: SyncedQueuedSale[] }>)
        .detail;
      if (detail.businessId !== businessId || detail.sales.length === 0) {
        return;
      }
      const active = receiptRef.current;
      const official = detail.sales.find((item) => item.result.order.id === active.order?.id);
      if (active.queued && official !== undefined) {
        setReceipt(official.result.order);
        setReceiptQueued(false);
        setNotice(
          `${official.local_receipt} synced as official receipt ${
            official.result.order.receipt_no ?? official.result.order.id
          }.`,
        );
        return;
      }
      setNotice(`${detail.sales.length} queued sale(s) synced to the server.`);
    }
    window.addEventListener('barpos:outbox-synced', handleSynced);
    return () => window.removeEventListener('barpos:outbox-synced', handleSynced);
  }, [businessId]);

  const products = catalog.products.filter((product) => product.active);
  const categories = catalog.categories.filter((category) => category.active);
  const filteredProducts = products.filter((product) => {
    if (categoryId !== 'all' && product.category_id !== categoryId) {
      return false;
    }
    const needle = search.trim().toLowerCase();
    if (needle.length === 0) {
      return true;
    }
    return (
      product.name.toLowerCase().includes(needle) ||
      (product.barcode ?? '').toLowerCase().includes(needle)
    );
  });

  const methods = catalog.payment_methods.filter((method) => method.active);
  const cashMethod = methods.find((method) => method.is_cash) ?? methods[0] ?? null;
  const canMoveOrders = user?.role === 'manager' || user?.role === 'owner';
  const tables = catalog.tables.filter((table) => table.active);
  const totals = useMemo(() => cartMath(cart), [cart]);
  const amountDue = Math.max(0, totals.total - existingPaidTotal);
  const tenderTotal = tenders.reduce((sum, tender) => {
    const amount = wholeNumberOrNull(tender.amount);
    return sum + (amount ?? 0);
  }, 0);
  const liveChange = Math.max(0, tenderTotal - amountDue);

  const sync = useMutation({
    mutationFn: async (payload: { withPayments: boolean }): Promise<SyncMutationResult> => {
      const input: SyncOrderInput = {
        order: {
          id: orderId ?? newId(),
          session_id: session!.id,
          table_id: tableId === NONE_TABLE ? null : tableId,
          tab_name: nullableText(tabName),
          note: nullableText(note),
          ...(orderVersion === undefined ? {} : { version: orderVersion }),
          lines: cart.map((line) => ({
            id: line.id,
            product_id: line.productId,
            qty: line.qty,
            discount_bp: line.discountBp,
            note: nullableText(line.note),
          })),
        },
        payments: payload.withPayments
          ? tenders
              .map((tender) => {
                const amount = wholeNumberOrNull(tender.amount);
                if (amount === null || amount <= 0) {
                  return null;
                }
                return {
                  id: tender.id,
                  payment_method_id: tender.methodId,
                  amount,
                  reference: nullableText(tender.reference),
                };
              })
              .filter((payment): payment is NonNullable<typeof payment> => payment !== null)
          : [],
      };

      try {
        const result = await apiFetch<SyncOrderResult>('/orders/sync', {
          method: 'POST',
          body: input,
        });
        return { kind: 'server', result };
      } catch (error) {
        if (
          payload.withPayments &&
          user !== null &&
          existingPaidTotal === 0 &&
          tenderTotal >= totals.total &&
          isNetworkError(error)
        ) {
          const queued = await enqueuePaidOrder(
            user.business_id,
            registerId,
            input,
            totals.total,
            cart.length,
          );
          return { kind: 'queued', queued };
        }
        throw error;
      }
    },
    onSuccess: (result, variables) => {
      if (result.kind === 'queued') {
        if (user === null || session === null) {
          return;
        }
        const queued = result.queued;
        const createdAt = queued.queued_at;
        const table = tables.find((item) => item.id === tableId);
        const local: OrderSummary = {
          id: queued.id,
          business_id: user.business_id,
          session_id: session.id,
          session_number: session.number,
          register_id: registerId,
          register_name:
            registers.find((register) => register.id === registerId)?.name ?? 'Register',
          receipt_no: queued.local_receipt,
          status: 'paid',
          table_id: tableId === NONE_TABLE ? null : tableId,
          table_name: table?.name ?? null,
          tab_name: nullableText(tabName),
          note: nullableText(note),
          total: totals.total,
          tax_total: totals.taxTotal,
          discount_total: totals.discountTotal,
          paid_total: totals.total,
          change_total: liveChange,
          refund_of_order_id: null,
          created_by: user.id,
          created_by_name: user.name,
          paid_by: user.id,
          paid_by_name: user.name,
          created_at: createdAt,
          paid_at: createdAt,
          cancelled_at: null,
          cancel_reason: null,
          version: 1,
          lines: cart.map((line) => {
            const calculated = calcLine({
              unitPrice: line.unitPrice,
              qty: line.qty,
              discountBp: line.discountBp,
              taxRateBp: line.taxRateBp,
            });
            return {
              id: line.id,
              order_id: queued.id,
              product_id: line.productId,
              name_snapshot: line.name,
              unit_price: line.unitPrice,
              qty: line.qty,
              discount_bp: line.discountBp,
              tax_rate_bp: line.taxRateBp,
              line_total: calculated.lineTotal,
              line_tax: calculated.lineTax,
              note: nullableText(line.note),
              voided_at: null,
              voided_by: null,
              void_reason: null,
              refunded_line_id: null,
              refunded_qty: 0,
            };
          }),
          payments: tenders
            .map((tender) => {
              const amount = wholeNumberOrNull(tender.amount);
              if (amount === null || amount <= 0) {
                return null;
              }
              const method = methods.find((item) => item.id === tender.methodId);
              return {
                id: tender.id,
                payment_method_id: tender.methodId,
                payment_method_name: method?.name ?? 'Payment',
                payment_method_kind: method?.kind ?? 'other',
                amount,
                is_change: false,
                reference: nullableText(tender.reference),
                status: 'confirmed' as const,
                created_by: user.id,
                created_by_name: user.name,
                created_at: createdAt,
              };
            })
            .filter((payment): payment is NonNullable<typeof payment> => payment !== null),
        };

        setReceipt(local);
        setReceiptQueued(true);
        setOrderId(queued.id);
        setOrderVersion(1);
        setServerLineIds(new Set());
        setExistingPaidTotal(totals.total);
        setLocked(false);
        setCart([]);
        setTenders([]);
        setPaymentsOpen(false);
        setError(null);
        setNotice(null);
        return;
      }

      const order = result.result.order;
      setOrderId(order.id);
      setOrderVersion(order.version);
      setServerLineIds(new Set(order.lines.map((line) => line.id)));
      setExistingPaidTotal(order.paid_total);
      setLocked(order.payments.some((payment) => !payment.is_change));
      setReceiptQueued(false);
      setError(null);
      setPaymentsOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['orders-open', session?.id] });
      void queryClient.invalidateQueries({ queryKey: ['session-preview', session?.id] });
      if (order.status === 'paid') {
        setReceipt(order);
        setCart([]);
        setTenders([]);
        setNotice(null);
      } else if (variables.withPayments) {
        setNotice(`${formatUgx(amountDue - tenderTotal)} is still due.`);
      } else {
        setNotice(`Saved as open order at ${formatUgx(order.total)}.`);
      }
    },
    onError: (mutationError) => {
      setError(describeError(mutationError));
    },
  });

  const cancel = useMutation({
    mutationFn: (id: string) => {
      const reason = window.prompt('Why is this order being cancelled?')?.trim() ?? '';
      if (reason.length === 0) {
        throw new Error('A cancellation reason is required.');
      }
      return apiFetch<{ order: OrderSummary }>(`/orders/${id}/cancel`, {
        method: 'POST',
        body: { reason },
      });
    },
    onSuccess: (result) => {
      if (orderId === result.order.id) {
        resetSale();
      }
      void queryClient.invalidateQueries({ queryKey: ['orders-open', session?.id] });
      setError(null);
    },
    onError: (mutationError) => setError(describeError(mutationError)),
  });

  function applyOrder(order: OrderSummary, message: string): void {
    setOrderId(order.id);
    setOrderVersion(order.version);
    setServerLineIds(new Set(order.lines.map((line) => line.id)));
    setExistingPaidTotal(order.paid_total);
    setLocked(order.payments.some((payment) => !payment.is_change));
    setTableId(order.table_id ?? NONE_TABLE);
    setTabName(order.tab_name ?? '');
    setNote(order.note ?? '');
    setCart(order.lines.filter((line) => line.voided_at === null).map(lineFromOrder));
    setPaymentsOpen(false);
    setTenders([]);
    setReceipt(null);
    setError(null);
    setNotice(message);
  }

  async function moveOpenOrder(order: OrderSummary): Promise<void> {
    if (!canMoveOrders) {
      setError('Only a manager or owner can move a tab.');
      return;
    }
    const tableAnswer = window.prompt(
      `Move ${orderLabel(order)} to table. Type a table name, or leave blank to keep the current table.`,
      order.table_name ?? '',
    );
    if (tableAnswer === null) {
      return;
    }
    const table =
      tableAnswer.trim().length === 0
        ? undefined
        : tables.find((item) => item.name.toLowerCase() === tableAnswer.trim().toLowerCase());
    if (tableAnswer.trim().length > 0 && table === undefined) {
      setError('That table was not found.');
      return;
    }
    const tabAnswer = window.prompt(
      `Tab name for ${orderLabel(order)}. Clear it to remove the tab name.`,
      order.tab_name ?? '',
    );
    if (tabAnswer === null) {
      return;
    }

    setActionBusy(true);
    setError(null);
    try {
      const result = await apiFetch<MoveOrderResult>(`/orders/${order.id}/move`, {
        method: 'POST',
        body: {
          ...(table === undefined ? {} : { table_id: table.id }),
          tab_name: tabAnswer.trim().length === 0 ? null : tabAnswer.trim(),
          version: order.version,
        },
      });
      if (orderId === order.id) {
        applyOrder(
          result.order,
          `Moved ${orderLabel(result.order)} to ${result.order.table_name ?? 'no table'}.`,
        );
      } else {
        setNotice(`Moved ${orderLabel(result.order)} to ${result.order.table_name ?? 'no table'}.`);
      }
      void queryClient.invalidateQueries({ queryKey: ['orders-open', session?.id] });
    } catch (actionError) {
      setError(describeError(actionError));
    } finally {
      setActionBusy(false);
    }
  }

  async function mergeOpenOrder(order: OrderSummary): Promise<void> {
    if (!canMoveOrders) {
      setError('Only a manager or owner can merge tabs.');
      return;
    }
    const candidates = openOrders.filter((item) => item.id !== order.id);
    if (candidates.length === 0) {
      setError('There is no other open tab to merge into.');
      return;
    }
    const menu = candidates
      .map((item, index) => `${index + 1}. ${orderLabel(item)} · ${formatUgx(item.total)}`)
      .join('\n');
    const answer = window.prompt(
      `Merge ${orderLabel(order)} into which tab? Type its number.\n${menu}`,
      '1',
    );
    if (answer === null) {
      return;
    }
    const index = Number(answer) - 1;
    const target = Number.isInteger(index) ? candidates[index] : undefined;
    if (target === undefined) {
      setError('Choose one of the listed open tabs.');
      return;
    }

    setActionBusy(true);
    setError(null);
    try {
      const result = await apiFetch<MergeOrdersResult>(`/orders/${target.id}/merge`, {
        method: 'POST',
        body: { source_order_id: order.id, version: target.version },
      });
      if (orderId === target.id) {
        applyOrder(result.order, `Merged ${orderLabel(order)} into ${orderLabel(result.order)}.`);
      } else if (orderId === order.id) {
        resetSale();
        setNotice(`Merged ${orderLabel(order)} into ${orderLabel(result.order)}.`);
      } else {
        setNotice(`Merged ${orderLabel(order)} into ${orderLabel(result.order)}.`);
      }
      void queryClient.invalidateQueries({ queryKey: ['orders-open', session?.id] });
    } catch (actionError) {
      setError(describeError(actionError));
    } finally {
      setActionBusy(false);
    }
  }

  async function splitOpenOrder(order: OrderSummary): Promise<void> {
    if (!canMoveOrders) {
      setError('Only a manager or owner can split tabs.');
      return;
    }
    const lines = order.lines.filter((line) => line.voided_at === null && line.qty > 0);
    if (lines.length === 0) {
      setError('This order has no lines to split.');
      return;
    }
    const menu = lines
      .map(
        (line, index) =>
          `${index + 1}. ${line.name_snapshot} · ${line.qty} at ${formatUgx(line.unit_price)}`,
      )
      .join('\n');
    const lineAnswer = window.prompt(
      `Split which line from ${orderLabel(order)}? Type its number.\n${menu}`,
      '1',
    );
    if (lineAnswer === null) {
      return;
    }
    const lineIndex = Number(lineAnswer) - 1;
    const line = Number.isInteger(lineIndex) ? lines[lineIndex] : undefined;
    if (line === undefined) {
      setError('Choose one of the listed lines.');
      return;
    }
    const qtyAnswer = window.prompt(
      `How many ${line.name_snapshot} should move to the new tab? 1 to ${line.qty}.`,
      line.qty === 1 ? '1' : '1',
    );
    if (qtyAnswer === null) {
      return;
    }
    const qty = Number(qtyAnswer);
    if (!Number.isInteger(qty) || qty < 1 || qty > line.qty) {
      setError(`Enter a whole quantity from 1 to ${line.qty}.`);
      return;
    }
    const tabAnswer = window.prompt('Name for the new tab.', `${orderLabel(order)} split`);
    if (tabAnswer === null) {
      return;
    }
    const tableAnswer = window.prompt(
      'Optional table for the new tab. Type a table name, or leave blank for no table.',
      '',
    );
    if (tableAnswer === null) {
      return;
    }
    const table =
      tableAnswer.trim().length === 0
        ? undefined
        : tables.find((item) => item.name.toLowerCase() === tableAnswer.trim().toLowerCase());
    if (tableAnswer.trim().length > 0 && table === undefined) {
      setError('That table was not found.');
      return;
    }

    setActionBusy(true);
    setError(null);
    try {
      const result = await apiFetch<SplitOrderResult>(`/orders/${order.id}/split`, {
        method: 'POST',
        body: {
          id: newId(),
          version: order.version,
          table_id: table?.id ?? null,
          tab_name: tabAnswer.trim().length === 0 ? null : tabAnswer.trim(),
          lines: [{ line_id: line.id, qty }],
        },
      });
      if (orderId === order.id) {
        applyOrder(
          result.order,
          `Split ${qty} × ${line.name_snapshot} to ${orderLabel(result.split_order)}.`,
        );
      } else {
        setNotice(`Split ${qty} × ${line.name_snapshot} to ${orderLabel(result.split_order)}.`);
      }
      void queryClient.invalidateQueries({ queryKey: ['orders-open', session?.id] });
    } catch (actionError) {
      setError(describeError(actionError));
    } finally {
      setActionBusy(false);
    }
  }

  async function voidCartLine(lineId: string): Promise<void> {
    if (orderId === null || user === null) {
      return;
    }
    const reason = window.prompt('Why is this line being voided?')?.trim() ?? '';
    if (reason.length === 0) {
      setError('A void reason is required.');
      return;
    }

    let approval: { username: string; pin: string } | undefined;
    if (user.role === 'cashier') {
      const username = window.prompt('Manager username for approval.', 'manager')?.trim() ?? '';
      if (username.length === 0) {
        return;
      }
      const pin = window.prompt('Manager PIN for approval.')?.trim() ?? '';
      if (pin.length === 0) {
        return;
      }
      approval = { username, pin };
    }

    setActionBusy(true);
    setError(null);
    try {
      const result = await apiFetch<VoidOrderLineResult>(
        `/orders/${orderId}/lines/${lineId}/void`,
        {
          method: 'POST',
          body: { reason, ...(approval === undefined ? {} : { approval }) },
        },
      );
      applyOrder(result.order, 'Line voided and the order total was updated.');
      void queryClient.invalidateQueries({ queryKey: ['orders-open', session?.id] });
    } catch (actionError) {
      setError(describeError(actionError));
    } finally {
      setActionBusy(false);
    }
  }

  async function printReceipt(): Promise<void> {
    if (receipt === null) {
      return;
    }
    setPrinterBusy(true);
    setError(null);
    try {
      await printReceiptToAgent(
        buildOrderPrintJob(receipt, catalog.settings, { queued: receiptQueued }),
      );
      setNotice('Receipt sent to the printer.');
    } catch (printError) {
      setError(
        printError instanceof Error ? printError.message : 'The receipt could not be printed.',
      );
    } finally {
      setPrinterBusy(false);
    }
  }

  function resetSale(): void {
    setCart([]);
    setOrderId(null);
    setOrderVersion(undefined);
    setServerLineIds(new Set());
    setExistingPaidTotal(0);
    setLocked(false);
    setTableId(NONE_TABLE);
    setTabName('');
    setNote('');
    setTenders([]);
    setPaymentsOpen(false);
    setReceipt(null);
    setReceiptQueued(false);
    setNotice(null);
    setError(null);
    autoPrintedReceipt.current = null;
    autoDrawerReceipt.current = null;
  }

  function chooseRegister(id: string): void {
    setRegisterId(id);
    window.localStorage.setItem(REGISTER_KEY, id);
    resetSale();
  }

  function addProduct(product: CatalogProduct): void {
    if (locked) {
      setError('This order already has payments and its lines cannot be changed.');
      return;
    }
    setNotice(null);
    setCart((current) => {
      const existing = current.find((line) => line.productId === product.id);
      if (existing !== undefined) {
        return current.map((line) =>
          line.productId === product.id ? { ...line, qty: line.qty + 1 } : line,
        );
      }
      return [
        ...current,
        {
          id: newId(),
          productId: product.id,
          name: product.name,
          unitPrice: product.price,
          taxRateBp: product.tax_rate_bp,
          qty: 1,
          discountBp: 0,
          note: '',
        },
      ];
    });
  }

  function setQty(lineId: string, delta: number): void {
    if (locked) {
      return;
    }
    setCart((current) =>
      current
        .map((line) => (line.id === lineId ? { ...line, qty: line.qty + delta } : line))
        .filter((line) => line.qty > 0),
    );
  }

  function removeLine(lineId: string): void {
    if (locked) {
      return;
    }
    setCart((current) => current.filter((line) => line.id !== lineId));
  }

  function setDiscount(lineId: string, percent: string): void {
    if (locked) {
      return;
    }
    const parsed = Number(percent);
    const basisPoints = Number.isFinite(parsed)
      ? Math.max(0, Math.min(10_000, Math.round(parsed * 100)))
      : 0;
    setCart((current) =>
      current.map((line) => (line.id === lineId ? { ...line, discountBp: basisPoints } : line)),
    );
  }

  function setLineNote(lineId: string, value: string): void {
    if (locked) {
      return;
    }
    setCart((current) =>
      current.map((line) => (line.id === lineId ? { ...line, note: value } : line)),
    );
  }

  function resumeOrder(order: OrderSummary): void {
    if (cart.length > 0 && orderId !== order.id) {
      const confirmed = window.confirm('Replace the current sale with this open order?');
      if (!confirmed) {
        return;
      }
    }
    setOrderId(order.id);
    setOrderVersion(order.version);
    setServerLineIds(new Set(order.lines.map((line) => line.id)));
    setExistingPaidTotal(order.paid_total);
    setLocked(order.payments.some((payment) => !payment.is_change));
    setTableId(order.table_id ?? NONE_TABLE);
    setTabName(order.tab_name ?? '');
    setNote(order.note ?? '');
    setCart(order.lines.filter((line) => line.voided_at === null).map(lineFromOrder));
    setPaymentsOpen(false);
    setTenders([]);
    setReceipt(null);
    setError(null);
    setNotice(
      order.paid_total > 0
        ? `Resumed ${formatUgx(order.paid_total)} already paid. ${formatUgx(
            Math.max(0, order.total - order.paid_total),
          )} remains.`
        : 'Open order resumed.',
    );
  }

  function submitSave(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setError(null);
    if (cart.length === 0) {
      setError('Add at least one product.');
      return;
    }
    if (tableId === NONE_TABLE && tabName.trim().length === 0) {
      setError('Choose a table or enter a tab name before saving an open order.');
      return;
    }
    sync.mutate({ withPayments: false });
  }

  function openPayment(): void {
    setError(null);
    if (cart.length === 0) {
      setError('Add at least one product.');
      return;
    }
    if (methods.length === 0) {
      setError('No active payment methods are configured.');
      return;
    }
    setTenders([
      {
        id: newId(),
        methodId: cashMethod?.id ?? '',
        amount: moneyInput(amountDue),
        reference: '',
      },
    ]);
    setPaymentsOpen(true);
  }

  function submitPayment(): void {
    setError(null);
    if (tenders.some((tender) => tender.methodId.length === 0)) {
      setError('Choose a payment method for every payment.');
      return;
    }
    if (tenders.some((tender) => (wholeNumberOrNull(tender.amount) ?? 0) <= 0)) {
      setError('Every payment must be a positive whole amount.');
      return;
    }
    sync.mutate({ withPayments: true });
  }

  function addTender(): void {
    const remaining = Math.max(0, amountDue - tenderTotal);
    setTenders((current) => [
      ...current,
      {
        id: newId(),
        methodId: cashMethod?.id ?? '',
        amount: moneyInput(remaining),
        reference: '',
      },
    ]);
  }

  function updateTender(id: string, patch: Partial<TenderLine>): void {
    setTenders((current) =>
      current.map((tender) => (tender.id === id ? { ...tender, ...patch } : tender)),
    );
  }

  const selectedRegister = registers.find((register) => register.id === registerId) ?? null;

  if (receipt !== null) {
    return (
      <div className="screen">
        <PageHeader
          title={receiptQueued ? 'Sale queued' : 'Sale complete'}
          description={`${
            receiptQueued ? 'Local receipt' : 'Receipt'
          } ${receipt.receipt_no ?? '—'} · ${receipt.register_name}`}
          actions={
            <>
              <button
                type="button"
                className="button"
                onClick={() => void printReceipt()}
                disabled={printerBusy}
              >
                {printerBusy ? 'Printing...' : 'Print to printer'}
              </button>
              <button type="button" className="button" onClick={() => window.print()}>
                Browser print
              </button>
              <button type="button" className="button button-primary" onClick={resetSale}>
                New sale
              </button>
            </>
          }
        />
        {receiptQueued ? (
          <div className="alert alert-info">
            Saved on this device. The sale will sync automatically and receive an official receipt
            number when the server is reachable.
          </div>
        ) : null}
        <ErrorBanner message={error} />
        {notice === null ? null : <div className="alert alert-info">{notice}</div>}
        <div className="panel receipt-panel">
          <div className="receipt-brand">
            <strong>{catalog.settings.receipt_header ?? catalog.settings.name}</strong>
            {catalog.settings.address === null ? null : <span>{catalog.settings.address}</span>}
            {catalog.settings.phone === null ? null : <span>{catalog.settings.phone}</span>}
            {catalog.settings.tin === null ? null : <span>TIN {catalog.settings.tin}</span>}
          </div>
          <div className="receipt-header">
            <span className="eyebrow">{receiptQueued ? 'Queued · Paid' : 'Paid'}</span>
            <strong>{receipt.receipt_no}</strong>
            <span className="muted">
              {new Date(receipt.paid_at ?? receipt.created_at).toLocaleString()}
            </span>
          </div>
          <div className="receipt-lines">
            {receipt.lines
              .filter((line) => line.voided_at === null)
              .map((line) => (
                <div key={line.id} className="receipt-line">
                  <span>
                    {line.qty} × {line.name_snapshot}
                  </span>
                  <strong>{formatUgx(line.line_total)}</strong>
                </div>
              ))}
          </div>
          <div className="receipt-totals">
            <div>
              <span>Total</span>
              <strong>{formatUgx(receipt.total)}</strong>
            </div>
            <div>
              <span>Paid</span>
              <strong>{formatUgx(receipt.paid_total)}</strong>
            </div>
            <div>
              <span>Change</span>
              <strong>{formatUgx(receipt.change_total)}</strong>
            </div>
            <div>
              <span>Tax included</span>
              <strong>{formatUgx(receipt.tax_total)}</strong>
            </div>
          </div>
          <div className="receipt-payments">
            {receipt.payments.map((payment) => (
              <div key={payment.id}>
                <span>
                  {payment.is_change ? 'Change' : payment.payment_method_name}
                  {payment.reference === null ? '' : ` · ${payment.reference}`}
                </span>
                <strong>{formatUgx(payment.amount)}</strong>
              </div>
            ))}
          </div>
          <div className="receipt-foot">
            <span>{catalog.settings.receipt_footer ?? 'Thank you.'}</span>
            <span>{receipt.receipt_no}</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="screen">
      <PageHeader
        title="Sell"
        description="Build an order, keep it open, or take split payments and close the sale."
        actions={
          <label className="field inline-field">
            <span>Register</span>
            <select
              value={registerId}
              onChange={(event) => chooseRegister(event.target.value)}
              disabled={activeRegisters.length === 0}
            >
              {activeRegisters.length === 0 ? <option value="">No active registers</option> : null}
              {activeRegisters.map((register) => (
                <option key={register.id} value={register.id}>
                  {register.name}
                </option>
              ))}
            </select>
          </label>
        }
      />

      <ErrorBanner message={error} />
      {notice === null ? null : <div className="alert alert-info">{notice}</div>}
      {online ? null : (
        <div className="alert alert-info">
          Offline. Fully paid sales will be saved on this device and synced later.
        </div>
      )}
      {registersQuery.isError ? (
        <ErrorBanner message={describeError(registersQuery.error)} />
      ) : null}
      {sessionQuery.isError ? <ErrorBanner message={describeError(sessionQuery.error)} /> : null}

      {registersQuery.isLoading || sessionQuery.isLoading ? (
        <div className="loading-panel">
          <div className="spinner" />
          <p>Loading the register...</p>
        </div>
      ) : activeRegisters.length === 0 ? (
        <EmptyState>No active registers. Ask an owner or manager to set one up.</EmptyState>
      ) : session === null || session.status !== 'open' ? (
        <div className="panel">
          <div className="panel-body">
            <h3>No open session on {selectedRegister?.name ?? 'this register'}</h3>
            <p className="muted">
              Open a shift with opening cash before selling. Payments and cash movements are tied to
              that session.
            </p>
            <button
              type="button"
              className="button button-primary"
              onClick={() => {
                window.location.hash = 'register';
              }}
            >
              Open the register
            </button>
          </div>
        </div>
      ) : (
        <div className="sale-layout">
          <section className="panel sale-products">
            <div className="panel-heading panel-heading-wrap">
              <div>
                <h3>Products</h3>
                <span className="muted">
                  {session.number} · {filteredProducts.length} available
                </span>
              </div>
              <input
                className="search-input"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search product or barcode"
                aria-label="Search products"
              />
            </div>
            <div className="category-strip">
              <button
                type="button"
                className={categoryId === 'all' ? 'chip chip-active' : 'chip'}
                onClick={() => setCategoryId('all')}
              >
                All
              </button>
              {categories.map((category) => (
                <button
                  key={category.id}
                  type="button"
                  className={categoryId === category.id ? 'chip chip-active' : 'chip'}
                  onClick={() => setCategoryId(category.id)}
                >
                  {category.name}
                </button>
              ))}
            </div>
            {filteredProducts.length === 0 ? (
              <EmptyState>No products match this search.</EmptyState>
            ) : (
              <div className="product-grid">
                {filteredProducts.map((product) => (
                  <button
                    key={product.id}
                    type="button"
                    className="product-tile"
                    onClick={() => addProduct(product)}
                    disabled={locked}
                  >
                    <strong>{product.name}</strong>
                    <span>{formatUgx(product.price)}</span>
                    {product.track_stock ? <small>Tracked</small> : null}
                  </button>
                ))}
              </div>
            )}
          </section>

          <aside className="sale-side">
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h3>{orderId === null ? 'Current sale' : 'Open order'}</h3>
                  <span className="muted">
                    {locked ? 'Lines locked after payment' : `${cart.length} line(s)`}
                  </span>
                </div>
                <button
                  type="button"
                  className="button button-small"
                  onClick={resetSale}
                  disabled={cart.length === 0 && orderId === null}
                >
                  Clear
                </button>
              </div>
              <div className="panel-body">
                <div className="field-grid">
                  <label className="field">
                    <span>Table</span>
                    <select
                      value={tableId}
                      onChange={(event) => setTableId(event.target.value)}
                      disabled={locked}
                    >
                      <option value={NONE_TABLE}>No table</option>
                      {tables.map((table) => (
                        <option key={table.id} value={table.id}>
                          {table.name}
                          {table.floor_name === null ? '' : ` · ${table.floor_name}`}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>Tab name</span>
                    <input
                      value={tabName}
                      onChange={(event) => setTabName(event.target.value)}
                      placeholder="e.g. Brian"
                      disabled={locked}
                    />
                  </label>
                </div>
                <label className="field">
                  <span>Note</span>
                  <input
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    placeholder="Optional order note"
                    disabled={locked}
                  />
                </label>
              </div>

              {cart.length === 0 ? (
                <EmptyState>Tap products to start a sale.</EmptyState>
              ) : (
                <div className="cart-lines">
                  {cart.map((line) => (
                    <div key={line.id} className="cart-line">
                      <div className="cart-line-top">
                        <div>
                          <strong>{line.name}</strong>
                          <span className="muted">
                            {formatUgx(line.unitPrice)} · tax {line.taxRateBp / 100}%
                          </span>
                        </div>
                        <strong>
                          {formatUgx(
                            calcLine({
                              unitPrice: line.unitPrice,
                              qty: line.qty,
                              discountBp: line.discountBp,
                              taxRateBp: line.taxRateBp,
                            }).lineTotal,
                          )}
                        </strong>
                      </div>
                      <div className="cart-line-controls">
                        <div className="qty-control">
                          <button
                            type="button"
                            className="button button-small"
                            onClick={() => setQty(line.id, -1)}
                            disabled={locked}
                          >
                            −
                          </button>
                          <span>{line.qty}</span>
                          <button
                            type="button"
                            className="button button-small"
                            onClick={() => setQty(line.id, 1)}
                            disabled={locked}
                          >
                            +
                          </button>
                        </div>
                        <label className="compact-field">
                          <span>Discount %</span>
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="0.01"
                            value={line.discountBp === 0 ? '' : line.discountBp / 100}
                            onChange={(event) => setDiscount(line.id, event.target.value)}
                            disabled={locked}
                          />
                        </label>
                        <input
                          className="line-note"
                          value={line.note}
                          onChange={(event) => setLineNote(line.id, event.target.value)}
                          placeholder="Line note"
                          disabled={locked}
                        />
                        {orderId !== null && serverLineIds.has(line.id) && !locked ? (
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => void voidCartLine(line.id)}
                            disabled={actionBusy}
                          >
                            Void
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => removeLine(line.id)}
                          disabled={locked}
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="sale-totals">
                <div>
                  <span>Discount</span>
                  <strong>{formatUgx(totals.discountTotal)}</strong>
                </div>
                <div>
                  <span>Tax included</span>
                  <strong>{formatUgx(totals.taxTotal)}</strong>
                </div>
                <div className="sale-total">
                  <span>Total</span>
                  <strong>{formatUgx(totals.total)}</strong>
                </div>
                {existingPaidTotal === 0 ? null : (
                  <div>
                    <span>Already paid</span>
                    <strong>{formatUgx(existingPaidTotal)}</strong>
                  </div>
                )}
                <div className="sale-due">
                  <span>Amount due</span>
                  <strong>{formatUgx(amountDue)}</strong>
                </div>
              </div>

              <div className="sale-actions">
                <form onSubmit={submitSave}>
                  <button
                    type="submit"
                    className="button button-wide"
                    disabled={sync.isPending || cart.length === 0 || locked}
                  >
                    Save open
                  </button>
                </form>
                <button
                  type="button"
                  className="button button-primary button-wide"
                  onClick={openPayment}
                  disabled={sync.isPending || cart.length === 0}
                >
                  Pay {formatUgx(amountDue)}
                </button>
              </div>
            </section>

            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h3>Open orders</h3>
                  <span className="muted">{openOrders.length} in this session</span>
                </div>
                <button
                  type="button"
                  className="button button-small"
                  onClick={() => void openOrdersQuery.refetch()}
                >
                  Refresh
                </button>
              </div>
              {openOrdersQuery.isError ? (
                <div className="panel-body">
                  <ErrorBanner message={describeError(openOrdersQuery.error)} />
                </div>
              ) : openOrders.length === 0 ? (
                <EmptyState>No open tabs or tables.</EmptyState>
              ) : (
                <div className="open-order-list">
                  {openOrders.map((order) => (
                    <div key={order.id} className="open-order">
                      <div>
                        <strong>{order.tab_name ?? order.table_name ?? 'Walk-in'}</strong>
                        <span className="muted">
                          {order.lines.filter((line) => line.voided_at === null).length} line(s) ·{' '}
                          {formatUgx(order.total)}
                          {order.paid_total > 0 ? ` · ${formatUgx(order.paid_total)} paid` : ''}
                        </span>
                      </div>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="button button-small"
                          onClick={() => resumeOrder(order)}
                        >
                          Resume
                        </button>
                        {canMoveOrders ? (
                          <>
                            <button
                              type="button"
                              className="button button-small"
                              onClick={() => void moveOpenOrder(order)}
                              disabled={actionBusy}
                            >
                              Move
                            </button>
                            <button
                              type="button"
                              className="button button-small"
                              onClick={() => void mergeOpenOrder(order)}
                              disabled={actionBusy || openOrders.length < 2}
                            >
                              Merge
                            </button>
                            <button
                              type="button"
                              className="button button-small"
                              onClick={() => void splitOpenOrder(order)}
                              disabled={actionBusy || order.lines.length === 0}
                            >
                              Split
                            </button>
                          </>
                        ) : null}
                        <button
                          type="button"
                          className="button button-small"
                          onClick={() => cancel.mutate(order.id)}
                          disabled={cancel.isPending || actionBusy}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {queue.length === 0 ? null : (
              <section className="panel">
                <div className="panel-heading">
                  <div>
                    <h3>{queueCounts.failed > 0 ? 'Sync problems' : 'Offline queue'}</h3>
                    <span className="muted">
                      {queueCounts.waiting} waiting · {queueCounts.failed} need review
                    </span>
                  </div>
                  <button
                    type="button"
                    className="button button-small"
                    onClick={() => void flushQueue(true)}
                    disabled={syncingQueue || !online || queueCounts.waiting === 0}
                  >
                    {syncingQueue ? 'Syncing...' : 'Sync now'}
                  </button>
                </div>
                <div className="queue-list">
                  {queue.map((queued) => (
                    <div key={queued.id} className="queue-item">
                      <div>
                        <strong>{queued.local_receipt}</strong>
                        <span className="muted">
                          {formatUgx(queued.total)} · {queued.line_count} line(s) ·{' '}
                          {new Date(queued.queued_at).toLocaleString()}
                        </span>
                        {queued.status === 'pending' && queued.next_attempt_at !== null ? (
                          <span className="muted">
                            Next retry {new Date(queued.next_attempt_at).toLocaleTimeString()}
                          </span>
                        ) : null}
                        {queued.last_error === null ? null : (
                          <span className="queue-error">{queued.last_error}</span>
                        )}
                      </div>
                      <div className="row-actions">
                        {queued.status === 'failed' ? (
                          canMoveOrders ? (
                            <>
                              <button
                                type="button"
                                className="button button-small"
                                onClick={() => void retryProblem(queued.id)}
                              >
                                Retry
                              </button>
                              <button
                                type="button"
                                className="button button-small"
                                onClick={() => void archiveProblem(queued)}
                              >
                                Archive
                              </button>
                            </>
                          ) : (
                            <span className="pill pill-muted">Manager review</span>
                          )
                        ) : (
                          <span className="pill pill-muted">Pending</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </aside>
        </div>
      )}

      {paymentsOpen ? (
        <div className="modal-backdrop" role="presentation">
          <div className="modal" role="dialog" aria-modal="true" aria-label="Take payment">
            <div className="panel-heading">
              <div>
                <h3>Take payment</h3>
                <span className="muted">{formatUgx(amountDue)} due</span>
              </div>
              <button type="button" className="link-button" onClick={() => setPaymentsOpen(false)}>
                Close
              </button>
            </div>
            <div className="modal-body">
              <ErrorBanner message={error} />
              {tenders.map((tender) => {
                const method = methods.find((item) => item.id === tender.methodId);
                return (
                  <div className="tender-row" key={tender.id}>
                    <label className="field">
                      <span>Method</span>
                      <select
                        value={tender.methodId}
                        onChange={(event) =>
                          updateTender(tender.id, { methodId: event.target.value })
                        }
                      >
                        {methods.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>Amount</span>
                      <input
                        inputMode="numeric"
                        value={tender.amount}
                        onChange={(event) =>
                          updateTender(tender.id, { amount: event.target.value })
                        }
                        placeholder="0"
                      />
                    </label>
                    <label className="field">
                      <span>
                        {method?.requires_reference ? 'Reference (required)' : 'Reference'}
                      </span>
                      <input
                        value={tender.reference}
                        onChange={(event) =>
                          updateTender(tender.id, { reference: event.target.value })
                        }
                        placeholder={
                          method?.requires_reference ? 'MoMo or card reference' : 'Optional'
                        }
                      />
                    </label>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        setTenders((current) =>
                          current.length === 1
                            ? current
                            : current.filter((item) => item.id !== tender.id),
                        )
                      }
                      disabled={tenders.length === 1}
                    >
                      Remove
                    </button>
                  </div>
                );
              })}
              <div className="tender-summary">
                <div>
                  <span>Due</span>
                  <strong>{formatUgx(amountDue)}</strong>
                </div>
                <div>
                  <span>Tendered</span>
                  <strong>{formatUgx(tenderTotal)}</strong>
                </div>
                <div>
                  <span>Change</span>
                  <strong>{formatUgx(liveChange)}</strong>
                </div>
              </div>
              <div className="modal-actions">
                <button type="button" className="button" onClick={addTender}>
                  Add split payment
                </button>
                <button
                  type="button"
                  className="button button-primary"
                  onClick={submitPayment}
                  disabled={sync.isPending}
                >
                  {sync.isPending ? 'Saving...' : 'Complete sale'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
