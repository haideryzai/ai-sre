import { createContext, useContext, useState, type ReactNode } from 'react';
import { api, getToken, setToken } from './api';
import type { AuthResponse, Role } from '../types';

interface AuthState {
  token: string | null;
  user: { id: string; email: string } | null;
  org: { id: string; role: Role } | null;
}

interface AuthContextValue extends AuthState {
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, orgName: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({
    token: getToken(),
    user: null,
    org: null,
  });

  function apply(res: AuthResponse) {
    setToken(res.access_token);
    setState({ token: res.access_token, user: res.user, org: res.org });
  }

  const value: AuthContextValue = {
    ...state,
    async login(email, password) {
      apply(await api<AuthResponse>('/auth/login', { method: 'POST', body: { email, password } }));
    },
    async register(email, password, orgName) {
      apply(
        await api<AuthResponse>('/auth/register', {
          method: 'POST',
          body: { email, password, orgName },
        }),
      );
    },
    logout() {
      setToken(null);
      setState({ token: null, user: null, org: null });
    },
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
