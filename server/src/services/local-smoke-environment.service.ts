import { randomUUID } from 'node:crypto'
import { LocalSmokeEnvironmentMarkerModel } from '@models/local-smoke-environment-marker.model'

/**
 * CR-001 — proves that the running API process and the MongoDB it is connected to belong to the
 * same local environment. Loopback hostnames (127.0.0.1) are NOT sufficient proof by themselves —
 * a script could point at a loopback-forwarded tunnel to a remote database. This module plants a
 * fresh random boot id in MongoDB every time the server starts (dev/test only) and exposes it on
 * /health; the smoke script reads the same document directly from its own MongoDB connection and
 * requires an exact match before it is allowed to proceed.
 */
export interface LocalSmokeEnvironmentMarker {
  token: string
  bootId: string
}

// Module-scoped by design: set once at process startup, read-only afterwards by the /health
// route on every request. Avoids a DB round-trip per health check while still being fully
// derived from the single plant() call — no external mutation, no cross-request state drift.
let activeMarker: LocalSmokeEnvironmentMarker | undefined

export function getActiveLocalSmokeEnvironmentMarker(): LocalSmokeEnvironmentMarker | undefined {
  return activeMarker
}

export async function plantLocalSmokeEnvironmentMarker(
  token: string,
): Promise<LocalSmokeEnvironmentMarker> {
  const marker: LocalSmokeEnvironmentMarker = { token, bootId: randomUUID() }
  await LocalSmokeEnvironmentMarkerModel.findOneAndUpdate(
    { token },
    { token, bootId: marker.bootId, pid: process.pid, startedAt: new Date() },
    { upsert: true },
  ).exec()
  activeMarker = marker
  return marker
}
