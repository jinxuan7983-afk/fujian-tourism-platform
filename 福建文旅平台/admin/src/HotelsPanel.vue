<script setup>
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { ElAlert, ElOption, ElPagination, ElSelect, ElTable, ElTableColumn } from './workspaceElements'
import { ref, reactive, onMounted, onBeforeUnmount } from 'vue'
import { toQuery } from './api/query'
import { request } from './api'
import { bookingError } from './booking'
import { useResponsiveList } from './useResponsiveList'
import HotelEditor from './HotelEditor.vue'
import RoomTypesPanel from './RoomTypesPanel.vue'
const props = defineProps({ compact: Boolean })
const { listElement, useCards } = useResponsiveList(() => props.compact, 960)
const rows = ref([]), total = ref(0), page = ref(1), loading = ref(false), changing = ref(''), error = ref(''), editor = ref(null), rooms = ref(null)
const filters = reactive({ keyword: '', city: '', status: '' }), labels = { DRAFT: '草稿', PUBLISHED: '已发布', HIDDEN: '已下架' }
const cities = ['福州','厦门','泉州','漳州','莆田','三明','南平','龙岩','宁德']
let alive = true, sequence = 0
async function load() { const current = ++sequence; loading.value = true; error.value = ''; try { const data = await request('/admin/hotels?' + toQuery({ ...filters, page: page.value, size: 10 })); if (alive && current === sequence) { rows.value = data.items; total.value = data.total } } catch (e) { if (alive && current === sequence) error.value = bookingError(e) } finally { if (alive && current === sequence) loading.value = false } }
function search() { page.value = 1; load() }
function reset() { Object.assign(filters, { keyword: '', city: '', status: '' }); search() }
async function status(row) {
  if (changing.value) return
  const target = row.status === 'PUBLISHED' ? 'HIDDEN' : 'PUBLISHED'
  changing.value = row.id
  try { await ElMessageBox.confirm(`${target === 'PUBLISHED' ? '发布' : '下架'}“${row.name}”？下架后不再接受新预订，历史订单按快照处理。`, '确认酒店状态', { type: 'warning' }) } catch { changing.value = ''; return }
  if (!alive) return
  changing.value = row.id; error.value = ''
  try { await request(`/admin/hotels/${row.id}/status`, { method: 'PATCH', body: { status: target, version: row.version } }); if (alive) await load() }
  catch (e) { if (alive) error.value = bookingError(e) }
  finally { if (alive) changing.value = '' }
}
function saved() { editor.value = null; load() }
onMounted(load); onBeforeUnmount(() => { alive = false; ++sequence })
</script>
<template>
  <section class="resource-panel"><div class="panel-heading"><div><h2>酒店住宿</h2><p>维护本地演示酒店、房型与逐夜房量</p></div><el-button type="primary" @click="editor = {}">新增酒店</el-button></div><div class="hotel-filters"><el-input v-model="filters.keyword" placeholder="搜索酒店名称" aria-label="搜索酒店" clearable @keyup.enter="search"/><el-select v-model="filters.city" clearable placeholder="全部城市" aria-label="酒店城市"><el-option v-for="city in cities" :key="city" :label="city" :value="city"/></el-select><el-select v-model="filters.status" clearable placeholder="全部状态" aria-label="酒店状态"><el-option v-for="(label,value) in labels" :key="value" :label="label" :value="value"/></el-select><el-button @click="search">查询</el-button><el-button @click="reset">重置</el-button></div><el-alert v-if="error" :title="error" type="error" :closable="false"/><div ref="listElement" :class="['catalog-list',{'catalog-list--cards':useCards}]" v-loading="loading"><el-table v-if="!useCards" :data="rows" row-key="id" height="100%"><el-table-column label="酒店" min-width="300"><template #default="{row}"><strong>{{ row.name }}</strong><p class="hotel-address">{{ row.address }}</p></template></el-table-column><el-table-column prop="city" label="城市" width="110"/><el-table-column label="状态" width="100"><template #default="{row}">{{ labels[row.status] }}</template></el-table-column><el-table-column prop="updatedAt" label="更新时间" min-width="180"/><el-table-column label="操作" width="260"><template #default="{row}"><div class="row-actions"><el-button link type="primary" @click="editor = row">编辑</el-button><el-button link type="primary" @click="rooms = row">房型与房量</el-button><el-button link :disabled="!!changing" @click="status(row)">{{ row.status === 'PUBLISHED' ? '下架' : '发布' }}</el-button></div></template></el-table-column></el-table><div v-else class="spot-cards"><article v-for="row in rows" :key="row.id" class="spot-card"><div class="spot-card-heading"><strong>{{ row.name }}</strong><span>{{ labels[row.status] }}</span></div><p class="hotel-address">{{ row.city }} · {{ row.address }}</p><div class="row-actions"><el-button @click="editor = row">编辑</el-button><el-button type="primary" plain @click="rooms = row">房型与房量</el-button><el-button :disabled="!!changing" @click="status(row)">{{ row.status === 'PUBLISHED' ? '下架' : '发布' }}</el-button></div></article><div v-if="!loading && !rows.length" class="catalog-empty">暂无符合条件的演示酒店</div></div></div><div class="pagination"><span>共 {{ total }} 家酒店</span><el-pagination v-model:current-page="page" :page-size="10" :total="total" layout="prev, pager, next" :pager-count="5" @current-change="load"/></div><HotelEditor v-if="editor" :hotel-id="editor.id" @close="editor = null" @saved="saved"/><RoomTypesPanel v-if="rooms" :hotel="rooms" @close="rooms = null"/></section>
</template>
<style scoped>
.hotel-filters{display:grid;grid-template-columns:minmax(160px,2fr) repeat(2,minmax(120px,1fr)) auto auto;gap:12px;padding:0 24px 20px;flex:none}.hotel-filters>*{min-width:0}.hotel-filters :deep(.el-button){margin-left:0}.hotel-address{font-size:12px;color:#829479;line-height:1.8;overflow-wrap:anywhere}.row-actions{flex-wrap:wrap}.row-actions :deep(.el-button){margin-left:0}.el-alert{margin-bottom:12px;flex:none}@media(max-width:800px){.hotel-filters{grid-template-columns:repeat(2,minmax(0,1fr));padding:0 16px 18px}.hotel-filters>.el-input{grid-column:1/-1}}
</style>
