<script setup>
import { ElAlert } from './workspaceElements'
import { computed, onMounted, useTemplateRef } from 'vue'
import { request } from './api'
import { money, rateCards, taskCards } from './analytics'
import { useAnalytics } from './useAnalytics'
import DailyStats from './DailyStats.vue'
import InventoryAlerts from './InventoryAlerts.vue'
import HotSpots from './HotSpots.vue'
import OrderTrend from './OrderTrend.vue'
import StatsFeedback from './StatsFeedback.vue'

const emit = defineEmits(['task'])
const { dates, applied, panels, validation, load, retry } = useAnalytics(request)
const inventory = useTemplateRef('inventory')
const overview = computed(() => panels.overview.data)
const tasks = computed(() => taskCards(overview.value?.tasks))
const rates = computed(() => rateCards(overview.value?.rates))
const cards = computed(() => {
  const row = overview.value
  if (!row) return []
  return [
    { label: '累计用户', value: row.totalUserCount, note: '截至查询时刻' },
    { label: '区间新增用户', value: row.newUserCount, note: '按账号创建日' },
    { label: '区间创建订单', value: row.createdOrderCount, note: '按订单创建日' },
    { label: '曾确认订单', value: row.confirmedOrderCount, note: '后来取消仍计入' },
    { label: '曾确认演示金额', value: money(row.confirmedAmountCents), note: '按首次确认日，包含后来取消' },
    { label: '已模拟退款', value: money(row.refundedAmountCents), note: `按退款完成日，共 ${row.refundedCount} 笔` },
    { label: '当前待审核退款', value: money(row.pendingRefundAmountCents), note: `全部日期，共 ${row.pendingRefundCount} 笔` },
    { label: '当前有效演示金额', value: money(row.currentValidAmountCents), note: '同一确认区间，包含后来未入住及未使用的订单' }
  ]
})

function openTask(key) {
  if (key === 'inventory') inventory.value?.openFirst()
  emit('task', key)
}

onMounted(load)
</script>

<template>
  <section class="resource-panel analytics-panel">
    <div class="panel-heading">
      <div><h2>数据看板 <span class="demo-label">演示预订</span></h2>
        <span>支付与退款均为模拟。历史记录包含停用用户和已取消订单。</span>
      </div>
    </div>

    <div class="inset">
      <StatsFeedback :panel="panels.overview" label="统计概览与待办" @retry="retry('overview')" />
      <section v-if="overview" class="tasks" aria-label="当前待办">
        <div class="tasks-heading">
          <h3>当前待办</h3>
          <span>按北京时间统计，不受下方日期筛选影响</span>
          <el-button link type="primary" @click="retry('overview')">刷新待办</el-button>
        </div>
        <div class="task-grid">
          <button v-for="item in tasks" :key="item.key" type="button"
            :class="{ attention: item.count > 0 }"
            :disabled="item.count == null || (item.key === 'inventory' && !overview.inventoryAlerts?.length)"
            @click="openTask(item.key)">
            <span>{{ item.label }}</span>
            <strong>{{ item.count ?? '—' }}</strong>
          </button>
        </div>
        <p>今日待退房与逾期酒店可能包含同一笔订单。库存不足按票种、房型计，点击后打开可订天数最少的一项。</p>
      </section>
      <form class="stats-filters" @submit.prevent="load">
        <label>开始日期<input v-model="dates.startDate" type="date" aria-label="统计开始日期"></label>
        <label>结束日期<input v-model="dates.endDate" type="date" aria-label="统计结束日期"></label>
        <el-button native-type="submit" type="primary">查询统计</el-button>
      </form>
      <el-alert v-if="validation" :title="validation" type="error" :closable="false" show-icon class="analytics-error" />
      <p v-if="applied" class="applied-range">统计区间 {{ applied.startDate }} 至 {{ applied.endDate }} · 北京时间</p>

      <div v-if="overview" class="rate-grid" aria-label="订单比率">
        <article v-for="rate in rates" :key="rate.key">
          <span>{{ rate.label }}</span>
          <div class="rate-value">
            <strong>{{ rate.text }}</strong>
            <small v-if="rate.ratio != null">{{ rate.numerator }} / {{ rate.denominator }} 单</small>
          </div>
          <div class="rate-track" aria-hidden="true"><div v-if="rate.ratio != null" :style="{ width: rate.ratio * 100 + '%' }"></div></div>
          <small>{{ rate.note }}</small>
        </article>
      </div>
      <StatsFeedback :panel="panels.orders" label="订单趋势与逐日订单" @retry="retry('orders')" />
      <OrderTrend v-if="panels.orders.data" :rows="panels.orders.data" />
      <div v-if="overview" class="stat-cards">
        <article v-for="card in cards" :key="card.label">
          <span>{{ card.label }}</span><strong>{{ card.value }}</strong><small>{{ card.note }}</small>
        </article>
      </div>
    </div>

    <InventoryAlerts v-if="overview?.inventoryAlerts?.length" ref="inventory" :rows="overview.inventoryAlerts" @refresh="retry('overview')" />
    <div class="stats-sections inset">
      <div>
        <StatsFeedback :panel="panels.users" label="逐日用户统计" @retry="retry('users')" />
        <DailyStats v-if="panels.orders.data || panels.users.data" :orders="panels.orders.data ?? []" :users="panels.users.data ?? []" />
      </div>
      <div>
        <StatsFeedback :panel="panels.hot" label="景点热度" @retry="retry('hot')" />
        <HotSpots v-if="panels.hot.data" :rows="panels.hot.data" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.analytics-panel{display:block!important;overflow:auto!important;min-width:0;--gutter:clamp(15px,3vw,25px)}
.inset{padding:0 var(--gutter)}
.demo-label{display:inline-block;font-size:11px;font-weight:400;background:#edf3e5;color:#526a39;padding:5px 9px;border-radius:5px;vertical-align:middle}
.panel-heading>div>span,.tasks p,.tasks-heading span,.applied-range,small{font-size:12px;color:#62796d;line-height:1.7}
.tasks{padding-bottom:16px;margin-bottom:18px;border-bottom:1px solid #e5ece6}
.tasks-heading,.stats-filters,.rate-value{display:flex;gap:8px 14px;align-items:center;flex-wrap:wrap}
.tasks-heading{margin-bottom:10px}
.tasks-heading h3{font-size:16px;margin:0}
.tasks-heading button{margin-left:auto}
.tasks p{margin:8px 0 0}
.task-grid,.rate-grid,.stat-cards{display:grid;gap:12px}
.task-grid{grid-template-columns:repeat(7,minmax(0,1fr));gap:8px}
.task-grid button{min-width:0;display:grid;gap:6px;align-content:space-between;padding:12px 10px;color:#566e62;background:#f7f9f7;border:1px solid #e2eae5;border-radius:9px;text-align:left;font-size:13px;cursor:pointer}
.task-grid button.attention{color:#1d5e48;background:#eaf6ed;border-color:#d3e8dc}
.task-grid button:disabled{cursor:default}
.task-grid button:not(:disabled):hover,.task-grid button:focus-visible{border-color:#2c7358;box-shadow:0 2px 8px #19573910}
.task-grid strong{font-size:23px;font-weight:600;line-height:1.3;overflow-wrap:anywhere}
.task-grid button:not(:disabled) strong::after{content:"›";float:right;font-size:20px;color:#6b9686}
.stats-filters{align-items:flex-end;margin-bottom:12px}
.stats-filters label{display:grid;gap:6px;font-size:12px;color:#506f60;min-width:0}
.stats-filters input{width:170px;max-width:100%;min-width:0;height:38px;border:1px solid #dce6df;border-radius:7px;padding:7px 10px;background:#fff;color:#345648}
.analytics-error,.applied-range{margin:0 0 16px}
.rate-grid{grid-template-columns:repeat(3,minmax(0,1fr));margin-bottom:16px}
.stat-cards{grid-template-columns:repeat(4,minmax(0,1fr));margin-bottom:24px}
article{padding:16px;background:#f6f9f5;border:1px solid #e4ece3;border-radius:10px;min-width:0}
article span{font-size:13px;color:#506f60}
article strong{display:block;font-size:clamp(19px,1.8vw,26px);font-weight:600;color:#245846;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.stat-cards strong,.rate-value{margin:8px 0}
.rate-value{justify-content:space-between;gap:4px 12px}
.rate-track{height:4px;background:#dfeae2;border-radius:5px;overflow:hidden;margin:10px 0}
.rate-track div{height:100%;background:#39876a}
.stats-sections{display:grid;grid-template-columns:minmax(0,1fr);gap:28px;padding-bottom:28px}
.stats-sections>div{min-width:0}
@media(min-width:1550px){.stats-sections{grid-template-columns:minmax(0,2fr) minmax(260px,1fr)}}
@media(max-width:1250px){.task-grid{grid-template-columns:repeat(4,minmax(0,1fr))}.stat-cards{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:650px){
  .task-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .task-grid button{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap}
  .task-grid button:not(:disabled) strong::after{content:none}
  .task-grid strong{font-size:19px}
  .rate-grid{grid-template-columns:minmax(0,1fr)}
  .rate-grid article{padding:12px}
  .rate-grid article>span{float:left;line-height:24px;margin-right:12px}
  .rate-value{margin:0;justify-content:flex-end}
  .stat-cards article{padding:12px}
  .stats-filters label{flex:1 1 130px}
  .stats-filters input,.stats-filters .el-button{width:100%}
}
</style>
