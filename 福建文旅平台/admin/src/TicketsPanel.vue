<script setup>
import { ElAlert, ElDialog, ElOption, ElPagination, ElSelect, ElTable, ElTableColumn } from './workspaceElements'
import { ref, reactive, onMounted, onBeforeUnmount } from 'vue'
import { toQuery } from './api/query'
import { request } from './api'
import { bookingError } from './booking'
import { useResponsiveList } from './useResponsiveList'
import InventoryCalendar from './InventoryCalendar.vue'
const props = defineProps({ compact: Boolean })
const { listElement, useCards } = useResponsiveList(() => props.compact, 220 + 140 + 110 + 100 + 180)
const rows = ref([]), page = ref(1), total = ref(0), loading = ref(false), error = ref(''), open = ref(false), saving = ref(false), editing = ref(null), formError = ref(''), calendar = ref(null)
const filters = reactive({ scenicId: '', status: '' }), form = reactive({ scenicId: '', name: '', bookingNotice: '', status: 'ENABLED' })
const spots = ref([]), searchingSpots = ref(false)
let sequence = 0, spotSequence = 0, alive = true
async function findSpots(keyword = '') { const current = ++spotSequence; searchingSpots.value = true; try { const data = await request(`/admin/spots?${toQuery({ size: 50, keyword })}`); if (alive && current === spotSequence) spots.value = data.items } catch (e) { if (alive) error.value = bookingError(e) } finally { if (current === spotSequence) searchingSpots.value = false } }
async function load() { const current = ++sequence; loading.value = true; error.value = ''; try { const data = await request(`/admin/tickets?${toQuery({ ...filters, page: page.value, size: 10 })}`); if (alive && current === sequence) { rows.value = data.items; total.value = data.total } } catch (e) { if (alive && current === sequence) error.value = bookingError(e) } finally { if (current === sequence) loading.value = false } }
function search() { page.value = 1; load() }
async function edit(row) { editing.value = row; Object.assign(form, row ? { scenicId: row.scenicId, name: row.name, bookingNotice: row.bookingNotice, status: row.status } : { scenicId: filters.scenicId, name: '', bookingNotice: '', status: 'ENABLED' }); formError.value = ''; open.value = true; if (row && !spots.value.some(spot => spot.id === row.scenicId)) { try { const spot = await request(`/admin/spots/${row.scenicId}`); if (alive) spots.value = [spot, ...spots.value] } catch (e) { if (alive) formError.value = bookingError(e) } } }
async function save() { if (saving.value) return; if (!form.scenicId || !form.name.trim() || !form.bookingNotice.trim()) { formError.value = '请填写景点、票种名称与预订说明'; return } saving.value = true; formError.value = ''; try { await request(`/admin/tickets${editing.value ? '/' + editing.value.id : ''}`, { method: editing.value ? 'PUT' : 'POST', body: { ...form, ...(editing.value ? { version: editing.value.version } : {}) } }); open.value = false; await load() } catch (e) { formError.value = bookingError(e); if (e.code === 'VERSION_CONFLICT') formError.value += '。请关闭后重新打开该票种核对；本次输入尚未保存。' } finally { saving.value = false } }
onMounted(() => { load(); findSpots() }); onBeforeUnmount(() => { alive = false; ++sequence; ++spotSequence })
</script>

<template>
  <section class="resource-panel"><div class="panel-heading"><div><h2>门票与库存</h2><p>演示票务 · 按使用日期维护价格、总量与售卖状态</p></div><el-button type="primary" @click="edit(null)">新增票种</el-button></div>
    <div class="filters"><el-select v-model="filters.scenicId" filterable remote clearable :remote-method="findSpots" :loading="searchingSpots" placeholder="搜索所属景点" aria-label="筛选所属景点"><el-option v-for="spot in spots" :key="spot.id" :label="spot.name" :value="spot.id"/></el-select><el-select v-model="filters.status" clearable placeholder="全部状态" aria-label="票种状态"><el-option label="启用" value="ENABLED"/><el-option label="停用" value="DISABLED"/></el-select><el-button @click="search">查询</el-button><button class="text-button" @click="filters.scenicId = ''; filters.status = ''; search()">重置</button></div>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon/>
    <div ref="listElement" :class="['catalog-list', { 'catalog-list--cards': useCards }]" v-loading="loading"><el-table v-if="!useCards" :data="rows" height="100%" row-key="id"><el-table-column prop="name" label="票种" min-width="220"/><el-table-column prop="scenicId" label="所属景点编号" min-width="140"/><el-table-column label="状态" width="110"><template #default="{ row }">{{ row.status === 'ENABLED' ? '启用' : '停用' }}</template></el-table-column><el-table-column prop="version" label="版本" width="100"/><el-table-column label="操作" width="180"><template #default="{ row }"><div class="row-actions"><el-button link type="primary" @click="edit(row)">编辑</el-button><el-button link type="primary" @click="calendar = row">日期库存</el-button></div></template></el-table-column></el-table>
      <div v-else class="spot-cards"><article v-for="row in rows" :key="row.id" class="spot-card"><div class="spot-card-heading"><strong>{{ row.name }}</strong><span>{{ row.status === 'ENABLED' ? '启用' : '停用' }}</span></div><p class="spot-card-summary">{{ row.bookingNotice }}</p><div class="spot-card-meta"><div><dt>景点编号</dt><dd>{{ row.scenicId }}</dd></div><div><dt>版本</dt><dd>{{ row.version }}</dd></div></div><div class="row-actions"><el-button @click="edit(row)">编辑</el-button><el-button type="primary" plain @click="calendar = row">日期库存</el-button></div></article><div v-if="!rows.length && !loading" class="catalog-empty">暂无符合条件的票种</div></div>
    </div><div class="pagination"><span>共 {{ total }} 个票种</span><el-pagination v-model:current-page="page" :page-size="10" :total="total" layout="prev, pager, next" :pager-count="5" @current-change="load"/></div>
    <el-dialog v-model="open" :title="editing ? '编辑票种' : '新增票种'" width="min(620px, 94vw)" :close-on-click-modal="false" :show-close="!saving" :close-on-press-escape="!saving"><el-alert v-if="formError" :title="formError" type="error" :closable="false"/><el-form label-position="top" @submit.prevent="save"><el-form-item label="所属景点"><el-select v-model="form.scenicId" filterable remote :remote-method="findSpots" :loading="searchingSpots" :disabled="saving" placeholder="输入景点名称搜索"><el-option v-for="spot in spots" :key="spot.id" :label="spot.name" :value="spot.id"/></el-select></el-form-item><el-form-item label="票种名称"><el-input v-model="form.name" maxlength="64" :disabled="saving"/></el-form-item><el-form-item label="预订说明"><el-input v-model="form.bookingNotice" type="textarea" :rows="5" maxlength="5000" show-word-limit :disabled="saving"/></el-form-item><el-form-item label="票种状态"><el-select v-model="form.status" :disabled="saving"><el-option label="启用" value="ENABLED"/><el-option label="停用" value="DISABLED"/></el-select></el-form-item><p class="editor-hint">停用后不接受新订单，已有订单按快照处理；已有订单的票种不可更换所属景点。</p></el-form><template #footer><el-button :disabled="saving" @click="open = false">取消</el-button><el-button type="primary" :loading="saving" @click="save">保存票种</el-button></template></el-dialog>
    <InventoryCalendar v-if="calendar" :product="calendar" @close="calendar = null"/>
  </section>
</template>

<style scoped>
.editor-hint{color:#87987d;font-size:12px;line-height:1.8}.filters :deep(.el-select){min-width:140px}.el-alert{flex:none;margin-bottom:12px}@media(max-width:600px){.filters :deep(.el-select){min-width:0;grid-column:1/-1}}
</style>
