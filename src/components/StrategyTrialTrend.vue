<script setup lang="ts">
import { computed, getCurrentInstance, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { formatMoney } from '../domain/money'
import type {
  TrialBenchmark,
  TrialTrendPoint,
  TrialTrendResult,
} from '../domain/strategy-trial-trend'

const props = defineProps<{
  trend?: TrialTrendResult
  loading: boolean
  error: string
  benchmarkEnabled: boolean
  benchmark?: TrialBenchmark
  benchmarkLoading: boolean
  benchmarkError: string
}>()
const emit = defineEmits<{
  retry: []
  toggleBenchmark: [enabled: boolean]
  retryBenchmark: []
}>()
const instance = getCurrentInstance()
const canvasId = `trial-trend-${instance?.uid}`
const ranges = [
  { days: 30, label: '近30日' },
  { days: 90, label: '近90日' },
  { days: 0, label: '全部' },
]
const rangeDays = ref(30)
const selectedDate = ref('')
const indexReturns = computed(() => (props.benchmarkEnabled ? props.benchmark?.returns : undefined))
const series = [
  {
    color: '#7250b3',
    dash: [1, 4],
    radius: 3,
    value: (p: TrialTrendPoint) => indexReturns.value?.get(p.date),
  },
  { color: '#2858df', dash: [], radius: 4.5, value: (p: TrialTrendPoint) => p.actualReturn },
  { color: '#9b591b', dash: [5, 4], radius: 2.5, value: (p: TrialTrendPoint) => p.modelReturn },
]
const height = 174
const left = 49
const right = 10
const top = 13
const bottom = height - 11
const dayMs = 86_400_000

const visible = computed(() => {
  const points = props.trend?.points ?? []
  if (!rangeDays.value || !points.length) return points
  const earliest = Date.parse(points[points.length - 1].date) - (rangeDays.value - 1) * dayMs
  return points.filter((point) => Date.parse(point.date) >= earliest)
})
const selectedIndex = computed(() => {
  const index = visible.value.findIndex((point) => point.date === selectedDate.value)
  return index < 0 ? visible.value.length - 1 : index
})
const selected = computed(() => visible.value[selectedIndex.value])
const indexReturn = computed(() => selected.value && indexReturns.value?.get(selected.value.date))
const benchmarkStatus = computed(() => {
  if (props.benchmarkLoading) return '正在补充沪深300行情…'
  if (props.benchmarkError) return props.benchmarkError
  if (props.benchmark) return `腾讯财经 · 收盘点位 · 基准 ${props.benchmark.baseDate}`
  if (visible.value.length <= 1) return '共同估值更新后显示沪深300对照'
  return '暂无沪深300期初收盘点位'
})
const summary = computed(() => {
  const point = selected.value
  if (!point) return ''
  const difference = point.actualReturn - point.modelReturn
  const amount = Math.abs(difference).toFixed(2)
  if (amount === '0.00') return '两边持平'
  return `${difference > 0 ? '我的操作' : '策略模拟'}领先 ${amount} 个百分点`
})
const displayDates = computed(() => {
  const points = visible.value
  return points.length ? [points[0].date, points[points.length - 1].date] : []
})
const status = computed(() => props.error || props.trend?.waiting || '')
type PlotTouch = { x?: number; y?: number; clientX?: number; clientY?: number }
type PlotTouchEvent = { touches: ArrayLike<PlotTouch> }
let gesture: { x: number; y: number; direction?: 'horizontal' | 'vertical' } | undefined
let suppressPlotClickUntil = 0
let mounted = false
let renderTimer: ReturnType<typeof setTimeout> | undefined

/** 仅调整可见日期，累计收益始终沿用期初基准。 */
function chooseRange(days: number): void {
  rangeDays.value = days
  selectedDate.value = ''
}

/** 选择相邻的实际估值日，辅助键盘和触屏操作。 */
function moveSelection(step: number): void {
  const point = visible.value[selectedIndex.value + step]
  if (point) selectedDate.value = point.date
}

function plotTouchPoint(event: PlotTouchEvent) {
  const touch = event.touches[0]
  const x = touch?.clientX ?? touch?.x
  const y = touch?.clientY ?? touch?.y
  if (event.touches.length === 1 && x !== undefined && y !== undefined) return { x, y }
}

function startPlotGesture(event: PlotTouchEvent): void {
  gesture = plotTouchPoint(event)
  suppressPlotClickUntil = 0
}

/** 横滑查看估值点，纵滑交给页面滚动。 */
function movePlotGesture(event: PlotTouchEvent): void {
  const point = plotTouchPoint(event)
  if (!gesture || !point) return
  if (!gesture.direction) {
    const dx = Math.abs(point.x - gesture.x)
    const dy = Math.abs(point.y - gesture.y)
    if (Math.max(dx, dy) < 8) return
    gesture.direction = dx > dy ? 'horizontal' : 'vertical'
  }
  if (gesture.direction === 'horizontal') selectFromCanvas(event)
}

function endPlotGesture(): void {
  if (gesture?.direction) suppressPlotClickUntil = Date.now() + 350
  gesture = undefined
}

function tapPlot(event: unknown): void {
  if (Date.now() >= suppressPlotClickUntil) selectFromCanvas(event)
}

/** 按图形的真实横坐标选取最近的共同估值日。 */
function selectFromCanvas(event: unknown): void {
  const e = event as {
    detail?: { x?: number }
    offsetX?: number
    clientX?: number
    touches?: ArrayLike<PlotTouch>
  }
  const touch = e.touches?.[0]
  uni
    .createSelectorQuery()
    .in(instance?.proxy)
    .select(`#${canvasId}`)
    .boundingClientRect((rect) => {
      const points = visible.value
      if (
        !rect ||
        Array.isArray(rect) ||
        points.length < 2 ||
        !rect.width ||
        rect.left === undefined
      )
        return
      const clientX = touch?.clientX ?? e.clientX
      const x =
        touch?.x ??
        e.offsetX ??
        (typeof clientX === 'number'
          ? clientX - rect.left
          : typeof e.detail?.x === 'number'
            ? e.detail.x - rect.left
            : undefined)
      if (x === undefined || !Number.isFinite(x)) return
      const fraction = Math.max(0, Math.min(1, (x - left) / Math.max(1, rect.width - left - right)))
      const first = Date.parse(points[0].date)
      const last = Date.parse(points[points.length - 1].date)
      const time = first + fraction * (last - first)
      let nearest = points[0]
      for (const point of points) {
        if (Math.abs(Date.parse(point.date) - time) < Math.abs(Date.parse(nearest.date) - time))
          nearest = point
      }
      selectedDate.value = nearest.date
    })
    .exec()
}

/** 截取百分数，盈亏单位沿用账户币种。 */
function percent(value: number): string {
  if (Math.abs(value) < 0.005) return '0.00%'
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}%`
}

/** 对照差值保留方向，单位由界面统一标为百分点。 */
function gap(value: number): string {
  if (Math.abs(value) < 0.005) return '0.00'
  return `${value > 0 ? '+' : '−'}${Math.abs(value).toFixed(2)}`
}

/** 收益金额保留正负号，正负与曲线颜色独立。 */
function pnl(value: string): string {
  return `${Number(value) < 0 ? '−' : Number(value) > 0 ? '+' : ''}¥${formatMoney(value.replace(/^-/, ''))}`
}

/** 指数缺收盘点位时断开参考线，账户曲线仍按原有估值日绘制。 */
function paint(width: number, points: TrialTrendPoint[]): void {
  const context = uni.createCanvasContext(canvasId, instance?.proxy)
  context.clearRect(0, 0, width, height)
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  for (const { value } of series) {
    for (const point of points) {
      const amount = value(point)
      if (amount === undefined) continue
      min = Math.min(min, amount)
      max = Math.max(max, amount)
    }
  }
  const padding = Math.max(0.075, (max - min) * 0.12)
  min -= padding
  max += padding
  const first = Date.parse(points[0].date)
  const last = Date.parse(points[points.length - 1].date)
  const graphWidth = width - left - right
  const x = (point: TrialTrendPoint) =>
    left + (last === first ? 0.5 : (Date.parse(point.date) - first) / (last - first)) * graphWidth
  const y = (value: number) => bottom - ((value - min) / (max - min)) * (bottom - top)

  context.setTextAlign('right')
  context.setFontSize(10)
  context.setFillStyle('#617087')
  context.setLineWidth(1)
  context.setStrokeStyle('#e6edf7')
  for (let index = 0; index < 4; index++) {
    const value = max - ((max - min) * index) / 3
    const ordinate = y(value)
    context.beginPath()
    context.moveTo(left, ordinate)
    context.lineTo(width - right, ordinate)
    context.stroke()
    const digits = max - min < 0.5 ? 2 : Math.abs(value) > 100 ? 0 : 1
    context.fillText(`${Number(value.toFixed(digits))}%`, left - 5, ordinate + 3)
  }
  if (min < 0 && max > 0) {
    context.setStrokeStyle('#bac6da')
    context.setLineDash([2, 3], 0)
    context.beginPath()
    context.moveTo(left, y(0))
    context.lineTo(width - right, y(0))
    context.stroke()
    context.setLineDash([], 0)
  }

  const point = selected.value
  if (point) {
    context.setStrokeStyle('#aeb9d0')
    context.setLineDash([3, 3], 0)
    context.beginPath()
    context.moveTo(x(point), top)
    context.lineTo(x(point), bottom)
    context.stroke()
    context.setLineDash([], 0)
  }
  for (const { color, dash, radius, value } of series) {
    context.setStrokeStyle(color)
    context.setLineWidth(2)
    context.setLineDash(dash, 0)
    context.beginPath()
    let connected = false
    for (const entry of points) {
      const amount = value(entry)
      if (amount === undefined) {
        connected = false
        continue
      }
      if (connected) context.lineTo(x(entry), y(amount))
      else context.moveTo(x(entry), y(amount))
      connected = true
    }
    context.stroke()
    context.setLineDash([], 0)
    const selectedAmount = point && value(point)
    if (point && selectedAmount !== undefined) {
      context.setFillStyle(color)
      context.beginPath()
      context.arc(x(point), y(selectedAmount), radius, 0, Math.PI * 2)
      context.fill()
    }
  }
  context.draw()
}

/** 合并拖动时的重复重绘，画布宽度以页面实际尺寸为准。 */
function scheduleDraw(): void {
  if (!mounted || renderTimer !== undefined) return
  renderTimer = setTimeout(async () => {
    renderTimer = undefined
    await nextTick()
    if (!mounted || !visible.value.length) return
    uni
      .createSelectorQuery()
      .in(instance?.proxy)
      .select(`#${canvasId}`)
      .boundingClientRect((rect) => {
        if (
          mounted &&
          rect &&
          !Array.isArray(rect) &&
          typeof rect.width === 'number' &&
          rect.width > left + right &&
          visible.value.length
        )
          paint(rect.width, visible.value)
      })
      .exec()
  }, 24)
}

watch([visible, selected, indexReturns], scheduleDraw, { flush: 'post' })
onMounted(() => {
  mounted = true
  uni.onWindowResize(scheduleDraw)
  scheduleDraw()
})
onBeforeUnmount(() => {
  mounted = false
  if (renderTimer !== undefined) clearTimeout(renderTimer)
  uni.offWindowResize(scheduleDraw)
})
</script>

<template>
  <view class="card portfolio-trend">
    <view class="row trend-header">
      <view class="trend-title">账户收益走势</view>
      <view v-if="visible.length" class="trend-ranges" role="group" aria-label="走势显示区间">
        <button
          v-for="range in ranges"
          :key="range.days"
          class="trend-range"
          :class="{ 'selected-range': rangeDays === range.days }"
          :aria-pressed="rangeDays === range.days"
          @click="chooseRange(range.days)"
        >
          <text>{{ range.label }}</text>
        </button>
      </view>
    </view>
    <template v-if="selected">
      <view class="trend-options row">
        <text class="trend-caption">自期初累计 · 剔除出入金</text>
        <button
          class="benchmark-toggle"
          :class="{ 'benchmark-enabled': benchmarkEnabled }"
          role="switch"
          :aria-checked="benchmarkEnabled"
          aria-label="沪深300参考线"
          @click="emit('toggleBenchmark', !benchmarkEnabled)"
        >
          <text class="benchmark-track" aria-hidden="true" />
          <text>沪深300参考</text>
        </button>
      </view>
      <view
        class="trend-plot"
        @touchstart="startPlotGesture"
        @touchmove="movePlotGesture"
        @touchend="endPlotGesture"
        @touchcancel="endPlotGesture"
      >
        <canvas
          :id="canvasId"
          :canvas-id="canvasId"
          class="return-canvas"
          :style="{ height: `${height}px` }"
          :aria-label="
            indexReturns
              ? '我的操作、策略模拟及沪深300累计收益率对照图'
              : '我的操作与策略模拟账户累计收益率对照图'
          "
          @click="tapPlot"
        />
      </view>
      <view v-if="visible.length > 1" class="row trend-axis muted">
        <text>{{ displayDates[0] }}</text>
        <text>{{ displayDates[1] }}</text>
      </view>
      <view v-else class="trend-caption muted">已有一个估值点，下一次共同估值后会连成曲线。</view>
      <view class="trend-detail">
        <view class="row trend-date-controls">
          <text class="trend-day num">{{ selected.date }}</text>
          <view v-if="visible.length > 1" class="trend-nav">
            <button
              class="trend-arrow"
              aria-label="上一个估值日"
              :disabled="selectedIndex <= 0"
              @click="moveSelection(-1)"
            >
              <text aria-hidden="true">‹</text>
            </button>
            <button
              class="trend-arrow"
              aria-label="下一个估值日"
              :disabled="selectedIndex >= visible.length - 1"
              @click="moveSelection(1)"
            >
              <text aria-hidden="true">›</text>
            </button>
          </view>
        </view>
        <view class="trend-series">
          <text><text class="trend-legend actual-legend" />我的操作</text>
          <text class="num">{{ percent(selected.actualReturn) }}</text>
          <text class="num trend-money">{{ pnl(selected.actualPnl) }}</text>
        </view>
        <view class="trend-series">
          <text><text class="trend-legend model-legend" />策略模拟</text>
          <text class="num">{{ percent(selected.modelReturn) }}</text>
          <text class="num trend-money">{{ pnl(selected.modelPnl) }}</text>
        </view>
        <template v-if="benchmarkEnabled">
          <view class="trend-series">
            <text><text class="trend-legend benchmark-legend" />沪深300</text>
            <text class="num">{{ indexReturn === undefined ? '—' : percent(indexReturn) }}</text>
            <text class="trend-money">A 股参考</text>
          </view>
          <view v-if="indexReturn !== undefined" class="benchmark-comparison">
            <text>较沪深300（百分点）</text>
            <view class="benchmark-differences">
              <text
                >我的操作
                <text class="num">{{ gap(selected.actualReturn - indexReturn) }}</text></text
              >
              <text
                >策略模拟
                <text class="num">{{ gap(selected.modelReturn - indexReturn) }}</text></text
              >
            </view>
          </view>
          <view v-else-if="benchmark && !benchmarkLoading" class="benchmark-comparison">
            暂缺该日沪深300收盘点位
          </view>
        </template>
        <view class="trend-lead" aria-live="polite">{{ summary }}</view>
      </view>
      <view v-if="benchmarkEnabled" class="trend-status" role="status">
        <text>{{ benchmarkStatus }}</text>
        <button
          v-if="!benchmarkLoading && (benchmarkError || (benchmark && indexReturn === undefined))"
          class="blue trend-retry"
          @click="emit('retryBenchmark')"
        >
          重试
        </button>
      </view>
    </template>
    <view v-else class="trend-empty muted" role="status">
      {{ loading ? '正在读取账户估值…' : '等待共同估值，完成后可查看两边的收益走势。' }}
    </view>
    <view v-if="status || (loading && selected)" class="trend-status" role="status">
      <text>{{ loading ? '正在更新行情…' : status }}</text>
      <button v-if="status && !loading" class="blue" @click="emit('retry')">重试</button>
    </view>
  </view>
</template>

<style scoped>
.portfolio-trend {
  padding: 15px 14px;
}
.trend-header {
  flex-wrap: wrap;
  gap: 8px 4px;
}
.trend-title {
  font-size: 16px;
  font-weight: 690;
}
.trend-ranges {
  display: flex;
  gap: 2px;
  padding: 3px;
  border-radius: 8px;
  background: #f3f6fc;
}
.trend-ranges .trend-range,
.trend-nav .trend-arrow {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  min-height: 44px;
  margin: 0;
  padding: 0;
  line-height: 1.25;
  text-align: center;
}
.trend-ranges .trend-range {
  padding: 0 7px;
  font-size: 12px;
  color: #52617b;
  white-space: nowrap;
}
.trend-ranges .selected-range {
  background: #fff;
  color: var(--blue);
  border-radius: 6px;
  font-weight: 650;
  box-shadow: 0 1px 3px #24355118;
}
@media (max-width: 360px) {
  .trend-ranges {
    width: 100%;
  }
  .trend-ranges .trend-range {
    flex: 1 1 0;
  }
}
.trend-caption,
.trend-axis,
.trend-empty {
  font-size: 11px;
  line-height: 1.55;
}
.trend-caption {
  margin-top: 7px;
}
.trend-caption,
.trend-axis {
  color: #617087;
}
.trend-options {
  flex-wrap: wrap;
  gap: 0 8px;
}
.trend-options .trend-caption {
  margin-top: 0;
}
.trend-options .benchmark-toggle {
  display: flex;
  flex: none;
  align-items: center;
  gap: 5px;
  min-height: 44px;
  margin-left: auto;
  padding: 0 2px;
  background: transparent;
  color: #52617b;
  font-size: 11px;
}
.benchmark-track {
  display: inline-flex;
  align-items: center;
  width: 26px;
  height: 15px;
  padding: 2px;
  border-radius: 12px;
  background: #74839a;
}
.benchmark-track::after {
  content: '';
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #fff;
}
.benchmark-enabled .benchmark-track {
  justify-content: flex-end;
  background: #7250b3;
}
.trend-plot {
  touch-action: pan-y;
}
.return-canvas {
  display: block;
  width: 100%;
}
.trend-axis {
  margin: 0 10px 10px 49px;
}
.trend-detail {
  margin-top: 7px;
  background: #f5f7fb;
  border-radius: 10px;
  padding: 8px 10px 9px;
}
.trend-day {
  color: #445573;
  font-size: 12px;
  font-weight: 620;
}
.trend-nav {
  display: flex;
  gap: 4px;
}
.trend-nav .trend-arrow {
  width: 44px;
  border: 1px solid #e3eaf5;
  border-radius: 8px;
  background: #fff;
  font-size: 22px;
  color: var(--blue);
}
.trend-nav .trend-arrow:disabled {
  color: #617087;
}
.trend-series {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(64px, 0.6fr) minmax(74px, 1fr);
  align-items: center;
  gap: 5px;
  min-height: 26px;
  font-size: 12px;
}
.trend-series > text:nth-child(n + 2) {
  text-align: right;
  overflow-wrap: anywhere;
}
.trend-series > text:nth-child(2) {
  white-space: nowrap;
}
.trend-legend {
  display: inline-block;
  width: 14px;
  margin-right: 5px;
  vertical-align: 3px;
}
.actual-legend {
  border-top: 2px solid #2858df;
}
.model-legend {
  border-top: 2px dashed #9b591b;
}
.benchmark-legend {
  border-top: 2px dotted #7250b3;
}
.trend-money {
  color: #52617b;
}
.benchmark-comparison {
  border-top: 1px solid #e3eaf5;
  padding-top: 6px;
  margin-top: 5px;
  color: #52617b;
  font-size: 11px;
}
.benchmark-differences {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 14px;
  color: #34486a;
}
.trend-lead {
  border-top: 1px solid #e3eaf5;
  margin-top: 5px;
  padding-top: 7px;
  color: #2b436f;
  font-size: 12px;
  font-weight: 680;
}
.trend-empty {
  padding: 12px 0 4px;
}
.trend-status {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  font-size: 11px;
  color: #52617b;
}
.trend-status :is(button, .trend-retry) {
  flex: none;
  min-height: 32px;
  margin: 0;
  font-size: 12px;
}
</style>
