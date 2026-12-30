import type Decimal from 'decimal.js'
import { D, decimalInput, money } from './money'
import {
  TRIAL_NAMES,
  replayTrialEvents,
  type TrialCode,
  type TrialEvent,
  type TrialMarks,
  type TrialSnapshot,
} from './strategy-trial'

/** 两组收益率使用百分数，例如 1.25 对应 1.25%。盈亏以元计。 */
export interface TrialTrendPoint {
  date: string
  actualReturn: number
  modelReturn: number
  actualPnl: string
  modelPnl: string
}

/** 行情缺失时保留截至最后一个完整交易日的曲线。 */
export interface TrialTrendResult {
  points: TrialTrendPoint[]
  through: string
  waiting?: string
}

type TrialBalance = ReturnType<ReturnType<typeof replayTrialEvents>['advance']>

/** 对当日收盘持有的资产估值，要求使用同一交易日行情。 */
function closeValue(balance: TrialBalance, day: string, marks: TrialMarks) {
  let value = balance.cash
  for (const [key, qty] of Object.entries(balance.shares)) {
    if (!qty.gt(0)) continue
    const code = key as TrialCode
    const mark = marks[code]
    if (mark?.date !== day) return { missing: code }
    value = value.plus(qty.times(decimalInput(mark.price, '收盘价')))
  }
  return { value }
}

/** 日流水按期初处理。若当日转出耗尽期初资金，按期末转出计算该日收益。 */
function dailyFactor(previous: Decimal, value: Decimal, flow: Decimal): Decimal {
  const capital = previous.plus(flow)
  if (capital.gt(0)) return value.div(capital)
  if (previous.gt(0)) return value.minus(flow).div(previous)
  return new D(1)
}

/** 按有效交易日比较两边整户收益，外部转入转出从盈亏和收益率中扣除。 */
export function buildTrialTrend(
  snapshot: TrialSnapshot,
  actual: TrialEvent[],
  model: TrialEvent[],
  sessions: string[],
  marksByDate: Record<string, TrialMarks>,
): TrialTrendResult {
  const actualLedger = replayTrialEvents(snapshot, actual)
  const modelLedger = replayTrialEvents(snapshot, model)
  const baseline = actualLedger.baseline
  let lastActual = baseline
  let lastModel = baseline
  let lastActualFlows = new D(0)
  let lastModelFlows = new D(0)
  let actualFactor = new D(1)
  let modelFactor = new D(1)
  let through = snapshot.startDate
  const points: TrialTrendPoint[] = [
    { date: through, actualReturn: 0, modelReturn: 0, actualPnl: '0.00', modelPnl: '0.00' },
  ]
  for (const date of [...new Set(sessions)].sort()) {
    if (date <= snapshot.startDate) continue
    const actualBalance = actualLedger.advance(date)
    const modelBalance = modelLedger.advance(date)
    const marks = marksByDate[date] ?? {}
    const actualClose = closeValue(actualBalance, date, marks)
    const modelClose = closeValue(modelBalance, date, marks)
    const actualValue = actualClose.value
    const modelValue = modelClose.value
    if (actualValue === undefined || modelValue === undefined) {
      const missing = actualClose.missing ?? modelClose.missing
      return {
        points,
        through,
        waiting: `${date} 暂缺${missing ? TRIAL_NAMES[missing] + '的' : ''}收盘行情`,
      }
    }

    actualFactor = actualFactor.times(
      dailyFactor(lastActual, actualValue, actualBalance.netFlows.minus(lastActualFlows)),
    )
    modelFactor = modelFactor.times(
      dailyFactor(lastModel, modelValue, modelBalance.netFlows.minus(lastModelFlows)),
    )
    points.push({
      date,
      actualReturn: actualFactor.minus(1).times(100).toNumber(),
      modelReturn: modelFactor.minus(1).times(100).toNumber(),
      actualPnl: money(actualValue.minus(baseline).minus(actualBalance.netFlows)),
      modelPnl: money(modelValue.minus(baseline).minus(modelBalance.netFlows)),
    })
    through = date
    lastActual = actualValue
    lastModel = modelValue
    lastActualFlows = actualBalance.netFlows
    lastModelFlows = modelBalance.netFlows
  }
  return { points, through }
}

/** 指数只按共同估值日比较，基准日保留采用的实际收盘日期。 */
export interface TrialBenchmark {
  baseDate: string
  returns: ReadonlyMap<string, number>
}

/** 回看常规休市和长假，缓存与基准搜索共用相同边界。 */
export function trialBenchmarkHistoryStart(start: string): string {
  return new Date(Date.parse(start) - 14 * 86_400_000).toISOString().slice(0, 10)
}

/** 期初遇到休市沿用此前最近一次收盘，后续缺报的日期留空。 */
export function buildTrialBenchmark(
  points: readonly TrialTrendPoint[],
  closes: ReadonlyMap<string, string>,
): TrialBenchmark | undefined {
  const start = points[0]?.date
  if (!start) return
  const earliest = trialBenchmarkHistoryStart(start)
  let baseDate = ''
  for (const date of closes.keys()) {
    if (date >= earliest && date <= start && date > baseDate) baseDate = date
  }
  const base = closes.get(baseDate)
  if (!base) return
  const returns = new Map([[start, 0]])
  for (const { date } of points.slice(1)) {
    const close = closes.get(date)
    if (close) returns.set(date, new D(close).div(base).minus(1).times(100).toNumber())
  }
  return { baseDate, returns }
}
