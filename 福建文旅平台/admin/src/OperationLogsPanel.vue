<script setup>
import { ElAlert, ElDrawer, ElPagination, ElTable, ElTableColumn } from './workspaceElements'
import { shallowRef, reactive, onMounted, onBeforeUnmount } from 'vue'
import { actionName } from './auditAction'
import { request } from './api'
import { toQuery } from './api/query'
import { rangeError, dateTime, errorText } from './analytics'
import { useResponsiveList } from './useResponsiveList'
const props = defineProps({ compact: Boolean })
const { listElement, useCards } = useResponsiveList(() => props.compact, 1080)
const filters = reactive({ adminId: '', orderNo: '', action: '', targetType: '', startDate: '', endDate: '' })
const rows = shallowRef([]), total = shallowRef(0), page = shallowRef(1), loading = shallowRef(false), error = shallowRef(''), selected = shallowRef(null), drawer = shallowRef(false)
let serial = 0
onBeforeUnmount(() => { serial++ })
async function load() {
  const current = ++serial
  rows.value = []
  total.value = 0
  loading.value = false
  const validation = (filters.orderNo && !/^[TH][a-f0-9]{32}$/i.test(filters.orderNo)
    ? '请输入以 T 或 H 开头的完整订单号' : '') || rangeError(filters.startDate, filters.endDate, true)
  if (validation) { error.value = validation; return }
  loading.value = true; error.value = ''
  try { const data = await request('/admin/operation-logs?' + toQuery({ ...filters, page: page.value, size: 10 })); if (current === serial) { rows.value = data.items; total.value = data.total } }
  catch (e) { if (current === serial) { rows.value = []; total.value = 0; error.value = errorText(e) } }
  finally { if (current === serial) loading.value = false }
}
function search() { page.value = 1; load() }
function reset() { Object.assign(filters, { adminId: '', orderNo: '', action: '', targetType: '', startDate: '', endDate: '' }); search() }
function open(row) { selected.value = row; drawer.value = true }
const summary = value => value == null ? '无' : JSON.stringify(value, null, 2)
onMounted(load)
</script>

<template>
  <section class="resource-panel logs-panel">
    <div class="panel-heading"><div><h2>操作日志</h2><span>只读审计记录 · 按订单号、管理员、动作、对象类型和日期检索</span></div></div>
    <form class="log-filters" @submit.prevent="search"><el-input v-model.trim="filters.orderNo" placeholder="完整订单号" aria-label="日志订单号" clearable /><el-input v-model="filters.adminId" placeholder="管理员编号" aria-label="日志管理员编号" clearable maxlength="19" /><el-input v-model="filters.action" placeholder="动作，如 NOTE_REVIEW" aria-label="日志动作" clearable maxlength="64" /><el-input v-model="filters.targetType" placeholder="对象，如 TRAVEL_NOTE" aria-label="日志对象类型" clearable maxlength="32" /><label>开始日期<input v-model="filters.startDate" type="date" aria-label="日志开始日期"></label><label>结束日期<input v-model="filters.endDate" type="date" aria-label="日志结束日期"></label><el-button native-type="submit" :loading="loading">查询日志</el-button><button type="button" class="text-button" @click="reset">重置</button></form>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon class="log-error" />
    <div ref="listElement" :class="['catalog-list', { 'catalog-list--cards': useCards }]" v-loading="loading">
      <el-table v-if="!useCards" :data="rows" height="100%" empty-text="当前条件下没有操作记录。"><el-table-column label="时间" width="180"><template #default="{row}">{{ dateTime(row.createdAt) }}</template></el-table-column><el-table-column prop="adminId" label="管理员" width="90" /><el-table-column label="动作" min-width="170" show-overflow-tooltip><template #default="{row}">{{ actionName(row) }}<small v-if="actionName(row) !== row.action" class="action-code">{{ row.action }}</small></template></el-table-column><el-table-column label="对象" min-width="180" show-overflow-tooltip><template #default="{row}">{{ row.targetType }} / {{ row.targetId }}</template></el-table-column><el-table-column prop="reason" label="原因" min-width="180" show-overflow-tooltip /><el-table-column label="操作" width="90"><template #default="{row}"><button class="row-action" @click="open(row)">详情</button></template></el-table-column></el-table>
      <div v-else class="log-cards"><article v-for="row in rows" :key="row.id"><div class="log-card-top"><strong>{{ actionName(row) }}</strong><button class="row-action" @click="open(row)">详情</button></div><p>{{ row.targetType }} / {{ row.targetId }}</p><p>管理员 {{ row.adminId }} · {{ dateTime(row.createdAt) }}</p><p v-if="row.reason">原因：{{ row.reason }}</p></article><div v-if="!rows.length && !loading" class="catalog-empty">当前条件下没有操作记录。</div></div>
    </div>
    <div class="pagination"><span>共 {{ total }} 条 · 每页 10 条</span><el-pagination v-model:current-page="page" :page-size="10" :total="total" :disabled="loading" layout="prev, pager, next" @current-change="load" /></div>
    <el-drawer v-model="drawer" title="操作日志详情" size="min(650px, 100vw)" destroy-on-close><div v-if="selected" class="log-detail"><dl><dt>记录编号</dt><dd>{{ selected.id }}</dd><dt>管理员</dt><dd>{{ selected.adminId }}</dd><dt>时间</dt><dd>{{ dateTime(selected.createdAt) }}</dd><dt>动作与对象</dt><dd>{{ actionName(selected) }} · {{ selected.action }} · {{ selected.targetType }} / {{ selected.targetId }}</dd><dt>追踪编号</dt><dd>{{ selected.requestId }}</dd><dt>原因</dt><dd>{{ selected.reason || '无' }}</dd></dl><h3>操作前摘要</h3><pre>{{ summary(selected.beforeSummary) }}</pre><h3>操作后摘要</h3><pre>{{ summary(selected.afterSummary) }}</pre></div></el-drawer>
  </section>
</template>

<style scoped>
.action-code{font-size:11px;display:block;color:#617a6b}
.logs-panel{min-width:0}.log-filters{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end;padding:0 25px 20px}.log-filters>.el-input{width:190px;flex:1 1 160px}.log-filters label{display:flex;flex-direction:column;gap:6px;color:#789082;font-size:11px;min-width:0}.log-filters input[type=date]{height:38px;padding:7px 10px;border:1px solid #dce6df;border-radius:7px;color:#385c49;background:#fff;max-width:100%;width:165px}.log-error{margin:0 25px 12px;width:auto}.log-cards{padding:0 20px}.log-cards article{border:1px solid #e2eae4;border-radius:10px;padding:16px;margin-bottom:12px}.log-card-top{display:flex;justify-content:space-between;align-items:center;gap:10px}.log-card-top strong{font-size:13px;color:#345e49;overflow-wrap:anywhere;min-width:0}.log-cards p{font-size:12px;color:#7a9184;line-height:1.8;overflow-wrap:anywhere;margin:8px 0 0}.log-detail dt{color:#8a9d90;font-size:12px}.log-detail dd{margin:8px 0 20px;overflow-wrap:anywhere;font-size:13px;line-height:1.7}.log-detail h3{font-size:14px}.log-detail pre{font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f7f3;border-radius:8px;padding:14px;line-height:1.8}@media(max-width:650px){.log-filters{padding:0 15px 18px;gap:10px}.log-filters>.el-input{flex-basis:100%;width:100%}.log-filters label{flex:1 1 120px}.log-filters input[type=date]{width:100%}.log-cards{padding:0 15px}.log-error{margin:0 15px 12px}}
</style>
