import { ref } from 'vue';
import { createGlobalState, useStorage } from '@vueuse/core';
import { ElMessage } from 'element-plus';
import i18n from '@/i18n';

/**
 * Thin fetch wrapper around the hypercoco-backend REST API.
 * Reads VITE_API_BASE_URL at build time. Persists JWT in localStorage so
 * a page refresh doesn't kick the user out.
 */

const API_BASE_URL = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '').replace(/\/+$/, '');
const JWT_KEY = 'hypercoco-jwt';

export const useApiState = createGlobalState(() => {
  const jwt = useStorage<string | null>(JWT_KEY, null);
  const baseUrl = ref(API_BASE_URL);
  return { jwt, baseUrl };
});

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
    message?: string,
  ) {
    super(message ?? `API ${status}`);
    this.name = 'ApiError';
  }
}

export interface ApiOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  auth?: boolean; // attach JWT header if available (default true)
}

// Debounce the "session expired" toast — a single expired session typically trips
// several authenticated requests at once (me + follows + referral on a page load).
let lastSessionExpiredNotice = 0;
function notifySessionExpired(): void {
  const now = Date.now();
  if (now - lastSessionExpiredNotice < 5000) return;
  lastSessionExpiredNotice = now;
  try {
    ElMessage.warning(i18n.global.t('errSessionExpired'));
  } catch {
    /* ElMessage may be unavailable outside a DOM context — ignore */
  }
}

async function request<T>(path: string, opts: ApiOptions = {}): Promise<T> {
  const { jwt, baseUrl } = useApiState();
  const url = `${baseUrl.value}${path}`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...((opts.headers ?? {}) as Record<string, string>),
  };
  if (opts.body !== undefined && !(opts.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  if (opts.auth !== false && jwt.value) {
    headers.Authorization = `Bearer ${jwt.value}`;
  }
  const res = await fetch(url, {
    ...opts,
    headers,
    body:
      opts.body === undefined || opts.body instanceof FormData
        ? (opts.body as BodyInit | undefined)
        : JSON.stringify(opts.body),
  });
  // A response body can only be consumed once. Read it as text first, then
  // parse JSON. The previous json() -> text() fallback threw "body stream
  // already read" and hid the real backend/configuration error.
  const rawBody = await res.text();
  let body: unknown = null;
  if (rawBody) {
    try {
      body = JSON.parse(rawBody) as unknown;
    } catch {
      body = rawBody;
    }
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (res.ok && !contentType.includes('application/json')) {
    throw new ApiError(
      502,
      body,
      i18n.global.t('errInvalidApiResponse'),
    );
  }
  if (!res.ok) {
    // Expired/invalid session on an authenticated request: clear the dead token so
    // `isAuthenticated` (which checks exp) flips to false and the UI shows "Log In"
    // instead of silently failing every authed call. One debounced toast tells the
    // user to re-login. This single point fixes follows / referral / onboard / ai /
    // trading at once — they all flow through here.
    if (res.status === 401 && opts.auth !== false && jwt.value) {
      jwt.value = null;
      notifySessionExpired();
    }
    // Surface the backend's humanized {message} (e.g. "保证金不足…", the agent-cap
    // guidance) as the Error.message so callers showing (e as Error).message get a
    // useful toast instead of a generic "API 502".
    const msg =
      body && typeof body === 'object' && typeof (body as { message?: unknown }).message === 'string'
        ? (body as { message: string }).message
        : undefined;
    throw new ApiError(res.status, body, msg);
  }
  return body as T;
}

export const api = {
  get: <T>(path: string, opts?: ApiOptions) => request<T>(path, { ...opts, method: 'GET' }),
  post: <T>(path: string, body?: unknown, opts?: ApiOptions) =>
    request<T>(path, { ...opts, method: 'POST', body }),
  patch: <T>(path: string, body?: unknown, opts?: ApiOptions) =>
    request<T>(path, { ...opts, method: 'PATCH', body }),
  del: <T>(path: string, opts?: ApiOptions) => request<T>(path, { ...opts, method: 'DELETE' }),
};

export default function useApi() {
  const { jwt, baseUrl } = useApiState();
  return { api, jwt, baseUrl, ApiError };
}
