import { cleanEnv, str, port, bool } from 'envalid'

// Validated at startup — process exits if any required variable is missing or invalid
export const env = cleanEnv(process.env, {
  NODE_ENV: str({
    choices: ['development', 'test', 'production'],
    default: 'development',
  }),
  PORT: port({ default: 3001 }),
  HOST: str({ default: '127.0.0.1', docs: 'Network interface bind for the HTTP server' }),
  MONGODB_URI: str({ docs: 'MongoDB connection string (local or Atlas)' }),
  OPENAI_API_KEY: str({ docs: 'OpenAI API key from platform.openai.com' }),
  OPENAI_EMBEDDING_MODEL: str({ default: 'text-embedding-3-small' }),
  OPENAI_CHAT_MODEL: str({ default: 'gpt-4o-mini' }),
  CORS_ORIGIN: str({ default: 'http://localhost:5173' }),
  CONFIGS_DIR: str({
    default: './configs',
    docs: 'Filesystem path to tenant configs directory',
  }),
  // Twilio — optional. When set, notifications are sent via WhatsApp.
  // Leave empty to use the dev logger fallback.
  TWILIO_ACCOUNT_SID: str({ default: '', docs: 'Twilio Account SID' }),
  TWILIO_AUTH_TOKEN: str({ default: '', docs: 'Twilio Auth Token' }),
  TWILIO_SMS_FROM: str({
    default: '',
    docs: 'Twilio phone number for SMS (E.164 format, ex: +351210000000)',
  }),
  NOTIFICATIONS_ENABLED: bool({ default: false, docs: 'Set to true to enable Twilio SMS sending' }),
  // Twilio WhatsApp Business — bidirectional chat channel
  TWILIO_WHATSAPP_FROM: str({
    default: '',
    docs: 'Twilio WhatsApp-enabled number in E.164 (ex: +351210000000) — no whatsapp: prefix',
  }),
  WHATSAPP_ENABLED: bool({ default: false, docs: 'Enable WhatsApp webhook at POST /webhook/whatsapp/:tenant' }),
  WHATSAPP_AUDIO_TRANSCRIPTION_ENABLED: bool({
    default: false,
    docs: 'Explicitly enable WhatsApp audio transcription through OpenAI after privacy/legal review',
  }),
  // Twilio Verify — OTP identity verification (patient phone OTP only — see RESEND_API_KEY for admin email OTP)
  TWILIO_VERIFY_SERVICE_SID: str({
    default: '',
    docs: 'Twilio Verify Service SID — required when OTP_ENABLED=true',
  }),
  OTP_ENABLED: bool({
    default: false,
    docs: 'Set to true to require OTP for patient identity verification and admin email login',
  }),
  // Resend — admin login email OTP (F1a). Independent of Twilio Verify's Email channel, which
  // requires a separate SendGrid integration we don't have configured. Reuses the same Resend
  // account/domain already used by deploy/watchdog.sh for operational alerts.
  RESEND_API_KEY: str({
    default: '',
    docs: 'Resend API key — required when OTP_ENABLED=true to send admin login OTP emails',
  }),
  EMAIL_FROM: str({
    default: 'Demo Engine <noreply@quantumtechwld.com>',
    docs: 'From address for transactional emails sent via Resend',
  }),
  CONTACT_EMAIL: str({
    default: '',
    docs: 'Destination email for demo-request notifications from the landing page form',
  }),
  // Proactive reminders — cron schedule for daily appointment reminders
  REMINDER_CRON: str({
    default: '0 18 * * *',
    docs: 'Cron schedule for daily reminder job (default: 18:00 UTC)',
  }),
  // MongoDB Atlas Vector Search — leave empty to use in-memory similarity (local dev / tests)
  MONGODB_VECTOR_INDEX: str({
    default: '',
    docs: 'Atlas vector search index name. Empty = in-memory fallback.',
  }),
  // JWT — required in all environments; process exits at startup if absent
  JWT_ACCESS_SECRET: str({
    docs: 'Secret for signing access tokens (min 32 chars) — REQUIRED in production',
  }),
  JWT_REFRESH_SECRET: str({
    docs: 'Secret for signing refresh tokens (must differ from access secret) — REQUIRED in production',
  }),
  JWT_ACCESS_EXPIRES_IN: str({ default: '15m', docs: 'Access token TTL (e.g. 15m, 1h)' }),
  JWT_REFRESH_EXPIRES_IN: str({ default: '7d', docs: 'Refresh token TTL (e.g. 7d, 30d)' }),
  // Market data — used by WIN trader tenant tools
  BRAPI_TOKEN: str({
    default: '',
    docs: 'brapi.dev token — Brazilian market data (^BVSP, stocks, FIIs)',
  }),
  TWELVE_DATA_API_KEY: str({
    default: '',
    docs: 'twelvedata.com API key — OHLCV + technical indicators',
  }),
  FMP_API_KEY: str({
    default: '',
    docs: 'financialmodelingprep.com API key — economic calendar, macro data',
  }),
  // CR-001 (local smoke isolation proof) — leave empty outside of the local chat-booking smoke.
  // When set (never in production), the server plants a boot marker in MongoDB and exposes it
  // on /health so the smoke script can cross-check that the API and MongoDB it connected to
  // belong to the same local process/environment instead of trusting loopback hosts alone.
  LOCAL_SMOKE_ENV_TOKEN: str({
    default: '',
    docs: 'Shared secret used only by scripts/chat-booking-local-smoke.ts to prove API/MongoDB identity — never set in production',
  }),
  // Stripe — payment processing (Portugal: MB WAY + Multibanco; Brazil: Pix; Global: Card)
  STRIPE_SECRET_KEY: str({
    default: '',
    docs: 'Stripe secret key (sk_test_... or sk_live_...) — required when any tenant has payment.enabled=true',
  }),
  STRIPE_WEBHOOK_SECRET: str({
    default: '',
    docs: 'Stripe webhook signing secret (whsec_...) — required to verify incoming Stripe webhooks',
  }),
  // Public-facing base URL for payment success/cancel redirects — defaults to production domain
  APP_BASE_URL: str({
    default: '',
    docs: 'Public base URL for payment redirect URLs (e.g. https://yourdomain.com). Defaults to production domain when empty.',
  }),
  // Google Calendar OAuth is disabled unless all values and the dedicated AES keyring are configured.
  GOOGLE_CALENDAR_CLIENT_ID: str({ default: '', docs: 'Google OAuth client ID for Calendar integration' }),
  GOOGLE_CALENDAR_CLIENT_SECRET: str({ default: '', docs: 'Google OAuth client secret for Calendar integration' }),
  GOOGLE_CALENDAR_REDIRECT_URI: str({ default: '', docs: 'Exact registered OAuth callback URI' }),
  GOOGLE_CALENDAR_ENCRYPTION_KEYS: str({
    default: '',
    docs: 'Dedicated JSON keyring mapping key IDs to base64-encoded 32-byte AES keys',
  }),
  GOOGLE_CALENDAR_ENCRYPTION_PRIMARY_KEY_ID: str({
    default: '',
    docs: 'Key ID used for new Google Calendar ciphertexts',
  }),
})

// PAY-003/PAY-010: logger unavailable during env.ts bootstrap (circular dep) — console.warn is intentional here
if (env.NODE_ENV === 'production' && (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET)) {
  // eslint-disable-next-line no-console
  console.warn(
    '[env] WARNING: STRIPE_SECRET_KEY or STRIPE_WEBHOOK_SECRET is not set — payment features will fail at runtime if any tenant has payment.enabled=true',
  )
}

// SEC-003: fail fast in production when JWT secrets are the insecure defaults
if (
  env.NODE_ENV === 'production' &&
  (env.JWT_ACCESS_SECRET === 'change-me-in-production-min-32-chars!!' ||
    env.JWT_REFRESH_SECRET === 'change-me-refresh-secret-min-32-chars!')
) {
  process.stderr.write(
    'FATAL: JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be changed from defaults in production. Generate with: openssl rand -hex 32\n',
  )
  process.exit(1)
}

// CR-001: LOCAL_SMOKE_ENV_TOKEN must never be set in production — it exists solely to let a
// local smoke script prove API/MongoDB identity and must not leak into any /health response outside dev.
if (env.NODE_ENV === 'production' && env.LOCAL_SMOKE_ENV_TOKEN) {
  process.stderr.write('FATAL: LOCAL_SMOKE_ENV_TOKEN must not be set in production.\n')
  process.exit(1)
}
