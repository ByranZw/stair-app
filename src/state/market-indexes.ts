import { reactive } from 'vue'
import { MARKET_INDEXES, readMarketIndex } from '../services/market-index'
import type { MarketIndexQuote, MarketIndexSymbol } from '../services/market-index'

interface IndexQuoteState {
  quote?: MarketIndexQuote
  unavailable?: boolean
}

export const indexQuotes = reactive<Partial<Record<MarketIndexSymbol, IndexQuoteState>>>({})
let refreshInFlight: Promise<void> | undefined
let lastRefresh = 0

export function rememberIndexQuote(quote: MarketIndexQuote): void {
  const current = indexQuotes[quote.symbol]?.quote
  if (!current || quote.timestamp >= current.timestamp) indexQuotes[quote.symbol] = { quote }
}

export function refreshIndexQuotes(force = false): Promise<void> {
  if (refreshInFlight) return refreshInFlight
  if (!force && Date.now() - lastRefresh < 60_000) return Promise.resolve()
  refreshInFlight = Promise.all(
    MARKET_INDEXES.map(async ({ symbol }) => {
      try {
        const { quote } = await readMarketIndex(symbol, { count: 1 })
        rememberIndexQuote(quote)
      } catch {
        indexQuotes[symbol] = { quote: indexQuotes[symbol]?.quote, unavailable: true }
      }
    }),
  )
    .then(() => {
      lastRefresh = Date.now()
    })
    .finally(() => {
      refreshInFlight = undefined
    })
  return refreshInFlight
}

export function indexPercent(raw: string): string {
  const change = Number(raw)
  const rounded = change.toFixed(2)
  if (Number(rounded) === 0) return '0.00%'
  return change > 0 ? `+${rounded}%` : `${rounded}%`
}

export function indexTone(raw?: string): 'up' | 'down' | '' {
  const change = Number(Number(raw).toFixed(2))
  return change > 0 ? 'up' : change < 0 ? 'down' : ''
}
