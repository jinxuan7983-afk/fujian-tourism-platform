<script setup>
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { ElAlert, ElDialog, ElInputNumber, ElOption, ElSelect } from './workspaceElements'
import { ElDatePicker } from 'element-plus/es/components/date-picker/index'
import 'element-plus/es/components/date-picker/style/css'
import { computed, onMounted } from 'vue'
import { request } from './api'
import { stockLabels, stockStatus } from './inventoryStatus.js'
import { useInventoryCalendar } from './useInventoryCalendar.js'
const props = defineProps({ product: { type: Object, required: true }, upcoming: Boolean, kind: { type: String, default: 'tickets', validator: value => ['tickets','room-types'].includes(value) } })
const emit = defineEmits(['close'])
const isRoom = computed(() => props.kind === 'room-types')
const {
  changes, missing, canSaveMissing, nextMonth, fillMissing, today, range, days,
  loading, saving, error, notice, bulk, canEdit, load, fill, save
} = useInventoryCalendar(props, request, { confirmOverwrite })
const changedDates = computed(() => new Set(changes.value.map(row => row.date)))
const statusByDate = computed(() => Object.fromEntries(days.value.map(day =>
  [day.date, stockStatus(day, changedDates.value.has(day.date))])))
async function confirmOverwrite(summary) {
  try {
    await ElMessageBox.confirm(summary, `确认修改「${props.product.name}」`, {
      type: 'warning', confirmButtonText: '确认保存', cancelButtonText: '返回核对',
      closeOnClickModal: false
    })
    return true
  } catch (reason) {
    if (reason === 'cancel' || reason === 'close') return false
    throw reason
  }
}
onMounted(() => props.upcoming ? nextMonth() : load())
</script>

<template>
  <el-dialog :model-value="true" :title="`${product.name} · ${isRoom ? '逐夜房量' : '日期库存'}`" width="min(960px, 96vw)" :close-on-click-modal="false" :show-close="!saving" :close-on-press-escape="!saving" @close="emit('close')">
    <p class="calendar-hint">{{ isRoom ? '演示住宿 · 每个住宿日单独维护房间数，离店日不占房。' : '演示票务。' }}金额单位为分（100分=1元），历史日期只读，总量不能低于占用与已售之和。</p>
    <div class="calendar-tools"><el-date-picker v-model="range.startDate" type="date" value-format="YYYY-MM-DD" aria-label="日历开始日期" :clearable="false" :disabled="saving" /><el-date-picker v-model="range.endDate" type="date" value-format="YYYY-MM-DD" aria-label="日历结束日期" :clearable="false" :disabled="saving" /><el-button :loading="loading" :disabled="saving" @click="load">重新加载</el-button></div>
    <div class="calendar-tools">
      <el-button :disabled="loading || saving" @click="nextMonth">加载未来 30 天</el-button>
      <span>当前范围有 {{ missing.length }} 个未配置日期</span>
      <el-button :disabled="!canEdit || !missing.length" @click="fillMissing">仅填未配置日期</el-button>
      <el-button type="primary" plain :disabled="!canSaveMissing" @click="save(true)">仅保存补缺</el-button>
    </div>
    <div class="calendar-bulk"><label>批量单价（分）<el-input-number v-model="bulk.priceCents" :min="0" :max="100000000" :precision="0" :disabled="saving" /></label><label>批量总量<el-input-number v-model="bulk.totalCount" :min="0" :max="1000000" :precision="0" :disabled="saving" /></label><label>售卖状态<el-select v-model="bulk.saleStatus" :disabled="saving"><el-option label="开放售卖" value="OPEN"/><el-option label="关闭售卖" value="CLOSED"/></el-select></label><el-button :disabled="!canEdit" @click="fill">填入本页日期</el-button></div>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon/><el-alert v-if="notice" :title="notice" type="success" :closable="false"/>
    <div class="stock-legend">
      <span v-for="(label, key) in stockLabels" :key="key" class="stock-chip" :data-stock="key">{{ label }}</span>
      <span>余量低指剩余 1 至 5 {{ isRoom ? '间' : '张' }}，编辑时预览保存后的状态</span>
    </div>
    <div v-loading="loading" class="calendar-days"><article v-for="day in days" :key="`${day.date}:${day.version ?? 'new'}:${saving}`" class="calendar-day" :data-stock="statusByDate[day.date]"><strong class="day-date">{{ day.date }}
      <span class="stock-chip">{{ stockLabels[statusByDate[day.date]] }}</span> <small v-if="day.date < today">历史只读</small><small v-else-if="changedDates.has(day.date)">待保存</small></strong><label>单价（分）<el-input-number v-model="day.priceCents" :min="0" :max="100000000" :precision="0" :controls="false" :disabled="saving || day.date < today" /></label><label>总量<el-input-number v-model="day.totalCount" :min="0" :max="1000000" :precision="0" :controls="false" :disabled="saving || day.date < today" /></label><span>占用 <b>{{ day.heldCount }}</b></span><span>已售 <b>{{ day.soldCount }}</b></span><span>可售 <b>{{ day.saleStatus === 'OPEN' ? Math.max(0, day.totalCount - day.heldCount - day.soldCount) : 0 }}</b></span><label>售卖<el-select v-model="day.saleStatus" :disabled="saving || day.date < today"><el-option label="开放" value="OPEN"/><el-option label="关闭" value="CLOSED"/></el-select></label></article><div v-if="!days.length && !loading" class="catalog-empty">请选择日期并加载日历</div></div>
    <template #footer>
      <div class="calendar-footer">
        <span aria-live="polite">{{ changes.length ? `待保存 ${changes.length} 天，仅提交有变动的日期` : '暂无待保存的变更' }}</span>
        <el-button :disabled="saving" @click="emit('close')">关闭</el-button>
        <el-button type="primary" :loading="saving" :disabled="!canEdit || !changes.length" @click="save()">保存日历</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.stock-legend{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;color:#536759;font-size:12px;margin-top:16px}
[data-stock=available]{--ink:#206342;--tint:#e8f5eb}
[data-stock=low]{--ink:#90530b;--tint:#fff0d5}
[data-stock=sold]{--ink:#a13731;--tint:#fdecea}
[data-stock=paused]{--ink:#465676;--tint:#ebeff9}
[data-stock=missing]{--ink:#596465;--tint:#eef1f1}
.stock-chip{display:inline-block;padding:3px 7px;color:var(--ink);background:var(--tint);border-radius:5px;font-weight:500}
.day-date .stock-chip{display:block;margin-top:5px;width:fit-content}
.calendar-day[data-stock]{border-left:3px solid var(--ink)}
@media(max-width:800px){.day-date{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.day-date .stock-chip{margin:0}}

.calendar-footer{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:10px}
.calendar-footer>span{margin-right:auto;text-align:left;font-size:13px;color:#526e61}
.calendar-footer :deep(.el-button){margin-left:0}
@media(max-width:560px){.calendar-footer>span{flex-basis:100%}}
.calendar-hint{font-size:13px;line-height:1.8;color:#788d7b;margin:0 0 16px}.calendar-tools,.calendar-bulk{display:flex;flex-wrap:wrap;align-items:end;gap:12px;margin-bottom:16px}.calendar-tools :deep(.el-date-editor){width:180px;max-width:100%}.calendar-bulk>label{display:grid;gap:6px;font-size:12px;min-width:0}.calendar-bulk :deep(.el-input-number){width:150px}.calendar-bulk :deep(.el-select){width:125px}.calendar-days{margin-top:14px;max-height:52vh;overflow:auto}.calendar-day{display:grid;grid-template-columns:115px minmax(80px,1fr) minmax(80px,1fr) 52px 52px 52px 85px;gap:12px;align-items:center;padding:14px 8px;border-bottom:1px solid #e6ece5;font-size:12px}.calendar-day>label{display:grid;gap:4px;min-width:0}.calendar-day :deep(.el-input-number){width:100%}.calendar-day>span{display:grid;gap:8px;color:#7a8b7b}.calendar-day b{color:#345a40}.day-date small{display:block;color:#9aab91;font-weight:400;margin-top:7px}@media(max-width:800px){.calendar-day{grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}.day-date{grid-column:1/-1}.calendar-day>label:last-child{grid-column:1/-1}.calendar-tools>*{flex:1;min-width:0}.calendar-bulk{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.calendar-bulk :deep(.el-input-number),.calendar-bulk :deep(.el-select){width:100%}}
@media(max-width:480px){.calendar-tools{display:grid;grid-template-columns:minmax(0,1fr)}.calendar-tools :deep(.el-date-editor){width:100%}.calendar-tools>*{width:100%}}
</style>
