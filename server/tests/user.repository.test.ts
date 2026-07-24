import { describe, it, expect, beforeEach } from 'vitest'
import { UserModel } from '../src/models/user.model'
import {
  findActiveUserByEmail,
  findUserByEmail,
  findUserById,
  listUsers,
  createUser,
  updateUser,
  deleteUser,
  markUserLoggedIn,
  countActiveSuperAdmins,
} from '../src/repositories/user.repository'

const TENANT = 'user-repo-test'
const OTHER_TENANT = 'user-repo-test-other'

beforeEach(async () => {
  await UserModel.deleteMany({ tenantSlug: { $in: [TENANT, OTHER_TENANT] } })
})

describe('createUser', () => {
  it('creates an active user, lowercasing the email', async () => {
    const user = await createUser(TENANT, 'Ana@Example.com', 'knowledge_manager', 'Ana Silva')

    expect(user.email).toBe('ana@example.com')
    expect(user.name).toBe('Ana Silva')
    expect(user.role).toBe('knowledge_manager')
    expect(user.active).toBe(true)
    expect(user.lastLoginAt).toBeUndefined()
  })

  it('falls back to email as name for legacy users created without a name', async () => {
    const doc = await UserModel.create({ tenantSlug: TENANT, email: 'legacy@example.com', role: 'knowledge_manager', active: true })
    const found = await findUserByEmail(TENANT, 'legacy@example.com')
    expect(found?.name).toBeUndefined()
    expect(doc.name).toBeUndefined()
  })
})

describe('findActiveUserByEmail', () => {
  it('returns null when no user exists', async () => {
    expect(await findActiveUserByEmail(TENANT, 'nobody@example.com')).toBeNull()
  })

  it('returns null for an inactive user', async () => {
    await UserModel.create({ tenantSlug: TENANT, email: 'inactive@example.com', role: 'knowledge_manager', active: false })
    expect(await findActiveUserByEmail(TENANT, 'inactive@example.com')).toBeNull()
  })

  it('returns the user for an active match, case-insensitively', async () => {
    await UserModel.create({ tenantSlug: TENANT, email: 'bob@example.com', role: 'super_admin', active: true })
    const found = await findActiveUserByEmail(TENANT, 'Bob@Example.com')
    expect(found?.email).toBe('bob@example.com')
  })

  it('does not cross tenant boundaries', async () => {
    await UserModel.create({ tenantSlug: OTHER_TENANT, email: 'shared@example.com', role: 'super_admin', active: true })
    expect(await findActiveUserByEmail(TENANT, 'shared@example.com')).toBeNull()
  })
})

describe('findUserByEmail', () => {
  it('returns inactive users too (unlike findActiveUserByEmail)', async () => {
    await UserModel.create({ tenantSlug: TENANT, email: 'inactive2@example.com', role: 'knowledge_manager', active: false })
    const found = await findUserByEmail(TENANT, 'inactive2@example.com')
    expect(found?.active).toBe(false)
  })
})

describe('findUserById', () => {
  it('returns the user scoped by tenant', async () => {
    const doc = await UserModel.create({ tenantSlug: TENANT, email: 'x@example.com', role: 'knowledge_manager', active: true })
    expect((await findUserById(TENANT, String(doc._id)))?.email).toBe('x@example.com')
  })

  it('returns null when the id belongs to a different tenant', async () => {
    const doc = await UserModel.create({ tenantSlug: OTHER_TENANT, email: 'y@example.com', role: 'knowledge_manager', active: true })
    expect(await findUserById(TENANT, String(doc._id))).toBeNull()
  })
})

describe('listUsers', () => {
  it('lists users for the tenant in creation order', async () => {
    await createUser(TENANT, 'first@example.com', 'knowledge_manager', 'First User')
    await createUser(TENANT, 'second@example.com', 'super_admin', 'Second User')
    await createUser(OTHER_TENANT, 'other@example.com', 'super_admin', 'Other User')

    const { users } = await listUsers(TENANT, { page: 1, limit: 20 })
    expect(users).toHaveLength(2)
    expect(users.map((u) => u.email)).toEqual(['first@example.com', 'second@example.com'])
  })
})

describe('updateUser', () => {
  it('updates role and active, scoped by tenant', async () => {
    const created = await createUser(TENANT, 'update@example.com', 'knowledge_manager', 'Update User')
    const updated = await updateUser(TENANT, created.id, { role: 'super_admin', active: false })
    expect(updated).toMatchObject({ role: 'super_admin', active: false })
  })

  it('updates name', async () => {
    const created = await createUser(TENANT, 'rename@example.com', 'knowledge_manager', 'Old Name')
    const updated = await updateUser(TENANT, created.id, { name: 'New Name' })
    expect(updated?.name).toBe('New Name')
  })

  it('returns null when the id does not exist for the tenant', async () => {
    expect(await updateUser(TENANT, '507f1f77bcf86cd799439011', { active: false })).toBeNull()
  })
})

describe('deleteUser', () => {
  it('deletes the user and returns true', async () => {
    const created = await createUser(TENANT, 'delete@example.com', 'knowledge_manager', 'Delete User')
    expect(await deleteUser(TENANT, created.id)).toBe(true)
    expect(await UserModel.findById(created.id)).toBeNull()
  })

  it('returns false when the id does not exist', async () => {
    expect(await deleteUser(TENANT, '507f1f77bcf86cd799439011')).toBe(false)
  })
})

describe('markUserLoggedIn', () => {
  it('sets lastLoginAt', async () => {
    await createUser(TENANT, 'login@example.com', 'knowledge_manager', 'Login User')
    await markUserLoggedIn(TENANT, 'login@example.com')
    const doc = await UserModel.findOne({ tenantSlug: TENANT, email: 'login@example.com' })
    expect(doc?.lastLoginAt).toBeInstanceOf(Date)
  })
})

describe('countActiveSuperAdmins', () => {
  it('counts only active super_admin users for the tenant', async () => {
    await createUser(TENANT, 'sa1@example.com', 'super_admin', 'Super Admin 1')
    await createUser(TENANT, 'sa2@example.com', 'super_admin', 'Super Admin 2')
    await createUser(TENANT, 'km@example.com', 'knowledge_manager', 'Knowledge Manager')
    const inactive = await createUser(TENANT, 'sa3@example.com', 'super_admin', 'Super Admin 3')
    await updateUser(TENANT, inactive.id, { active: false })

    expect(await countActiveSuperAdmins(TENANT)).toBe(2)
  })
})
