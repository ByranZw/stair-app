<script setup lang="ts">
import { computed, ref } from 'vue'
import { onHide, onLoad, onShow } from '@dcloudio/uni-app'
import AppIcon from '../../components/AppIcon.vue'
import HistoryChart from '../../components/HistoryChart.vue'
import PageOverlays from '../../components/PageOverlays.vue'
import { usePageSelection } from '../../composables/useSelection'
import type { HistoryPoint } from '../../domain/market'
import { formatMoney, today } from '../../domain/money'
import { MARKET_INDEXES, readMarketIndex, readMarketIndexMinute } from '../../services/market-index'
import type { MarketIndexSymbol } from '../../services/market-index'
import {
  indexPercent,
  indexQuotes,
  indexTone,
  rememberIndexQuote,
} from '../../state/market-indexes'

usePageSelection()

type ChartMode = 'minute' | 'day'
const modes = [
  { value: 'minute', label: '分时' },
  { value: 'day', label: '日K' },
] as const
const symbol = ref<MarketIndexSymbol>()
const item = computed(() => MARKET_INDEXES.find((row) => row.symbol === symbol.value))
const quote = computed(() => (symbol.value ? indexQuotes[symbol.value]?.quote : undefined))
const visible = ref(true)
const mode = ref<ChartMode>('minute')
const history = ref<Partial<Record<ChartMode, HistoryPoint[]>>>({})
const loading = ref<Partial<Record<ChartMode, boolean>>>({})
const errors = ref<Partial<Record<ChartMode, boolean>>>({})
const points = computed(() => history.value[mode.value] ?? [])
const chartDate = computed(() => points.value[points.value.length - 1]?.date.slice(0, 10))
const historicalMinute = computed(
  () => mode.value === 'minute' && chartDate.value && chartDate.value < today(),
)

async function refreshChart(target: ChartMode) {
  const current = symbol.value
  if (!current || loading.value[target]) return
  loading.value[target] = true
  errors.value[target] = false
  try {
    if (target === 'minute') {
      const result = await readMarketIndexMinute(current)
      rememberIndexQuote(result.quote)
      history.value.minute = result.points.map((point) => ({
        date: `${result.date} ${point.time}`,
        value: point.value,
      }))
    } else {
      const result = await readMarketIndex(current)
      rememberIndexQuote(result.quote)
      history.value.day = result.daily.map(({ close, ...point }) => ({ ...point, value: close }))
    }
  } catch {
    errors.value[target] = true
  } finally {
    loading.value[target] = false
  }
}

function changeMode(target: ChartMode) {
  mode.value = target
  if (!history.value[target]?.length) void refreshChart(target)
}

function back() {
  if (getCurrentPages().length > 1) uni.navigateBack()
  else uni.switchTab({ url: '/pages/watchlist/index' })
}

onLoad((query) => {
  symbol.value = MARKET_INDEXES.find((row) => row.symbol === query?.symbol)?.symbol
  void refreshChart('minute')
})
onShow(() => {
  visible.value = true
})
onHide(() => {
  visible.value = false
})
</script>

<template>
  <view class="screen index-detail">
    <view class="page-head index-page-head">
      <button class="back index-back" @click="back">
        <AppIcon name="back" tone="muted" /><text>返回</text>
      </button>
      <view class="page-title">指数行情</view>
      <button
        v-if="item"
        class="circle-btn index-refresh"
        aria-label="刷新指数行情"
        :disabled="loading[mode]"
        @click="refreshChart(mode)"
      >
        <AppIcon name="refresh" />
      </button>
    </view>
    <template v-if="item">
      <view class="card index-quote">
        <view class="row index-title">
          <view>{{ item.name }}</view>
          <text class="index-code num"
            >{{ item.code }}.{{ item.symbol.slice(0, 2).toUpperCase() }}</text
          >
        </view>
        <view class="index-value-row">
          <text class="index-level num">{{ quote ? formatMoney(quote.value) : '—' }}</text>
          <text v-if="quote" class="index-unit">点</text>
          <text v-if="quote" class="index-change num" :class="indexTone(quote.changePercent)">
            {{ indexPercent(quote.changePercent) }}
          </text>
        </view>
        <view class="index-metadata">
          <text v-if="quote">
            行情时间 {{ quote.timestamp.slice(0, 16) }}
            <text v-if="errors[mode]"> · 缓存</text>
            <text v-else-if="quote.timestamp.slice(0, 10) < today()"> · 上次行情</text>
          </text>
          <text v-else>{{ loading[mode] ? '读取行情…' : '暂无行情' }}</text>
        </view>
      </view>
      <view class="card index-chart">
        <view class="index-chart-modes" role="group" aria-label="走势类型">
          <button
            v-for="option in modes"
            :key="option.value"
            class="index-chart-mode"
            :class="{ active: mode === option.value }"
            :aria-pressed="mode === option.value"
            @click="changeMode(option.value)"
          >
            <text>{{ option.label }}</text>
          </button>
        </view>
        <HistoryChart
          v-if="points.length"
          :active="visible"
          :points="points"
          :minute="mode === 'minute'"
          :candles="mode === 'day'"
          reference-only
        />
        <view v-else class="index-chart-empty" role="status">
          {{
            loading[mode]
              ? '读取走势…'
              : mode === 'minute'
                ? '暂无分时数据，可查看日K。'
                : '暂无日K数据。'
          }}
        </view>
        <view class="index-metadata" role="status">
          {{ quote?.source || '腾讯财经' }} · {{ mode === 'minute' ? '分钟点位' : '交易日日K' }}
          <text v-if="historicalMinute"> · 上次交易日</text>
        </view>
        <view v-if="errors[mode]" class="row index-chart-error">
          <text>{{ points.length ? '更新失败，当前显示上次走势。' : '暂时无法读取走势。' }}</text>
          <button class="index-retry" @click="refreshChart(mode)">重试</button>
        </view>
      </view>
    </template>
    <view v-else class="card index-chart-empty">指数不存在，请返回重新选择。</view>
    <PageOverlays />
  </view>
</template>

<style scoped>
.index-page-head {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) 44px;
  margin-bottom: 12px;
  text-align: center;
}
.index-page-head .page-title {
  font-size: 21px;
}
.index-page-head .index-back {
  display: flex;
  align-items: center;
  gap: 1px;
  min-height: 44px;
  font-size: 12px;
  white-space: nowrap;
  color: var(--blue);
}
.index-page-head .index-refresh {
  width: 44px;
  height: 44px;
}
.index-quote {
  padding: 15px 14px;
}
.index-title {
  flex-wrap: wrap;
  font-size: 17px;
  font-weight: 700;
}
.index-code {
  font-size: 12px;
  font-weight: 500;
  color: #617087;
}
.index-value-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 1px 7px;
  margin-block: 3px 4px;
}
.index-level {
  font-size: 32px;
  line-height: 1.25;
  font-weight: 680;
}
.index-unit,
.index-metadata {
  font-size: 11px;
  color: #617087;
}
.index-change {
  font-size: 15px;
  font-weight: 650;
}
.index-chart {
  padding: 13px 10px;
}
.index-chart-modes {
  display: flex;
  gap: 4px;
  padding: 4px;
  border-radius: 9px;
  background: #f3f6fc;
}
.index-chart-modes .index-chart-mode {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1 1 0;
  min-height: 44px;
  border-radius: 7px;
  color: #52617b;
  font-size: 13px;
}
.index-chart-modes .index-chart-mode.active {
  background: #fff;
  box-shadow: 0 1px 3px #24355118;
  color: var(--blue);
  font-weight: 650;
}
.index-chart-empty {
  padding: 24px 7px;
  color: #617087;
  font-size: 13px;
  text-align: center;
}
.index-chart-error {
  margin-top: 4px;
  font-size: 12px;
  color: #677589;
}
.index-chart-error .index-retry {
  display: flex;
  align-items: center;
  min-height: 44px;
  padding-inline: 8px;
  color: var(--blue);
}
</style>
