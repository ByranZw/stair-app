import type { Book, Trade } from './book'
import { positionKey } from './book'
import type { History, Instrument, Quote } from './market'
import { projectBook } from './ledger'
import { D, decimalInput } from './money'

/** 复用账本时序取得该笔卖出之前的数量；更正及申请确认不把自身算进基数。 */
export function saleHolding(
  book: Book,
  trade: Pick<Trade, 'id' | 'accountId' | 'instrumentId' | 'date' | 'time' | 'sequence'>,
): string {
  return (
    projectBook(book, trade.date, trade).positions[positionKey(trade.accountId, trade.instrumentId)]
      ?.qty || '0'
  )
}

/** 数量向下取至账本支持的8位，100%保留全部；不臆造不同券商的整手限制。 */
export function saleQuantity(holdingQty: string, percent: string): string {
  const holding = decimalInput(holdingQty, '卖出前持仓')
  const pct = decimalInput(percent, '卖出比例')
  if (pct.gt(100)) throw new Error('卖出比例不能超过100%')
  const qty = holding.mul(pct).div(100).toDecimalPlaces(8, D.ROUND_DOWN)
  if (qty.lte(0)) throw new Error('卖出数量太小，请直接填写数量')
  return qty.toFixed()
}

/** 只匹配所选交易日；基金使用正式净值，场内使用未复权收盘参考，黄金不能替代银行成交。 */
export function salePrice(
  item: Instrument,
  date: string,
  history?: History,
  quote?: Quote,
): string {
  if (item.type === 'GOLD') return ''
  const point =
    history?.instrumentId === item.id && history.resolution !== 'minute'
      ? history.points.find((p) => p.date === date)
      : undefined
  if (point) return point.value
  return item.type === 'FUND' &&
    quote?.instrumentId === item.id &&
    quote.kind === 'nav' &&
    quote.date.slice(0, 10) === date
    ? quote.value
    : ''
}
