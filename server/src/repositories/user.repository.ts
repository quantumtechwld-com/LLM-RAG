import { UserModel, type IUser, type AdminUserRole } from '@models/user.model'
import { paginationSkip, type PaginationParams } from '@core/pagination'

export interface UserSummary {
  id: string
  email: string
  name: string
  role: AdminUserRole
  active: boolean
  createdAt: Date
  lastLoginAt?: Date
}

function toSummary(doc: IUser): UserSummary {
  return {
    id: String(doc._id),
    email: doc.email,
    // Fallback to email for users created before the 'name' field existed.
    name: doc.name?.trim() || doc.email,
    role: doc.role,
    active: doc.active,
    createdAt: doc.createdAt,
    ...(doc.lastLoginAt ? { lastLoginAt: doc.lastLoginAt } : {}),
  }
}

/** Returns the active user matching tenant+email, or null. Used by the login-OTP flow. */
export async function findActiveUserByEmail(
  tenantSlug: string,
  email: string,
): Promise<IUser | null> {
  return UserModel.findOne({ tenantSlug, email: email.toLowerCase().trim(), active: true })
}

export async function findUserByEmail(tenantSlug: string, email: string): Promise<IUser | null> {
  return UserModel.findOne({ tenantSlug, email: email.toLowerCase().trim() })
}

export async function findUserById(tenantSlug: string, id: string): Promise<IUser | null> {
  return UserModel.findOne({ _id: id, tenantSlug })
}

export interface UsersPage {
  users: UserSummary[]
  total: number
}

export async function listUsers(
  tenantSlug: string,
  pagination: PaginationParams,
): Promise<UsersPage> {
  const query = { tenantSlug }
  const skip = paginationSkip(pagination)
  const [docs, total] = await Promise.all([
    UserModel.find(query).sort({ createdAt: 1 }).skip(skip).limit(pagination.limit),
    UserModel.countDocuments(query),
  ])
  return { users: docs.map(toSummary), total }
}

export async function createUser(
  tenantSlug: string,
  email: string,
  role: AdminUserRole,
  name: string,
): Promise<UserSummary> {
  const doc = await UserModel.create({
    tenantSlug,
    email: email.toLowerCase().trim(),
    name: name.trim(),
    role,
    active: true,
  })
  return toSummary(doc)
}

export async function updateUser(
  tenantSlug: string,
  id: string,
  changes: Partial<Pick<IUser, 'role' | 'active' | 'name'>>,
): Promise<UserSummary | null> {
  const doc = await UserModel.findOneAndUpdate({ _id: id, tenantSlug }, changes, { new: true })
  return doc ? toSummary(doc) : null
}

export async function deleteUser(tenantSlug: string, id: string): Promise<boolean> {
  const result = await UserModel.deleteOne({ _id: id, tenantSlug })
  return result.deletedCount === 1
}

export async function markUserLoggedIn(tenantSlug: string, email: string): Promise<void> {
  await UserModel.updateOne(
    { tenantSlug, email: email.toLowerCase().trim() },
    { lastLoginAt: new Date() },
  )
}

/** Used to prevent locking a tenant out of its own Admin panel (last active super_admin). */
export async function countActiveSuperAdmins(tenantSlug: string): Promise<number> {
  return UserModel.countDocuments({ tenantSlug, role: 'super_admin', active: true })
}
