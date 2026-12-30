import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  parseMarketIndex,
  parseMarketIndexMinute,
  readMarketIndexHistory,
} from '../src/services/market-index'

const symbol = 'sh000300'
const marketDay = (date: string, close: string) => [
  date,
  '3900.00',
  close,
  '4000.00',
  '3850.00',
  '750',
]

function providerResponse({
  day = [],
  stamp = '20261230140248',
  name = '沪深300',
  minutes,
}: {
  day?: string[][]
  stamp?: string
  name?: string
  minutes?: string[]
} = {}) {
  const fields = Array<string>(33).fill('')
  fields[1] = name
  fields[2] = '000300'
  fields[3] = '3955.50'
  fields[4] = '3912.01'
  fields[30] = stamp
  fields[31] = '43.49'
  fields[32] = '1.11'
  return {
    code: 0,
    data: {
      [symbol]: {
        day,
        qt: { [symbol]: fields },
        ...(minutes ? { data: { date: '20261230', data: minutes } } : {}),
      },
    },
  }
}

test('腾讯指数日线保留指数身份、上海报价时间和原始收盘日期', () => {
  const data = providerResponse({
    day: [marketDay('2026-12-30', '3955.50'), marketDay('2026-12-28', '3899.96')],
  })
  const { quote, daily } = parseMarketIndex(data, symbol)
  assert.deepEqual(quote, {
    symbol,
    name: '沪深300',
    value: '3955.50',
    previousClose: '3912.01',
    change: '43.49',
    changePercent: '1.11',
    timestamp: '2026-12-30 14:02:48',
    source: '腾讯财经',
  })
  assert.deepEqual(
    daily.map(({ date, close }) => [date, close]),
    [
      ['2026-12-28', '3899.96'],
      ['2026-12-30', '3955.50'],
    ],
  )
  assert.throws(() => parseMarketIndex(providerResponse({ name: '其他标的' }), symbol), /不一致/)
  assert.throws(
    () => parseMarketIndex(providerResponse({ stamp: '20261230250000' }), symbol),
    /时间无效/,
  )
})

test('指数分时按交易时刻排序、将累计成交量转为每个观测点的成交量增量', () => {
  const result = parseMarketIndexMinute(
    providerResponse({ minutes: ['1300 3922.50 940', '0930 3902.05 100', '1130 3914.30 900'] }),
    symbol,
  )
  assert.equal(result.date, '2026-12-30')
  assert.deepEqual(result.points, [
    { time: '09:30', value: '3902.05', volume: '100' },
    { time: '11:30', value: '3914.30', volume: '800' },
    { time: '13:00', value: '3922.50', volume: '40' },
  ])
  assert.throws(
    () =>
      parseMarketIndexMinute(
        providerResponse({ minutes: ['0930 3902 10', '0930 3903 11'] }),
        symbol,
      ),
    /时刻重复/,
  )
})

test('长区间指数基准按日期分段请求，保留周末缺口并排除当日未收盘数据', async (t) => {
  const urls: URL[] = []
  const runtime = globalThis as typeof globalThis & { uni?: Pick<typeof uni, 'request'> }
  const previous = runtime.uni
  t.after(() => {
    runtime.uni = previous
  })
  runtime.uni = {
    ...previous,
    request: ((options: UniApp.RequestOptions) => {
      const url = new URL(options.url)
      urls.push(url)
      const day =
        urls.length === 1
          ? [marketDay('2024-12-30', '3900.00')]
          : [marketDay('2026-12-29', '3912.01'), marketDay('2026-12-30', '3955.50')]
      options.success?.({
        statusCode: 200,
        data: JSON.stringify(providerResponse({ day })),
      } as UniApp.RequestSuccessCallbackResult)
    }) as typeof uni.request,
  }

  const daily = await readMarketIndexHistory(symbol, '2024-12-29', '2026-12-30')
  assert.deepEqual(
    urls.map((url) => url.searchParams.get('param')),
    ['sh000300,day,2024-12-29,2026-12-28,750,', 'sh000300,day,2026-12-29,2026-12-30,750,'],
  )
  assert.deepEqual(
    daily.map((point) => point.date),
    ['2024-12-30', '2026-12-29'],
  )
})
