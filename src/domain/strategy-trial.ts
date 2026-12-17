import type Decimal from 'decimal.js'
import { D, decimalInput, money } from './money'

export type TrialCode = '600989' | '513130' | '510300' | '008114' | '513500'

/** 两条账共用的期初实物和市值快照。 */
export interface TrialSnapshot {
  startDate: string
  /** 0.1.17 的旧备份字段，新版的记账和估值不使用该日期。 */
  endDate?: string
  cash: string
  positions: { code: TrialCode; qty: string; unitCost: string; price: string; priceDate: string }[]
}

/** 两条账以同样的成交、净入金和收益事件重放。 */
export interface TrialEvent {
  id: string
  kind: 'buy' | 'sell' | 'deposit' | 'withdraw' | 'income'
  date: string
  code?: TrialCode
  qty?: string
  price?: string
  fee?: string
  amount?: string
  note?: string
}

/** 估值依据必须携带实际行情日期。 */
export interface TrialMark {
  price: string
  date: string
}

export type TrialMarks = Partial<Record<TrialCode, TrialMark>>

/** 调仓建议为给定报价下的估算成交数量。 */
export interface TrialAction {
  code: TrialCode
  side: 'buy' | 'sell'
  qty: string
  price: string
  reason: string
}

/** 盈亏以启动时的市值为基准并扣除净入金。 */
export interface TrialResult {
  cash: string
  positions: Partial<Record<TrialCode, string>>
  value: string
  pnl: string
  netFlows: string
  complete: boolean
}

export const TRIAL_NAMES: Record<TrialCode, string> = {
  '600989': '宝丰能源',
  '513130': '恒生科技ETF',
  '510300': '沪深300ETF',
  '008114': '红利低波动100联接A',
  '513500': '标普500ETF博时',
}

export const TRIAL_TARGETS: Record<TrialCode, number> = {
  '600989': 0,
  '513130': 0.1,
  '510300': 0.25,
  '008114': 0.1,
  '513500': 0.15,
}

const codes: TrialCode[] = ['600989', '510300', '008114', '513130', '513500']
const cashTarget = new D('0.4')
const weightBand = new D('0.05')
const feeRate = new D('0.0015')
const maxPremium = 0.01

/** 校验严格的日历日期，便于按交易日重放。 */
function assertDay(day: string): void {
  if (
    typeof day !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    Number.isNaN(Date.parse(day)) ||
    new Date(day).toISOString().slice(0, 10) !== day
  ) {
    throw new Error('策略对照日期无效')
  }
}

/** 只允许对话中约定的五个标的。 */
function isTrialCode(code: unknown): code is TrialCode {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(TRIAL_TARGETS, code)
}

/** 校验期初日期、现金和持仓快照。 */
export function validateTrialSnapshot(snapshot: TrialSnapshot): void {
  if (!snapshot || !Array.isArray(snapshot.positions)) throw new Error('期初持仓快照无效')
  assertDay(snapshot.startDate)
  const cash = decimalInput(snapshot.cash, '期初现金', 2, true)
  if (!snapshot.positions.length && cash.isZero()) throw new Error('期初资产必须大于零')
  const seen = new Set<TrialCode>()
  for (const position of snapshot.positions) {
    if (!position || !isTrialCode(position.code) || seen.has(position.code))
      throw new Error('期初持仓标的无效或重复')
    seen.add(position.code)
    decimalInput(position.qty, '期初数量')
    decimalInput(position.unitCost, '期初单位成本', 8, true)
    decimalInput(position.price, '期初估值')
    assertDay(position.priceDate)
    if (position.priceDate > snapshot.startDate) throw new Error('估值日期晚于期初日期')
  }
}

/** 校验单笔录入，交易从共同的期初日期开始。 */
function validateEvent(snapshot: TrialSnapshot, event: TrialEvent, seen: Set<string>): void {
  if (
    !event ||
    typeof event.id !== 'string' ||
    !event.id.trim() ||
    event.id.length > 150 ||
    seen.has(event.id)
  )
    throw new Error('操作记录编号无效或重复')
  seen.add(event.id)
  assertDay(event.date)
  if (event.date < snapshot.startDate) throw new Error('操作日期早于期初持仓日期')
  if (event.note !== undefined && (typeof event.note !== 'string' || event.note.length > 500))
    throw new Error('备注最多500字')
  if (event.kind === 'buy' || event.kind === 'sell') {
    if (!isTrialCode(event.code)) throw new Error('成交标的无效')
    decimalInput(event.qty ?? '', '成交数量')
    decimalInput(event.price ?? '', '成交价')
    decimalInput(event.fee ?? '0', '成交费用', 2, true)
    return
  }
  if (!['deposit', 'withdraw', 'income'].includes(event.kind)) throw new Error('操作类型无效')
  if (event.code !== undefined && !isTrialCode(event.code)) throw new Error('资金记录标的无效')
  decimalInput(event.amount ?? '', '资金金额', 2)
}

/** 以分为结算精度，真实与模拟成交使用相同的金额规则。 */
function settlement(gross: Decimal): Decimal {
  return new D(money(gross))
}

/** 同一份账可以一次估值，也可以随交易日向前逐笔重放。 */
export function replayTrialEvents(snapshot: TrialSnapshot, events: TrialEvent[]) {
  validateTrialSnapshot(snapshot)
  if (!Array.isArray(events)) throw new Error('操作记录格式无效')
  let cash = new D(snapshot.cash)
  let baseline = cash
  let netFlows = new D(0)
  const shares: Partial<Record<TrialCode, Decimal>> = {}
  const lastMarks: TrialMarks = {}
  for (const position of snapshot.positions) {
    shares[position.code] = new D(position.qty)
    baseline = baseline.plus(shares[position.code]!.times(position.price))
    lastMarks[position.code] = { price: position.price, date: position.priceDate }
  }
  const seen = new Set<string>()
  for (const event of events) validateEvent(snapshot, event, seen)
  const ordered = [...events].sort((a, b) => a.date.localeCompare(b.date))
  let next = 0
  return {
    baseline,
    advance(through?: string) {
      while (next < ordered.length && (through === undefined || ordered[next].date <= through)) {
        const event = ordered[next++]
        if (event.kind === 'buy' || event.kind === 'sell') {
          const code = event.code!
          const qty = new D(event.qty!)
          const before = shares[code] ?? new D(0)
          const gross = settlement(qty.times(event.price!))
          const fee = new D(event.fee ?? '0')
          shares[code] = event.kind === 'buy' ? before.plus(qty) : before.minus(qty)
          if (shares[code]!.lt(0)) throw new Error(`${TRIAL_NAMES[code]}卖出数量超过持仓`)
          cash = cash.plus(event.kind === 'buy' ? gross.neg().minus(fee) : gross.minus(fee))
          lastMarks[code] = { price: event.price!, date: event.date }
        } else {
          const signed = new D(event.amount!).times(event.kind === 'withdraw' ? -1 : 1)
          cash = cash.plus(signed)
          if (event.kind !== 'income') netFlows = netFlows.plus(signed)
        }
        if (cash.lt(0)) throw new Error(`${event.date}记录导致可用现金不足`)
      }
      return { cash, netFlows, shares, lastMarks }
    },
  }
}

/** 按日期和同日录入顺序重放，期初成本仅用于展示历史持仓成本。 */
export function projectTrial(
  snapshot: TrialSnapshot,
  events: TrialEvent[],
  marks: TrialMarks = {},
): TrialResult {
  const ledger = replayTrialEvents(snapshot, events)
  const { cash, netFlows, shares, lastMarks } = ledger.advance()
  const positions: TrialResult['positions'] = {}
  let value = cash
  let complete = true
  for (const code of codes) {
    const qty = shares[code]
    if (!qty?.gt(0)) continue
    positions[code] = qty.toFixed()
    const observed = marks[code]
    const fallback = lastMarks[code]
    if (observed) {
      assertDay(observed.date)
      decimalInput(observed.price, '行情价格')
    }
    const fresh = observed && (!fallback || observed.date >= fallback.date)
    const price = fresh ? observed.price : fallback?.price
    if (!fresh && (events.length > 0 || !fallback)) complete = false
    if (price) value = value.plus(qty.times(price))
  }
  return {
    cash: money(cash),
    positions,
    value: money(value),
    pnl: money(value.minus(ledger.baseline).minus(netFlows)),
    netFlows: money(netFlows),
    complete,
  }
}

/** 按单边0.15%计入模拟成本，费用独立保存。 */
export function trialEstimatedFee(qty: string, price: string): string {
  return money(new D(qty).times(price).times(feeRate))
}

/** 场内买入及部分卖出按整手，场外基金份额保留两位。 */
function roundUnits(code: TrialCode, shares: Decimal): Decimal {
  return code === '008114'
    ? shares.toDecimalPlaces(2, D.ROUND_DOWN)
    : shares.div(100).floor().times(100)
}

/** 按启动、季度和美股溢价规则计算目标差额，优先卖出释放资金。 */
export function planTrial(
  snapshot: TrialSnapshot,
  events: TrialEvent[],
  marks: TrialMarks,
  kind: 'initial' | 'quarter' | 'overseas',
  premium?: number,
  rebalanceConfirmed = false,
): TrialAction[] {
  const portfolio = projectTrial(snapshot, events, marks)
  const netValue = new D(portfolio.value)
  if (!portfolio.complete || netValue.lte(0)) return []
  const canBuyOverseas =
    premium !== undefined && Number.isFinite(premium) && premium > -1 && premium <= maxPremium
  const currentWeights = Object.fromEntries(
    codes.map((code) => [
      code,
      new D(portfolio.positions[code] ?? 0).times(marks[code]?.price ?? 0).div(netValue),
    ]),
  ) as Record<TrialCode, Decimal>
  if (codes.some((code) => portfolio.positions[code] && !marks[code])) return []

  const proposedWeights = Object.fromEntries(
    codes.map((code) => [code, new D(TRIAL_TARGETS[code])]),
  ) as Record<TrialCode, Decimal>
  const plannedCash = new D(portfolio.cash).div(netValue)
  const skippedOverseas = canBuyOverseas
    ? new D(0)
    : D.max(0, proposedWeights['513500'].minus(currentWeights['513500']))
  proposedWeights['513500'] = proposedWeights['513500'].minus(skippedOverseas)
  const cashFloor = cashTarget.plus(skippedOverseas)
  if (
    kind === 'quarter' &&
    !rebalanceConfirmed &&
    !codes.some((code) =>
      currentWeights[code].minus(proposedWeights[code]).abs().gte(weightBand),
    ) &&
    plannedCash.minus(cashFloor).abs().lt(weightBand)
  )
    return []
  if (kind === 'overseas' && !canBuyOverseas) return []

  const working = kind === 'overseas' ? (['513500'] as const) : codes
  const reason =
    kind === 'initial' ? '期初配置' : kind === 'quarter' ? '季度调仓' : '标普500参考溢价符合条件'
  let available = new D(portfolio.cash)
  const sells: TrialAction[] = []
  const buys: TrialAction[] = []
  for (const code of working) {
    const mark = marks[code]
    if (
      !mark ||
      (kind === 'initial' &&
        code === '008114' &&
        currentWeights[code].minus(TRIAL_TARGETS[code]).abs().lt(weightBand))
    )
      continue
    const holding = new D(portfolio.positions[code] ?? 0)
    const desired = roundUnits(code, netValue.times(proposedWeights[code]).div(mark.price))
    if (holding.gt(desired)) {
      if (
        kind === 'overseas' ||
        (code === '513500' && !canBuyOverseas && currentWeights[code].lte(TRIAL_TARGETS[code]))
      )
        continue
      const qty = desired.isZero() ? holding : roundUnits(code, holding.minus(desired))
      if (qty.isZero()) continue
      const quantity = qty.toFixed()
      sells.push({ code, side: 'sell', qty: quantity, price: mark.price, reason })
      // 场外赎回款未结算前不计入同一批场内买入预算。
      if (code !== '008114')
        available = available
          .plus(settlement(qty.times(mark.price)))
          .minus(trialEstimatedFee(quantity, mark.price))
    }
  }
  for (const code of working) {
    const mark = marks[code]
    if (
      !mark ||
      (code === '513500' && !canBuyOverseas) ||
      (kind === 'initial' &&
        code === '008114' &&
        currentWeights[code].minus(TRIAL_TARGETS[code]).abs().lt(weightBand))
    )
      continue
    const budget = available.minus(netValue.times(cashFloor))
    if (budget.lte(0)) break
    const holding = new D(portfolio.positions[code] ?? 0)
    const desired = roundUnits(code, netValue.times(proposedWeights[code]).div(mark.price))
    const affordable = roundUnits(code, budget.div(new D(mark.price).times(feeRate.plus(1))))
    const qty = D.min(roundUnits(code, desired.minus(holding)), affordable)
    if (qty.lte(0)) continue
    const quantity = qty.toFixed()
    buys.push({ code, side: 'buy', qty: quantity, price: mark.price, reason })
    available = available
      .minus(settlement(qty.times(mark.price)))
      .minus(trialEstimatedFee(quantity, mark.price))
  }
  return [...sells, ...buys]
}
