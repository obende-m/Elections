import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { setAccessToken, setSessionRefresher, setUnauthorizedHandler } from '../../lib/apiClient';
import { authApi } from './authApi';
import type { AuthUser } from './types';

type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated';

interface AuthContextValue {
  user: AuthUser | null;
  status: AuthStatus;
  login: (email: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  /** Re-reads the signed-in profile (e.g. after an organisation's name or logo changes). */
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** How often the signed-in profile (roles, memberships) is re-read while the tab is visible. */
const PROFILE_SYNC_MS = 60_000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [status, setStatus] = useState<AuthStatus>('loading');

  const clearSession = useCallback(() => {
    setAccessToken(null);
    setUser(null);
    setStatus('unauthenticated');
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(clearSession);
    return () => setUnauthorizedHandler(null);
  }, [clearSession]);

  // An expired access token (15 minutes) is renewed from the refresh cookie and the request retried,
  // instead of signing the person out mid-task. Single-flight inside authApi.refresh.
  useEffect(() => {
    setSessionRefresher(async () => {
      try {
        const { accessToken, user } = await authApi.refresh();
        setAccessToken(accessToken);
        setUser(user);
        return true;
      } catch {
        return false;
      }
    });
    return () => setSessionRefresher(null);
  }, []);

  useEffect(() => {
    // Attempt to restore a session from the refresh-token cookie on first load.
    authApi
      .refresh()
      .then(({ accessToken, user }) => {
        setAccessToken(accessToken);
        setUser(user);
        setStatus('authenticated');
      })
      .catch(() => {
        setAccessToken(null);
        setStatus('unauthenticated');
      });
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const { accessToken, user } = await authApi.login({ email, password });
    setAccessToken(accessToken);
    setUser(user);
    setStatus('authenticated');
    return user;
  }, []);

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } finally {
      clearSession();
    }
  }, [clearSession]);

  const refreshUser = useCallback(async () => {
    try {
      const { user: fresh } = await authApi.me();
      // Only when something changed, so the periodic check does not re-render the whole workspace.
      setUser((current) => (current && JSON.stringify(current) === JSON.stringify(fresh) ? current : fresh));
    } catch {
      /* keep the current profile; a 401 already signs the user out */
    }
  }, []);

  // Roles and memberships can be changed by someone else at any time. The server applies a change at once;
  // re-reading the profile when the tab comes back into view and every minute while it is visible keeps the
  // navigation and permission-based UI in step (a removed membership leaves that workspace too).
  useEffect(() => {
    if (status !== 'authenticated') return;
    let last = Date.now();
    const sync = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < 15_000) return;
      last = Date.now();
      void refreshUser();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        last = Date.now();
        void refreshUser();
      }
    }, PROFILE_SYNC_MS);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('focus', sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('focus', sync);
    };
  }, [status, refreshUser]);

  return <AuthContext.Provider value={{ user, status, login, logout, refreshUser }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
}
