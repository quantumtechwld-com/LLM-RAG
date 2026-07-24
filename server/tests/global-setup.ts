import path from 'path'
import { MongoMemoryReplSet } from 'mongodb-memory-server'

let mongod: MongoMemoryReplSet

export async function setup(): Promise<void> {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } })
  process.env['NODE_ENV'] = 'test'
  process.env['MONGODB_URI'] = mongod.getUri()
  process.env['OPENAI_API_KEY'] = 'sk-test-key-not-real'
  process.env['CORS_ORIGIN'] = 'http://localhost:5173'
  process.env['CONFIGS_DIR'] = path.join(__dirname, '../../configs')
  // SEC-003: JWT secrets required (no defaults) — provide test-only values
  process.env['JWT_ACCESS_SECRET'] = 'test-jwt-access-secret-min-32-chars-here!!'
  process.env['JWT_REFRESH_SECRET'] = 'test-jwt-refresh-secret-different-val-here!'
}

export async function teardown(): Promise<void> {
  await mongod?.stop()
}
