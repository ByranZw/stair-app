<script setup lang="ts">
import { computed, reactive, ref, shallowRef } from 'vue'
import { onShow } from '@dcloudio/uni-app'
import AppIcon from '../../components/AppIcon.vue'
import AppPicker from '../../components/AppPicker.vue'
import AppToast from '../../components/AppToast.vue'
import BottomSheet from '../../components/BottomSheet.vue'
import PageOverlays from '../../components/PageOverlays.vue'
import StrategyTrialTrend from '../../components/StrategyTrialTrend.vue'
import { usePageDialog } from '../../composables/useDialog'
import { usePageSelection } from '../../composables/useSelection'
import { usePageSheetBack } from '../../composables/useSheetBack'
import { useTrialBenchmark } from '../../composables/useTrialBenchmark'
import { D, formatMoney, today } from '../../domain/money'
import { projectTrial, TRIAL_NAMES, TRIAL_TARGETS } from '../../domain/strategy-trial'
import type { TrialCode, TrialEvent } from '../../domain/strategy-trial'
import { bookState } from '../../state/book'
import {
  activeTrial,
  deleteTrialActivity,
  exportTrialFile,
  previewTrialAccount,
  recordTrialActivity,
  refreshTrial,
  refreshTrialTrend,
  startTrialFromAccount,
  trialActions,
  trialActual,
  trialBusy,
  trialModel,
  trialSourceAccounts,
  trialStatus,
  trialTrend,
  trialTrendBusy,
  trialTrendError,
} from '../../state/strategy-trial'

const dialog = usePageDialog()
usePageSheetBack()
usePageSelection()
const {
  enabled: benchmarkEnabled,
  benchmark,
  loading: benchmarkLoading,
  error: benchmarkError,
  refresh: refreshBenchmark,
  setEnabled: setBenchmarkEnabled,
} = useTrialBenchmark(activeTrial, trialTrend)

const instruments = Object.entries(TRIAL_NAMES).map(([code, name]) => ({
  code: code as TrialCode,
  label: `${name} · ${code}`,
}))
const kinds = {
  buy: '买入',
  sell: '卖出',
  income: '分红／利息',
  deposit: '资金转入',
  withdraw: '资金转出',
}
const kindOptions = Object.entries(kinds).map(([kind, label]) => ({
  kind: kind as TrialEvent['kind'],
  label,
}))
const journalTabs = [
  { id: 'actual', label: '我的操作' },
  { id: 'model', label: '策略成交' },
] as const
const journal = ref<(typeof journalTabs)[number]['id']>('actual')
const journalLimit = ref(12)
const formVisible = ref(false)
const busy = ref(false)
const pageError = ref('')
const formError = ref('')
const showBaseline = ref(false)
const showRules = ref(false)
const currentDate = ref(today())
const selectedSourceId = ref<string>()
const accountPreview = shallowRef<Awaited<ReturnType<typeof previewTrialAccount>>>()
const sourceIndex = computed(() =>
  Math.max(
    0,
    trialSourceAccounts.value.findIndex(({ id }) => id === selectedSourceId.value),
  ),
)
const sourceAccount = computed(() => trialSourceAccounts.value[sourceIndex.value])
const form = reactive({
  kind: 'buy' as TrialEvent['kind'],
  code: instruments[0].code,
  date: today(),
  qty: '',
  price: '',
  fee: '0',
  amount: '',
  note: '',
})
const hasTradeFields = computed(() => form.kind === 'buy' || form.kind === 'sell')
const kindIndex = computed(() => kindOptions.findIndex(({ kind }) => kind === form.kind))
const instrumentIndex = computed(() => instruments.findIndex(({ code }) => code === form.code))
const snapshot = computed(() => activeTrial.value?.snapshot)
const baseline = computed(() => snapshot.value && projectTrial(snapshot.value, []))
const snapshots = computed(() => snapshot.value?.positions ?? [])
const resultRows = computed(() => [
  { title: '我的持仓', result: trialActual.value },
  { title: '策略模拟', result: trialModel.value },
])
const difference = computed(() => {
  const actual = trialActual.value
  const model = trialModel.value
  if (actual?.complete && model?.complete) return new D(actual.pnl).minus(model.pnl).toString()
  return undefined
})
const currentHoldings = computed(() =>
  instruments.flatMap(({ code }) => {
    const actual = trialActual.value?.positions[code] ?? '0'
    const model = trialModel.value?.positions[code] ?? '0'
    const mark = activeTrial.value?.marks[code]
    return Number(actual) || Number(model) ? [{ code, actual, model, mark }] : []
  }),
)
const journalRows = computed(() =>
  [...(activeTrial.value?.[journal.value] ?? [])]
    .reverse()
    .sort((left, right) => right.date.localeCompare(left.date)),
)

/** 保留买卖方向和原始数量精度，显示层只格式化金额。 */
function entryDetail(event: TrialEvent): string {
  if (event.kind !== 'buy' && event.kind !== 'sell') return `¥${formatMoney(event.amount ?? '0')}`
  const unit = event.code === '600989' ? '股' : '份'
  const fee = Number(event.fee) ? ` · 费用 ¥${formatMoney(event.fee!)}` : ''
  return `${event.qty} ${unit} × ¥${event.price}${fee}`
}

/** 正负号与颜色共同标记盈亏，灰色用于零或缺失。 */
function profit(value: string): string {
  const v = new D(value)
  return `${v.gt(0) ? '+' : v.lt(0) ? '−' : ''}¥${formatMoney(v.abs())}`
}

/** 返回计划入口，同时支持直接打开浏览器页面。 */
function goBack(): void {
  if (getCurrentPages().length <= 1) {
    uni.switchTab({ url: '/pages/plans/index' })
    return
  }
  uni.navigateBack({
    fail: () => uni.switchTab({ url: '/pages/plans/index' }),
  })
}

/** 任一文件或写入操作结束前保留原页面数据，失败信息就地显示。 */
async function act(run: () => Promise<unknown>): Promise<void> {
  if (busy.value) return
  busy.value = true
  pageError.value = ''
  try {
    await run()
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : '操作失败，请稍后重试'
  } finally {
    busy.value = false
  }
}

/** 切换来源后清除旧预览，使确认操作始终对应当前账户。 */
function selectSource(event: { detail: { value: string } }): void {
  const account = trialSourceAccounts.value[Number(event.detail.value)]
  if (!account || busy.value) return
  selectedSourceId.value = account.id
  accountPreview.value = undefined
  pageError.value = ''
}

/** 行情与账本校验完成后展示期初预览，创建时再次核对源账户快照。 */
function showAccountPreview(): void {
  const account = sourceAccount.value
  if (!account) return
  void act(async () => {
    accountPreview.value = undefined
    accountPreview.value = await previewTrialAccount(account.id)
  })
}

/** 用已经确认的预览创建对照，由常规刷新读取首批策略信号。 */
function createTrial(): void {
  const preview = accountPreview.value
  if (!preview?.snapshot || preview.accountId !== sourceAccount.value?.id) return
  void act(async () => {
    await startTrialFromAccount(preview)
    accountPreview.value = undefined
    await refreshTrial()
  })
}

/** 账户尚未建账时，把用户带到现有账户入口补充持仓。 */
function goToAccounts(): void {
  uni.switchTab({ url: '/pages/account/index' })
}

/** 回到页面立即检查，数据源与时间约束由策略状态统一判断。 */
function reload(): void {
  currentDate.value = today()
  void act(refreshTrial)
  void refreshBenchmark()
}
onShow(reload)

/** 从期初日到今天均可补记，保存失败时保留用户输入。 */
function openForm(): void {
  currentDate.value = today()
  formError.value = ''
  if (form.date > currentDate.value) form.date = currentDate.value
  if (snapshot.value && form.date < snapshot.value.startDate) form.date = snapshot.value.startDate
  formVisible.value = true
}

/** 日志切换时恢复第一页，两个账户各用自身的记录。 */
function switchJournal(next: (typeof journalTabs)[number]['id']): void {
  journal.value = next
  journalLimit.value = 12
}

/** 本机保存事务结束后再关闭编辑表单。 */
function updateFormVisible(value: boolean): void {
  if (!busy.value) formVisible.value = value
}

/** 按表单类型仅写入所需字段，成功后回到我的操作。 */
async function saveEvent(): Promise<void> {
  if (busy.value) return
  busy.value = true
  formError.value = ''
  const shared = { kind: form.kind, date: form.date, note: form.note.trim() }
  const event = hasTradeFields.value
    ? {
        ...shared,
        code: form.code,
        qty: form.qty.trim(),
        price: form.price.trim(),
        fee: form.fee.trim() || '0',
      }
    : { ...shared, amount: form.amount.trim() }
  try {
    await recordTrialActivity(event)
    Object.assign(form, { qty: '', price: '', amount: '', fee: '0', note: '' })
    switchJournal('actual')
    formVisible.value = false
  } catch (error) {
    formError.value = error instanceof Error ? error.message : '保存失败，请检查交易数据'
  } finally {
    busy.value = false
  }
}

/** 删除是补记错误的更正入口，重新投影现金和持仓前明确确认。 */
async function removeEvent(event: TrialEvent): Promise<void> {
  if (busy.value) return
  const confirmed = await dialog.confirm({
    title: '删除这笔记录',
    message: `${event.date} ${kinds[event.kind]} ${entryDetail(event)}`,
    detail: '删除后会重算对照盈亏。',
    confirmText: '删除',
  })
  if (confirmed) await act(() => deleteTrialActivity(event.id))
}
</script>

<template>
  <view class="screen trial-page">
    <view class="page-head trial-head">
      <button class="trial-back blue" aria-label="返回投资计划" @click="goBack">‹ 返回</button>
      <view class="page-title">策略对照</view>
      <button
        class="circle-btn"
        aria-label="刷新策略行情"
        :disabled="trialBusy || busy"
        @click="reload"
      >
        <AppIcon name="refresh" />
      </button>
    </view>

    <view v-if="pageError" class="card trial-error" role="alert">{{ pageError }}</view>
    <view v-if="!activeTrial || !snapshot" class="card trial-import">
      <view class="product-icon"><AppIcon name="plan" /></view>
      <view class="trial-heading">从现有账户开始</view>
      <view v-if="!bookState.ready && !pageError" class="sub" role="status">正在读取账户…</view>
      <template v-else-if="sourceAccount">
        <view class="field trial-source-field"
          >来源账户
          <AppPicker
            title="选择来源账户"
            :range="trialSourceAccounts"
            range-key="name"
            :value="sourceIndex"
            :disabled="busy || trialBusy || trialSourceAccounts.length === 1"
            @change="selectSource"
          >
            <view class="picker-trigger">{{ sourceAccount.name }}</view>
          </AppPicker>
        </view>
        <button class="secondary full" :disabled="busy || trialBusy" @click="showAccountPreview">
          {{ busy ? '处理中…' : accountPreview ? '更新预览' : '预览期初持仓' }}
        </button>
        <view v-if="accountPreview" class="trial-preview">
          <view class="row">
            <text class="trial-heading">期初预览</text>
            <text class="small muted">{{ accountPreview.startDate }}</text>
          </view>
          <view class="trial-kv"
            ><text>账户现金</text
            ><text class="num">¥{{ formatMoney(accountPreview.cash) }}</text></view
          >
          <view class="trial-kv"
            ><text>对照期初总市值</text
            ><text class="num">{{
              accountPreview.value === undefined ? '—' : `¥${formatMoney(accountPreview.value)}`
            }}</text></view
          >
          <view
            v-for="position in accountPreview.positions"
            :key="position.code"
            class="trial-action"
          >
            <view class="trial-action-detail">
              <view class="trial-action-name"
                >{{ TRIAL_NAMES[position.code] }} · {{ position.code }}</view
              >
              <view class="sub">{{
                position.price && position.priceDate
                  ? `${position.priceDate} · ¥${position.price}`
                  : '待补行情'
              }}</view>
            </view>
            <text class="num"
              >{{ position.qty }} {{ position.code === '600989' ? '股' : '份' }}</text
            >
          </view>
          <view v-if="accountPreview.skipped.length" class="trial-preview-note small muted">
            本次对照未纳入
            {{ accountPreview.skipped.map((item) => `${item.name}（${item.code}）`).join('、') }}。
          </view>
          <view v-if="accountPreview.missing.length" class="trial-preview-note small trial-error">
            等待 {{ accountPreview.missing.join('、') }} 的行情，稍后可更新预览。
          </view>
          <view
            v-if="accountPreview.issue"
            class="trial-preview-note small trial-error"
            role="alert"
            >{{ accountPreview.issue }}</view
          >
          <button
            class="primary full"
            :disabled="busy || trialBusy || !accountPreview.snapshot"
            @click="createTrial"
          >
            确认创建策略对照
          </button>
        </view>
      </template>
      <template v-else-if="bookState.ready">
        <view class="sub">先在账户页建立账户并录入持仓。</view>
        <button class="primary full" :disabled="busy || trialBusy" @click="goToAccounts">
          前往账户
        </button>
      </template>
    </view>

    <template v-else>
      <view class="hero trial-hero">
        <view class="row trial-period">
          <text class="muted">期初总市值</text>
          <text class="trial-dates">自 {{ snapshot.startDate }} 起 · 持续跟踪</text>
        </view>
        <view class="trial-start num">¥{{ formatMoney(baseline?.value ?? '0') }}</view>
        <view class="trial-difference" v-if="difference !== undefined">
          我的盈亏减策略盈亏 · <text class="num">{{ profit(difference) }}</text>
        </view>
      </view>

      <view class="trial-results">
        <view v-for="row in resultRows" :key="row.title" class="card trial-metric">
          <view class="trial-heading">{{ row.title }}</view>
          <view class="small muted">对照期盈亏</view>
          <view
            class="trial-profit num"
            :class="
              row.result?.complete &&
              (Number(row.result.pnl) > 0 ? 'up' : Number(row.result.pnl) < 0 ? 'down' : '')
            "
          >
            {{ row.result?.complete ? profit(row.result.pnl) : '—' }}
          </view>
          <view class="trial-kv"
            ><text class="muted">总市值</text
            ><text class="num">{{
              row.result?.complete ? `¥${formatMoney(row.result.value)}` : '待补行情'
            }}</text></view
          >
          <view class="trial-kv"
            ><text class="muted">现金</text
            ><text class="num">{{
              row.result ? `¥${formatMoney(row.result.cash)}` : '—'
            }}</text></view
          >
          <view v-if="row.result && Number(row.result.netFlows)" class="trial-kv"
            ><text class="muted">资金净转入</text
            ><text class="num">{{ profit(row.result.netFlows) }}</text></view
          >
        </view>
      </view>
      <text class="trial-caption muted">对照盈亏以期初市值为基准，扣除资金净转入。</text>

      <StrategyTrialTrend
        :trend="trialTrend"
        :loading="trialTrendBusy"
        :error="trialTrendError"
        :benchmark-enabled="benchmarkEnabled"
        :benchmark="benchmark"
        :benchmark-loading="benchmarkLoading"
        :benchmark-error="benchmarkError"
        @retry="refreshTrialTrend(true)"
        @toggle-benchmark="setBenchmarkEnabled"
        @retry-benchmark="refreshBenchmark"
      />

      <view class="card trial-alerts">
        <view class="row trial-card-head">
          <view class="trial-heading">策略提醒</view>
          <button class="trial-link blue" :disabled="trialBusy || busy" @click="reload">
            {{ trialBusy ? '检查中…' : '检查信号' }}
          </button>
        </view>
        <view v-if="trialStatus" class="trial-status">{{ trialStatus }}</view>
        <view v-else class="trial-status muted">等待行情检查</view>
        <view
          v-for="action in trialActions"
          :key="`${action.code}/${action.side}`"
          class="trial-action"
        >
          <view class="trial-action-detail">
            <text class="trial-action-name">{{ TRIAL_NAMES[action.code] }}</text>
            <view class="sub">{{ action.reason }}</view>
          </view>
          <text class="trial-action-amount" :class="action.side === 'buy' ? 'up' : 'down'">
            {{ kinds[action.side] }} {{ action.qty }} {{ action.code === '600989' ? '股' : '份' }}
          </text>
        </view>
        <view v-if="activeTrial.notices.length" class="trial-notices">
          <view
            v-for="notice in [...activeTrial.notices].reverse().slice(0, 4)"
            :key="notice.id"
            class="trial-notice"
          >
            <text class="small muted">{{ notice.date }}</text>
            <text>{{ notice.text }}</text>
          </view>
        </view>
        <button
          class="trial-link trial-rule-link blue"
          :aria-expanded="showRules"
          @click="showRules = !showRules"
        >
          {{ showRules ? '收起策略规则' : '查看策略规则' }}
        </button>
        <view v-if="showRules" class="trial-rules">
          <view class="trial-kv" v-for="{ code } in instruments" :key="code"
            ><text>{{ TRIAL_NAMES[code] }}</text
            ><text>{{ Math.round(TRIAL_TARGETS[code] * 100) }}%</text></view
          >
          <view class="trial-kv"><text>防守现金</text><text>40%</text></view>
          <view class="small muted"
            >季末检查仓位，偏离目标达到 5 个百分点时调回。标普 500 参考溢价降至 1%
            以内才评估买入。</view
          >
        </view>
      </view>

      <view class="card trial-journal">
        <view class="row trial-card-head">
          <view class="trial-heading">交易记录</view>
          <button class="primary trial-add" :disabled="busy" @click="openForm">记一笔</button>
        </view>
        <view class="trial-tabs" role="group" aria-label="交易记录类型">
          <button
            v-for="item in journalTabs"
            :key="item.id"
            class="trial-tab"
            :class="{ active: item.id === journal }"
            :aria-pressed="item.id === journal"
            @click="switchJournal(item.id)"
          >
            <text>{{ item.label }}</text>
          </button>
        </view>
        <view v-if="!journalRows.length" class="trial-empty muted">
          {{
            journal === 'actual'
              ? '已有买卖或资金变动，点「记一笔」登记。'
              : '策略成交确认后会出现在这里。'
          }}
        </view>
        <view
          v-for="event in journalRows.slice(0, journalLimit)"
          :key="event.id"
          class="trial-event"
        >
          <view class="trial-event-content">
            <view class="trial-event-label"
              >{{ event.code ? TRIAL_NAMES[event.code] + ' · ' : '' }}{{ kinds[event.kind] }}</view
            >
            <view class="sub">{{ event.date }} · {{ entryDetail(event) }}</view>
            <view v-if="event.note" class="sub trial-event-note">{{ event.note }}</view>
          </view>
          <button
            v-if="journal === 'actual'"
            class="trial-link trial-delete"
            :disabled="busy"
            @click="removeEvent(event)"
          >
            删除
          </button>
        </view>
        <button
          v-if="journalRows.length > journalLimit"
          class="trial-link blue"
          @click="journalLimit += 12"
        >
          加载更多
        </button>
      </view>

      <view class="card trial-holdings">
        <view class="row trial-card-head">
          <view class="trial-heading">持仓</view>
          <button
            class="trial-link blue"
            :aria-expanded="showBaseline"
            @click="showBaseline = !showBaseline"
          >
            {{ showBaseline ? '查看当前' : '查看期初' }}
          </button>
        </view>
        <template v-if="showBaseline">
          <view v-for="position in snapshots" :key="position.code" class="trial-holding">
            <view class="trial-holding-name">
              <view>{{ TRIAL_NAMES[position.code] }}</view>
              <view class="sub"
                >{{ position.code }} · 参考价 {{ position.price }} 元（{{
                  position.priceDate
                }}）</view
              >
            </view>
            <view class="trial-holding-numbers"
              ><view>{{ position.qty }}</view
              ><view class="sub">成本 {{ position.unitCost }} 元</view></view
            >
          </view>
          <view v-if="Number(snapshot.cash)" class="trial-kv"
            ><text>期初现金</text><text>¥{{ formatMoney(snapshot.cash) }}</text></view
          >
        </template>
        <template v-else>
          <view class="trial-holding trial-holding-head muted">
            <text>标的／估值日期</text><text>我的数量</text><text>策略数量</text>
          </view>
          <view v-if="!currentHoldings.length" class="trial-empty muted">当前无证券持仓</view>
          <view v-for="holding in currentHoldings" :key="holding.code" class="trial-holding">
            <view class="trial-holding-name">
              <view>{{ TRIAL_NAMES[holding.code] }}</view>
              <view class="sub">{{
                holding.mark ? holding.mark.date + ' · ' + holding.mark.price + ' 元' : '期初参考价'
              }}</view>
            </view>
            <text class="num">{{ holding.actual }}</text
            ><text class="num">{{ holding.model }}</text>
          </view>
        </template>
      </view>
      <button class="secondary full trial-backup" :disabled="busy" @click="act(exportTrialFile)">
        导出含对照记录的账本备份
      </button>
    </template>

    <BottomSheet
      :model-value="formVisible"
      title="记录实际操作"
      @update:model-value="updateFormVisible"
    >
      <view v-if="snapshot" class="trial-form">
        <view class="field"
          >操作类型
          <AppPicker
            :range="kindOptions"
            range-key="label"
            :value="kindIndex"
            title="选择操作类型"
            @change="form.kind = kindOptions[Number($event.detail.value)].kind"
          >
            <view class="picker-trigger">{{ kinds[form.kind] }}</view>
          </AppPicker>
        </view>
        <view class="field"
          >日期
          <AppPicker
            mode="date"
            :value="form.date"
            :start="snapshot.startDate"
            :end="currentDate"
            @change="form.date = $event.detail.value"
          >
            <view class="picker-trigger">{{ form.date }}</view>
          </AppPicker>
        </view>
        <template v-if="hasTradeFields">
          <view class="field"
            >标的
            <AppPicker
              :range="instruments"
              :value="instrumentIndex"
              range-key="label"
              title="选择标的"
              @change="form.code = instruments[Number($event.detail.value)].code"
            >
              <view class="picker-trigger">{{ instruments[instrumentIndex]?.label }}</view>
            </AppPicker>
          </view>
          <view class="field-pair">
            <view class="field"
              ><label for="trial-qty">成交数量</label
              ><input id="trial-qty" v-model="form.qty" type="digit" placeholder="股数或份额"
            /></view>
            <view class="field"
              ><label for="trial-price">成交单价（元）</label
              ><input id="trial-price" v-model="form.price" type="digit" placeholder="成交价或净值"
            /></view>
          </view>
          <view class="field"
            ><label for="trial-fee">费用（元）</label
            ><input id="trial-fee" v-model="form.fee" type="digit" placeholder="填入实际费用"
          /></view>
        </template>
        <view v-else class="field"
          ><label for="trial-amount">金额（元）</label
          ><input id="trial-amount" v-model="form.amount" type="digit" placeholder="填入实际金额"
        /></view>
        <view class="field"
          ><label for="trial-note">备注（可选）</label
          ><input
            id="trial-note"
            v-model="form.note"
            maxlength="160"
            placeholder="记录这笔操作的原因"
        /></view>
        <view v-if="formError" class="trial-error" role="alert">{{ formError }}</view>
      </view>
      <template #footer>
        <button class="primary full" :disabled="busy" @click="saveEvent">
          {{ busy ? '保存中…' : '保存记录' }}
        </button>
      </template>
    </BottomSheet>
    <AppToast /><PageOverlays />
  </view>
</template>

<style scoped>
.trial-page {
  padding-bottom: 34px;
}
.trial-head {
  gap: 5px;
}
.trial-head .page-title {
  font-size: 22px;
}
.trial-back {
  min-height: 35px;
  margin: 0;
  font-size: 13px;
}
.trial-hero {
  margin-top: 12px;
}
.trial-period {
  align-items: start;
  gap: 5px;
  flex-wrap: wrap;
}
.trial-dates {
  font-size: 11px;
  color: #e0e8ff;
}
.trial-start {
  font-size: 33px;
  font-weight: 680;
  white-space: nowrap;
  margin: 5px 0 8px;
}
.trial-difference {
  font-size: 12px;
  color: #edf1ff;
}
.trial-results {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 9px;
}
.trial-metric {
  padding: 14px 12px;
  margin-bottom: 3px;
}
.trial-heading {
  font-size: 16px;
  font-weight: 690;
}
.trial-metric .trial-heading {
  margin-bottom: 8px;
  font-size: 14px;
}
.trial-profit {
  font-size: 19px;
  font-weight: 690;
  overflow-wrap: anywhere;
  margin: 1px 0 8px;
}
@media (max-width: 360px) {
  .trial-metric {
    padding-inline: 10px;
  }
  .trial-profit {
    font-size: 17px;
  }
}
.trial-kv {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 6px;
  justify-content: space-between;
  font-size: 12px;
  margin: 5px 0;
}
.trial-caption {
  font-size: 11px;
  display: block;
  margin: 3px 2px 14px;
}
.trial-card-head {
  gap: 5px;
  margin-bottom: 10px;
}
.trial-link {
  margin: 0;
  min-height: 33px;
  font-size: 12px;
  text-align: left;
}
.trial-alerts,
.trial-journal,
.trial-holdings {
  padding: 14px 16px;
}
.trial-status {
  background: #f4f7fe;
  color: #3c4c6e;
  border-radius: 10px;
  padding: 10px 11px;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.trial-action,
.trial-event,
.trial-holding {
  border-bottom: 1px solid var(--line);
  padding: 10px 0;
}
.trial-action,
.trial-event {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.trial-action-detail,
.trial-event-content,
.trial-holding-name {
  min-width: 0;
  overflow-wrap: anywhere;
}
.trial-action-name,
.trial-event-label {
  font-weight: 620;
}
.trial-action-amount {
  flex: 0 1 auto;
  text-align: right;
  font-size: 12px;
}
.trial-notices {
  margin-top: 9px;
}
.trial-notice {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px 0;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.trial-rule-link {
  margin-top: 4px;
}
.trial-rules {
  border-top: 1px solid var(--line);
  padding-top: 5px;
}
.trial-rules .small {
  margin-top: 6px;
}
.trial-tabs {
  display: flex;
  gap: 4px;
  padding: 4px;
  background: #f4f6fa;
  border-radius: 10px;
  margin-bottom: 5px;
}
.trial-tabs .trial-tab,
.trial-card-head .trial-add {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  margin: 0;
  font-size: 12px;
  line-height: 1.25;
  text-align: center;
}
.trial-tabs .trial-tab {
  flex: 1 1 0;
  min-width: 0;
  padding: 0 6px;
  border-radius: 7px;
  color: #525e75;
}
.trial-tabs .trial-tab.active {
  background: white;
  color: var(--blue);
  font-weight: 650;
  box-shadow: 0 1px 3px #24355118;
}
.trial-card-head .trial-add {
  width: auto;
  padding: 0 12px;
}
.trial-event-note {
  white-space: pre-wrap;
}
.trial-delete {
  padding: 0 3px;
  color: #854846;
  flex: none;
}
.trial-empty {
  padding: 12px 0;
  font-size: 12px;
}
.trial-holding {
  display: grid;
  grid-template-columns: minmax(0, 2.1fr) repeat(2, minmax(0, 1fr));
  align-items: center;
  gap: 7px;
  font-size: 12px;
}
.trial-holding > text {
  overflow-wrap: anywhere;
  text-align: right;
}
.trial-holding > text:first-child {
  text-align: left;
}
.trial-holding-head {
  font-size: 11px;
  padding-top: 1px;
}
.trial-holding-numbers {
  text-align: right;
  grid-column: span 2;
}
.trial-form .field {
  min-width: 0;
}
.trial-import {
  margin-top: 14px;
}
.trial-import .product-icon {
  margin-bottom: 12px;
}
.trial-import .primary {
  margin-top: 16px;
}
.trial-source-field {
  margin-top: 12px;
}
.trial-preview {
  border-top: 1px solid var(--line);
  margin-top: 16px;
  padding-top: 12px;
}
.trial-preview-note {
  margin-top: 9px;
  overflow-wrap: anywhere;
}
.trial-error {
  color: #9a3836;
}
.trial-backup {
  margin-top: 4px;
}
</style>
