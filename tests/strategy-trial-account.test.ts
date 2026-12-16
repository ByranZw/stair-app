import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyBook, type Book, type Trade } from '../src/domain/book'
import { projectBook } from '../src/domain/ledger'
import { buildTrialAccountPreview } from '../src/domain/strategy-trial-account'
import type { TrialMarks } from '../src/domain/strategy-trial'

const baseDate = '2026-10-12'
const startDate = '2026-12-16'
const marks: TrialMarks = {
  '510300': { price: '2', date: startDate },
  '008114': { price: '1.8', date: '2026-12-15' },
}

/** 同一ETF在两个账户具有不同成本，并保留一笔场外待确认申购。 */
function accountBook(): Book {
  const book = emptyBook()
  book.accounts = [
    { id: 'a', name: '证券账户甲', openingCash: '1000', date: baseDate },
    { id: 'b', name: '证券账户乙', openingCash: '300', date: baseDate },
    { id: 'c', name: '其他账户', openingCash: '50', date: baseDate },
  ]
  book.instruments = [
    { id: 'ETF:510300', type: 'ETF', name: '沪深300ETF', code: '510300', market: 'sh' },
    { id: 'FUND:008114', type: 'FUND', name: '红利低波', code: '008114' },
    { id: 'FUND:510300', type: 'FUND', name: '同代码不同品类', code: '510300' },
  ]
  book.openings = [
    {
      id: 'a-etf',
      accountId: 'a',
      instrumentId: 'ETF:510300',
      date: baseDate,
      qty: '100',
      totalCost: '400',
    },
    {
      id: 'b-etf',
      accountId: 'b',
      instrumentId: 'ETF:510300',
      date: baseDate,
      qty: '100',
      totalCost: '1000',
    },
    {
      id: 'b-fund',
      accountId: 'b',
      instrumentId: 'FUND:008114',
      date: baseDate,
      qty: '1.25',
      totalCost: '2',
    },
    {
      id: 'c-fund',
      accountId: 'c',
      instrumentId: 'FUND:510300',
      date: baseDate,
      qty: '100',
      totalCost: '20',
    },
  ]
  const purchase: Trade = {
    id: 'purchase',
    accountId: 'a',
    instrumentId: 'ETF:510300',
    side: 'buy',
    status: 'confirmed',
    date: '2026-11-11',
    time: '09:30',
    sequence: 1,
    orderConfirmed: true,
    qty: '100',
    price: '1',
    fee: '0',
    pendingAmount: '',
  }
  book.trades = [
    purchase,
    {
      ...purchase,
      id: 'pending',
      instrumentId: 'FUND:008114',
      status: 'pending',
      sequence: 2,
      qty: '',
      price: '',
      pendingAmount: '400',
    },
  ]
  return book
}

test('按真实持仓与现金生成期初，合并跨账户数量及加权成本', () => {
  const book = accountBook()
  const projection = projectBook(book)
  assert.equal(projection.availableCash.a, '500.00')
  const all = buildTrialAccountPreview(book, projection, '', startDate, marks)
  assert.equal(all.accountName, '全部账户')
  assert.equal(all.cash, '1250.00')
  assert.equal(all.value, '1852.25')
  assert.deepEqual(all.skipped, [{ code: '510300', name: '同代码不同品类' }])
  assert.deepEqual(all.snapshot?.positions, [
    { code: '008114', qty: '1.25', unitCost: '1.6', price: '1.8', priceDate: '2026-12-15' },
    { code: '510300', qty: '300', unitCost: '5', price: '2', priceDate: startDate },
  ])
  const mine = buildTrialAccountPreview(book, projection, 'a', startDate, marks)
  assert.equal(mine.accountName, '证券账户甲')
  assert.equal(mine.cash, '900.00')
  assert.deepEqual(mine.snapshot?.positions, [
    { code: '510300', qty: '200', unitCost: '2.5', price: '2', priceDate: startDate },
  ])
})

test('行情无效、越过期初或缺失时仍可核对份额，无法确认期初', () => {
  const book = accountBook()
  const projection = projectBook(book)
  const testMarks: TrialMarks = {
    '510300': { price: '0.00', date: startDate },
    '008114': { price: '1.8', date: '2026-12-17' },
  }
  const preview = buildTrialAccountPreview(book, projection, 'b', startDate, testMarks)
  assert.deepEqual(preview.missing, ['008114', '510300'])
  assert.equal(preview.snapshot, undefined)
  assert.equal(preview.value, undefined)
  assert.ok(
    preview.positions.every((row) => row.price === undefined && row.priceDate === undefined),
  )
})

test('纯现金可以开立对照，只有范围外持仓或实际现金为负时需要核对', () => {
  const book = accountBook()
  const skipped = buildTrialAccountPreview(book, projectBook(book), 'c', startDate, {})
  assert.equal(skipped.snapshot, undefined)
  assert.match(skipped.issue!, /均超出/)
  book.openings = book.openings.filter((row) => row.accountId !== 'c')
  const cashOnly = buildTrialAccountPreview(book, projectBook(book), 'c', startDate, {})
  assert.deepEqual(cashOnly.snapshot, { startDate, cash: '50.00', positions: [] })
  book.cashFlows.push({
    id: 'withdraw',
    accountId: 'c',
    date: '2026-11-01',
    amount: '51',
    side: 'out',
    sequence: 1,
  })
  const negative = buildTrialAccountPreview(book, projectBook(book), 'c', startDate, {})
  assert.equal(negative.cash, '-1.00')
  assert.equal(negative.snapshot, undefined)
  assert.match(negative.issue!, /实际现金为负/)
})
