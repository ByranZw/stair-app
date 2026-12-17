import type { CorporateHint, Instrument } from '../domain/market'
import type { TrialCode, TrialMark, TrialMarks } from '../domain/strategy-trial'
import { parseCorporateHints } from './corporate-hints'
import { readFundHistory } from './fund-history'
import { marketDate, parseEtf, parseFund, price, record } from './parsers'
import { parseStock } from './stocks'
import { requestJson, requestText } from './transport'

const instruments = {
  '600989': {
    id: 'STOCK:sh:600989',
    code: '600989',
    name: '宝丰能源',
    type: 'STOCK',
    market: 'sh',
    currency: 'CNY',
  },
  '510300': { id: 'ETF:510300', code: '510300', name: '沪深300ETF', type: 'ETF', market: 'sh' },
  '513130': { id: 'ETF:513130', code: '513130', name: '恒生科技ETF', type: 'ETF', market: 'sh' },
  '513500': { id: 'ETF:513500', code: '513500', name: '标普500ETF', type: 'ETF', market: 'sh' },
  '008114': { id: 'FUND:008114', code: '008114', name: '红利低波动100联接A', type: 'FUND' },
} satisfies Record<TrialCode, Instrument>
const exchangeCodes = ['600989', '510300', '513130', '513500'] as const
const fundCodes = ['510300', '513130', '513500', '008114'] as const
const tencentPath = '/appstock/app/fqkline/get'
const freshnessMs = 3 * 60 * 1000
const dayMs = 24 * 60 * 60 * 1000

/** 对照只读取这五个公开标的的价格、净值和交易日。 */
export interface TrialMarket {
  day: string
  marks: TrialMarks
  opens: Partial<Record<TrialCode, TrialMark>>
  live?: TrialMark
  premium?: number
  tradable: boolean
  closed: boolean
  sessions?: string[]
  dividends?: Partial<Record<TrialCode, CorporateHint[]>>
}

/** 两条账户曲线共用同一交易日历和真实收盘估值。 */
export interface TrialCloseHistory {
  sessions: string[]
  marksByDate: Record<string, TrialMarks>
}

/** 国内交易日与设备时区无关。 */
export function trialShanghaiDay(now = Date.now()): string {
  return new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

/** 实时价格须与当前的沪市常规连续竞价时段对应。 */
export function isTrialLiveQuote(stamp: string, now = Date.now()): boolean {
  const shanghai = new Date(now + 8 * 60 * 60 * 1000)
  if (shanghai.getUTCDay() === 0 || shanghai.getUTCDay() === 6) return false
  const local = shanghai.toISOString()
  const time = local.slice(11, 19)
  const duringSession =
    (time >= '09:30:00' && time < '11:30:00') || (time >= '13:00:00' && time < '15:00:00')
  if (!duringSession || stamp.slice(0, 10) !== local.slice(0, 10)) return false
  const clock = stamp.slice(11)
  const timestamp = Date.parse(`${stamp.replace(' ', 'T')}+08:00`)
  return (
    Number.isFinite(timestamp) &&
    now >= timestamp &&
    now - timestamp <= freshnessMs &&
    ((clock >= '09:30:00' && clock < '11:30:00') || (clock >= '13:00:00' && clock < '15:00:00'))
  )
}

/** 腾讯同条报价的参考净值位于第78位，仅在该报价仍有效时计算折溢价。 */
export function parseTrialPremium(
  raw: unknown,
  stamp: string,
  now = Date.now(),
): number | undefined {
  if (!isTrialLiveQuote(stamp, now)) return
  try {
    const node = record(record(record(raw).data).sh513500)
    const fields = record(node.qt).sh513500
    const expectedStamp = stamp.replace(/[- :]/g, '')
    if (!Array.isArray(fields) || fields[2] !== '513500' || fields[30] !== expectedStamp) return
    const premium = Number(price(fields[3])) / Number(price(fields[78])) - 1
    return Number.isFinite(premium) ? premium : undefined
  } catch {
    return
  }
}

/** 未复权日线保留真实开盘价和收盘价。 */
async function readListed(
  code: (typeof exchangeCodes)[number],
  start: string,
  end: string,
  count: number,
) {
  const raw = await requestJson(
    'tencent',
    `${tencentPath}?param=sh${code},day,${start},${end},${count},`,
  )
  const instrument = instruments[code]
  const result = code === '600989' ? parseStock(raw, instrument) : parseEtf(raw, instrument)
  return { ...result, raw }
}

/** 场外基金成交按所属日正式净值结算。 */
async function readFund(day = '') {
  return parseFund(
    await requestJson(
      'fund-nav',
      `/f10/lsjz?fundCode=008114&pageIndex=1&pageSize=1&startDate=${day}&endDate=${day}`,
    ),
    instruments['008114'],
  ).quote
}

/** 份额现金分红随正式公告更新。 */
async function readDividends(code: (typeof fundCodes)[number]): Promise<CorporateHint[]> {
  const raw = await requestText('fund-actions', `/fhsp_${code}.html`)
  return parseCorporateHints(raw, instruments[code])
}

/** 按有界区间查询，既满足场内条数上限，也留足正式净值页数。 */
function trialHistoryRanges(start: string, end: string): { from: string; to: string }[] {
  const first = Date.parse(marketDate(start))
  const last = Date.parse(marketDate(end))
  if (first > last) throw new Error('历史行情起始日期晚于截止日期')
  const cutoff = Math.min(last, Date.parse(trialShanghaiDay()))
  const ranges: { from: string; to: string }[] = []
  for (let cursor = first; cursor <= cutoff; cursor += 365 * dayMs) {
    const from = new Date(cursor).toISOString().slice(0, 10)
    const to = new Date(Math.min(cursor + 364 * dayMs, cutoff)).toISOString().slice(0, 10)
    ranges.push({ from, to })
  }
  return ranges
}

/** 从沪深300 ETF的实际成交日生成日历，不用日期推算节假日。 */
export async function fetchTrialSessions(
  start: string,
  end = trialShanghaiDay(),
): Promise<string[]> {
  const sessions = new Set<string>()
  for (const { from, to } of trialHistoryRanges(start, end)) {
    const anchor = await readListed('510300', from, to, 365)
    for (const point of anchor.history.points) {
      if (point.date >= from && point.date <= to && Number(point.volume) > 0) {
        sessions.add(point.date)
      }
    }
  }
  return [...sessions].sort()
}

/** 走势只读取未复权收盘价和所属日正式净值，缺失日交给估值层处理。 */
export async function fetchTrialCloseHistory(
  start: string,
  end: string,
): Promise<TrialCloseHistory> {
  const sessions = new Set<string>()
  const marksByDate: Record<string, TrialMarks> = {}
  for (const { from, to } of trialHistoryRanges(start, end)) {
    const [listed, fund] = await Promise.all([
      Promise.allSettled(exchangeCodes.map((code) => readListed(code, from, to, 365))),
      readFundHistory(instruments['008114'], 365, (page) =>
        requestJson(
          'fund-nav',
          `/f10/lsjz?fundCode=008114&pageIndex=${page}&pageSize=20&startDate=${from}&endDate=${to}`,
        ),
      ).catch(() => undefined),
    ])
    // 没有基准交易日历不能默默跳过一段时间。
    if (listed[1].status === 'rejected') throw listed[1].reason
    for (const [index, row] of listed.entries()) {
      if (row.status !== 'fulfilled') continue
      const code = exchangeCodes[index]
      for (const point of row.value.history.points) {
        const confirmed =
          point.date < trialShanghaiDay() || row.value.quote.date >= `${point.date} 15:00:00`
        if (!confirmed || point.date < from || point.date > to || Number(point.volume) <= 0)
          continue
        if (code === '510300') sessions.add(point.date)
        ;(marksByDate[point.date] ??= {})[code] = { date: point.date, price: point.value }
      }
    }
    for (const point of fund?.history.points ?? []) {
      if (point.date >= from && point.date <= to)
        (marksByDate[point.date] ??= {})['008114'] = { date: point.date, price: point.value }
    }
  }
  return { sessions: [...sessions].sort(), marksByDate }
}

/** 取指定交易日的原始开收盘价，或当前最新交易日的可用报价。 */
export async function fetchTrialMarket(day?: string): Promise<TrialMarket> {
  if (day) marketDate(day)
  const [listed, fund, dividendResults] = await Promise.all([
    Promise.allSettled(
      exchangeCodes.map((code) =>
        readListed(code, day ?? '', day ?? '', day ? 5 : code === '510300' ? 640 : 6),
      ),
    ),
    Promise.allSettled([readFund(day)]).then(([result]) => result),
    day ? Promise.resolve([]) : Promise.allSettled(fundCodes.map(readDividends)),
  ])
  const now = Date.now()
  const today = trialShanghaiDay(now)
  const anchor = listed[1]
  if (!day && anchor.status === 'rejected') throw anchor.reason
  const anchorRows = anchor.status === 'fulfilled' ? anchor.value.history.points : []
  const sessions = anchorRows.map((point) => point.date).filter((date) => date <= today)
  const anchorQuote = anchor.status === 'fulfilled' ? anchor.value.quote : undefined
  const marketLive = Boolean(
    anchorQuote &&
      anchorRows.some((point) => point.date === today && Number(point.volume) > 0) &&
      isTrialLiveQuote(anchorQuote.date, now),
  )
  const target = day ?? (marketLive ? today : sessions[sessions.length - 1])
  if (!target || target > today) throw new Error('指定交易日没有有效行情')
  const marks: TrialMarks = {}
  const opens: TrialMarket['opens'] = {}
  const dividends: NonNullable<TrialMarket['dividends']> = {}
  let premium: number | undefined
  let live: TrialMark | undefined
  for (const [index, response] of listed.entries()) {
    if (response.status === 'rejected') continue
    const code = exchangeCodes[index]
    const { history, quote, raw } = response.value
    const point = history.points.find((row) => row.date === target)
    const closeIsFinal = target < today || quote.date >= `${target} 15:00:00`
    const valuationPoint = closeIsFinal ? point : undefined
    const confirmedPoint =
      valuationPoint ??
      (!day ? [...history.points].reverse().find((row) => row.date < target) : undefined)
    if (confirmedPoint) marks[code] = { price: confirmedPoint.value, date: confirmedPoint.date }
    if (point?.open && Number(point.volume) > 0) opens[code] = { price: point.open, date: target }
    if (code === '513500' && target === today && marketLive) {
      premium = parseTrialPremium(raw, quote.date, now)
      if (premium !== undefined && point && Number(point.volume) > 0)
        live = { price: quote.value, date: target }
    }
  }
  if (fund.status === 'fulfilled' && fund.value.date <= target) {
    const official = { price: fund.value.value, date: fund.value.date }
    if (!day || official.date === target) marks['008114'] = official
    // 场外基金成交价为当天正式净值，便于统一按同一个交易日回补。
    if (official.date === target) opens['008114'] = official
  }
  for (const [index, response] of dividendResults.entries()) {
    if (response.status === 'fulfilled') dividends[fundCodes[index]] = response.value
  }
  const closed =
    sessions.includes(target) &&
    (target < today || Boolean(anchorQuote && anchorQuote.date >= `${target} 15:00:00`))
  return {
    day: target,
    marks,
    opens,
    live,
    premium: live ? premium : undefined,
    tradable: target === today && marketLive,
    closed,
    ...(!day ? { sessions, dividends } : {}),
  }
}
