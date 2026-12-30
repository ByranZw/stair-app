import test from 'node:test'
import assert from 'node:assert/strict'
import type { TrialEvent, TrialMarks, TrialSnapshot } from '../src/domain/strategy-trial'
import { buildTrialBenchmark, buildTrialTrend } from '../src/domain/strategy-trial-trend'

const snapshot: TrialSnapshot = {
  startDate: '2026-12-18',
  endDate: '2026-12-20',
  cash: '500',
  positions: [{ code: '510300', qty: '100', unitCost: '4', price: '5', priceDate: '2026-12-18' }],
}
const first = '2026-12-21'
const second = '2026-12-22'
const sessions = [snapshot.startDate, first, second]
const prices: Record<string, TrialMarks> = {
  [first]: { '510300': { price: '5.5', date: first } },
  [second]: { '510300': { price: '5.4', date: second } },
}

test('用同一期初金额比较整户，周末转入不算收益并计入下一个交易日资金', () => {
  const actual: TrialEvent[] = [
    { id: 'deposit', date: '2026-12-19', kind: 'deposit', amount: '500' },
    { id: 'buy', date: first, kind: 'buy', code: '510300', qty: '50', price: '5', fee: '5' },
    { id: 'withdraw', date: second, kind: 'withdraw', amount: '100' },
    { id: 'income', date: second, kind: 'income', amount: '10' },
    { id: 'sell', date: second, kind: 'sell', code: '510300', qty: '30', price: '5.6', fee: '1' },
  ]
  const trend = buildTrialTrend(snapshot, actual, [], sessions, prices)
  assert.equal(trend.through, second)
  assert.deepEqual(trend.points[0], {
    date: snapshot.startDate,
    actualReturn: 0,
    modelReturn: 0,
    actualPnl: '0.00',
    modelPnl: '0.00',
  })
  assert.equal(trend.points[1].actualPnl, '70.00')
  assert.equal(trend.points[2].actualPnl, '70.00')
  assert.equal(trend.points[1].actualReturn.toFixed(4), '4.6667')
  assert.equal(trend.points[2].actualReturn.toFixed(4), '4.6667')
  assert.equal(trend.points[1].modelReturn, 5)
  assert.equal(trend.points[2].modelReturn, 4)
  assert.equal(trend.points[2].modelPnl, '40.00')
})

test('市场报价只认收盘当日，缺持仓行情时两边同时停在上一个完整交易日', () => {
  const actual: TrialEvent[] = [
    { id: 'buy', date: first, kind: 'buy', code: '513500', qty: '10', price: '2' },
  ]
  const stale = {
    ...prices,
    [first]: { ...prices[first], '513500': { price: '2', date: snapshot.startDate } },
    [second]: { ...prices[second], '513500': { price: '3', date: second } },
  }
  const partial = buildTrialTrend(snapshot, actual, [], sessions, stale)
  assert.equal(partial.through, snapshot.startDate)
  assert.equal(partial.points.length, 1)
  assert.match(partial.waiting ?? '', /2026-12-21.*标普500/)
  const restored = buildTrialTrend(snapshot, actual, [], sessions, {
    ...stale,
    [first]: { ...prices[first], '513500': { price: '2.1', date: first } },
  })
  assert.equal(restored.points.length, 3)
  assert.equal(restored.through, second)
  assert.equal(restored.waiting, undefined)
  assert.equal(restored.points[2].actualReturn, 5)
  assert.equal(restored.points[2].modelReturn, 4)
})

test('清仓当天净转出超过上一日资产仍保留卖出收益，空仓后重新入金可接续曲线', () => {
  const events: TrialEvent[] = [
    { id: 'sell', date: first, kind: 'sell', code: '510300', qty: '100', price: '6' },
    { id: 'withdraw', date: first, kind: 'withdraw', amount: '1100' },
    { id: 'deposit', date: second, kind: 'deposit', amount: '200' },
  ]
  const trend = buildTrialTrend(snapshot, events, events, [second, first, first], {})
  assert.deepEqual(
    trend.points.map((point) => [point.date, point.actualReturn, point.actualPnl]),
    [
      [snapshot.startDate, 0, '0.00'],
      [first, 10, '100.00'],
      [second, 10, '100.00'],
    ],
  )
  assert.deepEqual(
    trend.points.map((point) => point.modelReturn),
    [0, 10, 10],
  )
})

test('沪深300按共同期初归一化，休市回看之前收盘且后续缺报价时留空', () => {
  const weekend = { ...snapshot, startDate: '2026-12-19' }
  const { points } = buildTrialTrend(weekend, [], [], sessions, prices)
  const benchmark = buildTrialBenchmark(
    points,
    new Map([
      ['2026-12-17', '4000'],
      ['2026-12-18', '4200'],
      [second, '4410'],
      ['2026-12-23', '5000'],
    ]),
  )
  assert.equal(benchmark?.baseDate, '2026-12-18')
  assert.deepEqual(Array.from(benchmark?.returns ?? []), [
    [weekend.startDate, 0],
    [second, 5],
  ])
  assert.equal(buildTrialBenchmark(points, new Map([[first, '4250']])), undefined)
})
