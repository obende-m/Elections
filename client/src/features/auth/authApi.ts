import { apiRequest } from '../../lib/apiClient';
import type { AuthUser, LoginPayload, LoginResponse } from './types';

// Refresh tokens rotate server-side on every use. Within one page, concurrent callers (React StrictMode's
// double effect-invocation in dev) share one in-flight request instead of each rotating. Races this cannot
// see (a reload during a refresh, two tabs) are absorbed by the server's 30-second grace for the previous
// token (D-030).
let inFlightRefresh: Promise<LoginResponse> | null = null;

function refresh(): Promise<LoginResponse> {
  if (!inFlightRefresh) {
    inFlightRefresh = apiRequest<LoginResponse>('/auth/refresh', { method: 'POST' }).finally(() => {
      inFlightRefresh = null;
    });
  }
  return inFlightRefresh;
}

export const authApi = {
  login: (payload: LoginPayload) => apiRequest<LoginResponse>('/auth/login', { method: 'POST', body: payload }),
  logout: () => apiRequest<void>('/auth/logout', { method: 'POST' }),
  refresh,
  me: () => apiRequest<{ user: AuthUser }>('/auth/me'),
  forgotPassword: (email: string) => apiRequest<void>('/auth/forgot-password', { method: 'POST', body: { email } }),
  resetPassword: (token: string, password: string) =>
    apiRequest<void>('/auth/reset-password', { method: 'POST', body: { token, password } }),
};
