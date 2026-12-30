import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import type { Ref } from 'vue'
import type { StrategyTrial } from '../domain/strategy-trial-record'
import {
  buildTrialBenchmark,
  trialBenchmarkHistoryStart,
  type TrialTrendResult,
} from '../domain/strategy-trial-trend'
import { readMarketIndexHistory } from '../services/market-index'

const preferenceKey = 'stair-trial-csi300-visible'
const cacheKey = 'stair-trial-csi300-closes-v1'

/** 指数行情独立于账本，开关与已核对的收盘点位可在下次进入时恢复。 */
export function useTrialBenchmark(
  trial: Readonly<Ref<StrategyTrial | undefined>>,
  trend: Readonly<Ref<TrialTrendResult | undefined>>,
) {
  const enabled = ref(false)
  try {
    enabled.value = uni.getStorageSync(preferenceKey) === true
  } catch {
    // 存储不可用时，保留当前页面的开关能力。
  }

  const start = computed(() => trial.value?.snapshot.startDate)
  const key = computed(() => (trial.value ? `${trial.value.id}/${start.value}` : ''))
  const closes = shallowRef(new Map<string, string>())
  const benchmark = computed(() => buildTrialBenchmark(trend.value?.points ?? [], closes.value))
  const loading = ref(false)
  const error = ref('')
  let loadedKey = ''
  let checkedBaseThrough = ''
  let currentRequest: { key: string; from: string; through: string } | undefined

  /** 恢复同一期初的指数缓存，切换对照时清除上一账户的图表状态。 */
  function loadCloses(id: string): void {
    if (loadedKey === id) return
    loadedKey = id
    checkedBaseThrough = ''
    closes.value = new Map()
    currentRequest = undefined
    loading.value = false
    error.value = ''
    try {
      const saved = uni.getStorageSync(cacheKey) as { id?: string; closes?: Record<string, string> }
      if (saved?.id !== id || !saved.closes) return
      closes.value = new Map(
        Object.entries(saved.closes).filter(
          ([date, close]) =>
            /^\d{4}-\d{2}-\d{2}$/.test(date) &&
            typeof close === 'string' &&
            /^\d+(?:\.\d+)?$/.test(close) &&
            Number.isFinite(Number(close)) &&
            Number(close) > 0,
        ),
      )
    } catch {
      // 缓存不可用时从行情源重新读取。
    }
  }

  /** 首次读取覆盖共同期初，后续从第一个缺失估值日补齐到已收盘的估值上限。 */
  async function refresh(): Promise<void> {
    const id = key.value
    const first = start.value
    const current = trend.value
    if (!enabled.value || !id || !first || !current) return
    loadCloses(id)
    if (current.through <= first) return
    const base = benchmark.value
    // 回看期初的前收盘仍可用于休市。当估值前进时复查来源是否补发了期初点位。
    const checkBase = !base || (base.baseDate < first && checkedBaseThrough !== current.through)
    const missing = current.points.slice(1).find(({ date }) => !closes.value.has(date))?.date
    const from = checkBase ? trialBenchmarkHistoryStart(first) : missing
    if (!from) return
    const through = checkBase && base && !missing ? first : current.through
    if (
      currentRequest?.key === id &&
      currentRequest.from === from &&
      currentRequest.through === through
    )
      return

    const request = { key: id, from, through }
    currentRequest = request
    loading.value = true
    error.value = ''
    try {
      const daily = await readMarketIndexHistory('sh000300', from, through)
      if (currentRequest !== request || key.value !== id) return
      if (checkBase) checkedBaseThrough = current.through
      closes.value = new Map([
        ...closes.value,
        ...daily.map(({ date, close }) => [date, close] as const),
      ])
      try {
        uni.setStorageSync(cacheKey, { id, closes: Object.fromEntries(closes.value) })
      } catch {
        // 可重建行情写入失败时继续显示当前结果。
      }
      if (!benchmark.value) error.value = '暂缺沪深300期初收盘点位'
    } catch {
      if (currentRequest === request) error.value = '沪深300行情暂时无法读取'
    } finally {
      if (currentRequest === request) {
        currentRequest = undefined
        loading.value = false
      }
    }
  }

  /** 用户关闭参考线后保留已加载历史，以便即时恢复。 */
  function setEnabled(value: boolean): void {
    enabled.value = value
    try {
      uni.setStorageSync(preferenceKey, value)
    } catch {
      // 开关在当前页面仍然生效。
    }
  }

  watch([enabled, key, () => trend.value?.through], () => void refresh(), { immediate: true })
  onScopeDispose(() => {
    currentRequest = undefined
  })

  return { enabled, benchmark, loading, error, refresh, setEnabled }
}
