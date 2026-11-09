<script setup>
import { ref, reactive, computed, onMounted, onBeforeUnmount } from 'vue'
import { request } from './api'
import { bookingError, businessDay, addDays } from './booking'
const props = defineProps({ product: { type: Object, required: true }, kind: { type: String, default: 'tickets', validator: value => ['tickets','room-types'].includes(value) } })
const emit = defineEmits(['close'])
const isRoom = computed(() => props.kind === 'room-types')
const today = businessDay(), range = reactive({ startDate: today, endDate: addDays(today, 13) })
const days = ref([]), loading = ref(false), saving = ref(false), error = ref(''), notice = ref('')
const bulk = reactive({ priceCents: 1200, totalCount: 100, saleStatus: 'OPEN' })
let sequence = 0, alive = true
async function load() {
  if (!range.startDate || !range.endDate || range.endDate < range.startDate || range.endDate > addDays(range.startDate, 30)) { error.value = '每次请选择1至31天'; return }
  const current = ++sequence; loading.value = true; error.value = ''; notice.value = ''
  try { const data = await request(`/admin/${props.kind}/${props.product.id}/calendar?${new URLSearchParams(range)}`); if (alive && current === sequence) days.value = data.map(day => ({ ...day, priceCents: day.priceCents ?? 0, saleStatus: day.saleStatus === 'UNCONFIGURED' ? 'CLOSED' : day.saleStatus })) }
  catch (e) { if (alive && current === sequence) error.value = bookingError(e) }
  finally { if (current === sequence) loading.value = false }
}
function fill() { for (const day of days.value) if (day.date >= today) Object.assign(day, bulk); notice.value = '已填入表单，点击“保存日历”后生效。' }
async function save() {
  const editable = days.value.filter(day => day.date >= today)
  if (!editable.length || saving.value || loading.value) return
  if (editable.some(day => !Number.isInteger(day.priceCents) || !Number.isInteger(day.totalCount))) { error.value = '请填写整数价格（分）和总量'; return }
  saving.value = true; error.value = ''; notice.value = ''
  try { await request(`/admin/${props.kind}/${props.product.id}/calendar`, { method: 'PUT', body: { days: editable.map(day => ({ date: day.date, priceCents: day.priceCents, totalCount: day.totalCount, saleStatus: day.saleStatus, ...(day.version == null ? {} : { version: day.version }) })) } }); await load(); notice.value = '日历已保存。已有订单的价格快照不受影响。' }
  catch (e) { error.value = bookingError(e); if (e.code === 'VERSION_CONFLICT') error.value += `；冲突日期：${e.details?.conflictDates?.join('、') || '请重新加载核对'}。当前输入已保留，重新加载会替换输入。` }
  finally { saving.value = false }
}
onMounted(load); onBeforeUnmount(() => { alive = false; ++sequence })
</script>

<template>
  <el-dialog :model-value="true" :title="`${product.name} · ${isRoom ? '逐夜房量' : '日期库存'}`" width="min(960px, 96vw)" :close-on-click-modal="false" :show-close="!saving" :close-on-press-escape="!saving" @close="emit('close')">
    <p class="calendar-hint">{{ isRoom ? '演示住宿 · 每个住宿日单独维护房间数，离店日不占房。' : '演示票务。' }}金额单位为分（100分=1元），历史日期只读，总量不能低于占用与已售之和。</p>
    <div class="calendar-tools"><el-date-picker v-model="range.startDate" type="date" value-format="YYYY-MM-DD" aria-label="日历开始日期" :clearable="false" :disabled="saving" /><el-date-picker v-model="range.endDate" type="date" value-format="YYYY-MM-DD" aria-label="日历结束日期" :clearable="false" :disabled="saving" /><el-button :loading="loading" :disabled="saving" @click="load">重新加载</el-button></div>
    <div class="calendar-bulk"><label>批量单价（分）<el-input-number v-model="bulk.priceCents" :min="0" :max="100000000" :precision="0" :disabled="saving" /></label><label>批量总量<el-input-number v-model="bulk.totalCount" :min="0" :max="1000000" :precision="0" :disabled="saving" /></label><label>售卖状态<el-select v-model="bulk.saleStatus" :disabled="saving"><el-option label="开放售卖" value="OPEN"/><el-option label="关闭售卖" value="CLOSED"/></el-select></label><el-button :disabled="saving || loading || !days.length" @click="fill">填入本页日期</el-button></div>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon/><el-alert v-if="notice" :title="notice" type="success" :closable="false"/>
    <div v-loading="loading" class="calendar-days"><article v-for="day in days" :key="`${day.date}:${day.version ?? 'new'}:${saving}`" class="calendar-day"><strong class="day-date">{{ day.date }} <small v-if="day.date < today">历史只读</small><small v-else-if="day.version == null">待配置</small></strong><label>单价（分）<el-input-number v-model="day.priceCents" :min="0" :max="100000000" :precision="0" :controls="false" :disabled="saving || day.date < today" /></label><label>总量<el-input-number v-model="day.totalCount" :min="0" :max="1000000" :precision="0" :controls="false" :disabled="saving || day.date < today" /></label><span>占用 <b>{{ day.heldCount }}</b></span><span>已售 <b>{{ day.soldCount }}</b></span><span>可售 <b>{{ day.totalCount - day.heldCount - day.soldCount }}</b></span><label>售卖<el-select v-model="day.saleStatus" :disabled="saving || day.date < today"><el-option label="开放" value="OPEN"/><el-option label="关闭" value="CLOSED"/></el-select></label></article><div v-if="!days.length && !loading" class="catalog-empty">请选择日期并加载日历</div></div>
    <template #footer><el-button :disabled="saving" @click="emit('close')">关闭</el-button><el-button type="primary" :loading="saving" :disabled="loading || !days.some(day => day.date >= today)" @click="save">保存日历</el-button></template>
  </el-dialog>
</template>

<style scoped>
.calendar-hint{font-size:13px;line-height:1.8;color:#788d7b;margin:0 0 16px}.calendar-tools,.calendar-bulk{display:flex;flex-wrap:wrap;align-items:end;gap:12px;margin-bottom:16px}.calendar-tools :deep(.el-date-editor){width:180px;max-width:100%}.calendar-bulk>label{display:grid;gap:6px;font-size:12px;min-width:0}.calendar-bulk :deep(.el-input-number){width:150px}.calendar-bulk :deep(.el-select){width:125px}.calendar-days{margin-top:14px;max-height:52vh;overflow:auto}.calendar-day{display:grid;grid-template-columns:115px minmax(80px,1fr) minmax(80px,1fr) 52px 52px 52px 85px;gap:12px;align-items:center;padding:14px 8px;border-bottom:1px solid #e6ece5;font-size:12px}.calendar-day>label{display:grid;gap:4px;min-width:0}.calendar-day :deep(.el-input-number){width:100%}.calendar-day>span{display:grid;gap:8px;color:#7a8b7b}.calendar-day b{color:#345a40}.day-date small{display:block;color:#9aab91;font-weight:400;margin-top:7px}@media(max-width:800px){.calendar-day{grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}.day-date{grid-column:1/-1}.calendar-day>label:last-child{grid-column:1/-1}.calendar-tools>*{flex:1;min-width:0}.calendar-bulk{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.calendar-bulk :deep(.el-input-number),.calendar-bulk :deep(.el-select){width:100%}}
@media(max-width:480px){.calendar-tools{display:grid;grid-template-columns:minmax(0,1fr)}.calendar-tools :deep(.el-date-editor){width:100%}.calendar-tools>*{width:100%}}
</style>
