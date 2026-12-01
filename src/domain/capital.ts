import type { Book, Projection } from './book'
import { D, money } from './money'

/** 计划资金视图使用本轮累计买入，不把持仓市值或卖出回款当作预算消耗。 */
export interface PlanCapital {
  planId: string
  accountId: string
  instrumentId: string
  budget: string
  parts: number
  perPart: string
  used: string
  pending: string
  remaining: string
  ended: boolean
  paused: boolean
}

/** 软预留只影响规划展示；自由资金可以为负，保留真实预算缺口。 */
export interface CapitalSummary {
  cash: string
  available: string
  pending: string
  budget: string
  used: string
  planPending: string
  remaining: string
  free: string
  plans: PlanCapital[]
  accounts: AccountCapital[]
  shortfall: string
}

/** 账户资金不自动互转；总览合计为正时仍需揭示某个账户的预算缺口。 */
export interface AccountCapital {
  accountId: string
  name: string
  cash: string
  available: string
  remaining: string
  free: string
}

/** 按当前账户筛选复用已验证投影；暂停保留预留，结束轮次只留明细不占用资金。 */
export function summarizeCapital(
  book: Book,
  projection: Projection,
  accountId = '',
): CapitalSummary {
  const accounts = book.accounts.filter((account) => !accountId || account.id === accountId)
  const ids = new Set(accounts.map((account) => account.id))
  const plans = book.plans
    .filter((plan) => ids.has(plan.accountId))
    .map((plan): PlanCapital => {
      const derived = projection.plans[plan.id]
      return {
        planId: plan.id,
        accountId: plan.accountId,
        instrumentId: plan.instrumentId,
        budget: money(plan.budget),
        parts: plan.parts,
        perPart: money(new D(plan.budget).div(plan.parts)),
        used: money(derived.used),
        pending: money(derived.reserved),
        remaining: derived.ended
          ? '0.00'
          : money(D.max(new D(plan.budget).minus(derived.used).minus(derived.reserved), 0)),
        ended: derived.ended,
        paused: plan.paused,
      }
    })
  const cash = accounts.reduce((sum, account) => sum.plus(projection.cash[account.id]), new D(0))
  const available = accounts.reduce(
    (sum, account) => sum.plus(projection.availableCash[account.id]),
    new D(0),
  )
  const active = plans.filter((plan) => !plan.ended)
  const budget = active.reduce((sum, plan) => sum.plus(plan.budget), new D(0))
  const used = active.reduce((sum, plan) => sum.plus(plan.used), new D(0))
  const planPending = active.reduce((sum, plan) => sum.plus(plan.pending), new D(0))
  const remaining = active.reduce((sum, plan) => sum.plus(plan.remaining), new D(0))
  const accountCapital = accounts.map((account): AccountCapital => {
    const planned = active
      .filter((plan) => plan.accountId === account.id)
      .reduce((sum, plan) => sum.plus(plan.remaining), new D(0))
    return {
      accountId: account.id,
      name: account.name,
      cash: money(projection.cash[account.id]),
      available: money(projection.availableCash[account.id]),
      remaining: money(planned),
      free: money(new D(projection.availableCash[account.id]).minus(planned)),
    }
  })
  return {
    cash: money(cash),
    available: money(available),
    pending: money(cash.minus(available)),
    budget: money(budget),
    used: money(used),
    planPending: money(planPending),
    remaining: money(remaining),
    free: money(available.minus(remaining)),
    plans,
    accounts: accountCapital,
    shortfall: money(
      accountCapital.reduce(
        (sum, account) => sum.plus(D.max(new D(account.free).negated(), 0)),
        new D(0),
      ),
    ),
  }
}

/** 现金流水只展示已入账收支，计划预留和持仓导入不产生虚构资金。 */
export interface CashMovement {
  id: string
  accountId: string
  date: string
  title: string
  amount: string
  kind: 'opening' | 'cash' | 'trade' | 'dividend'
  sequence: number
}

/** 复用成交净额投影，包含全额卖出回款及现金分红，不重复扣费或按最新汇率重算。 */
export function cashMovements(book: Book, projection: Projection, accountId = ''): CashMovement[] {
  const rows: CashMovement[] = book.accounts.map((a) => ({
    id: a.id,
    accountId: a.id,
    date: a.date,
    title: '初始现金',
    amount: a.openingCash,
    kind: 'opening',
    sequence: 0,
  }))
  for (const row of book.cashFlows)
    rows.push({
      id: row.id,
      accountId: row.accountId,
      date: row.date,
      title: row.side === 'in' ? '现金转入' : '现金转出',
      amount: new D(row.amount).mul(row.side === 'in' ? 1 : -1).toFixed(2),
      kind: 'cash',
      sequence: row.sequence,
    })
  for (const row of book.trades.filter((t) => t.status === 'confirmed')) {
    const net = projection.trades[row.id].net
    rows.push({
      id: row.id,
      accountId: row.accountId,
      date: row.date,
      title: `${row.side === 'buy' ? '买入支出' : '卖出回款'} · ${book.instruments.find((i) => i.id === row.instrumentId)!.name}`,
      amount: new D(net).mul(row.side === 'buy' ? -1 : 1).toFixed(2),
      kind: 'trade',
      sequence: row.sequence,
    })
  }
  for (const row of book.corporateActions || []) {
    if (row.status !== 'confirmed' || row.type !== 'dividend') continue
    rows.push({
      id: row.id,
      accountId: row.accountId,
      date: row.cashDate || row.date,
      title: `现金分红 · ${book.instruments.find((i) => i.id === row.instrumentId)!.name}`,
      amount: money(row.cashAmount),
      kind: 'dividend',
      sequence: 0,
    })
  }
  return rows
    .filter((row) => !accountId || row.accountId === accountId)
    .sort(
      (a, b) => b.date.localeCompare(a.date) || b.sequence - a.sequence || a.id.localeCompare(b.id),
    )
}
