import { config } from 'dotenv'
config({ quiet: true })
import { connectDatabase } from '../src/db'
import { createUser, findUserByEmail } from '../src/repositories/user.repository'
import type { AdminUserRole } from '../src/models/user.model'

const VALID_ROLES: AdminUserRole[] = ['knowledge_manager', 'super_admin']

/**
 * F1a bootstrap script — creates the very first admin user for a tenant.
 * Needed because the Admin UI's user-management screen requires an authenticated
 * super_admin to create further users (chicken-and-egg for a brand-new tenant).
 *
 * Usage: npm run admin:create-user -- <tenant-slug> <email> <name> [role]
 *        role defaults to super_admin
 */
async function main(): Promise<void> {
  const [tenantSlug, email, name, roleArg] = process.argv.slice(2)
  const role = (roleArg ?? 'super_admin') as AdminUserRole

  if (!tenantSlug || !email || !name) {
    console.error('Usage: npm run admin:create-user -- <tenant-slug> <email> <name> [role]')
    console.error(`Roles válidos: ${VALID_ROLES.join(', ')} (default: super_admin)`)
    process.exit(1)
  }

  if (!VALID_ROLES.includes(role)) {
    console.error(`Role inválido: '${role}'. Válidos: ${VALID_ROLES.join(', ')}`)
    process.exit(1)
  }

  await connectDatabase()

  const existing = await findUserByEmail(tenantSlug, email)
  if (existing) {
    console.error(`Já existe um utilizador '${email}' para o tenant '${tenantSlug}'.`)
    process.exit(1)
  }

  const user = await createUser(tenantSlug, email, role, name)

  console.log('\n─────────────────────────────────────────────────────────')
  console.log(`Tenant:  ${tenantSlug}`)
  console.log(`Nome:    ${user.name}`)
  console.log(`Email:   ${user.email}`)
  console.log(`Role:    ${user.role}`)
  console.log('─────────────────────────────────────────────────────────')
  console.log('\nO utilizador pode agora fazer login em /:tenant/admin com o email acima')
  console.log('— será enviado um código de acesso de uso único para esse email.\n')

  process.exit(0)
}

main().catch((err: unknown) => {
  console.error('Erro:', err)
  process.exit(1)
})
