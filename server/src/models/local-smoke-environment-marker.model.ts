import { Schema, model, type Document } from 'mongoose'

/**
 * CR-001 — planted by the server process at startup (dev/test only, never production) when
 * LOCAL_SMOKE_ENV_TOKEN is set. The chat-booking local smoke script reads this document directly
 * from the MongoDB it connected to and cross-checks it against the boot id the live API reports
 * on /health, proving both belong to the same running process/environment instead of trusting
 * loopback hostnames alone.
 */
export interface ILocalSmokeEnvironmentMarker extends Document {
  token: string
  bootId: string
  pid: number
  startedAt: Date
}

const LocalSmokeEnvironmentMarkerSchema = new Schema<ILocalSmokeEnvironmentMarker>(
  {
    token: { type: String, required: true, unique: true },
    bootId: { type: String, required: true },
    pid: { type: Number, required: true },
    startedAt: { type: Date, required: true },
  },
  { collection: 'local_smoke_environment_markers' },
)

export const LocalSmokeEnvironmentMarkerModel = model<ILocalSmokeEnvironmentMarker>(
  'LocalSmokeEnvironmentMarker',
  LocalSmokeEnvironmentMarkerSchema,
)
