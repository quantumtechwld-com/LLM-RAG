import twilio from 'twilio'
import { z } from 'zod'
import { env } from '../env'
import { getTenant } from '@services/tenant.service'

const MAX_WHATSAPP_LENGTH = 1600
const PhoneSchema = z.string().regex(/^\+\d{8,15}$/, 'Número WhatsApp inválido')

export function splitWhatsAppMessage(text: string): string[] {
  const value = text.trim()
  if (!value) return []
  const parts: string[] = []
  let remaining = value
  while (remaining.length > MAX_WHATSAPP_LENGTH) {
    const boundary = remaining.lastIndexOf(' ', MAX_WHATSAPP_LENGTH)
    const cutAt = boundary > MAX_WHATSAPP_LENGTH / 2 ? boundary : MAX_WHATSAPP_LENGTH
    parts.push(remaining.slice(0, cutAt).trim())
    remaining = remaining.slice(cutAt).trim()
  }
  if (remaining) parts.push(remaining)
  return parts
}
export async function sendTenantWhatsAppMessage(
  tenantSlug: string,
  to: string,
  body: string,
): Promise<{ messageSids: string[] }> {
  if (!env.WHATSAPP_ENABLED) throw new Error('WhatsApp está desactivado; nenhuma mensagem foi enviada')
  const parsedTo = PhoneSchema.safeParse(to)
  if (!parsedTo.success) throw new Error('Número WhatsApp do paciente inválido')
  const parts = splitWhatsAppMessage(body)
  if (parts.length === 0) throw new Error('A mensagem não pode estar vazia')

  const tenantResult = await getTenant(tenantSlug)
  if (!tenantResult.ok) throw new Error('Tenant não encontrado')
  const fromEnv = tenantResult.value.whatsapp?.fromEnv
  const from = fromEnv ? process.env[fromEnv] : undefined
  if (!from || !PhoneSchema.safeParse(from).success) {
    throw new Error('Número oficial WhatsApp do tenant não está configurado')
  }
  if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN) {
    throw new Error('Credenciais Twilio não configuradas')
  }

  const client = twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN)
  const messageSids: string[] = []
  for (const part of parts) {
    // Do not persist a sent/delivered state here: a rejected Twilio call must remain an error
    // to the caller and the caller decides whether/how to retry.
    const message = await client.messages.create({
      from: `whatsapp:${from}`,
      to: `whatsapp:${parsedTo.data}`,
      body: part,
    })
    messageSids.push(message.sid)
  }
  return { messageSids }
}
