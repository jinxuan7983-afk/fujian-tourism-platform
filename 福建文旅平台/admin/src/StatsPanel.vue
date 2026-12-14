<script setup>
import { shallowRef, reactive, computed, onMounted, onBeforeUnmount } from 'vue'
import { request } from './api'
import { toQuery } from './api/query'
import { today, addDays, rangeError, money, errorText } from './analytics'
import DailyStats from './DailyStats.vue'
import InventoryAlerts from './InventoryAlerts.vue'
import HotSpots from './HotSpots.vue'
const dates = reactive({ startDate: addDays(today(), -6), endDate: today() })
const overview = shallowRef(null), orders = shallowRef([]), users = shallowRef([]), hot = shallowRef([])
const loading = shallowRef(false), error = shallowRef(''), applied = shallowRef(null)
let serial = 0
onBeforeUnmount(() => { serial++ })
const cards = computed(() => overview.value ? [
  { label: '累计用户', value: overview.value.totalUserCount, note: '截至查询时刻' },
  { label: '区间新增用户', value: overview.value.newUserCount, note: '按账号创建日' },
  { label: '区间创建订单', value: overview.value.createdOrderCount, note: '按订单创建日' },
  { label: '曾确认订单', value: overview.value.confirmedOrderCount, note: '后来取消仍计入' },
  { label: '曾确认演示金额', value: money(overview.value.confirmedAmountCents), note: '按首次确认日，包含后来取消' },
  { label: '已模拟退款', value: money(overview.value.refundedAmountCents), note: `按退款完成日，共 ${overview.value.refundedCount} 笔` },
  { label: '当前待审核退款', value: money(overview.value.pendingRefundAmountCents), note: `全部日期，共 ${overview.value.pendingRefundCount} 笔` },
  { label: '当前有效演示金额', value: money(overview.value.currentValidAmountCents), note: '同一确认区间，含已确认、已入住、已完成、未入住结束及未使用' }
] : [])
async function load() {
  const validation = rangeError(dates.startDate, dates.endDate)
  if (validation) { error.value = validation; return }
  const current = ++serial, query = toQuery(dates), snapshot = { ...dates }
  loading.value = true; error.value = ''
  try {
    const data = await Promise.all([request('/admin/stats/overview?' + query), request('/admin/stats/orders?' + query), request('/admin/stats/users?' + query), request('/admin/stats/hot-spots?days=30&limit=10')])
    if (current !== serial) return
    ;[overview.value, orders.value, users.value, hot.value] = data; applied.value = snapshot
  } catch (e) { if (current === serial) { overview.value = null; orders.value = []; users.value = []; hot.value = []; applied.value = null; error.value = errorText(e) } }
  finally { if (current === serial) loading.value = false }
}
onMounted(load)
</script>

<template>
  <section class="resource-panel analytics-panel" v-loading="loading">
    <div class="panel-heading"><div><h2>数据看板 <span class="demo-label">演示预订</span></h2><span>金额不代表真实收款；统计范围包含停用用户与已取消订单的历史记录</span></div></div>
    <form class="stats-filters" @submit.prevent="load"><label>开始日期<input v-model="dates.startDate" type="date" aria-label="统计开始日期"></label><label>结束日期<input v-model="dates.endDate" type="date" aria-label="统计结束日期"></label><el-button native-type="submit" type="primary" :loading="loading">查询统计</el-button></form>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon class="analytics-error" />
    <template v-if="overview"><p class="applied-range">{{ applied.startDate }} 至 {{ applied.endDate }} · 北京时间 · DEMO</p><div class="stat-cards"><article v-for="card in cards" :key="card.label"><span>{{ card.label }}</span><strong>{{ card.value }}</strong><small>{{ card.note }}</small></article></div><InventoryAlerts v-if="overview.inventoryAlerts?.length" :rows="overview.inventoryAlerts" @refresh="load"/><div class="stats-sections"><DailyStats :orders="orders" :users="users" /><HotSpots :rows="hot" /></div></template>
  </section>
</template>

<style scoped>
.analytics-panel{display:block!important;overflow:auto!important;min-width:0}.demo-label{display:inline-block;font-size:11px;font-weight:400;background:#edf3e5;color:#788953;padding:5px 9px;border-radius:5px;vertical-align:middle}.panel-heading>div>span{line-height:1.8}.stats-filters{display:flex;gap:14px;align-items:flex-end;padding:0 25px 20px;flex-wrap:wrap}.stats-filters label{font-size:12px;color:#748c80;display:flex;flex-direction:column;gap:8px;min-width:0}.stats-filters input{width:170px;max-width:100%;height:38px;border:1px solid #dce6df;border-radius:7px;padding:7px 10px;background:#fff;color:#345648}.analytics-error{margin:0 25px 15px;width:auto}.applied-range{margin:0 25px 16px;font-size:12px;color:#82998c}.stat-cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin:0 25px 25px}.stat-cards article{padding:20px;background:#f6f9f5;border:1px solid #e4ece3;border-radius:10px;min-width:0}.stat-cards span{font-size:12px;color:#778f81}.stat-cards strong{display:block;font-weight:550;font-size:clamp(21px,2vw,28px);margin:12px 0;color:#245846;overflow-wrap:anywhere}.stat-cards small{font-size:11px;line-height:1.7;color:#95a599;display:block}.stats-sections{display:grid;grid-template-columns:minmax(0,1fr);gap:30px;padding:0 25px 30px}@media(min-width:1550px){.stats-sections{grid-template-columns:minmax(0,2fr) minmax(260px,1fr)}}@media(max-width:650px){.stat-cards{grid-template-columns:repeat(2,minmax(0,1fr));margin:0 15px 22px;gap:10px}.stat-cards article{padding:14px}.stats-filters{padding:0 15px 16px;gap:10px}.stats-filters label{flex:1 1 130px}.stats-filters input{width:100%}.stats-filters .el-button{width:100%;margin:0}.stats-sections{padding:0 15px 24px}.applied-range{margin-left:15px}.analytics-error{margin-left:15px;margin-right:15px}}
</style>
