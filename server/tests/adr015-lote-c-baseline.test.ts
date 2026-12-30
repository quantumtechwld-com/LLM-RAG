import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

describe('ADR-015 Lote C — linha de base versionada', () => {
  it('contém os 40 casos determinísticos sem segredos ou PII', () => {
    const file = readFileSync(resolve(process.cwd(), '../docs/adr-015-lote-c-baseline.md'), 'utf8')
    const ids = [...file.matchAll(/^\| (C\d{2}) \|/gm)].map((match) => match[1])
    expect(ids).toHaveLength(40)
    expect(new Set(ids).size).toBe(40)
    expect(file).not.toMatch(/sk-[A-Za-z0-9]/)
    expect(file).not.toMatch(/\+\d{8,}/)
    expect(file).toContain('NÃO EXECUTADA')
  })
})
