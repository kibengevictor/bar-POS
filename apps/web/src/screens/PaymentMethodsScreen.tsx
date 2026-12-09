import type { CatalogPaymentMethod, CatalogResponse, PaymentMethodKind } from '@barpos/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { apiFetch, describeError } from '../api';
import { checkboxValue, wholeNumberOrNull } from '../forms';
import { EmptyState, ErrorBanner, PageHeader, StatusPill } from '../ui';

interface PaymentMethodForm {
  name: string;
  kind: PaymentMethodKind;
  is_cash: boolean;
  requires_reference: boolean;
  sort_order: string;
  active: boolean;
}

const emptyForm: PaymentMethodForm = {
  name: '',
  kind: 'mobile_money',
  is_cash: false,
  requires_reference: false,
  sort_order: '0',
  active: true,
};

interface PaymentMethodPayload {
  name: string;
  kind: PaymentMethodKind;
  is_cash: boolean;
  requires_reference: boolean;
  sort_order: number;
  active: boolean;
}

export function PaymentMethodsScreen({
  catalog,
  canManage,
}: {
  catalog: CatalogResponse;
  canManage: boolean;
}): ReactNode {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<CatalogPaymentMethod | null>(null);
  const [form, setForm] = useState<PaymentMethodForm>(emptyForm);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async (payload: PaymentMethodPayload) => {
      if (editing === null) {
        return apiFetch('/payment-methods', { method: 'POST', body: payload });
      }
      return apiFetch(`/payment-methods/${editing.id}`, { method: 'PATCH', body: payload });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
      setEditing(null);
      setForm(emptyForm);
      setError(null);
    },
  });

  const toggle = useMutation({
    mutationFn: (method: CatalogPaymentMethod) =>
      apiFetch(`/payment-methods/${method.id}`, {
        method: 'PATCH',
        body: { active: !method.active },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
      setError(null);
    },
    onError: (toggleError) => setError(describeError(toggleError)),
  });

  function startEdit(method: CatalogPaymentMethod): void {
    setEditing(method);
    setError(null);
    setForm({
      name: method.name,
      kind: method.kind,
      is_cash: method.is_cash,
      requires_reference: method.requires_reference,
      sort_order: String(method.sort_order),
      active: method.active,
    });
  }

  function resetForm(): void {
    setEditing(null);
    setForm(emptyForm);
    setError(null);
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setError(null);
    if (form.name.trim().length === 0) {
      setError('Payment method name is required.');
      return;
    }
    const sortOrder = wholeNumberOrNull(form.sort_order);
    if (sortOrder === null) {
      setError('Sort order must be a non-negative whole number.');
      return;
    }
    save.mutate({
      name: form.name.trim(),
      kind: form.kind,
      is_cash: form.is_cash,
      requires_reference: form.requires_reference,
      sort_order: sortOrder,
      active: form.active,
    });
  }

  const mutationError = save.error === null ? null : describeError(save.error);

  return (
    <div className="screen">
      <PageHeader
        title="Payment methods"
        description="Each business has exactly one cash method. Other methods can require a reference."
      />

      <ErrorBanner message={error ?? mutationError} />

      <div className="workspace">
        <section className="panel">
          <div className="panel-heading">
            <h3>Methods</h3>
            <span className="muted">{catalog.payment_methods.length} total</span>
          </div>
          {catalog.payment_methods.length === 0 ? (
            <EmptyState>No payment methods yet.</EmptyState>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Kind</th>
                    <th>Reference</th>
                    <th>Sort</th>
                    <th>Status</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {catalog.payment_methods.map((method) => (
                    <tr key={method.id}>
                      <td>
                        <strong>{method.name}</strong>
                        {method.is_cash ? <span className="tag tag-cash">Cash</span> : null}
                      </td>
                      <td>{method.kind.replace('_', ' ')}</td>
                      <td>{method.requires_reference ? 'Required' : 'Not required'}</td>
                      <td>{method.sort_order}</td>
                      <td>
                        <StatusPill active={method.active} />
                      </td>
                      <td>
                        {canManage ? (
                          <div className="row-actions">
                            <button
                              type="button"
                              className="button button-small"
                              onClick={() => startEdit(method)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="button button-small"
                              disabled={toggle.isPending}
                              onClick={() => toggle.mutate(method)}
                            >
                              {method.active ? 'Archive' : 'Restore'}
                            </button>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {canManage ? (
          <form className="panel form-panel" onSubmit={submit}>
            <div className="panel-heading">
              <h3>{editing === null ? 'New method' : 'Edit method'}</h3>
              {editing === null ? null : (
                <button type="button" className="link-button" onClick={resetForm}>
                  Cancel
                </button>
              )}
            </div>

            <label className="field">
              <span>Name</span>
              <input
                required
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
              />
            </label>
            <div className="field-grid">
              <label className="field">
                <span>Kind</span>
                <select
                  value={form.kind}
                  onChange={(event) =>
                    setForm({ ...form, kind: event.target.value as PaymentMethodKind })
                  }
                >
                  <option value="cash">Cash</option>
                  <option value="mobile_money">Mobile money</option>
                  <option value="card">Card</option>
                  <option value="other">Other</option>
                </select>
              </label>
              <label className="field">
                <span>Sort order</span>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={form.sort_order}
                  onChange={(event) => setForm({ ...form, sort_order: event.target.value })}
                />
              </label>
            </div>
            <label className="check-field">
              <input
                type="checkbox"
                checked={form.is_cash}
                onChange={(event) =>
                  setForm({
                    ...form,
                    is_cash: checkboxValue(event),
                    requires_reference: event.target.checked ? false : form.requires_reference,
                  })
                }
              />
              <span>This is the cash method</span>
            </label>
            <label className="check-field">
              <input
                type="checkbox"
                checked={form.requires_reference}
                onChange={(event) =>
                  setForm({
                    ...form,
                    requires_reference: checkboxValue(event),
                    is_cash: event.target.checked ? false : form.is_cash,
                  })
                }
              />
              <span>Requires a payment reference</span>
            </label>
            <label className="check-field">
              <input
                type="checkbox"
                checked={form.active}
                onChange={(event) => setForm({ ...form, active: checkboxValue(event) })}
              />
              <span>Active on the till</span>
            </label>

            <button type="submit" className="button button-primary" disabled={save.isPending}>
              {save.isPending ? 'Saving...' : editing === null ? 'Create method' : 'Save changes'}
            </button>
          </form>
        ) : null}
      </div>
    </div>
  );
}
