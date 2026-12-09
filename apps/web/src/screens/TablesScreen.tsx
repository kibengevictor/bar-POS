import type { CatalogResponse, CatalogTable } from '@barpos/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { apiFetch, describeError } from '../api';
import { checkboxValue, nullableText, wholeNumberOrNull } from '../forms';
import { EmptyState, ErrorBanner, PageHeader, StatusPill } from '../ui';

interface TableForm {
  name: string;
  floor_name: string;
  sort_order: string;
  active: boolean;
}

const emptyForm: TableForm = {
  name: '',
  floor_name: '',
  sort_order: '0',
  active: true,
};

interface TablePayload {
  name: string;
  floor_name: string | null;
  sort_order: number;
  active: boolean;
}

export function TablesScreen({
  catalog,
  canManage,
}: {
  catalog: CatalogResponse;
  canManage: boolean;
}): ReactNode {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<CatalogTable | null>(null);
  const [form, setForm] = useState<TableForm>(emptyForm);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async (payload: TablePayload) => {
      if (editing === null) {
        return apiFetch('/tables', { method: 'POST', body: payload });
      }
      return apiFetch(`/tables/${editing.id}`, { method: 'PATCH', body: payload });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
      setEditing(null);
      setForm(emptyForm);
      setError(null);
    },
  });

  const toggle = useMutation({
    mutationFn: (table: CatalogTable) =>
      apiFetch(`/tables/${table.id}`, {
        method: 'PATCH',
        body: { active: !table.active },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
      setError(null);
    },
    onError: (toggleError) => setError(describeError(toggleError)),
  });

  function startEdit(table: CatalogTable): void {
    setEditing(table);
    setError(null);
    setForm({
      name: table.name,
      floor_name: table.floor_name ?? '',
      sort_order: String(table.sort_order),
      active: table.active,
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
      setError('Table name is required.');
      return;
    }
    const sortOrder = wholeNumberOrNull(form.sort_order);
    if (sortOrder === null) {
      setError('Sort order must be a non-negative whole number.');
      return;
    }
    save.mutate({
      name: form.name.trim(),
      floor_name: nullableText(form.floor_name),
      sort_order: sortOrder,
      active: form.active,
    });
  }

  const mutationError = save.error === null ? null : describeError(save.error);

  return (
    <div className="screen">
      <PageHeader
        title="Tables"
        description="Name tables and group them by floor for the register's table map."
      />

      <ErrorBanner message={error ?? mutationError} />

      <div className="workspace">
        <section className="panel">
          <div className="panel-heading">
            <h3>Dining tables</h3>
            <span className="muted">{catalog.tables.length} total</span>
          </div>
          {catalog.tables.length === 0 ? (
            <EmptyState>No tables yet.</EmptyState>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Floor</th>
                    <th>Sort</th>
                    <th>Status</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {catalog.tables.map((table) => (
                    <tr key={table.id}>
                      <td>
                        <strong>{table.name}</strong>
                      </td>
                      <td>{table.floor_name ?? '—'}</td>
                      <td>{table.sort_order}</td>
                      <td>
                        <StatusPill active={table.active} />
                      </td>
                      <td>
                        {canManage ? (
                          <div className="row-actions">
                            <button
                              type="button"
                              className="button button-small"
                              onClick={() => startEdit(table)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="button button-small"
                              disabled={toggle.isPending}
                              onClick={() => toggle.mutate(table)}
                            >
                              {table.active ? 'Archive' : 'Restore'}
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
              <h3>{editing === null ? 'New table' : 'Edit table'}</h3>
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
            <label className="field">
              <span>Floor name</span>
              <input
                value={form.floor_name}
                onChange={(event) => setForm({ ...form, floor_name: event.target.value })}
              />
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
            <label className="check-field">
              <input
                type="checkbox"
                checked={form.active}
                onChange={(event) => setForm({ ...form, active: checkboxValue(event) })}
              />
              <span>Active on the till</span>
            </label>

            <button type="submit" className="button button-primary" disabled={save.isPending}>
              {save.isPending ? 'Saving...' : editing === null ? 'Create table' : 'Save changes'}
            </button>
          </form>
        ) : null}
      </div>
    </div>
  );
}
