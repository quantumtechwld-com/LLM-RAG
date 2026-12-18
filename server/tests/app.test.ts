import { describe, it, expect } from 'vitest'
import request from 'supertest'
import { createApp, getHelmetOptions } from '../src/app'

const app = createApp()

describe('getHelmetOptions', () => {
  it('disables headers owned by nginx in production', () => {
    expect(getHelmetOptions('production')).toMatchObject({
      strictTransportSecurity: false,
      frameguard: false,
      noSniff: false,
      referrerPolicy: false,
      crossOriginOpenerPolicy: false,
    })
  })

  it('keeps default helmet behavior outside production', () => {
    expect(getHelmetOptions('test')).toBeUndefined()
  })
})

describe('GET /health', () => {
  it('returns 200 with status ok and timestamp', async () => {
    const res = await request(app).get('/health')

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ status: 'ok' })
    expect(typeof res.body.timestamp).toBe('string')
    expect(new Date(res.body.timestamp).toISOString()).toBe(res.body.timestamp)
  })

  it('includes required security headers', async () => {
    const res = await request(app).get('/health')

    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN')
    expect(res.headers['strict-transport-security']).toBeDefined()
  })
})

describe('dynamic API cache policy', () => {
  it('never returns 304 for a knowledge API request with If-None-Match', async () => {
    const res = await request(app)
      .get('/knowledge/cmp/catalog/professionals')
      .set('If-None-Match', '"stale-client-etag"')

    expect(res.status).toBe(200)
    expect(res.headers.etag).toBeUndefined()
    expect(res.headers['cache-control']).toContain('no-store')
  })
})

describe('404 handler', () => {
  it('returns JSON 404 for unknown GET route', async () => {
    const res = await request(app).get('/rota-que-nao-existe')

    expect(res.status).toBe(404)
    expect(res.body.error.code).toBe('NOT_FOUND')
    expect(res.body.error.message).toBe('Route not found')
  })

  it('returns JSON 404 for unknown POST route', async () => {
    const res = await request(app).post('/rota-que-nao-existe').send({})

    expect(res.status).toBe(404)
    expect(res.body.error.code).toBe('NOT_FOUND')
  })
})

describe('error handler — malformed JSON', () => {
  it('returns 400 BAD_REQUEST for invalid JSON body', async () => {
    const res = await request(app)
      .post('/health')
      .set('Content-Type', 'application/json')
      .send('{ invalid json }')

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
    expect(res.body.error.message).toBe('Invalid JSON in request body')
  })

  it('returns 400 for truncated JSON body', async () => {
    const res = await request(app)
      .post('/health')
      .set('Content-Type', 'application/json')
      .send('{"key":')

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_REQUEST')
  })
})
