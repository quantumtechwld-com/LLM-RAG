import { env } from '../env'
import { logger } from '../logger'
import type { ToolContract, ToolCall } from '@shared/types'

// ─── API Response Types ────────────────────────────────────────────────────────

interface BrapiHistoricalCandle {
  date: number // Unix timestamp
  open: number
  high: number
  low: number
  close: number
  volume: number
  adjustedClose: number
}

interface BrapiQuote {
  symbol: string
  regularMarketPrice: number
  regularMarketChange: number
  regularMarketChangePercent: number
  regularMarketDayHigh: number
  regularMarketDayLow: number
  regularMarketOpen: number
  regularMarketVolume: number
  regularMarketPreviousClose: number
  historicalDataPrice?: BrapiHistoricalCandle[]
}

interface BrapiResponse {
  results?: BrapiQuote[]
}

interface BcbRateEntry {
  data: string // "DD/MM/YYYY"
  valor: string // "5.7941"
}

interface FmpEvent {
  event: string
  date: string
  country: string
  actual: string | null
  previous: string | null
  estimate: string | null
  impact: string
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function safeFetch<T>(url: string, label: string): Promise<T | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) {
      logger.warn(
        { event: 'win.tool.http_error', label, status: res.status },
        'Market API request failed',
      )
      return null
    }
    return (await res.json()) as T
  } catch (err) {
    logger.warn({ event: 'win.tool.fetch_error', label, err }, 'Market API fetch failed')
    return null
  }
}

function sentimentoUsd(pct: number): string {
  if (pct > 0.4) return 'Dólar forte — pressão vendedora no IBOV'
  if (pct < -0.4) return 'Dólar fraco — suporte ao IBOV'
  return 'Câmbio estável — impacto neutro no IBOV'
}

function sentimentoSp(pct: number): string {
  if (pct > 0.4) return 'S&P positivo — fluxo de risco favorável ao IBOV'
  if (pct < -0.4) return 'S&P negativo — aversão a risco, pressão no IBOV'
  return 'S&P estável — sem sinal direcional externo'
}

// ─── Pivot Points (Classic) ────────────────────────────────────────────────────

interface PivotResult {
  p: number
  r1: number
  r2: number
  r3: number
  s1: number
  s2: number
  s3: number
  psicologicos: number[]
}

function calcularPivots(h: number, l: number, c: number): PivotResult {
  const p = Math.round((h + l + c) / 3)
  const r1 = Math.round(2 * p - l)
  const r2 = Math.round(p + (h - l))
  const r3 = Math.round(h + 2 * (p - l))
  const s1 = Math.round(2 * p - h)
  const s2 = Math.round(p - (h - l))
  const s3 = Math.round(l - 2 * (h - p))

  // Psychological levels: multiples of 1000 spanning from below S3 to above R3
  const min = Math.floor(s3 / 1000) * 1000 - 1000
  const max = Math.ceil(r3 / 1000) * 1000 + 1000
  const psicologicos: number[] = []
  for (let lvl = min; lvl <= max; lvl += 1000) {
    psicologicos.push(lvl)
  }

  return { p, r1, r2, r3, s1, s2, s3, psicologicos }
}

// ─── Tool Handlers ────────────────────────────────────────────────────────────

async function handleCotacaoIbovespa(): Promise<unknown> {
  if (!env.BRAPI_TOKEN) return { error: 'BRAPI_TOKEN não configurado no servidor' }

  const data = await safeFetch<BrapiResponse>(
    `https://brapi.dev/api/quote/%5EBVSP?token=${env.BRAPI_TOKEN}`,
    'brapi-ibov',
  )

  const q = data?.results?.[0]
  if (!q) return { error: 'Cotação do IBOVESPA indisponível. Verifique sua plataforma.' }

  return {
    simbolo: 'IBOVESPA (^BVSP)',
    preco_atual: q.regularMarketPrice,
    variacao_pontos: Math.round(q.regularMarketChange),
    variacao_pct: `${q.regularMarketChangePercent.toFixed(2)}%`,
    abertura: q.regularMarketOpen,
    maxima_dia: q.regularMarketDayHigh,
    minima_dia: q.regularMarketDayLow,
    fechamento_anterior: q.regularMarketPreviousClose,
    horario: new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
  }
}

async function handleNiveisTecnicos(): Promise<unknown> {
  if (!env.BRAPI_TOKEN) return { error: 'BRAPI_TOKEN não configurado no servidor' }

  // range=5d gives the last 5 complete trading sessions
  const data = await safeFetch<BrapiResponse>(
    `https://brapi.dev/api/quote/%5EBVSP?token=${env.BRAPI_TOKEN}&range=5d&interval=1d`,
    'brapi-hist-5d',
  )

  const hist = data?.results?.[0]?.historicalDataPrice
  if (!hist || hist.length < 2) {
    return { error: 'Dados históricos insuficientes para calcular níveis. Tente novamente.' }
  }

  // historicalDataPrice may include today's intraday candle (still open) — skip it for pivot calc
  const todayBrazil = new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
  const completeSessions = hist.filter((c) => {
    const candleDate = new Date(c.date * 1000).toLocaleDateString('pt-BR', {
      timeZone: 'America/Sao_Paulo',
    })
    return candleDate !== todayBrazil
  })

  const ontem = completeSessions.at(-1)
  if (!ontem) return { error: 'Sem dados do pregão anterior.' }

  // Weekly extremes include today's intraday range for full context
  const maxSemana = Math.max(...hist.map((c) => c.high))
  const minSemana = Math.min(...hist.map((c) => c.low))
  const nv = calcularPivots(ontem.high, ontem.low, ontem.close)
  const todosOrdenados = [nv.r3, nv.r2, nv.r1, nv.p, nv.s1, nv.s2, nv.s3].sort((a, b) => b - a)
  const dataOntem = new Date(ontem.date * 1000).toLocaleDateString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
  })

  return {
    referencia: `Pregão de ${dataOntem}`,
    ohlcv_ontem: {
      abertura: Math.round(ontem.open),
      maxima: Math.round(ontem.high),
      minima: Math.round(ontem.low),
      fechamento: Math.round(ontem.close),
      amplitude: Math.round(ontem.high - ontem.low),
    },
    extremos_semana: {
      maxima: Math.round(maxSemana),
      minima: Math.round(minSemana),
    },
    pivot: nv.p,
    resistencias: { R1: nv.r1, R2: nv.r2, R3: nv.r3 },
    suportes: { S1: nv.s1, S2: nv.s2, S3: nv.s3 },
    niveis_psicologicos: nv.psicologicos,
    todos_os_niveis_ordenados: todosOrdenados,
  }
}

async function handleCalendarioEconomico(args: Record<string, unknown>): Promise<unknown> {
  if (!env.FMP_API_KEY) return { error: 'FMP_API_KEY não configurado no servidor' }

  const data =
    typeof args['data'] === 'string' ? args['data'] : new Date().toISOString().slice(0, 10)

  const events = await safeFetch<FmpEvent[]>(
    `https://financialmodelingprep.com/api/v3/economic_calendar?from=${data}&to=${data}&apikey=${env.FMP_API_KEY}`,
    'fmp-calendar',
  )

  // null = network/auth failure; [] = valid response with no events
  if (events === null)
    return {
      error: 'Calendário econômico indisponível no momento (falha de rede ou chave inválida).',
    }

  const relevantes = events
    .filter((e) => e.impact === 'High' || e.impact === 'Medium' || e.country === 'BR')
    .map((e) => ({
      horario_brasilia: e.date.length > 10 ? e.date.slice(11, 16) : '—',
      pais: e.country,
      evento: e.event,
      impacto: e.impact,
      anterior: e.previous ?? '—',
      consenso: e.estimate ?? '—',
    }))
    .sort((a, b) => a.horario_brasilia.localeCompare(b.horario_brasilia))

  const altoImpacto = relevantes.filter((e) => e.impacto === 'High').length
  const aviso =
    altoImpacto > 0
      ? `⚠️ ${altoImpacto} evento(s) de ALTO IMPACTO hoje — reforce gestão de risco e reduza tamanho de posição.`
      : 'Sem eventos de alto impacto hoje. Agenda mais tranquila.'

  return {
    data,
    total_eventos: events.length,
    eventos_relevantes: relevantes,
    aviso,
  }
}

async function handleCorrelacoesExternas(): Promise<unknown> {
  if (!env.BRAPI_TOKEN) return { error: 'BRAPI_TOKEN não configurado no servidor' }

  // BCB API is public (no key needed) — returns PTAX USD/BRL official rate
  const [bcbData, spData] = await Promise.all([
    safeFetch<BcbRateEntry[]>(
      'https://api.bcb.gov.br/dados/serie/bcdata.sgs.1/dados/ultimos/2?formato=json',
      'bcb-usdbrl',
    ),
    safeFetch<BrapiResponse>(
      `https://brapi.dev/api/quote/%5EGSPC?token=${env.BRAPI_TOKEN}`,
      'brapi-sp500',
    ),
  ])

  const sp = spData?.results?.[0]

  // Calculate USD/BRL change from last 2 BCB readings
  const usdBrl =
    bcbData && bcbData.length >= 1 ? Number.parseFloat(bcbData.at(-1)?.valor ?? '0') : null
  const usdBrlPrev =
    bcbData && bcbData.length >= 2 ? Number.parseFloat(bcbData[0]?.valor ?? '0') : null
  const usdPct =
    usdBrl !== null && usdBrlPrev !== null && usdBrlPrev > 0
      ? ((usdBrl - usdBrlPrev) / usdBrlPrev) * 100
      : 0

  return {
    usdbrl:
      usdBrl === null
        ? { disponivel: false, nota: 'Indisponível — consulte sua plataforma.' }
        : {
            preco: usdBrl,
            variacao_pct: `${usdPct.toFixed(2)}%`,
            fonte: 'BCB/PTAX (taxa oficial)',
            sentimento: sentimentoUsd(usdPct),
          },
    sp500: sp
      ? {
          nivel: sp.regularMarketPrice,
          variacao_pct: `${sp.regularMarketChangePercent.toFixed(2)}%`,
          sentimento: sentimentoSp(sp.regularMarketChangePercent),
        }
      : { disponivel: false, nota: 'Indisponível — consulte sua plataforma.' },
    nota_correlacao:
      'WIN segue S&P futures (correlação ~0.65 histórica). Dólar forte com S&P fraco = pressão dupla sobre o IBOV.',
  }
}

async function handleHistoricoOhlcv(args: Record<string, unknown>): Promise<unknown> {
  if (!env.BRAPI_TOKEN) return { error: 'BRAPI_TOKEN não configurado no servidor' }

  const rawDias = typeof args['dias'] === 'number' ? args['dias'] : 10
  const dias = Math.max(1, Math.min(rawDias, 60))

  // Use 3mo range (~65 trading days) to have enough data for up to 60 sessions
  const data = await safeFetch<BrapiResponse>(
    `https://brapi.dev/api/quote/%5EBVSP?token=${env.BRAPI_TOKEN}&range=3mo&interval=1d`,
    'brapi-hist-3mo',
  )

  const hist = data?.results?.[0]?.historicalDataPrice
  if (!hist || hist.length === 0) return { error: 'Histórico OHLCV indisponível no momento.' }

  // hist is oldest → newest; slice the last `dias` entries
  const candles = hist.slice(-dias).map((c) => ({
    data: new Date(c.date * 1000).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
    abertura: Math.round(c.open),
    maxima: Math.round(c.high),
    minima: Math.round(c.low),
    fechamento: Math.round(c.close),
    amplitude: Math.round(c.high - c.low),
  }))

  return {
    simbolo: 'IBOVESPA',
    pregoes: candles.length,
    candles,
  }
}

// ─── Tool Contract ─────────────────────────────────────────────────────────────

export const winTool: ToolContract = {
  name: 'win',
  functions: [
    {
      name: 'cotacao_ibovespa',
      description:
        'Retorna a cotação atual do IBOVESPA (referência do WIN): preço, variação, máxima e mínima do pregão.',
    },
    {
      name: 'niveis_tecnicos',
      description:
        'Calcula suportes e resistências do WIN para o pregão via Pivot Points clássicos (OHLCV do dia anterior). Inclui R1/R2/R3, S1/S2/S3, pivot central e níveis psicológicos.',
    },
    {
      name: 'calendario_economico',
      description:
        'Lista eventos econômicos do dia que podem mover o WIN: dados de Brasil e EUA com impacto médio ou alto. Inclui horário, consenso e aviso de risco.',
      parameters: {
        type: 'object',
        properties: {
          data: {
            type: 'string',
            description: 'Data no formato YYYY-MM-DD. Omitir para usar a data de hoje.',
          },
        },
      },
    },
    {
      name: 'correlacoes_externas',
      description:
        'Retorna USD/BRL e S&P 500 com análise de sentimento para contextualizar o fluxo externo sobre o WIN.',
    },
    {
      name: 'historico_ohlcv',
      description:
        'Histórico OHLCV do IBOVESPA para análise de tendência e identificação de máximas/mínimas relevantes. Máximo 30 pregões.',
      parameters: {
        type: 'object',
        properties: {
          dias: {
            type: 'number',
            description: 'Número de pregões a retornar (padrão: 10, máximo: 30).',
          },
        },
      },
    },
  ],
  handler: async (call: ToolCall): Promise<unknown> => {
    if (call.function === 'cotacao_ibovespa') return handleCotacaoIbovespa()
    if (call.function === 'niveis_tecnicos') return handleNiveisTecnicos()
    if (call.function === 'calendario_economico') return handleCalendarioEconomico(call.arguments)
    if (call.function === 'correlacoes_externas') return handleCorrelacoesExternas()
    if (call.function === 'historico_ohlcv') return handleHistoricoOhlcv(call.arguments)
    return { error: `Função desconhecida: ${call.function}` }
  },
}
