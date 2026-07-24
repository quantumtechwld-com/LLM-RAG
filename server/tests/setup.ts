import mongoose from 'mongoose'
import { beforeAll, afterAll } from 'vitest'

beforeAll(async () => {
  const uri = process.env['MONGODB_URI']
  if (uri) {
    await mongoose.connect(uri)
  }
})

afterAll(async () => {
  await mongoose.disconnect()
})
