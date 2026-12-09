import type { LoginInput } from '@barpos/shared';
import { useState, type FormEvent, type ReactNode } from 'react';
import { describeError } from '../api';
import { useAuth } from '../auth';
import { ErrorBanner } from '../ui';

interface LoginForm {
  username: string;
  password: string;
  business_id: string;
}

export function LoginPage(): ReactNode {
  const { login } = useAuth();
  const [form, setForm] = useState<LoginForm>({ username: '', password: '', business_id: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setBusy(true);

    const input: LoginInput = { username: form.username, password: form.password };
    const businessId = form.business_id.trim();
    if (businessId.length > 0) {
      input.business_id = businessId;
    }

    try {
      await login(input);
    } catch (loginError) {
      setError(describeError(loginError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-page">
      <section className="login-card">
        <div className="brand-mark" aria-hidden="true">
          BP
        </div>
        <div className="login-heading">
          <p className="eyebrow">Bar POS</p>
          <h1>Back office sign in</h1>
          <p>Manage the menu, payment methods and table layout for your venue.</p>
        </div>

        <form onSubmit={(event) => void submit(event)} className="stack">
          <label className="field">
            <span>Username</span>
            <input
              autoComplete="username"
              autoFocus
              required
              value={form.username}
              onChange={(event) => setForm({ ...form, username: event.target.value })}
            />
          </label>
          <label className="field">
            <span>Password</span>
            <input
              type="password"
              autoComplete="current-password"
              required
              value={form.password}
              onChange={(event) => setForm({ ...form, password: event.target.value })}
            />
          </label>
          <label className="field">
            <span>Business ID (optional)</span>
            <input
              value={form.business_id}
              placeholder="Only needed when the username exists in multiple bars"
              onChange={(event) => setForm({ ...form, business_id: event.target.value })}
            />
          </label>

          <ErrorBanner message={error} />

          <button type="submit" className="button button-primary button-wide" disabled={busy}>
            {busy ? 'Signing in...' : 'Sign in'}
          </button>
        </form>

        <div className="login-hint">
          <strong>Demo:</strong> owner / manager / cashier
          <br />
          Password: barpos-dev-password
        </div>
      </section>
    </main>
  );
}
