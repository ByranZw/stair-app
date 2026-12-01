<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import BottomSheet from './BottomSheet.vue'
import { bookState, projection } from '../state/book'
import { summarizeCapital, cashMovements, type CashMovement } from '../domain/capital'
import { D, formatMoney } from '../domain/money'
const props = defineProps<{ modelValue: boolean; accountId: string }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  plan: [id: string]
  cash: []
  movement: [row: CashMovement]
}>()
const section = ref<'home' | 'plans' | 'flows'>('home')
watch(
  () => props.modelValue,
  (value) => {
    if (value) section.value = 'home'
  },
)
const capital = computed(() => summarizeCapital(bookState.data, projection.value, props.accountId))
const movements = computed(() => cashMovements(bookState.data, projection.value, props.accountId))
const name = computed(
  () => bookState.data.accounts.find((a) => a.id === props.accountId)?.name || '全部账户',
)
const title = computed(() =>
  section.value === 'plans' ? '分配到计划' : section.value === 'flows' ? '资金流水' : '资金管理',
)
/** 现金分红为只读到账项，其余入口复用原有维护页，不另造修改余额。 */
function openMovement(row: CashMovement): void {
  if (row.kind !== 'dividend') emit('movement', row)
}
</script>
<template>
  <BottomSheet
    :model-value="modelValue"
    :title="title"
    height="78%"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <button v-if="section !== 'home'" class="capital-back" @click="section = 'home'">
      ‹ 资金管理
    </button>
    <view class="sub">{{ name }}</view>
    <template v-if="section === 'home'">
      <view class="free-amount">
        <view class="metric-label">{{ Number(capital.free) < 0 ? '预算缺口' : '未分配资金' }}</view>
        <view class="num" :class="Number(capital.free) < 0 ? 'down' : 'blue'"
          >¥{{ formatMoney(new D(capital.free).abs()) }}</view
        >
      </view>
      <view class="cash-breakdown">
        <view
          ><text>可用现金</text><text class="num">¥{{ formatMoney(capital.available) }}</text></view
        >
        <view
          ><text>计划待投入</text
          ><text class="num">¥{{ formatMoney(capital.remaining) }}</text></view
        >
      </view>
      <button class="setting-row" @click="section = 'plans'">
        <view><view>分配到计划</view><view class="sub">调整已有预算或新建计划</view></view
        ><text class="blue">›</text>
      </button>
      <button class="setting-row" @click="emit('cash')">
        <text>记录转入 / 转出</text><text class="blue">›</text>
      </button>
      <button class="setting-row" @click="section = 'flows'">
        <view><view>资金流水</view><view class="sub">卖出回款、买入支出及现金收支</view></view
        ><text class="blue">›</text>
      </button>
    </template>
    <template v-else-if="section === 'plans'">
      <view v-if="!capital.plans.some((p) => !p.ended)" class="empty">暂无进行中的计划</view>
      <button
        v-for="plan in capital.plans.filter((p) => !p.ended)"
        :key="plan.planId"
        class="allocation-row"
        @click="emit('plan', plan.planId)"
      >
        <view class="row"
          ><text class="asset-name">{{
            bookState.data.instruments.find(
              (i) => i.id === bookState.data.plans.find((p) => p.id === plan.planId)?.instrumentId,
            )?.name
          }}</text
          ><text class="blue">调整预算 ›</text></view
        >
        <view class="sub">{{
          bookState.data.accounts.find((a) => a.id === plan.accountId)?.name
        }}</view>
        <view class="allocation-numbers"
          ><text>总预算 ¥{{ formatMoney(plan.budget) }}</text
          ><text>待投入 ¥{{ formatMoney(plan.remaining) }}</text></view
        >
      </button>
    </template>
    <template v-else>
      <view class="cash-total"
        ><text>现金余额</text><text class="num">¥{{ formatMoney(capital.cash) }}</text></view
      >
      <view v-if="!movements.length" class="empty">暂无资金流水</view>
      <button
        v-for="row in movements"
        :key="row.kind + row.id"
        class="movement-row"
        :disabled="row.kind === 'dividend'"
        @click="openMovement(row)"
      >
        <view class="movement-copy"
          ><view>{{ row.title }}</view
          ><view class="sub"
            >{{ row.date }} ·
            {{ bookState.data.accounts.find((a) => a.id === row.accountId)?.name }}</view
          ></view
        >
        <view
          class="movement-amount num"
          :class="new D(row.amount).gt(0) ? 'up' : new D(row.amount).lt(0) ? 'down' : ''"
          >{{ new D(row.amount).gt(0) ? '+' : '' }}{{ formatMoney(row.amount) }}</view
        >
        <text v-if="row.kind !== 'dividend'" class="blue">›</text>
      </button>
    </template>
    <template v-if="section === 'plans'" #footer
      ><button class="primary full" @click="emit('plan', '')">＋ 新建投资计划</button></template
    >
  </BottomSheet>
</template>
<style scoped>
.capital-back {
  padding: 0 0 16px;
  text-align: left;
  color: #3456db;
  font-size: 14px;
}
.free-amount {
  margin: 18px 0;
}
.free-amount .num {
  font-size: 30px;
  font-weight: 700;
  margin-top: 8px;
}
.cash-breakdown {
  padding-bottom: 16px;
  border-bottom: 1px solid #edf0f6;
}
.cash-breakdown > view,
.cash-total {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin: 10px 0;
  font-size: 14px;
}
.cash-breakdown text:first-child {
  color: #71809b;
}
.allocation-row {
  display: block;
  width: 100%;
  text-align: left;
  border: 1px solid #e9edf7;
  border-radius: 14px;
  padding: 16px;
  margin-top: 14px;
}
.allocation-row .row {
  gap: 12px;
  align-items: flex-start;
}
.allocation-row .blue {
  flex-shrink: 0;
  font-size: 13px;
}
.allocation-numbers {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  margin-top: 12px;
  font-size: 13px;
}
.movement-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 16px 0;
  text-align: left;
  border-bottom: 1px solid #edf0f6;
  font-size: 14px;
}
.movement-copy {
  flex: 1;
  min-width: 0;
}
.movement-copy > view:first-child {
  overflow-wrap: anywhere;
}
.movement-amount {
  flex-shrink: 0;
  font-size: 15px;
  font-weight: 600;
}
.movement-row[disabled] {
  color: inherit;
  background: transparent;
  opacity: 1;
}
</style>
