import { config } from 'dotenv'
config({ quiet: true })
import { createEmbedding } from '../src/services/embedding.service'

async function main(): Promise<void> {
  console.log('Validating EmbeddingService with real OpenAI API...\n')

  const testText = 'Consulta médica cancelada por falta de paciente — risco de no-show elevado.'

  const result = await createEmbedding(testText)

  if (!result.ok) {
    console.error('FAIL:', result.error.code, result.error.message)
    process.exit(1)
  }

  const vector = result.value
  const magnitude = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0))

  console.log('PASS')
  console.log(`  Model       : ${process.env['OPENAI_EMBEDDING_MODEL']}`)
  console.log(`  Dimensions  : ${vector.length}`)
  console.log(`  Magnitude   : ${magnitude.toFixed(6)}`)
  console.log(`  First 5 vals: [${vector.slice(0, 5).map((v) => v.toFixed(6)).join(', ')}]`)
  console.log(`  Input       : "${testText}"`)
}

main().catch((err: unknown) => {
  console.error('Unexpected error:', err)
  process.exit(1)
})
