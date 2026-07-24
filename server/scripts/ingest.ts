import { config } from 'dotenv'
config({ quiet: true })
import path from 'path'
import { readFile } from 'fs/promises'
import { connectDatabase } from '../src/db'
import { getTenant } from '../src/services/tenant.service'
import { ingest } from '../src/services/rag.service'
import { splitIntoChunks } from '../src/core/chunker'

async function main(): Promise<void> {
  const [tenantSlug, filePath] = process.argv.slice(2)

  if (!tenantSlug || !filePath) {
    console.error('Usage: npm run ingest -- <tenant-slug> <file-path>')
    process.exit(1)
  }

  await connectDatabase()

  const tenantResult = await getTenant(tenantSlug)
  if (!tenantResult.ok) {
    console.error(`Tenant not found: ${tenantResult.error.message}`)
    process.exit(1)
  }

  const { namespace } = tenantResult.value.rag
  const absPath = path.resolve(filePath)
  const sourceName = path.basename(absPath)

  let text: string
  try {
    text = await readFile(absPath, 'utf-8')
  } catch {
    console.error(`Cannot read file: ${absPath}`)
    process.exit(1)
  }

  const chunks = splitIntoChunks(text)

  if (chunks.length === 0) {
    console.error('File is empty or contains no usable text.')
    process.exit(1)
  }

  console.log(`Tenant: ${tenantSlug} | Namespace: ${namespace} | Chunks: ${chunks.length}`)
  console.log(`Source: ${sourceName}\n`)

  let succeeded = 0
  let failed = 0

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]
    if (chunk === undefined) continue

    const result = await ingest(chunk, namespace, { source: sourceName, chunkIndex: i })

    if (result.ok) {
      succeeded++
    } else {
      failed++
      console.error(`  chunk ${i} failed: ${result.error.message}`)
    }

    process.stdout.write(`\r  [${i + 1}/${chunks.length}] ${succeeded} ok, ${failed} failed`)
  }

  console.log(`\n\nDone: ${succeeded} chunks ingested, ${failed} failed.`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((err: unknown) => {
  console.error('Unexpected error:', err)
  process.exit(1)
})
