const DEFAULT_CHUNK_SIZE = 1500
const DEFAULT_OVERLAP = 150

export function splitIntoChunks(
  text: string,
  chunkSize: number = DEFAULT_CHUNK_SIZE,
  overlap: number = DEFAULT_OVERLAP,
): string[] {
  if (!text.trim()) return []

  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)

  const chunks: string[] = []
  let current = ''

  for (const para of paragraphs) {
    if (para.length > chunkSize) {
      if (current) {
        chunks.push(current)
        current = ''
      }
      for (let i = 0; i < para.length; i += chunkSize - overlap) {
        const slice = para.slice(i, i + chunkSize).trim()
        if (slice) chunks.push(slice)
      }
    } else if (current.length + para.length + 2 > chunkSize) {
      chunks.push(current)
      current = para
    } else {
      current = current ? `${current}\n\n${para}` : para
    }
  }

  if (current) chunks.push(current)

  return chunks
}
