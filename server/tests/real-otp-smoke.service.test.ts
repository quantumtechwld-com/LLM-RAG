import { describe, expect, it, vi } from 'vitest'
import {
  consumeHiddenOtpInput,
  runRealOtpSmoke,
  validateRealOtpSmokeCode,
  validateRealOtpSmokeEnvironment,
  type RealOtpSmokeDependencies,
} from '../src/services/real-otp-smoke.service'

const validEnvironment = {
  NODE_ENV: 'development',
  OTP_ENABLED: 'true',
  RUN_REAL_OTP_SMOKE: 'true',
  REAL_OTP_TEST_PHONE: '+12025550123',
  REAL_OTP_TEST_TENANT: 'otp-smoke-test',
  TWILIO_ACCOUNT_SID: 'test-account',
  TWILIO_AUTH_TOKEN: 'test-token',
  TWILIO_VERIFY_SERVICE_SID: 'test-service',
}

describe('validateRealOtpSmokeEnvironment', () => {
  it('accepts an explicitly enabled local E.164 configuration', () => {
    expect(validateRealOtpSmokeEnvironment(validEnvironment)).toEqual({
      phone: '+12025550123',
      tenantSlug: 'otp-smoke-test',
    })
  })

  it('rejects production before any external action', () => {
    expect(() => validateRealOtpSmokeEnvironment({ ...validEnvironment, NODE_ENV: 'production' })).toThrow('producao')
  })

  it('requires the explicit opt-in flag', () => {
    expect(() => validateRealOtpSmokeEnvironment({ ...validEnvironment, RUN_REAL_OTP_SMOKE: 'false' })).toThrow('RUN_REAL_OTP_SMOKE=true')
  })

  it.each(['2025550123', '+0123456789', '+123'])('rejects non-E.164 phone %s', (phone) => {
    expect(() => validateRealOtpSmokeEnvironment({ ...validEnvironment, REAL_OTP_TEST_PHONE: phone })).toThrow('E.164')
  })
})

describe('validateRealOtpSmokeCode', () => {
  it('accepts a non-empty code without retaining surrounding whitespace', () => {
    expect(validateRealOtpSmokeCode(' 123456 ')).toBe('123456')
  })

  it('rejects an empty code', () => {
    expect(() => validateRealOtpSmokeCode('   ')).toThrow('invalido')
  })
})

describe('consumeHiddenOtpInput', () => {
  it('processes pasted input and Enter in the same Windows chunk', () => {
    expect(consumeHiddenOtpInput('', '123456\r')).toEqual({
      code: '123456',
      completed: true,
      cancelled: false,
    })
  })

  it('processes backspace before Enter in a pasted chunk', () => {
    expect(consumeHiddenOtpInput('123', '4\b5\r')).toEqual({
      code: '1235',
      completed: true,
      cancelled: false,
    })
  })
})

function createDependencies(overrides: Partial<RealOtpSmokeDependencies> = {}): RealOtpSmokeDependencies {
  return {
    environment: validEnvironment,
    createSessionId: vi.fn(() => 'smoke-session'),
    loadTenant: vi.fn().mockResolvedValue({ slug: 'otp-smoke-test' }),
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
    sendOtp: vi.fn().mockResolvedValue({ sucesso: true, canal: 'sms' }),
    readOtpCode: vi.fn().mockResolvedValue('123456'),
    verifyOtp: vi.fn().mockResolvedValue({ valido: true }),
    clearOtpSessionVerifications: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }
}

describe('runRealOtpSmoke', () => {
  it('rejects production before connecting or sending an OTP', async () => {
    const dependencies = createDependencies({
      environment: { ...validEnvironment, NODE_ENV: 'production' },
    })

    await expect(runRealOtpSmoke(dependencies)).rejects.toThrow('producao')
    expect(dependencies.connect).not.toHaveBeenCalled()
    expect(dependencies.sendOtp).not.toHaveBeenCalled()
  })

  it.each([
    ['empty', ''],
    ['invalid', 'tenant with spaces'],
  ])('rejects a %s tenant before connecting or sending an OTP', async (_description, tenantSlug) => {
    const dependencies = createDependencies({
      environment: { ...validEnvironment, REAL_OTP_TEST_TENANT: tenantSlug },
    })

    await expect(runRealOtpSmoke(dependencies)).rejects.toThrow('REAL_OTP_TEST_TENANT')
    expect(dependencies.loadTenant).not.toHaveBeenCalled()
    expect(dependencies.connect).not.toHaveBeenCalled()
    expect(dependencies.sendOtp).not.toHaveBeenCalled()
  })

  it('rejects a tenant that is not configured locally before connecting or sending an OTP', async () => {
    const dependencies = createDependencies({
      loadTenant: vi.fn().mockRejectedValue(new Error('Tenant not found')),
    })

    await expect(runRealOtpSmoke(dependencies)).rejects.toThrow('Tenant not found')
    expect(dependencies.connect).not.toHaveBeenCalled()
    expect(dependencies.sendOtp).not.toHaveBeenCalled()
  })

  it('rejects a tenant whose configured slug does not match before connecting or sending an OTP', async () => {
    const dependencies = createDependencies({
      loadTenant: vi.fn().mockResolvedValue({ slug: 'different-tenant' }),
    })

    await expect(runRealOtpSmoke(dependencies)).rejects.toThrow('nao corresponde')
    expect(dependencies.connect).not.toHaveBeenCalled()
    expect(dependencies.sendOtp).not.toHaveBeenCalled()
  })

  it('uses one session id and cleans it up after approval', async () => {
    const dependencies = createDependencies()

    await runRealOtpSmoke(dependencies)

    expect(dependencies.verifyOtp).toHaveBeenCalledWith('+12025550123', '123456', 'otp-smoke-test', 'smoke-session')
    expect(dependencies.clearOtpSessionVerifications).toHaveBeenCalledWith('otp-smoke-test', 'smoke-session')
    expect(dependencies.disconnect).toHaveBeenCalledOnce()
  })

  it('cleans up and disconnects after a rejected OTP', async () => {
    const dependencies = createDependencies({
      verifyOtp: vi.fn().mockResolvedValue({ valido: false }),
    })

    await expect(runRealOtpSmoke(dependencies)).rejects.toThrow('nao foi aprovado')
    expect(dependencies.clearOtpSessionVerifications).toHaveBeenCalledOnce()
    expect(dependencies.disconnect).toHaveBeenCalledOnce()
  })

  it('disconnects even when cleanup fails', async () => {
    const dependencies = createDependencies({
      clearOtpSessionVerifications: vi.fn().mockRejectedValue(new Error('cleanup failed')),
    })

    await expect(runRealOtpSmoke(dependencies)).rejects.toThrow('cleanup failed')
    expect(dependencies.disconnect).toHaveBeenCalledOnce()
  })
})