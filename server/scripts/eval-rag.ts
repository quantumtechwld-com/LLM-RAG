/**
 * RAG Evaluation Script
 *
 * Measures retrieval quality against a set of labelled queries.
 * Requires a running MongoDB with ingested documents and a valid OPENAI_API_KEY.
 *
 * Usage:
 *   npm run eval:rag -- <tenant-slug>
 *   npm run eval:rag -- clinica-demo
 *
 * Metrics reported:
 *   hit_rate        — % of queries where ALL expected keywords were found in context
 *   partial_rate    — % of queries where SOME (but not all) keywords were found
 *   miss_rate       — % of queries where NO keywords were found in context (or empty context)
 *   avg_top_score   — average similarity score of the best returned chunk
 *   avg_chunks      — average number of chunks returned after minScore filtering
 *   filtered_rate   — % of queries where minScore filtered out all chunks
 */

import { config } from 'dotenv'
config({ quiet: true })
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { connectDatabase, disconnectDatabase } from '../src/db'
import { getTenant } from '../src/services/tenant.service'
import { query as ragQuery } from '../src/services/rag.service'

// ─── Types ────────────────────────────────────────────────────────────────────

interface EvalQuery {
  question: string
  expectedKeywords: string[]
  source: string
}

type HitStatus = 'full' | 'partial' | 'miss' | 'filtered'

interface QueryResult {
  question: string
  source: string
  status: HitStatus
  topScore: number | null
  chunksReturned: number
  foundKeywords: string[]
  missingKeywords: string[]
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function checkKeywords(context: string, keywords: string[]): { found: string[]; missing: string[] } {
  const lower = context.toLowerCase()
  const found: string[] = []
  const missing: string[] = []
  for (const kw of keywords) {
    if (lower.includes(kw.toLowerCase())) found.push(kw)
    else missing.push(kw)
  }
  return { found, missing }
}

function resolveHitStatus(found: string[], missing: string[]): HitStatus {
  if (missing.length === 0) return 'full'
  if (found.length > 0) return 'partial'
  return 'miss'
}

function statusLabel(status: HitStatus): string {
  if (status === 'full') return '✓ HIT    '
  if (status === 'partial') return '~ PARTIAL'
  return '✗ MISS   '
}

function bar(value: number, width = 20): string {
  const filled = Math.round(value * width)
  return '█'.repeat(filled) + '░'.repeat(width - filled)
}

function pct(n: number, total: number): string {
  return total === 0 ? '0%' : `${Math.round((n / total) * 100)}%`
}

async function loadEvalDataset(tenantSlug: string): Promise<EvalQuery[]> {
  const evalPath = path.resolve(__dirname, `../../configs/${tenantSlug}/eval-queries.json`)
  try {
    const raw = await readFile(evalPath, 'utf-8')
    return JSON.parse(raw) as EvalQuery[]
  } catch {
    console.error(`\nEval dataset not found at: ${evalPath}`)
    console.error(`Create configs/${tenantSlug}/eval-queries.json with an array of { question, expectedKeywords, source } objects.`)
    process.exit(1)
  }
}

async function runSingleQuery(
  eq: EvalQuery,
  index: number,
  total: number,
  namespace: string,
  topK: number,
  minScore: number,
): Promise<QueryResult> {
  process.stdout.write(`  [${String(index + 1).padStart(2)}/${total}] ${eq.question.slice(0, 55).padEnd(55)}`)

  const ragResult = await ragQuery(eq.question, namespace, topK, minScore)

  if (!ragResult.ok) {
    process.stdout.write('  ERROR\n')
    return { question: eq.question, source: eq.source, status: 'miss', topScore: null, chunksReturned: 0, foundKeywords: [], missingKeywords: eq.expectedKeywords }
  }

  const { context, chunks } = ragResult.value
  const topScore = chunks[0]?.score ?? null

  if (chunks.length === 0) {
    process.stdout.write('  FILTERED  score=n/a\n')
    return { question: eq.question, source: eq.source, status: 'filtered', topScore: null, chunksReturned: 0, foundKeywords: [], missingKeywords: eq.expectedKeywords }
  }

  const { found, missing } = checkKeywords(context, eq.expectedKeywords)
  const status = resolveHitStatus(found, missing)

  process.stdout.write(`  ${statusLabel(status)}  score=${(topScore ?? 0).toFixed(3)}  chunks=${chunks.length}\n`)
  if (status !== 'full') console.log(`           missing: ${missing.join(', ')}`)

  return { question: eq.question, source: eq.source, status, topScore, chunksReturned: chunks.length, foundKeywords: found, missingKeywords: missing }
}

function printSummary(results: QueryResult[]): void {
  const total = results.length
  const full = results.filter((r) => r.status === 'full').length
  const partial = results.filter((r) => r.status === 'partial').length
  const miss = results.filter((r) => r.status === 'miss').length
  const filtered = results.filter((r) => r.status === 'filtered').length

  const scored = results.filter((r) => r.topScore !== null)
  const avgTopScore = scored.length > 0 ? scored.reduce((s, r) => s + (r.topScore ?? 0), 0) / scored.length : 0
  const avgChunks = results.reduce((s, r) => s + r.chunksReturned, 0) / total

  console.log(`\n${'═'.repeat(60)}`)
  console.log('  RESULTS SUMMARY')
  console.log(`${'═'.repeat(60)}`)
  console.log(`  Full hit   ${bar(full / total)}  ${pct(full, total).padStart(4)}  (${full}/${total})`)
  console.log(`  Partial    ${bar(partial / total)}  ${pct(partial, total).padStart(4)}  (${partial}/${total})`)
  console.log(`  Miss       ${bar(miss / total)}  ${pct(miss, total).padStart(4)}  (${miss}/${total})`)
  console.log(`  Filtered   ${bar(filtered / total)}  ${pct(filtered, total).padStart(4)}  (${filtered}/${total})`)
  console.log(`${'─'.repeat(60)}`)
  console.log(`  avg top score   : ${avgTopScore.toFixed(4)}`)
  console.log(`  avg chunks/query: ${avgChunks.toFixed(2)}`)
  console.log(`${'═'.repeat(60)}`)

  const failures = results.filter((r) => r.status === 'miss' || r.status === 'filtered')
  if (failures.length > 0) {
    console.log('\n  QUERIES TO INVESTIGATE:')
    for (const f of failures) {
      console.log(`\n  [${f.status.toUpperCase()}] ${f.question}`)
      console.log(`    source  : ${f.source}`)
      if (f.missingKeywords.length > 0) console.log(`    missing : ${f.missingKeywords.join(', ')}`)
    }
  }

  console.log()
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const tenantSlug = process.argv[2]
  if (!tenantSlug) {
    console.error('Usage: npm run eval:rag -- <tenant-slug>')
    console.error('Example: npm run eval:rag -- clinica-demo')
    process.exit(1)
  }

  const evalQueries = await loadEvalDataset(tenantSlug)
  if (evalQueries.length === 0) { console.error('Eval dataset is empty.'); process.exit(1) }

  await connectDatabase()

  const tenantResult = await getTenant(tenantSlug)
  if (!tenantResult.ok) { console.error(`Tenant not found: ${tenantResult.error.message}`); process.exit(1) }

  const { namespace, topK, minScore = 0 } = tenantResult.value.rag

  console.log(`\n${'═'.repeat(60)}`)
  console.log(`  RAG Evaluation — ${tenantSlug}`)
  console.log(`${'═'.repeat(60)}`)
  console.log(`  Namespace : ${namespace}  |  topK: ${topK}  |  minScore: ${minScore}`)
  console.log(`  Queries   : ${evalQueries.length}`)
  console.log(`${'═'.repeat(60)}\n`)

  const results: QueryResult[] = []
  for (let i = 0; i < evalQueries.length; i++) {
    const eq = evalQueries[i]
    if (!eq) continue
    results.push(await runSingleQuery(eq, i, evalQueries.length, namespace, topK, minScore))
  }

  printSummary(results)
  await disconnectDatabase()

  const hitRate = results.filter((r) => r.status === 'full' || r.status === 'partial').length / results.length
  process.exit(hitRate >= 0.7 ? 0 : 1)
}

main().catch((err: unknown) => {
  console.error('Eval failed:', err)
  process.exit(1)
})
