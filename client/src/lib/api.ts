import type { ApiResponse, PageMeta } from '@nb/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

type Body = Record<string, unknown> | unknown[] | FormData | undefined;

async function request<T>(method: string, path: string, body?: Body): Promise<{ data: T; meta?: PageMeta }> {
  const headers: Record<string, string> = { 'X-Requested-With': 'nb-admin', Accept: 'application/json' };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the server. Check your connection.');
  }
  let json: ApiResponse<T> | null = null;
  try {
    json = (await res.json()) as ApiResponse<T>;
  } catch {
    /* non-JSON */
  }
  if (!json) throw new ApiError(res.status, 'BAD_RESPONSE', `Unexpected response (${res.status})`);
  if (!json.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new CustomEvent('nb:unauthenticated'));
    throw new ApiError(res.status, json.error.code, json.error.message, json.error.details);
  }
  return { data: json.data, ...(json.meta ? { meta: json.meta } : {}) };
}

export const api = {
  get: async <T>(path: string) => (await request<T>('GET', path)).data,
  page: <T>(path: string) => request<T[]>('GET', path),
  post: async <T>(path: string, body?: Body) => (await request<T>('POST', path, body ?? {})).data,
  put: async <T>(path: string, body: Body) => (await request<T>('PUT', path, body)).data,
  patch: async <T>(path: string, body: Body) => (await request<T>('PATCH', path, body)).data,
  del: async <T>(path: string) => (await request<T>('DELETE', path)).data,
};

export function qs(params: Record<string, string | number | undefined | null | false>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '' && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    const d = e.details as Array<{ path: string; message: string }> | undefined;
    if (Array.isArray(d) && d.length) return `${e.message}: ${d.map((x) => (x.path ? `${x.path} — ${x.message}` : x.message)).join('; ')}`;
    return e.message;
  }
  return e instanceof Error ? e.message : 'Something went wrong';
}
