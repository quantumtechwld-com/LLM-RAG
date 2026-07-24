const E164_PHONE_PATTERN = /^\+[1-9]\d{7,14}$/

export interface RealOtpSmokeEnvironment {
  NODE_ENV?: string
  OTP_ENABLED?: string
  RUN_REAL_OTP_SMOKE?: string
  REAL_OTP_TEST_PHONE?: string
  REAL_OTP_TEST_TENANT?: string
  TWILIO_ACCOUNT_SID?: string
  TWILIO_AUTH_TOKEN?: string
  TWILIO_VERIFY_SERVICE_SID?: string
}

export interface RealOtpSmokeConfiguration {
  phone: string
  tenantSlug: string
}

export interface RealOtpSmokeTenant {
  slug: string
}

export interface RealOtpSmokeDependencies {
  environment: RealOtpSmokeEnvironment
  createSessionId: () => string
  loadTenant: (tenantSlug: string) => Promise<RealOtpSmokeTenant>
  connect: () => Promise<void>
  disconnect: () => Promise<void>
  sendOtp: (phone: string) => Promise<{ sucesso: boolean; canal: 'whatsapp' | 'sms' | 'bypass' }>
  readOtpCode: () => Promise<string>
  verifyOtp: (
    phone: string,
    code: string,
    tenantSlug: string,
    sessionId: string,
  ) => Promise<{ valido: boolean }>
  clearOtpSessionVerifications: (tenantSlug: string, sessionId: string) => Promise<void>
}

export interface HiddenOtpInputState {
  code: string
  completed: boolean
  cancelled: boolean
}

export function validateRealOtpSmokeEnvironment(
  environment: RealOtpSmokeEnvironment,
): RealOtpSmokeConfiguration {
  if (environment.NODE_ENV === 'production') {
    throw new Error('O smoke OTP real nao pode ser executado em producao.')
  }
  if (environment.RUN_REAL_OTP_SMOKE !== 'true') {
    throw new Error('Defina RUN_REAL_OTP_SMOKE=true para executar o smoke OTP real.')
  }
  if (environment.OTP_ENABLED !== 'true') {
    throw new Error('Defina OTP_ENABLED=true para impedir o bypass de OTP.')
  }
  if (
    !environment.TWILIO_ACCOUNT_SID ||
    !environment.TWILIO_AUTH_TOKEN ||
    !environment.TWILIO_VERIFY_SERVICE_SID
  ) {
    throw new Error('As credenciais locais do Twilio Verify devem estar configuradas.')
  }

  const phone = environment.REAL_OTP_TEST_PHONE?.trim()
  if (!phone || !E164_PHONE_PATTERN.test(phone)) {
    throw new Error('REAL_OTP_TEST_PHONE deve estar no formato E.164.')
  }
  const tenantSlug = environment.REAL_OTP_TEST_TENANT?.trim()
  if (!tenantSlug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tenantSlug)) {
    throw new Error('REAL_OTP_TEST_TENANT deve ser um slug de tenant local valido.')
  }
  return { phone, tenantSlug }
}

export function validateRealOtpSmokeCode(code: string): string {
  const trimmedCode = code.trim()
  if (!trimmedCode || trimmedCode.length > 32) {
    throw new Error('O codigo OTP informado e invalido.')
  }
  return trimmedCode
}

export function consumeHiddenOtpInput(code: string, chunk: string): HiddenOtpInputState {
  let nextCode = code

  for (const character of chunk) {
    if (character === '\u0003') return { code: nextCode, completed: false, cancelled: true }
    if (character === '\r' || character === '\n')
      return { code: nextCode, completed: true, cancelled: false }
    if (character === '\u007f' || character === '\b') {
      nextCode = nextCode.slice(0, -1)
      continue
    }
    if (character !== '\u0000') nextCode += character
  }

  return { code: nextCode, completed: false, cancelled: false }
}

export async function runRealOtpSmoke(dependencies: RealOtpSmokeDependencies): Promise<void> {
  const { phone, tenantSlug } = validateRealOtpSmokeEnvironment(dependencies.environment)
  const tenant = await dependencies.loadTenant(tenantSlug)
  if (tenant.slug !== tenantSlug) {
    throw new Error('REAL_OTP_TEST_TENANT nao corresponde ao slug configurado localmente.')
  }
  const sessionId = dependencies.createSessionId()
  let databaseConnected = false

  try {
    await dependencies.connect()
    databaseConnected = true

    const sent = await dependencies.sendOtp(phone)
    if (!sent.sucesso || sent.canal !== 'sms') {
      throw new Error('O pedido de OTP nao foi aceito pelo servico de verificacao.')
    }

    const code = await dependencies.readOtpCode()
    const verified = await dependencies.verifyOtp(phone, code, tenantSlug, sessionId)
    if (!verified.valido) {
      throw new Error('O codigo OTP nao foi aprovado.')
    }
  } finally {
    if (databaseConnected) {
      try {
        await dependencies.clearOtpSessionVerifications(tenantSlug, sessionId)
      } finally {
        await dependencies.disconnect()
      }
    }
  }
}
