import assert from 'node:assert/strict'
import test from 'node:test'
import {
  fetchTrialCloseHistory,
  fetchTrialMarket,
  fetchTrialSessions,
  isTrialLiveQuote,
  parseTrialPremium,
} from '../src/services/strategy-trial-market'

test('账户走势采用实际交易日收盘价和正式净值，排除未收盘行情', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-17T14:00:00+08:00'))
  const environment = globalThis as typeof globalThis & { uni: typeof uni }
  const previous = environment.uni
  environment.uni = {
    request(options: { url: string; success: (result: unknown) => void }) {
      const code = /param=sh(\d{6})/.exec(options.url)?.[1]
      const quote = Object.assign(Array<string>(82).fill(''), {
        2: code,
        3: '4.11',
        4: '4.07',
        30: '20261217140000',
      })
      const raw = code
        ? {
            code: 0,
            data: {
              [`sh${code}`]: {
                qt: { [`sh${code}`]: quote },
                day: [
                  ['2026-12-16', '4.04', '4.07', '4.08', '4.03', '10000'],
                  ['2026-12-17', '4.06', '4.11', '4.12', '4.03', '10000'],
                ],
              },
            },
          }
        : {
            ErrCode: 0,
            PageIndex: 1,
            TotalCount: 1,
            Data: {
              LSJZList: [{ FSRQ: '2026-12-16', DWJZ: '1.77' }],
            },
          }
      options.success({ statusCode: 200, data: JSON.stringify(raw) })
    },
  } as unknown as typeof uni
  try {
    const history = await fetchTrialCloseHistory('2026-12-16', '2026-12-17')
    assert.deepEqual(history.sessions, ['2026-12-16'])
    assert.deepEqual(history.marksByDate['2026-12-16']['510300'], {
      date: '2026-12-16',
      price: '4.07',
    })
    assert.deepEqual(history.marksByDate['2026-12-16']['008114'], {
      date: '2026-12-16',
      price: '1.77',
    })
    assert.equal(history.marksByDate['2026-12-17'], undefined)
  } finally {
    environment.uni = previous
  }
})

test('只在沪市交易时段用同日新鲜报价的参考净值计算溢价', () => {
  const now = Date.parse('2026-12-16T10:01:00+08:00')
  const stamp = '2026-12-16 10:00:00'
  const fields = Object.assign(Array<string>(82).fill(''), {
    2: '513500',
    3: '2.511',
    30: '20261216100000',
    78: '2.1860',
    81: '2.2142',
  })
  const raw = { data: { sh513500: { qt: { sh513500: fields } } } }
  assert.equal(isTrialLiveQuote(stamp, now), true)
  assert.equal(parseTrialPremium(raw, stamp, now), 2.511 / 2.186 - 1)
  assert.equal(parseTrialPremium(raw, stamp, now + 5 * 60 * 1000), undefined)
  assert.equal(
    isTrialLiveQuote('2026-12-16 12:30:00', Date.parse('2026-12-16T12:30:10+08:00')),
    false,
  )
  assert.equal(
    isTrialLiveQuote('2026-12-19 10:00:00', Date.parse('2026-12-19T10:00:10+08:00')),
    false,
  )
  fields[78] = ''
  assert.equal(parseTrialPremium(raw, stamp, now), undefined)
})

test('较长交易日区间分段回补，合并真实成交日期', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-16T10:01:00+08:00'))
  const environment = globalThis as typeof globalThis & { uni: typeof uni }
  const previous = environment.uni
  const requests: string[][] = []
  const quote = Object.assign(Array<string>(31).fill(''), {
    2: '510300',
    3: '4.07',
    4: '4.06',
    30: '20261216100000',
  })
  environment.uni = {
    request(options: { url: string; success: (result: unknown) => void }) {
      const [, , start, end] = new URL(options.url).searchParams.get('param')!.split(',')
      requests.push([start, end])
      const dates =
        start === '2022-12-30'
          ? ['2023-12-29', '2022-12-30', '2023-12-29', '2022-12-29']
          : ['2024-01-03', '2024-01-01', '2023-12-30', '2023-12-29', '2024-01-04']
      const day = dates.map((date) => [
        date,
        '4.01',
        '4.07',
        '4.08',
        '4.00',
        date === '2024-01-01' ? '0' : '10000',
      ])
      options.success({
        statusCode: 200,
        data: JSON.stringify({ code: 0, data: { sh510300: { day, qt: { sh510300: quote } } } }),
      })
    },
  } as unknown as typeof uni
  try {
    await assert.rejects(fetchTrialSessions('2024-02-30', '2024-03-01'), /日期无效/)
    await assert.rejects(fetchTrialSessions('2024-03-02', '2024-03-01'), /晚于截止日期/)
    assert.deepEqual(await fetchTrialSessions('2022-12-30', '2024-01-03'), [
      '2022-12-30',
      '2023-12-29',
      '2023-12-30',
      '2024-01-03',
    ])
    assert.deepEqual(requests, [
      ['2022-12-30', '2023-12-29'],
      ['2023-12-30', '2024-01-03'],
    ])
  } finally {
    environment.uni = previous
  }
})

test('历史模拟按当日真实开盘价成交，场外基金只用所属日正式净值', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-16T10:01:00+08:00'))
  const environment = globalThis as typeof globalThis & { uni: typeof uni }
  const previous = environment.uni
  environment.uni = {
    request(options: { url: string; success: (result: unknown) => void }) {
      const code = /param=sh(\d{6})/.exec(options.url)?.[1]
      const quote = Object.assign(Array<string>(82).fill(''), {
        2: code,
        3: '2.51',
        4: '2.54',
        30: '20261216100000',
        78: '2.18',
      })
      const raw = code
        ? {
            code: 0,
            data: {
              [`sh${code}`]: {
                day: [['2026-12-15', '2.53', '2.54', '2.55', '2.5', '10000']],
                qt: { [`sh${code}`]: quote },
              },
            },
          }
        : { ErrCode: 0, Data: { LSJZList: [{ FSRQ: '2026-12-14', DWJZ: '1.77' }] } }
      options.success({ statusCode: 200, data: JSON.stringify(raw) })
    },
  } as unknown as typeof uni
  try {
    const market = await fetchTrialMarket('2026-12-15')
    assert.deepEqual(market.opens['513500'], { date: '2026-12-15', price: '2.53' })
    assert.deepEqual(market.marks['513500'], { date: '2026-12-15', price: '2.54' })
    assert.equal(market.marks['008114'], undefined)
    assert.equal(market.opens['008114'], undefined)
    assert.equal(market.premium, undefined)
    assert.equal(market.tradable, false)
    assert.equal(market.closed, true)
  } finally {
    environment.uni = previous
  }
})
