import { AuditLogModel, type AuditAction, type IAuditLog } from '@models/audit-log.model'

export interface AuditLogFilters {
  action?: AuditAction
  actor?: string
  dateFrom?: string
  dateTo?: string
}

export interface AuditLogPagination {
  page: number
  limit: number
}

export interface AuditLogPage {
  entries: IAuditLog[]
  total: number
}

/**
 * Lists audit log entries for a tenant, newest first, with optional filters by action/actor/date
 * range and pagination. Uses the `{tenant:1, createdAt:-1}` compound index (ESR: Equality on
 * tenant, Sort by createdAt, Range on createdAt when date filters are present).
 */
export async function listAuditLogs(
  tenant: string,
  filters: AuditLogFilters,
  pagination: AuditLogPagination,
): Promise<AuditLogPage> {
  const query: Record<string, unknown> = { tenant }
  if (filters.action) query['action'] = filters.action
  if (filters.actor) {
    // Busca parcial e case-insensitive — o actor pode ser um nome, email ou identificador
    // legado (ex.: "admin:cmp:super_admin"), e o utilizador tipicamente só conhece um excerto.
    const escaped = filters.actor.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
    query['actor'] = { $regex: escaped, $options: 'i' }
  }
  if (filters.dateFrom || filters.dateTo) {
    const createdAt: Record<string, Date> = {}
    if (filters.dateFrom) createdAt['$gte'] = new Date(`${filters.dateFrom}T00:00:00.000Z`)
    if (filters.dateTo) createdAt['$lte'] = new Date(`${filters.dateTo}T23:59:59.999Z`)
    query['createdAt'] = createdAt
  }

  const skip = (pagination.page - 1) * pagination.limit
  const [entries, total] = await Promise.all([
    AuditLogModel.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pagination.limit)
      .lean<IAuditLog[]>(),
    AuditLogModel.countDocuments(query),
  ])

  return { entries, total }
}
