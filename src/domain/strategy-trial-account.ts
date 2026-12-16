import type { Book, Projection } from './book'
import { D, decimalInput, money, validDate } from './money'
import {
  validateTrialSnapshot,
  type TrialCode,
  type TrialMark,
  type TrialMarks,
  type TrialSnapshot,
} from './strategy-trial'

/** 账户持仓和行情缓存使用相同的标的身份。 */
export const TRIAL_INSTRUMENT_IDS: Record<TrialCode, string> = {
  '600989': 'STOCK:sh:600989',
  '510300': 'ETF:510300',
  '513130': 'ETF:513130',
  '513500': 'ETF:513500',
  '008114': 'FUND:008114',
}
const codeByInstrumentId = new Map(
  Object.entries(TRIAL_INSTRUMENT_IDS).map(([code, id]) => [id, code as TrialCode]),
)

/** 保留实际数量和加权成本，行情未到时仍可预览该持仓。 */
export interface TrialAccountPosition {
  code: TrialCode
  qty: string
  unitCost: string
  price?: string
  priceDate?: string
}

/** 展示同一次账本重放生成的余额、持仓和估值。 */
export interface TrialAccountPreview {
  accountId: string
  accountName: string
  startDate: string
  cash: string
  value?: string
  positions: TrialAccountPosition[]
  skipped: { code: string; name: string }[]
  missing: string[]
  snapshot?: TrialSnapshot
  issue?: string
}

/** 只采用已发布且截至期初日可用的有效价格。 */
function usableMark(mark: TrialMark | undefined, startDate: string): TrialMark | undefined {
  if (!mark || mark.date > startDate) return
  try {
    validDate(mark.date)
    decimalInput(mark.price, '期初估值')
    return mark
  } catch {
    return
  }
}

/** 由已确认持仓和实际余额构建对照期初预览。 */
export function buildTrialAccountPreview(
  book: Book,
  projection: Projection,
  accountId: string,
  startDate: string,
  marks: TrialMarks,
): TrialAccountPreview {
  const accounts = accountId ? book.accounts.filter((row) => row.id === accountId) : book.accounts
  const preview: TrialAccountPreview = {
    accountId,
    accountName: accountId ? (accounts[0]?.name ?? '指定账户') : '全部账户',
    startDate,
    cash: '0.00',
    positions: [],
    skipped: [],
    missing: [],
  }
  if (!accounts.length) {
    preview.issue = accountId ? '该账户已不存在，请重新选择账户' : '账本中还没有账户'
    return preview
  }
  if (accounts.some((account) => projection.cash[account.id] === undefined)) {
    preview.issue = '所选账户的实际现金未核对，请先刷新账本'
    return preview
  }

  const accountIds = new Set(accounts.map((account) => account.id))
  const instruments = new Map(book.instruments.map((item) => [item.id, item]))
  const cash = D.sum(...accounts.map((account) => projection.cash[account.id]))
  preview.cash = money(cash)
  const totals = new Map<TrialCode, { qty: InstanceType<typeof D>; cost: InstanceType<typeof D> }>()
  const skipped = new Map<string, { code: string; name: string }>()
  for (const position of Object.values(projection.positions)) {
    if (!accountIds.has(position.accountId)) continue
    const qty = new D(position.qty)
    if (!qty.gt(0)) continue
    const instrument = instruments.get(position.instrumentId)
    const code = instrument && codeByInstrumentId.get(instrument.id)
    if (!code) {
      skipped.set(position.instrumentId, {
        code: instrument?.code ?? position.instrumentId,
        name: instrument?.name ?? '未知标的',
      })
      continue
    }
    const total = totals.get(code)
    totals.set(code, {
      qty: qty.plus(total?.qty ?? 0),
      cost: new D(position.totalCost).plus(total?.cost ?? 0),
    })
  }
  preview.skipped = [...skipped.values()]

  let value = cash
  const positions: TrialSnapshot['positions'] = []
  for (const [code, total] of [...totals.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    const row = {
      code,
      qty: total.qty.toFixed(),
      unitCost: total.cost.div(total.qty).toDecimalPlaces(8).toFixed(),
    }
    const mark = usableMark(marks[code], startDate)
    if (!mark) {
      preview.positions.push(row)
      preview.missing.push(code)
      continue
    }
    value = value.plus(total.qty.times(mark.price))
    const priced = { ...row, price: mark.price, priceDate: mark.date }
    preview.positions.push(priced)
    positions.push(priced)
  }

  try {
    validDate(startDate)
    if (cash.lt(0)) throw new Error('账户实际现金为负，请先核对资金流水')
    if (!preview.positions.length && preview.skipped.length)
      throw new Error('所选账户的持仓均超出本策略支持范围')
    if (preview.missing.length) return preview
    const snapshot: TrialSnapshot = { startDate, cash: preview.cash, positions }
    validateTrialSnapshot(snapshot)
    preview.value = money(value)
    preview.snapshot = snapshot
  } catch (error) {
    preview.issue = error instanceof Error ? error.message : '未能生成策略期初'
  }
  return preview
}
