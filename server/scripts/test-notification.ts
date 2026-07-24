import { config } from 'dotenv'
config({ quiet: true })
import { sendReminder } from '../src/services/notification.service'
import { env } from '../src/env'

console.log('NOTIFICATIONS_ENABLED:', env.NOTIFICATIONS_ENABLED)
console.log('TWILIO_SID:', env.TWILIO_ACCOUNT_SID ? env.TWILIO_ACCOUNT_SID.substring(0, 10) + '...' : 'NOT SET')
console.log('TWILIO_FROM:', env.TWILIO_WHATSAPP_FROM)

const telefone = process.argv[2] ?? '+351910000000'
console.log('Enviando para:', telefone)

try {
  await sendReminder({
    consultaId: 'TEST-001',
    paciente: 'Teste Demo',
    date: '2026-06-24',
    time: '09:00',
    tenantSlug: 'cmp',
    telefone,
  })
  console.log('sendReminder() concluído')
} catch (err) {
  console.error('Erro:', err)
}
