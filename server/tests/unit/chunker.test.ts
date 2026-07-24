import { describe, it, expect } from 'vitest'
import { splitIntoChunks } from '../../src/core/chunker'

describe('splitIntoChunks', () => {
  it('returns empty array for empty string', () => {
    expect(splitIntoChunks('')).toEqual([])
  })

  it('returns empty array for whitespace-only string', () => {
    expect(splitIntoChunks('   \n\n   ')).toEqual([])
  })

  it('returns single chunk when text fits within chunk size', () => {
    const text = 'Hello world.\n\nThis is a paragraph.'
    const chunks = splitIntoChunks(text, 500, 50)
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toContain('Hello world.')
    expect(chunks[0]).toContain('This is a paragraph.')
  })

  it('splits text into multiple chunks when it exceeds chunk size', () => {
    const paragraph = 'A'.repeat(100)
    const text = [paragraph, paragraph, paragraph, paragraph].join('\n\n')
    const chunks = splitIntoChunks(text, 250, 25)
    expect(chunks.length).toBeGreaterThan(1)
  })

  it('each chunk does not exceed chunk size', () => {
    const words = Array.from({ length: 200 }, (_, i) => `word${i}`)
    const text = words.join(' ')
    const chunks = splitIntoChunks(text, 200, 20)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(200)
    }
  })

  it('splits a paragraph longer than chunk size into sub-chunks with overlap', () => {
    const longPara = 'X'.repeat(400)
    const chunks = splitIntoChunks(longPara, 150, 15)
    expect(chunks.length).toBeGreaterThan(1)
    // overlap: each chunk after the first should start with content from the previous
    expect(chunks[0]).toBe('X'.repeat(150))
    expect(chunks[1]).toBe('X'.repeat(150))
  })

  it('groups short paragraphs together until chunk size is reached', () => {
    const paras = Array.from({ length: 10 }, (_, i) => `Para ${i}.`)
    const text = paras.join('\n\n')
    // Each para ~8 chars; chunkSize 40 should group ~4 paras per chunk
    const chunks = splitIntoChunks(text, 40, 0)
    expect(chunks.length).toBeLessThan(10)
    expect(chunks.length).toBeGreaterThan(1)
  })

  it('preserves paragraph content across chunks', () => {
    const paras = ['First paragraph.', 'Second paragraph.', 'Third paragraph.']
    const text = paras.join('\n\n')
    const chunks = splitIntoChunks(text, 1500, 150)
    const combined = chunks.join(' ')
    for (const para of paras) {
      expect(combined).toContain(para)
    }
  })

  it('trims whitespace from chunk boundaries', () => {
    const text = '  First.\n\n  Second.  '
    const chunks = splitIntoChunks(text, 1500, 150)
    for (const chunk of chunks) {
      expect(chunk).toBe(chunk.trim())
    }
  })

  it('handles text with only single newlines as one paragraph', () => {
    const text = 'Line one.\nLine two.\nLine three.'
    const chunks = splitIntoChunks(text, 1500, 150)
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toContain('Line one.')
  })

  it('uses default chunk size of 1500 and overlap of 150', () => {
    const text = 'Short text.'
    const chunks = splitIntoChunks(text)
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toBe('Short text.')
  })
})
