import type { CatalogCategory, CatalogResponse } from '@barpos/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { apiFetch, describeError } from '../api';
import { checkboxValue, nullableText, wholeNumberOrNull } from '../forms';
import { EmptyState, ErrorBanner, PageHeader, StatusPill } from '../ui';

interface CategoryForm {
  name: string;
  parent_id: string;
  sort_order: string;
  color: string;
  image_url: string;
  active: boolean;
}

const emptyForm: CategoryForm = {
  name: '',
  parent_id: '',
  sort_order: '0',
  color: '',
  image_url: '',
  active: true,
};

interface CategoryPayload {
  name: string;
  parent_id: string | null;
  sort_order: number;
  color: string | null;
  image_url: string | null;
  active: boolean;
}

export function CategoriesScreen({
  catalog,
  canManage,
}: {
  catalog: CatalogResponse;
  canManage: boolean;
}): ReactNode {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<CatalogCategory | null>(null);
  const [form, setForm] = useState<CategoryForm>(emptyForm);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async (payload: CategoryPayload) => {
      if (editing === null) {
        return apiFetch('/categories', { method: 'POST', body: payload });
      }
      return apiFetch(`/categories/${editing.id}`, { method: 'PATCH', body: payload });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
      setEditing(null);
      setForm(emptyForm);
      setError(null);
    },
  });

  const toggle = useMutation({
    mutationFn: (category: CatalogCategory) =>
      apiFetch(`/categories/${category.id}`, {
        method: 'PATCH',
        body: { active: !category.active },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
      setError(null);
    },
    onError: (toggleError) => setError(describeError(toggleError)),
  });

  function startEdit(category: CatalogCategory): void {
    setEditing(category);
    setError(null);
    setForm({
      name: category.name,
      parent_id: category.parent_id ?? '',
      sort_order: String(category.sort_order),
      color: category.color ?? '',
      image_url: category.image_url ?? '',
      active: category.active,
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
    const sortOrder = wholeNumberOrNull(form.sort_order);
    if (form.name.trim().length === 0) {
      setError('Category name is required.');
      return;
    }
    if (sortOrder === null) {
      setError('Sort order must be a non-negative whole number.');
      return;
    }
    save.mutate({
      name: form.name.trim(),
      parent_id: nullableText(form.parent_id),
      sort_order: sortOrder,
      color: nullableText(form.color),
      image_url: nullableText(form.image_url),
      active: form.active,
    });
  }

  const nameById = new Map(catalog.categories.map((category) => [category.id, category.name]));
  const mutationError = save.error === null ? null : describeError(save.error);

  return (
    <div className="screen">
      <PageHeader
        title="Categories"
        description="Group the menu. Archived categories stay in history but disappear from the till."
      />

      <ErrorBanner message={error ?? mutationError} />

      <div className="workspace">
        <section className="panel">
          <div className="panel-heading">
            <h3>Menu categories</h3>
            <span className="muted">{catalog.categories.length} total</span>
          </div>
          {catalog.categories.length === 0 ? (
            <EmptyState>
              No categories yet. Create the first one to start building the menu.
            </EmptyState>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Parent</th>
                    <th>Sort</th>
                    <th>Status</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {catalog.categories.map((category) => (
                    <tr key={category.id}>
                      <td>
                        <div className="cell-with-swatch">
                          <span
                            className="swatch"
                            style={{ backgroundColor: category.color ?? '#6b7280' }}
                          />
                          <div>
                            <strong>{category.name}</strong>
                            {category.image_url === null ? null : (
                              <span className="subtle">Image set</span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td>
                        {category.parent_id === null ? '—' : nameById.get(category.parent_id)}
                      </td>
                      <td>{category.sort_order}</td>
                      <td>
                        <StatusPill active={category.active} />
                      </td>
                      <td>
                        {canManage ? (
                          <div className="row-actions">
                            <button
                              type="button"
                              className="button button-small"
                              onClick={() => startEdit(category)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="button button-small"
                              disabled={toggle.isPending}
                              onClick={() => toggle.mutate(category)}
                            >
                              {category.active ? 'Archive' : 'Restore'}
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
              <h3>{editing === null ? 'New category' : 'Edit category'}</h3>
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
              <span>Parent category</span>
              <select
                value={form.parent_id}
                onChange={(event) => setForm({ ...form, parent_id: event.target.value })}
              >
                <option value="">No parent</option>
                {catalog.categories
                  .filter((category) => category.id !== editing?.id)
                  .map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
              </select>
            </label>
            <div className="field-grid">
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
              <label className="field">
                <span>Colour</span>
                <input
                  type="color"
                  value={form.color === '' ? '#c98b2e' : form.color}
                  onChange={(event) => setForm({ ...form, color: event.target.value })}
                />
              </label>
            </div>
            <label className="field">
              <span>Image URL</span>
              <input
                value={form.image_url}
                onChange={(event) => setForm({ ...form, image_url: event.target.value })}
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
              {save.isPending ? 'Saving...' : editing === null ? 'Create category' : 'Save changes'}
            </button>
          </form>
        ) : null}
      </div>
    </div>
  );
}
