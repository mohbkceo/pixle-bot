import type { ErrorCode } from './errors';

/** Every REST response uses this envelope. */
export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

export interface ApiSuccess<T> {
  ok: true;
  data: T;
  meta?: PageMeta;
}

export interface ApiFailure {
  ok: false;
  error: { code: ErrorCode; message: string; details?: unknown };
}

export interface PageMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export function pageMeta(page: number, pageSize: number, total: number): PageMeta {
  return { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}
