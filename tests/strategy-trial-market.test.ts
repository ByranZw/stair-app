import assert from 'node:assert/strict'
import test from 'node:test'
import {
  fetchTrialMarket,
  isTrialLiveQuote,
  parseTrialPremium,
} from '../src/services/strategy-trial-market'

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
