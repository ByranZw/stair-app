import test from 'node:test'
import assert from 'node:assert/strict'
import { formatMoney } from '../src/domain/money'
import { emptyBook, type Book, type Trade } from '../src/domain/book'
import { saleHolding, saleQuantity, salePrice } from '../src/domain/sale-entry'
import { projectBook, recordTrade, correctTrade } from '../src/domain/ledger'
import { createBackup, readBackup } from '../src/domain/backup'

/** 基准数量与成本明确，另一账户和未来交易用来检验隔离。 */
function fixture(): Book {
  const b = emptyBook()
  b.accounts = ['a', 'b'].map((id) => ({ id, name: id, openingCash: '10000', date: '2026-01-01' }))
  b.instruments = [{ id: 'FUND:000001', type: 'FUND', code: '000001', name: '测试基金' }]
  b.openings = [
    {
      id: 'o',
      accountId: 'a',
      instrumentId: 'FUND:000001',
      date: '2026-01-01',
      qty: '1000',
      totalCost: '1000',
    },
  ]
  return b
}
/** 默认卖出位于日内中段，调用方可覆盖状态、时刻和顺序。 */
function trade(patch: Partial<Trade> = {}): Trade {
  return {
    id: 's',
    accountId: 'a',
    instrumentId: 'FUND:000001',
    date: '2026-01-02',
    time: '12:00',
    sequence: 2,
    side: 'sell',
    status: 'confirmed',
    orderConfirmed: true,
    qty: '300',
    price: '1.2',
    fee: '1',
    pendingAmount: '',
    ...patch,
  }
}

test('历史基数隔离账户、未来与本笔自身；同日时刻沿账本顺序', () => {
  const b = fixture()
  b.trades = [
    trade({ id: 'early', side: 'buy', time: '10:00', sequence: 1, qty: '100' }),
    trade({ id: 'late', side: 'buy', time: '14:00', sequence: 3, qty: '200' }),
    trade({ id: 'future', side: 'buy', date: '2026-01-03' }),
    trade({ id: 'other', side: 'buy', accountId: 'b' }),
    trade(),
  ]
  assert.equal(saleHolding(b, trade()), '1100')
  assert.equal(saleQuantity(saleHolding(b, trade()), '30'), '330')
})

test('同日缺时间按录入顺序，补录新笔在已有同日交易之后', () => {
  const b = fixture()
  b.trades = [
    trade({ id: 'first', side: 'buy', time: '', sequence: 1, qty: '100' }),
    trade({ id: 'last', side: 'buy', sequence: 3, qty: '200' }),
  ]
  assert.equal(saleHolding(b, trade()), '1100')
  assert.equal(saleHolding(b, trade({ id: 'new', time: '', sequence: Date.now() })), '1300')
})

test('生效日拆分在交易之前；待确认卖出不改变实际持仓', () => {
  const b = fixture()
  b.corporateActions = [
    {
      id: 'split',
      accountId: 'a',
      instrumentId: 'FUND:000001',
      date: '2026-01-02',
      type: 'split',
      status: 'confirmed',
      referenceQty: '1000',
      ratio: '2',
      addedQty: '1000',
      cashAmount: '0',
      cashPerShare: '0',
      source: '手动',
      orderConfirmed: true,
    },
  ]
  b.trades = [trade({ id: 'pending', status: 'pending' })]
  assert.equal(saleHolding(b, trade()), '2000')
})

test('比例精度、100%及无效输入；不向上舍入导致超卖', () => {
  assert.equal(saleQuantity('1000', '30'), '300')
  assert.equal(saleQuantity('1.12345678', '100'), '1.12345678')
  assert.equal(saleQuantity('1.12345678', '33.33'), '0.37444814')
  for (const pct of ['0', '100.1', '-1', '', 'NaN']) assert.throws(() => saleQuantity('1000', pct))
  assert.throws(() => saleQuantity('0', '50'))
})

test('比例保存为固定数量；补录历史、备份恢复、更正后不暗改份额', () => {
  let b = recordTrade(fixture(), trade({ saleBasis: { percent: '30', holdingQty: '1000' } }))
  b = recordTrade(b, trade({ id: 'buy', side: 'buy', date: '2026-01-01', qty: '100' }))
  assert.equal(b.trades[0].qty, '300')
  assert.equal(projectBook(b).trades.s.net, '359.00')
  assert.equal(formatMoney(projectBook(b).trades.s.realizedPnl!), '53.27')
  const restored = readBackup(createBackup(b)).book
  assert.deepEqual(restored.trades.find((t) => t.id === 's')!.saleBasis, {
    percent: '30',
    holdingQty: '1000',
  })
  assert.equal(
    correctTrade(
      restored,
      {
        ...restored.trades.find((t) => t.id === 's')!,
        saleBasis: { percent: '30', holdingQty: '1000' },
      },
      true,
    ),
    restored,
  )
  const changed = correctTrade(
    restored,
    { ...restored.trades.find((t) => t.id === 's')!, fee: '2' },
    true,
  )
  assert.equal(changed.trades.find((t) => t.id === 's')!.qty, '300')
  assert.deepEqual(
    changed.trades.find((t) => t.id === 's')!.saleBasis,
    restored.trades.find((t) => t.id === 's')!.saleBasis,
  )
})

test('价格只取同标的同日正式日线，缺失不拿前一日或黄金市场价代替', () => {
  const fund = fixture().instruments[0]
  const history = {
    instrumentId: fund.id,
    source: '正式净值',
    fetchedAt: '',
    points: [{ date: '2026-01-02', value: '1.2' }],
  }
  assert.equal(salePrice(fund, '2026-01-02', history), '1.2')
  assert.equal(salePrice(fund, '2026-01-03', history), '')
  assert.equal(salePrice(fund, '2026-01-02', { ...history, resolution: 'minute' }), '')
  assert.equal(salePrice({ ...fund, type: 'GOLD' }, '2026-01-02', history), '')
  assert.equal(salePrice(fund, '2026-01-02', { ...history, instrumentId: 'other' }), '')
})
