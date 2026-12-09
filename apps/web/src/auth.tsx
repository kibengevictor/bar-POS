import type { LoginInput, UserRole } from '@barpos/shared';
import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { apiFetch, clearToken, readToken, writeToken } from './api';

export interface SessionUser {
  id: string;
  business_id: string;
  name: string;
  username: string;
  role: UserRole;
  max_discount_bp: number;
}

interface LoginResponse {
  token: string;
  token_type: string;
  expires_at: string;
  user: SessionUser;
}

interface MeResponse {
  user: SessionUser;
}

interface AuthContextValue {
  user: SessionUser | null;
  loading: boolean;
  login: (input: LoginInput) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }): ReactNode {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = readToken();
    if (token === null) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    apiFetch<MeResponse>('/me')
      .then((response) => {
        if (!cancelled) {
          setUser(response.user);
        }
      })
      .catch(() => {
        clearToken();
        if (!cancelled) {
          setUser(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(
    async (input: LoginInput): Promise<void> => {
      const response = await apiFetch<LoginResponse>('/auth/login', {
        method: 'POST',
        body: input,
        token: null,
      });
      writeToken(response.token);
      setUser(response.user);
      await queryClient.invalidateQueries();
    },
    [queryClient],
  );

  const logout = useCallback(async (): Promise<void> => {
    await apiFetch<void>('/auth/logout', { method: 'POST' }).catch(() => undefined);
    clearToken();
    setUser(null);
    queryClient.clear();
  }, [queryClient]);

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, login, logout }),
    [user, loading, login, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (context === null) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return context;
}
