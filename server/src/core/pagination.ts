import { z } from 'zod'

/** Resolved page/limit values used by every paginated list endpoint (mirrors the Audit Log — F1 — pattern). */
export interface PaginationParams {
  page: number
  limit: number
}

export const DEFAULT_PAGE = 1
export const DEFAULT_LIMIT = 20

/** Zod fields for `?page=&limit=` query params — spread into a route's query schema with `.extend()`. */
export const paginationQueryFields = {
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
}

/** Resolves optional page/limit query values (already Zod-validated) into concrete pagination params. */
export function resolvePagination(query: {
  page?: number | undefined
  limit?: number | undefined
}): PaginationParams {
  return { page: query.page ?? DEFAULT_PAGE, limit: query.limit ?? DEFAULT_LIMIT }
}

/** Computes the Mongo `.skip()` value for a given page/limit pair. */
export function paginationSkip(pagination: PaginationParams): number {
  return (pagination.page - 1) * pagination.limit
}
