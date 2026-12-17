import { computed, ref, shallowRef } from 'vue'
import { projectBook } from '../domain/ledger'
import { D, money } from '../domain/money'
import {
  planTrial,
  projectTrial,
  trialEstimatedFee,
  TRIAL_NAMES,
  type TrialAction,
  type TrialCode,
  type TrialEvent,
  type TrialMarks,
  type TrialSnapshot,
} from '../domain/strategy-trial'
import type { StrategyTrial } from '../domain/strategy-trial-record'
import { buildTrialTrend } from '../domain/strategy-trial-trend'
import {
  buildTrialAccountPreview,
  TRIAL_INSTRUMENT_IDS,
  type TrialAccountPreview,
} from '../domain/strategy-trial-account'
import { saveBackupFile } from '../services/backup-file'
import {
  fetchTrialCloseHistory,
  fetchTrialMarket,
  fetchTrialSessions,
  type TrialCloseHistory,
  type TrialMarket,
} from '../services/strategy-trial-market'
import { bookState, exportBook, initializeBook, newId, projection, updateBook } from './book'
import { watchState } from './watchlist'

const codes = Object.keys(TRIAL_NAMES) as TrialCode[]
const cnyDay = (now = Date.now()) => new Date(now + 8 * 3600000).toISOString().slice(0, 10)
const initialMarks = (snapshot: TrialSnapshot): TrialMarks =>
  Object.fromEntries(
    snapshot.positions.map((row) => [row.code, { price: row.price, date: row.priceDate }]),
  )
const quarter = (day: string) => day.slice(0, 4) + '-' + Math.ceil(Number(day.slice(5, 7)) / 3)

export const activeTrial = computed(() => bookState.data.strategyTrials?.[0])
export const trialSourceAccounts = computed(() => {
  const accounts = bookState.data.accounts.map(({ id, name }) => ({ id, name }))
  return accounts.length > 1 ? [{ id: '', name: '全部账户' }, ...accounts] : accounts
})
export const trialActual = computed(() => {
  const trial = activeTrial.value
  return trial && projectTrial(trial.snapshot, trial.actual, trial.marks)
})
export const trialModel = computed(() => {
  const trial = activeTrial.value
  return trial && projectTrial(trial.snapshot, trial.model, trial.marks)
})
export const trialActions = ref<TrialAction[]>([])
export const trialStatus = ref('')
export const trialBusy = ref(false)
let refresh: Promise<void> | undefined

/** 收盘行情是可重建缓存，交易流水继续以账本为准。 */
interface TrialTrendCache extends TrialCloseHistory {
  trialId: string
  startDate: string
}

const trendCacheKey = 'stair-trial-close-history-v1'
const trendHistory = shallowRef<TrialTrendCache>()
const trendMarket = shallowRef<{ trialId: string; day: string }>()
export const trialTrendBusy = ref(false)
export const trialTrendError = ref('')
let trendRequest: Promise<void> | undefined
let trendLastCheck = 0

export const trialTrend = computed(() => {
  const trial = activeTrial.value
  if (!trial) return
  const history = trendHistory.value?.trialId === trial.id ? trendHistory.value : undefined
  return buildTrialTrend(
    trial.snapshot,
    trial.actual,
    trial.model,
    history?.sessions ?? [],
    history?.marksByDate ?? {},
  )
})

/** 同一期初的缓存可离线展示，恢复或新建另一项对照后重新读取行情。 */
function loadTrendHistory(trial: StrategyTrial): void {
  if (trendHistory.value?.trialId === trial.id) return
  trendHistory.value = {
    trialId: trial.id,
    startDate: trial.snapshot.startDate,
    sessions: [],
    marksByDate: {},
  }
  trendLastCheck = 0
  try {
    const saved = uni.getStorageSync(trendCacheKey) as Partial<TrialTrendCache> | undefined
    if (
      saved?.trialId === trial.id &&
      saved.startDate === trial.snapshot.startDate &&
      Array.isArray(saved.sessions) &&
      saved.marksByDate &&
      typeof saved.marksByDate === 'object' &&
      !Array.isArray(saved.marksByDate)
    )
      trendHistory.value = {
        ...trendHistory.value,
        sessions: saved.sessions,
        marksByDate: saved.marksByDate,
      }
  } catch {
    // 缓存失败可以重新从行情恢复。
  }
}

/** 追加新的收盘估值，或从第一处缺行情日期补齐；手动重试可跳过间隔。 */
export function refreshTrialTrend(force = false): Promise<void> {
  if (trendRequest) return trendRequest
  trendRequest = runTrendRefresh(force).finally(() => {
    trendRequest = undefined
  })
  return trendRequest
}

/** 走势使用同日收盘价，加载期间保留已经绘制的共同历史。 */
async function runTrendRefresh(force: boolean): Promise<void> {
  try {
    await initializeBook()
    const trial = activeTrial.value
    if (!trial) return
    loadTrendHistory(trial)
    if (trendMarket.value?.trialId !== trial.id) await refreshTrial()
    if (activeTrial.value?.id !== trial.id || trendMarket.value?.trialId !== trial.id) {
      trialTrendError.value = '暂未取得已收盘交易日，稍后可重试'
      return
    }
    const end = trendMarket.value.day
    const through = trialTrend.value?.through ?? trial.snapshot.startDate
    if (end <= through || (!force && Date.now() - trendLastCheck < 3 * 60 * 1000)) return
    trialTrendBusy.value = true
    trialTrendError.value = ''
    trendLastCheck = Date.now()
    const start = new Date(Date.parse(through) + 86400000).toISOString().slice(0, 10)
    const incoming = await fetchTrialCloseHistory(start, end)
    const previous = trendHistory.value
    if (activeTrial.value?.id !== trial.id || previous?.trialId !== trial.id) return
    const marksByDate = { ...previous.marksByDate }
    for (const [day, marks] of Object.entries(incoming.marksByDate))
      marksByDate[day] = { ...marksByDate[day], ...marks }
    const next = {
      ...previous,
      sessions: [...new Set([...previous.sessions, ...incoming.sessions, end])].sort(),
      marksByDate,
    }
    trendHistory.value = next
    try {
      uni.setStorageSync(trendCacheKey, next)
    } catch {
      // 缓存空间不足时仍显示本次核对的行情。
    }
  } catch {
    trialTrendError.value = '走势行情暂时无法读取，稍后可重试'
  } finally {
    trialTrendBusy.value = false
  }
}

/** 优先采用最新已确认的收盘价或净值，缓存保留其实际报价日期。 */
export async function previewTrialAccount(accountId: string): Promise<TrialAccountPreview> {
  await initializeBook()
  const marks: TrialMarks = {}
  for (const code of codes) {
    const quote = watchState.cache[TRIAL_INSTRUMENT_IDS[code]]?.quote
    if (quote) marks[code] = { price: quote.value, date: quote.date.slice(0, 10) }
  }
  const preview = buildTrialAccountPreview(
    bookState.data,
    projection.value,
    accountId,
    cnyDay(),
    marks,
  )
  if (!preview.positions.length) return preview
  const market = await fetchTrialMarket().catch(() => undefined)
  for (const code of codes) {
    const mark = market?.marks[code]
    if (mark && mark.date >= (marks[code]?.date ?? '')) marks[code] = mark
  }
  return buildTrialAccountPreview(bookState.data, projection.value, accountId, cnyDay(), marks)
}

/** 锁定用户确认的期初快照，保存前重新核对来源账户是否发生变化。 */
export async function startTrialFromAccount(preview: TrialAccountPreview): Promise<void> {
  const snapshot = preview.snapshot
  if (!snapshot) throw new Error('请先核对完整的期初持仓与报价')
  await updateBook((book) => {
    if (book.strategyTrials?.length) throw new Error('已有策略对照，期初持仓已锁定')
    if (snapshot.startDate !== cnyDay()) throw new Error('日期已变化，请重新预览账户')
    const current = buildTrialAccountPreview(
      book,
      projectBook(book),
      preview.accountId,
      snapshot.startDate,
      initialMarks(snapshot),
    )
    if (
      !current.snapshot ||
      current.accountName !== preview.accountName ||
      JSON.stringify(current.snapshot) !== JSON.stringify(snapshot) ||
      JSON.stringify(current.skipped) !== JSON.stringify(preview.skipped)
    )
      throw new Error('账户持仓或现金已变化，请重新预览')
    book.strategyTrials = [
      {
        id: newId('trial'),
        version: 1,
        snapshot: current.snapshot,
        actual: [],
        model: [],
        marks: initialMarks(current.snapshot),
        notices: [],
        processed: [],
      },
    ]
  })
}

/** 导出完整账本格式，按原有备份流程可以将对照记录恢复到新设备。 */
export async function exportTrialFile(): Promise<void> {
  await saveBackupFile(await exportBook())
}

/** 真账操作只进入本人账，外部出入金同步给模拟账。 */
export async function recordTrialActivity(input: Omit<TrialEvent, 'id'>): Promise<void> {
  if (input.date > cnyDay()) throw new Error('请填写已经发生的操作日期')
  await updateBook((book) => {
    const trial = book.strategyTrials?.[0]
    if (!trial) throw new Error('请先导入期初持仓')
    const event = { ...input, id: newId('manual') }
    trial.actual.push(event)
    if (event.kind === 'deposit' || event.kind === 'withdraw')
      trial.model.push({ id: event.id, kind: event.kind, date: event.date, amount: event.amount })
  })
}

/** 只删除人工录入，镜像的出入金跟随此笔操作。 */
export async function deleteTrialActivity(id: string): Promise<void> {
  await updateBook((book) => {
    const trial = book.strategyTrials?.[0]
    if (!trial?.actual.some((event) => event.id === id)) return
    trial.actual = trial.actual.filter((event) => event.id !== id)
    trial.model = trial.model.filter((event) => event.id !== id)
  })
}

/** 一条有效提醒只记一次，含本次买卖数量和标的。 */
function remember(trial: StrategyTrial, id: string, date: string, text: string): void {
  if (!trial.notices.some((row) => row.id === id)) trial.notices.push({ id, date, text })
}

/** 批次重试可识别，成交价源于同日开盘价、已披露的正式净值或观察到的盘口。 */
function fill(
  trial: StrategyTrial,
  key: string,
  day: string,
  actions: TrialAction[],
  note: string,
): void {
  trial.processed.push(key)
  for (const [index, action] of actions.entries()) {
    const id = key + ':' + index
    trial.model.push({
      id,
      date: day,
      kind: action.side,
      code: action.code,
      qty: action.qty,
      price: action.price,
      fee: trialEstimatedFee(action.qty, action.price),
      note,
    })
    remember(
      trial,
      id,
      day,
      `${action.reason} · ${action.side === 'buy' ? '买入' : '卖出'} ${action.code} ${action.qty}，模拟价 ${action.price}`,
    )
  }
}

/** 更新非未来、日期单调的估值，实报缺失时保留上次价格及日期。 */
function mergeTrialMarks(trial: StrategyTrial, market: TrialMarket): void {
  for (const code of codes) {
    const mark = market.marks[code]
    if (mark && mark.date >= (trial.marks[code]?.date ?? trial.snapshot.startDate))
      trial.marks[code] = mark
  }
}

/** 权益事件按登记日持仓计算，公告到账日以后入模拟现金。 */
function collectDividends(trial: StrategyTrial, market: TrialMarket, through: string): void {
  for (const code of codes)
    for (const hint of market.dividends?.[code] ?? []) {
      if (hint.date <= trial.snapshot.startDate || hint.date > through) continue
      if (hint.type === 'split') {
        remember(
          trial,
          `split-${code}-${hint.date}`,
          hint.date,
          `${code} 发生份额折算，需核对后再继续模拟`,
        )
        continue
      }
      const paid = hint.paymentDate
      const registered = hint.registrationDate
      if (!paid || !registered || paid > through || !hint.cashPerShare) continue
      const id = `dividend-${code}-${hint.date}`
      if (trial.model.some((event) => event.id === id)) continue
      const eligible = projectTrial(
        trial.snapshot,
        trial.model.filter((event) => event.date <= registered),
      )
      const amount = new D(eligible.positions[code] ?? 0).times(hint.cashPerShare)
      if (amount.gte('0.005'))
        trial.model.push({
          id,
          kind: 'income',
          date: paid,
          code,
          amount: money(amount),
          note: '按公告每份现金分红模拟入账',
        })
    }
}

/** 份额计算只用期初参考净值、先前收盘及本日场内开盘；场外净值另用于结算。 */
function executionMarks(market: TrialMarket, fallback: TrialMarks): TrialMarks {
  const marks = { ...fallback }
  for (const code of codes)
    if (code !== '008114' && market.opens[code]) marks[code] = market.opens[code]
  return marks
}

/** 季度末已确认收盘时提前记录买卖提醒，补查也沿用同一季标识。 */
function previewQuarter(trial: StrategyTrial, market: TrialMarket): TrialAction[] {
  const next = new Date(market.day)
  do {
    next.setUTCDate(next.getUTCDate() + 1)
  } while ([0, 6].includes(next.getUTCDay()))
  if (
    !market.closed ||
    market.day <= trial.snapshot.startDate ||
    quarter(market.day) === quarter(next.toISOString().slice(0, 10))
  )
    return []
  const key = 'quarter:' + quarter(market.day)
  const result = projectTrial(trial.snapshot, trial.model, market.marks)
  if (
    trial.processed.includes(key) ||
    Object.keys(result.positions).some(
      (code) => market.marks[code as TrialCode]?.date !== market.day,
    )
  )
    return []
  const actions = planTrial(trial.snapshot, trial.model, market.marks, 'quarter')
  for (const [index, row] of actions.entries())
    remember(
      trial,
      key + ':preview:' + index,
      market.day,
      `季末信号 · 下一交易日${row.side === 'buy' ? '买入' : '卖出'} ${row.code} 约 ${row.qty}`,
    )
  return actions
}

/** 观测到合格报价时分三个交易日配置预留海外仓，按整手模拟。 */
function actOnPremium(trial: StrategyTrial, market: TrialMarket): void {
  const day = market.day
  const key = 'overseas:' + day
  if (!market.tradable || !market.live || market.live.date !== day || trial.processed.includes(key))
    return
  const marks: TrialMarks = { ...trial.marks, '513500': market.live }
  const candidates = planTrial(trial.snapshot, trial.model, marks, 'overseas', market.premium)
  if (!candidates.length) return
  const value = projectTrial(trial.snapshot, trial.model, marks).value
  const cap = new D(value).times('0.05').div(market.live.price).div(100).floor().times(100)
  const qty = D.min(cap, candidates[0].qty)
  if (qty.gt(0))
    fill(
      trial,
      key,
      day,
      [{ ...candidates[0], qty: qty.toFixed() }],
      '按满足参考溢价条件时的观察报价估算',
    )
}

/** 本机刷新串行，行情失败不改流水，旧提醒继续可见。 */
export function refreshTrial(): Promise<void> {
  if (refresh) return refresh
  refresh = runRefresh().finally(() => {
    refresh = undefined
  })
  return refresh
}

/** 从已完成调仓之后的季度开始补历史，老账本长时间未打开也能衔接。 */
function calendarStart(trial: StrategyTrial): string {
  const latest = trial.processed
    .filter((key) => /^quarter:\d{4}-[1-4]$/.test(key))
    .sort()
    .pop()
  if (!trial.processed.includes('initial') || !latest) return trial.snapshot.startDate
  const [, year, part] = /^quarter:(\d{4})-([1-4])$/.exec(latest)!
  const nextQuarter = new Date(Date.UTC(Number(year), 3 * Number(part), 1))
  return nextQuarter.toISOString().slice(0, 10)
}

/** 按交易日补记应执行的批次，所有新增流水和提醒在同一事务落盘。 */
async function runRefresh(): Promise<void> {
  trialBusy.value = true
  try {
    await initializeBook()
    const trial = activeTrial.value
    if (!trial) return
    loadTrendHistory(trial)
    const current = await fetchTrialMarket()
    const recent = current.sessions?.length ? current.sessions : [current.day]
    trendMarket.value = {
      trialId: trial.id,
      day: current.closed
        ? current.day
        : (recent.filter((day) => day < current.day).pop() ?? trial.snapshot.startDate),
    }
    const from = calendarStart(trial)
    const prior = from < recent[0] ? await fetchTrialSessions(from, recent[0]) : []
    const sessions = [...new Set([...prior, ...recent])].filter(
      (day) => day > trial.snapshot.startDate,
    )
    const todo: {
      key: string
      day: string
      since: string
      kind: 'initial' | 'quarter'
      market?: TrialMarket
      signal?: TrialMarket
    }[] = []
    if (sessions.length && !trial.processed.includes('initial'))
      todo.push({
        key: 'initial',
        day: sessions[0],
        since: trial.snapshot.startDate,
        kind: 'initial',
      })
    for (let i = 1; i < sessions.length; i++) {
      const since = sessions[i - 1]
      const day = sessions[i]
      const key = 'quarter:' + quarter(since)
      if (quarter(since) !== quarter(day) && !trial.processed.includes(key))
        todo.push({ key, day, since, kind: 'quarter' })
    }
    for (const pending of todo) {
      pending.market = pending.day === current.day ? current : await fetchTrialMarket(pending.day)
      if (pending.kind === 'quarter') pending.signal = await fetchTrialMarket(pending.since)
    }
    let noticesBefore = 0
    let waiting = false
    let newActions: TrialAction[] = []
    await updateBook((book) => {
      const draft = book.strategyTrials?.[0]
      if (!draft || draft.id !== trial.id) return
      noticesBefore = draft.notices.length
      for (const pending of todo) {
        const market = pending.market
        if (!market || draft.processed.includes(pending.key)) continue
        collectDividends(draft, current, pending.day)
        if (draft.notices.some((notice) => notice.id.startsWith('split-'))) break
        const prevMarks = { ...initialMarks(draft.snapshot), ...pending.signal?.marks }
        const execution = executionMarks(market, prevMarks)
        const planningMarks = pending.kind === 'initial' ? execution : prevMarks
        const preceding = draft.model.filter((event) => event.date < pending.day)
        const relevant = projectTrial(draft.snapshot, preceding, planningMarks)
        if (
          !relevant.complete ||
          (pending.kind === 'quarter' &&
            Object.keys(relevant.positions).some(
              (code) => planningMarks[code as TrialCode]?.date !== pending.since,
            ))
        ) {
          waiting = true
          break
        }
        const eligible = draft.model.filter((event) => event.date <= pending.day)
        const announced = planTrial(draft.snapshot, preceding, planningMarks, pending.kind)
        const needsOpens = pending.kind === 'initial' || !!announced.length
        if (
          needsOpens &&
          (['510300', '513130'] as TrialCode[]).some(
            (code) => market.opens[code]?.date !== pending.day,
          )
        ) {
          waiting = true
          newActions = announced
          break
        }
        const orders = needsOpens
          ? planTrial(draft.snapshot, eligible, execution, pending.kind, undefined, true)
          : []
        newActions = orders
        if (
          orders.some((row) =>
            row.code === '008114'
              ? market.marks[row.code]?.date !== pending.day
              : market.opens[row.code]?.date !== pending.day,
          )
        ) {
          waiting = true
          break
        }
        const priced = orders.map((row) => ({
          ...row,
          price: (row.code === '008114' ? market.marks[row.code] : market.opens[row.code])!.price,
        }))
        fill(
          draft,
          pending.key,
          pending.day,
          priced,
          pending.kind === 'initial'
            ? '期初调仓 · 开盘价/正式净值'
            : '季末信号 · 下一交易日开盘价/正式净值',
        )
      }
      collectDividends(draft, current, current.day)
      mergeTrialMarks(draft, current)
      if (
        !waiting &&
        draft.processed.includes('initial') &&
        !draft.notices.some((notice) => notice.id.startsWith('split-'))
      ) {
        newActions = previewQuarter(draft, current)
        actOnPremium(draft, current)
      }
    })
    const updated = activeTrial.value
    trialActions.value =
      waiting || newActions.length
        ? newActions
        : updated && !updated.processed.includes('initial')
          ? planTrial(updated.snapshot, updated.model, updated.marks, 'initial')
          : []
    trialStatus.value = waiting
      ? '等待本次调仓需要的开盘价或正式净值'
      : updated?.notices.some((notice) => notice.id.startsWith('split-'))
        ? '份额折算待核对，策略模拟已暂停'
        : '行情已核对 · ' +
          current.day +
          (current.premium === undefined
            ? ' · 等待有效溢价报价'
            : ` · 标普参考溢价 ${(100 * current.premium).toFixed(2)}%`)
    if ((updated?.notices.length ?? 0) > noticesBefore)
      uni.showToast({ title: '策略对照有新提醒', icon: 'none' })
    void refreshTrialTrend()
  } catch (error) {
    trialStatus.value = error instanceof Error ? error.message : '策略行情暂时不可用'
  } finally {
    trialBusy.value = false
  }
}
