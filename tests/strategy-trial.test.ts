import test from 'node:test'
import assert from 'node:assert/strict'
import { createBackup, readBackup } from '../src/domain/backup'
import { emptyBook } from '../src/domain/book'
import {
  planTrial,
  projectTrial,
  trialEstimatedFee,
  validateTrialSnapshot,
  type TrialEvent,
  type TrialMarks,
  type TrialSnapshot,
} from '../src/domain/strategy-trial'

/** 标准 45% 国内投资、55% 现金，等候海外标的溢价条件。 */
function fixture(): { snapshot: TrialSnapshot; marks: TrialMarks } {
  const date = '2026-12-16'
  return {
    snapshot: {
      startDate: date,
      cash: '55000',
      positions: [
        { code: '510300', qty: '5000', unitCost: '6', price: '5', priceDate: date },
        { code: '008114', qty: '5000', unitCost: '1.8', price: '2', priceDate: date },
        { code: '513130', qty: '10000', unitCost: '1.3', price: '1', priceDate: date },
      ],
    },
    marks: {
      '510300': { price: '5', date },
      '008114': { price: '2', date },
      '513130': { price: '1', date },
      '513500': { price: '2', date },
    },
  }
}

test('两条账起点使用市场价，进出资金不算收益，分红和费用进入盈亏', () => {
  const { snapshot, marks } = fixture()
  assert.equal(projectTrial(snapshot, []).pnl, '0.00')
  const events: TrialEvent[] = [
    { id: '1', kind: 'deposit', date: '2026-12-17', amount: '1000.00' },
    {
      id: '2',
      kind: 'buy',
      date: '2026-12-17',
      code: '510300',
      qty: '100',
      price: '5',
      fee: '1.00',
    },
    { id: '3', kind: 'income', date: '2026-12-17', code: '008114', amount: '12.34' },
    { id: '4', kind: 'withdraw', date: '2026-12-18', amount: '500.00' },
  ]
  marks['510300'] = { price: '5', date: '2026-12-18' }
  const result = projectTrial(snapshot, events, marks)
  assert.equal(result.cash, '55011.34')
  assert.equal(result.positions['510300'], '5100')
  assert.equal(result.netFlows, '500.00')
  assert.equal(result.pnl, '11.34')
  assert.equal(result.complete, true)
  assert.equal(projectTrial(snapshot, []).value, '100000.00')
})

test('买入不得使用负现金，卖出不能超持仓，同日先售后买可重放', () => {
  const { snapshot } = fixture()
  snapshot.cash = '0.00'
  const sell: TrialEvent = {
    id: 'sell',
    kind: 'sell',
    date: '2026-12-17',
    code: '510300',
    qty: '100',
    price: '5',
  }
  const buy: TrialEvent = {
    id: 'buy',
    kind: 'buy',
    date: '2026-12-17',
    code: '513500',
    qty: '100',
    price: '5',
  }
  assert.throws(() => projectTrial(snapshot, [buy, sell]), /现金不足/)
  assert.throws(() => projectTrial(snapshot, [{ ...sell, qty: '5001' }]), /超过持仓/)
  assert.throws(() => projectTrial(snapshot, [sell, sell]), /重复/)
  assert.equal(projectTrial(snapshot, [sell, buy]).cash, '0.00')
})

test('缺少成交后的新行情不把旧报价当作完整收益', () => {
  const { snapshot, marks } = fixture()
  const events: TrialEvent[] = [
    { id: '1', kind: 'buy', date: '2026-12-17', code: '513500', qty: '100', price: '2.99' },
  ]
  const stale = projectTrial(snapshot, events, marks)
  assert.equal(stale.pnl, '0.00')
  assert.equal(stale.complete, false)
  const valid = { ...marks, '513500': { price: '3.01', date: '2026-12-17' } }
  assert.equal(projectTrial(snapshot, events, valid).pnl, '2.00')
  assert.equal(projectTrial(snapshot, events, valid).complete, true)
  assert.throws(() => projectTrial(snapshot, [{ ...events[0], date: '2026-12-15' }]), /早于期初/)
  assert.throws(() => validateTrialSnapshot({ ...snapshot, startDate: '2026-02-30' }), /无效/)
})

test('旧版备份沿用期初快照和历史流水，超过原截止日仍可估值及记账', () => {
  const { snapshot } = fixture()
  const legacy = {
    ...snapshot,
    startDate: '2020-12-16',
    endDate: '2022-12-16',
    positions: snapshot.positions.map((position) => ({ ...position, priceDate: '2020-12-16' })),
  }
  const original: TrialEvent = { id: 'old', date: '2020-12-17', kind: 'income', amount: '5' }
  const trade: TrialEvent = {
    id: 'later',
    date: '2022-12-19',
    kind: 'buy',
    code: '513500',
    qty: '100',
    price: '2',
    fee: '1',
  }
  const marks: TrialMarks = {
    '510300': { price: '5', date: '2022-12-19' },
    '008114': { price: '2', date: '2022-12-19' },
    '513130': { price: '1', date: '2022-12-19' },
    '513500': { price: '3', date: '2022-12-19' },
  }
  const book = emptyBook()
  book.strategyTrials = [
    {
      id: 'trial-legacy',
      version: 1,
      snapshot: legacy,
      actual: [original, trade],
      model: [original],
      marks,
      notices: [],
      processed: [],
    },
  ]
  const restored = readBackup(createBackup(book)).book.strategyTrials![0]
  assert.deepEqual(restored.snapshot, legacy)
  assert.deepEqual(restored.actual, [original, trade])
  assert.equal(projectTrial(restored.snapshot, restored.actual, restored.marks).pnl, '104.00')
  assert.equal(projectTrial(restored.snapshot, restored.model, restored.marks).pnl, '5.00')
})

test('初始调仓先清单股、减超配，保留偏差不足五个百分点的红利基金', () => {
  const { snapshot, marks } = fixture()
  snapshot.cash = '0.00'
  snapshot.positions[0].qty = '4400'
  snapshot.positions[1].qty = '6000'
  snapshot.positions[2].qty = '32000'
  snapshot.positions.push({
    code: '600989',
    qty: '2000',
    unitCost: '23.48',
    price: '17',
    priceDate: snapshot.startDate,
  })
  marks['600989'] = { price: '17', date: snapshot.startDate }
  const actions = planTrial(snapshot, [], marks, 'initial')
  assert.deepEqual(
    actions.map(({ code, side }) => [code, side]),
    [
      ['600989', 'sell'],
      ['513130', 'sell'],
      ['510300', 'buy'],
    ],
  )
  assert.equal(actions[0].qty, '2000')
  assert.equal(actions[1].qty, '22000')
  const events: TrialEvent[] = actions.map((action, i) => ({
    id: String(i),
    kind: action.side,
    date: '2026-12-17',
    ...action,
    fee: trialEstimatedFee(action.qty, action.price),
  }))
  assert.ok(Number(projectTrial(snapshot, events).cash) >= 55000)
})

test('仅由溢价缺口造成的现金超配不触发季度调仓，合格后才配置海外资产', () => {
  const { snapshot, marks } = fixture()
  assert.deepEqual(planTrial(snapshot, [], marks, 'quarter'), [])
  assert.deepEqual(planTrial(snapshot, [], marks, 'overseas', 0.01001), [])
  assert.deepEqual(planTrial(snapshot, [], marks, 'overseas', Number.NaN), [])
  const actions = planTrial(snapshot, [], marks, 'overseas', 0.01)
  assert.equal(actions.length, 1)
  assert.deepEqual([actions[0].code, actions[0].side, actions[0].qty], ['513500', 'buy', '7400'])
  assert.equal(trialEstimatedFee('7400', '2'), '22.20')
  marks['510300'] = { price: '6.5', date: '2027-03-31' }
  assert.equal(planTrial(snapshot, [], marks, 'quarter')[0]?.side, 'sell')
})
