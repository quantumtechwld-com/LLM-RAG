import { describe, it, expect, vi } from 'vitest'
import type { Request, Response, NextFunction } from 'express'
import { requireRole } from '../src/middleware/require-role'

function mockRes(role?: string) {
  const json = vi.fn()
  const status = vi.fn().mockReturnValue({ json })
  const locals: Record<string, unknown> = role ? { tenantRole: role } : {}
  return { status, json, locals } as unknown as Response
}

const req = {} as Request
const next: NextFunction = vi.fn()

describe('requireRole', () => {
  it('calls next() when role meets the minimum', () => {
    const res = mockRes('tenant_editor')
    requireRole('tenant_editor')(req, res, next)
    expect(next).toHaveBeenCalled()
    expect(res.status).not.toHaveBeenCalled()
  })

  it('calls next() when role exceeds the minimum', () => {
    const res = mockRes('super_admin')
    requireRole('tenant_editor')(req, res, next)
    expect(next).toHaveBeenCalled()
  })

  it('knowledge_manager passes knowledge_manager check', () => {
    const res = mockRes('knowledge_manager')
    requireRole('knowledge_manager')(req, res, next)
    expect(next).toHaveBeenCalled()
  })

  it('super_admin passes any role check', () => {
    const res = mockRes('super_admin')
    requireRole('super_admin')(req, res, next)
    expect(next).toHaveBeenCalled()
  })

  it('returns 403 when no role is set in locals', () => {
    const res = mockRes()
    requireRole('tenant_editor')(req, res, next)
    expect(res.status).toHaveBeenCalledWith(403)
  })

  it('returns 403 when tenant_editor tries knowledge_manager route', () => {
    const res = mockRes('tenant_editor')
    requireRole('knowledge_manager')(req, res, next)
    expect(res.status).toHaveBeenCalledWith(403)
  })

  it('returns 403 when knowledge_manager tries super_admin route', () => {
    const res = mockRes('knowledge_manager')
    requireRole('super_admin')(req, res, next)
    expect(res.status).toHaveBeenCalledWith(403)
  })

  it('error response contains FORBIDDEN code', () => {
    const jsonFn = vi.fn()
    const statusFn = vi.fn().mockReturnValue({ json: jsonFn })
    const res = { status: statusFn, locals: {} } as unknown as Response
    requireRole('tenant_editor')(req, res, next)
    expect(jsonFn).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.objectContaining({ code: 'FORBIDDEN' }) }),
    )
  })
})
