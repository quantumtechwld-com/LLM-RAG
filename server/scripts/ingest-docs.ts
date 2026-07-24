import { config } from 'dotenv'
config({ quiet: true })
import path from 'path'
import { readdir, readFile } from 'fs/promises'
import { connectDatabase } from '../src/db'
import { getTenant } from '../src/services/tenant.service'
import { ingest } from '../src/services/rag.service'
import { splitIntoChunks } from '../src/core/chunker'
import { deleteChunksBySource } from '../src/repositories/chunk.repository'

const SUPPORTED_EXTENSIONS = ['.md', '.txt']

async function ingestFile(filePath: string, namespace: string): Promise<{ ok: number; fail: number }> {
  const sourceName = path.basename(filePath)
  let text: string
  try {
    text = await readFile(filePath, 'utf-8')
  } catch {
    console.error(`  Cannot read: ${filePath}`)
    return { ok: 0, fail: 1 }
  }

  const chunks = splitIntoChunks(text)
  if (chunks.length === 0) {
    console.warn(`  Empty or no usable text: ${sourceName}`)
    return { ok: 0, fail: 0 }
  }

  const deleted = await deleteChunksBySource(namespace, sourceName)
  if (deleted > 0) {
    console.log(`  ${sourceName}: removed ${deleted} stale chunk(s) before re-ingesting`)
  }

  let ok = 0
  let fail = 0
  process.stdout.write(`  ${sourceName}: ${chunks.length} chunks`)

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]
    if (chunk === undefined) continue
    const result = await ingest(chunk, namespace, { source: sourceName, chunkIndex: i })
    if (result.ok) {
      ok++
    } else {
      fail++
      console.error(`\n    chunk ${i} failed: ${result.error.message}`)
    }
  }

  console.log(` — ${ok} ok${fail > 0 ? `, ${fail} failed` : ''}`)
  return { ok, fail }
}

async function main(): Promise<void> {
  const tenantSlug = process.argv[2]

  if (!tenantSlug) {
    console.error('Usage: npm run ingest:docs -- <tenant-slug>')
    console.error('Example: npm run ingest:docs -- clinica-demo')
    process.exit(1)
  }

  await connectDatabase()

  const tenantResult = await getTenant(tenantSlug)
  if (!tenantResult.ok) {
    console.error(`Tenant not found: ${tenantResult.error.message}`)
    process.exit(1)
  }

  const { namespace } = tenantResult.value.rag
  const docsDir = path.resolve(__dirname, `../../configs/${tenantSlug}/docs`)

  let entries: string[]
  try {
    entries = await readdir(docsDir)
  } catch {
    console.error(`Docs directory not found: ${docsDir}`)
    process.exit(1)
  }

  const files = entries
    .filter((f) => SUPPORTED_EXTENSIONS.includes(path.extname(f).toLowerCase()))
    .map((f) => path.join(docsDir, f))
    .sort()

  if (files.length === 0) {
    console.error(`No .md or .txt files found in ${docsDir}`)
    process.exit(1)
  }

  console.log(`\nTenant: ${tenantSlug} | Namespace: ${namespace}`)
  console.log(`Found ${files.length} file(s) in ${docsDir}\n`)

  let totalOk = 0
  let totalFail = 0

  for (const filePath of files) {
    const { ok, fail } = await ingestFile(filePath, namespace)
    totalOk += ok
    totalFail += fail
  }

  console.log(`\nDone: ${totalOk} chunks ingested across ${files.length} files${totalFail > 0 ? `, ${totalFail} failed` : ''}.`)
  process.exit(totalFail > 0 ? 1 : 0)
}

main().catch((err: unknown) => {
  console.error('Unexpected error:', err)
  process.exit(1)
})
