const API_BASE_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001/api';

export const NETWORK_ERROR_MESSAGE =
  'We could not reach the server. Please check your internet connection and try again. If the server was idle it can take up to a minute to wake up.';

export class ApiError extends Error {
  status: number;
  /** Machine-readable reason from the server when it gave one (e.g. OTP_REQUIRED). */
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }

  /** True for failures worth retrying: no response at all (status 0) or a 5xx/gateway error. */
  get retryable(): boolean {
    return this.status === 0 || this.status >= 500;
  }
}

let accessToken: string | null = null;
let onUnauthorized: (() => void) | null = null;

export function setAccessToken(token: string | null) {
  accessToken = token;
}

export function setUnauthorizedHandler(handler: (() => void) | null) {
  onUnauthorized = handler;
}

/**
 * Renews the session (refresh cookie -> new access token) and reports whether it worked. Access tokens
 * last 15 minutes, so a request refused with 401 is renewed and retried once before anyone is signed out.
 */
let refreshSession: (() => Promise<boolean>) | null = null;

export function setSessionRefresher(handler: (() => Promise<boolean>) | null) {
  refreshSession = handler;
}

/** Endpoints that must never trigger a renewal (they are the sign-in and renewal flow themselves). */
const NO_RENEWAL = ['/auth/login', '/auth/refresh', '/auth/logout'];

/** Sends the request; on 401 renews the session once and resends with the new token. */
async function sendWithRenewal(path: string, build: () => RequestInit): Promise<Response> {
  let res = await safeFetch(`${API_BASE_URL}${path}`, build());
  if (res.status === 401 && refreshSession && !NO_RENEWAL.some((p) => path.startsWith(p))) {
    if (await refreshSession()) res = await safeFetch(`${API_BASE_URL}${path}`, build());
  }
  if (res.status === 401) onUnauthorized?.();
  return res;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
}

/** fetch() that turns a network failure (offline, DNS, server asleep, CORS) into a friendly ApiError with status 0. */
async function safeFetch(input: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    throw new ApiError(NETWORK_ERROR_MESSAGE, 0);
  }
}

/** Error payloads aren't always JSON (e.g. a proxy's 502/504 HTML page while the backend wakes up). */
async function readError(res: Response, fallback: string): Promise<ApiError> {
  const payload = await res.json().catch(() => null);
  const code = payload && typeof payload.code === 'string' ? payload.code : undefined;
  return new ApiError(await messageFrom(res, payload, fallback), res.status, code);
}

async function messageFrom(res: Response, payload: { message?: unknown } | null, fallback: string): Promise<string> {
  if (payload && typeof payload.message === 'string' && payload.message) return payload.message;
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    return 'The server is starting up or temporarily unavailable. Please try again in a moment.';
  }
  return res.statusText || fallback;
}

/** Thin fetch wrapper: injects the bearer token, sends cookies for the refresh flow, and normalizes errors. */
export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const res = await sendWithRenewal(path, () => ({
    method: options.method ?? 'GET',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(options.headers ?? {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  }));

  if (!res.ok) {
    throw await readError(res, 'Request failed');
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

/** Triggers a browser download for a CSV (or other file) endpoint, e.g. voter/voting-link exports. */
export async function apiDownload(path: string, filename: string): Promise<void> {
  const res = await sendWithRenewal(path, () => ({
    credentials: 'include',
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
  }));

  if (!res.ok) {
    throw await readError(res, 'Download failed');
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Multipart upload (e.g. CSV/XLSX voter import) — omits the JSON content-type so the browser sets the multipart boundary. */
export async function apiUpload<T>(path: string, formData: FormData): Promise<T> {
  const res = await sendWithRenewal(path, () => ({
    method: 'POST',
    credentials: 'include',
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
    body: formData,
  }));

  if (!res.ok) {
    throw await readError(res, 'Upload failed');
  }

  return res.json() as Promise<T>;
}
