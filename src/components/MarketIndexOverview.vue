<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { formatMoney, today } from '../domain/money'
import { MARKET_INDEXES, type MarketIndexSymbol } from '../services/market-index'
import { indexPercent, indexQuotes, indexTone, refreshIndexQuotes } from '../state/market-indexes'

const refreshing = ref(false)
const rows = computed(() =>
  MARKET_INDEXES.map((index) => ({ ...index, ...indexQuotes[index.symbol] })),
)

async function refresh(force = false) {
  if (refreshing.value) return
  refreshing.value = true
  try {
    await refreshIndexQuotes(force)
  } finally {
    refreshing.value = false
  }
}

function openIndex(symbol: MarketIndexSymbol) {
  uni.navigateTo({ url: `/pages/market-index/index?symbol=${symbol}` })
}

onMounted(() => void refresh())
defineExpose({ refresh })
</script>

<template>
  <view class="card market-overview" aria-label="A股大盘">
    <view class="row market-overview-head">
      <view class="market-overview-title">A股大盘</view>
      <button class="market-refresh" :disabled="refreshing" @click="refresh(true)">
        {{ refreshing ? '更新中…' : '刷新行情' }}
      </button>
    </view>
    <view class="market-index-grid">
      <button
        v-for="item in rows"
        :key="item.symbol"
        class="market-index-tile"
        @click="openIndex(item.symbol)"
      >
        <view class="row market-index-name">
          <text>{{ item.name }}</text>
          <text class="market-index-chevron" aria-hidden="true">›</text>
        </view>
        <view v-if="item.quote" class="market-index-values">
          <text class="market-index-value num">{{ formatMoney(item.quote.value) }}</text>
          <text class="market-index-change num" :class="indexTone(item.quote.changePercent)">
            {{ indexPercent(item.quote.changePercent) }}
          </text>
        </view>
        <view v-else class="market-index-values">
          <text class="market-index-value num">—</text>
        </view>
        <view class="market-index-time">
          <template v-if="item.quote">
            {{ item.quote.timestamp.slice(5, 16) }}
            <text v-if="item.unavailable"> · 缓存</text>
            <text v-else-if="item.quote.timestamp.slice(0, 10) < today()"> · 上次行情</text>
          </template>
          <text v-else>{{ refreshing ? '读取行情…' : '暂无行情' }}</text>
        </view>
      </button>
    </view>
  </view>
</template>

<style scoped>
.market-overview {
  margin-top: 11px;
  padding: 7px 12px 12px;
}
.market-overview-title {
  padding-left: 2px;
  font-size: 16px;
  font-weight: 700;
}
.market-refresh {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 0 5px;
  font-size: 12px;
  color: var(--blue);
  white-space: nowrap;
}
.market-index-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}
.market-index-grid .market-index-tile {
  display: block;
  min-width: 0;
  padding: 7px 9px;
  border: 1px solid #edf1f8;
  border-radius: 10px;
  background: #f7f9fc;
  color: var(--ink);
  text-align: left;
}
.market-index-name {
  min-height: 19px;
  line-height: 1.25;
  font-size: 12px;
  font-weight: 650;
}
.market-index-chevron {
  font-size: 16px;
  font-weight: 400;
  color: #617087;
}
.market-index-values {
  display: flex;
  min-height: 22px;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: 5px;
}
.market-index-value {
  font-size: 16px;
  font-weight: 690;
}
.market-index-change {
  font-size: 11px;
  font-weight: 650;
}
.market-index-time {
  font-size: 10px;
  color: #617087;
}
@media (max-width: 360px) {
  .market-index-grid .market-index-tile {
    padding-inline: 6px;
  }
  .market-index-value {
    font-size: 15px;
  }
}
</style>
