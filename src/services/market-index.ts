import { marketDate, parseTencentDailyRows, price, record } from './parsers'
import { requestJson } from './transport'

export const MARKET_INDEXES = [
  { symbol: 'sh000001', code: '000001', name: '上证指数' },
  { symbol: 'sz399001', code: '399001', name: '深证成指' },
  { symbol: 'sz399006', code: '399006', name: '创业板指' },
  { symbol: 'sh000300', code: '000300', name: '沪深300' },
] as const

type MarketIndexDefinition = (typeof MARKET_INDEXES)[number]
export type MarketIndexSymbol = MarketIndexDefinition['symbol']

export interface MarketIndexQuote {
  symbol: MarketIndexSymbol
  name: string
  value: string
  previousClose: string
  change: string
  changePercent: string
  /** 来源给出的上海时间。 */
  timestamp: string
  source: string
}

export interface MarketIndexDailyPoint {
  date: string
  open: string
  high: string
  low: string
  close: string
  volume: string
}

export interface MarketIndexMinutePoint {
  time: string
  value: string
  volume: string
}

interface MarketIndexRange {
  start?: string
  end?: string
  count?: number
}

const maxDailyRows = 750
const dayMs = 86_400_000

function indexDefinition(symbol: MarketIndexSymbol): MarketIndexDefinition {
  const instrument = MARKET_INDEXES.find((item) => item.symbol === symbol)
  if (!instrument) throw new Error('指数代码无效')
  return instrument
}

function indexResponse(raw: unknown, symbol: MarketIndexSymbol) {
  const instrument = indexDefinition(symbol)
  const body = record(raw)
  if (body.code !== 0) throw new Error('指数行情来源暂不可用')
  const data = record(record(body.data)[symbol])
  const fields = record(data.qt)[symbol]
  if (
    !Array.isArray(fields) ||
    String(fields[2]) !== instrument.code ||
    String(fields[1]).trim() !== instrument.name
  )
    throw new Error('指数代码或名称与行情不一致')
  return { instrument, data, fields }
}

function quotedChange(value: unknown): string {
  const text = String(value ?? '')
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(text) || !Number.isFinite(Number(text)))
    throw new Error('指数涨跌数据无效')
  return text
}

/** 保留服务端报价的时间和涨跌口径。 */
function parseIndexQuote(instrument: MarketIndexDefinition, fields: unknown[]): MarketIndexQuote {
  const stamp = String(fields[30])
  if (!/^\d{14}$/.test(stamp)) throw new Error('指数报价时间缺失')
  const day = marketDate(`${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`)
  const hour = stamp.slice(8, 10)
  const minute = stamp.slice(10, 12)
  const second = stamp.slice(12)
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59)
    throw new Error('指数报价时间无效')
  return {
    symbol: instrument.symbol,
    name: instrument.name,
    value: price(fields[3]),
    previousClose: price(fields[4]),
    change: quotedChange(fields[31]),
    changePercent: quotedChange(fields[32]),
    timestamp: `${day} ${hour}:${minute}:${second}`,
    source: '腾讯财经',
  }
}

export function parseMarketIndex(
  raw: unknown,
  symbol: MarketIndexSymbol,
): { quote: MarketIndexQuote; daily: MarketIndexDailyPoint[] } {
  const { instrument, data, fields } = indexResponse(raw, symbol)
  const daily = parseTencentDailyRows(data.day, '指数').map(({ value, ...point }) => ({
    ...point,
    close: value,
  }))
  if (new Set(daily.map((point) => point.date)).size !== daily.length)
    throw new Error('指数日线日期重复')
  return { quote: parseIndexQuote(instrument, fields), daily }
}

export function parseMarketIndexMinute(
  raw: unknown,
  symbol: MarketIndexSymbol,
): { quote: MarketIndexQuote; date: string; points: MarketIndexMinutePoint[] } {
  const { instrument, data, fields } = indexResponse(raw, symbol)
  const minute = record(data.data)
  const stamp = String(minute.date)
  const rows = minute.data
  if (!/^\d{8}$/.test(stamp) || !Array.isArray(rows) || !rows.length)
    throw new Error('指数分时日期或序列缺失')
  const date = marketDate(`${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`)
  const samples = rows
    .map((row) => {
      if (typeof row !== 'string') throw new Error('指数分时格式无效')
      const [stamp, value, volume] = row.trim().split(/\s+/)
      if (!/^(?:[01]\d|2[0-3])[0-5]\d$/.test(stamp)) throw new Error('指数分时时刻无效')
      const cumulativeVolume = Number(volume)
      if (!/^\d+(?:\.0+)?$/.test(volume) || !Number.isSafeInteger(cumulativeVolume))
        throw new Error('指数分时成交量无效')
      return {
        time: `${stamp.slice(0, 2)}:${stamp.slice(2)}`,
        value: price(value),
        cumulativeVolume,
      }
    })
    .sort((a, b) => a.time.localeCompare(b.time))
  if (new Set(samples.map((point) => point.time)).size !== samples.length)
    throw new Error('指数分时时刻重复')
  const points = samples.map(({ time, value, cumulativeVolume }, index) => {
    const volume = cumulativeVolume - (samples[index - 1]?.cumulativeVolume ?? 0)
    if (volume < 0) throw new Error('指数分时成交量无效')
    return { time, value, volume: String(volume) }
  })
  return { quote: parseIndexQuote(instrument, fields), date, points }
}

export async function readMarketIndex(
  symbol: MarketIndexSymbol,
  { start, end, count = 180 }: MarketIndexRange = {},
): Promise<{ quote: MarketIndexQuote; daily: MarketIndexDailyPoint[] }> {
  indexDefinition(symbol)
  if (start !== undefined) marketDate(start)
  if (end !== undefined) marketDate(end)
  if (start && end && start > end) throw new Error('指数历史起止日期无效')
  if (!Number.isInteger(count) || count < 1 || count > maxDailyRows)
    throw new Error('指数历史条数无效')
  const raw = await requestJson(
    'tencent',
    `/appstock/app/fqkline/get?param=${symbol},day,${start ?? ''},${end ?? ''},${count},`,
  )
  const { quote, daily } = parseMarketIndex(raw, symbol)
  return {
    quote,
    daily: daily.filter((point) => (!start || point.date >= start) && (!end || point.date <= end)),
  }
}

export async function readMarketIndexMinute(symbol: MarketIndexSymbol) {
  indexDefinition(symbol)
  const raw = await requestJson('tencent', `/appstock/app/minute/query?code=${symbol}`)
  return parseMarketIndexMinute(raw, symbol)
}

/** 遍历明确日期范围，避免历史较长时由行情服务截断较早交易日。 */
export async function readMarketIndexHistory(
  symbol: MarketIndexSymbol,
  start: string,
  end: string,
): Promise<MarketIndexDailyPoint[]> {
  const first = Date.parse(marketDate(start))
  const last = Date.parse(marketDate(end))
  if (first > last) throw new Error('指数历史起止日期无效')
  const window = 730 * dayMs
  const points: MarketIndexDailyPoint[] = []
  for (let left = first; left <= last; left += window) {
    const right = Math.min(left + window - dayMs, last)
    const chunkStart = new Date(left).toISOString().slice(0, 10)
    const chunkEnd = new Date(right).toISOString().slice(0, 10)
    const { daily, quote } = await readMarketIndex(symbol, {
      start: chunkStart,
      end: chunkEnd,
      count: maxDailyRows,
    })
    const [quotedDay, quotedTime] = quote.timestamp.split(' ')
    // 对照与结算只取收盘点位，日线接口也会附带尚未收盘的一根 K 线。
    points.push(...daily.filter((point) => point.date !== quotedDay || quotedTime >= '15:00:00'))
  }
  return points
}
