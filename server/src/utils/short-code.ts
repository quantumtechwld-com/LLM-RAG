import { randomBytes } from 'node:crypto'

// Alfabeto tipo Crockford, sem caracteres ambíguos (sem 0/O, 1/I/L) — pensado para ser
// ditado por telefone/SMS sem confusão entre "zero" e "O", ou "um"/"i"/"L" minúsculo.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'

/**
 * Gera um código curto amigável (por omissão 7 caracteres, ~32^7 ≈ 34 mil milhões de
 * combinações) para ser mostrado ao paciente em vez do ObjectId de 24 caracteres do
 * MongoDB. Não é usado como chave primária — apenas como identificador de conveniência,
 * único por tenant (ver índice `uniq_appointment_shortcode_per_tenant` em
 * `appointment.model.ts`), com verificação de colisão feita pelo chamador.
 */
export function generateShortCode(length = 7): string {
  const bytes = randomBytes(length)
  let code = ''
  for (let i = 0; i < length; i++) {
    code += ALPHABET[bytes[i]! % ALPHABET.length]
  }
  return code
}
