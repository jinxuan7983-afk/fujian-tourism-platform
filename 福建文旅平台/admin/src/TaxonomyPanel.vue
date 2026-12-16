<script setup>
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElAlert, ElDialog, ElInputNumber, ElOption, ElPagination, ElSelect, ElTable, ElTableColumn } from './workspaceElements'
import { ElRadioButton, ElRadioGroup } from 'element-plus/es/components/radio/index'
import { ElTabPane, ElTabs } from 'element-plus/es/components/tabs/index'
import { ElTag } from 'element-plus/es/components/tag/index'
import 'element-plus/es/components/radio-button/style/css'
import 'element-plus/es/components/radio-group/style/css'
import 'element-plus/es/components/tab-pane/style/css'
import 'element-plus/es/components/tabs/style/css'
import 'element-plus/es/components/tag/style/css'
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { toQuery } from './api/query'
import { request } from './api'
import { useResponsiveList } from './useResponsiveList.js'
const props = defineProps({ compact: Boolean })
const { listElement, useCards } = useResponsiveList(() => props.compact, 200 + 110 + 130 + 100)
const emit = defineEmits(['changed'])
const kind = ref('categories'), rows = ref([]), page = ref(1), total = ref(0), loading = ref(false), error = ref('')
const filters = reactive({ keyword: '', status: '' })
const open = ref(false), saving = ref(false), editing = ref(null), formError = ref(''), form = reactive({ name: '', sortOrder: 0, status: 'ENABLED' })
const name = computed(() => kind.value === 'categories' ? '分类' : '标签')
let seq = 0, alive = true
function message(e) { return `${e.message}${e.requestId ? `（追踪编号 ${e.requestId}）` : ''}` }
async function load() {
  const current = ++seq; loading.value = true; error.value = ''
  try {
    const data = await request(`/admin/${kind.value}?${toQuery({ ...filters, page: page.value, size: 10 })}`)
    if (!alive || current !== seq) return
    rows.value = data.items; total.value = data.total
    if (page.value > 1 && !rows.value.length) { page.value = Math.max(1, Math.ceil(total.value / 10)); return load() }
  } catch (e) { if (alive && current === seq) { rows.value = []; total.value = 0; error.value = message(e) } }
  finally { if (current === seq) loading.value = false }
}
function search() { page.value = 1; load() }
function reset() { Object.assign(filters, { keyword: '', status: '' }); search() }
function edit(row) { editing.value = row ? { ...row } : null; Object.assign(form, { name: row?.name || '', sortOrder: row?.sortOrder || 0, status: row?.status || 'ENABLED' }); formError.value = ''; open.value = true }
async function save() {
  if (saving.value) return
  if (!form.name.trim()) { formError.value = '请填写名称'; return }
  saving.value = true; formError.value = ''
  try {
    const body = { name: form.name.trim(), status: form.status }
    if (kind.value === 'categories') body.sortOrder = form.sortOrder
    if (editing.value) body.version = editing.value.version
    await request(`/admin/${kind.value}${editing.value ? '/' + editing.value.id : ''}`, { method: editing.value ? 'PUT' : 'POST', body })
    if (!alive) return
    open.value = false; ElMessage.success('已保存'); await load(); emit('changed')
  } catch (e) { if (alive) { formError.value = message(e) + (e.code === 'VERSION_CONFLICT' ? '；请取消并重新打开最新版本后核对。' : ''); if (e.code === 'VERSION_CONFLICT') await load() } }
  finally { saving.value = false }
}
watch(kind, reset)
onMounted(load)
onBeforeUnmount(() => { alive = false; seq++ })
</script>
<template>
  <section class="resource-panel taxonomy-panel">
    <div class="panel-heading"><div><h2>组织文旅内容</h2><span>分类用于筛选，标签描述每一处风景的特色。</span></div><el-button type="primary" @click="edit()">＋ 新建{{ name }}</el-button></div>
    <el-tabs v-model="kind" class="taxonomy-tabs"><el-tab-pane name="categories" label="景点分类" /><el-tab-pane name="tags" label="特色标签" /></el-tabs>
    <form class="filters taxonomy-filters" @submit.prevent="search"><el-input v-model="filters.keyword" :aria-label="'搜索'+name" :placeholder="'搜索'+name+'名称'" maxlength="50" clearable @clear="search" /><el-select v-model="filters.status" placeholder="全部状态" aria-label="分类标签状态" clearable @change="search"><el-option label="已启用" value="ENABLED" /><el-option label="已停用" value="DISABLED" /></el-select><el-button native-type="submit">查询</el-button><button class="text-button" type="button" @click="reset">重置</button></form>
    <el-alert v-if="error" :title="error" type="error" :closable="false" class="taxonomy-error" />
    <div ref="listElement" :class="['catalog-list', { 'catalog-list--cards': useCards }]" v-loading="loading"><el-table v-if="!useCards" :data="rows" height="100%" :empty-text="error ? '加载失败，请重试' : '暂无符合条件的内容'"><el-table-column prop="name" label="名称" min-width="200" show-overflow-tooltip /><el-table-column v-if="kind==='categories'" prop="sortOrder" label="顺序" width="110" /><el-table-column label="状态" width="130"><template #default="{row}"><el-tag :type="row.status==='ENABLED' ? 'success' : 'info'">{{ row.status==='ENABLED' ? '已启用' : '已停用' }}</el-tag></template></el-table-column><el-table-column label="操作" width="100" fixed="right"><template #default="{row}"><button class="row-action" @click="edit(row)">编辑</button></template></el-table-column></el-table>
      <div v-else class="taxonomy-cards"><article v-for="row in rows" :key="row.id"><div><strong>{{ row.name }}</strong><small>{{ row.status==='ENABLED' ? '已启用' : '已停用' }}{{ kind==='categories' ? ' · 顺序 '+row.sortOrder : '' }}</small></div><el-button size="small" @click="edit(row)">编辑</el-button></article><div v-if="!loading && !rows.length" class="catalog-empty">{{ error ? '加载失败，请重试' : '暂无符合条件的内容' }}</div></div>
    </div>
    <div class="pagination"><span>共 {{ total }} 项{{ name }}</span><el-pagination v-model:current-page="page" :page-size="10" :total="total" :pager-count="5" layout="prev, pager, next" @current-change="load" /></div>
    <p class="taxonomy-note">停用后保留现有关联，新的发布操作仍须使用启用分类。</p>
  </section>
  <el-dialog v-model="open" :title="(editing ? '编辑' : '新建')+name" width="min(440px,94vw)" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" destroy-on-close><el-alert v-if="formError" :title="formError" type="error" :closable="false" class="taxonomy-error" /><el-form label-position="top" :disabled="saving" @submit.prevent="save"><el-form-item label="名称"><el-input v-model="form.name" maxlength="32" show-word-limit /></el-form-item><el-form-item v-if="kind==='categories'" label="排序"><el-input-number v-model="form.sortOrder" :min="-2147483648" :max="2147483647" /></el-form-item><el-form-item label="状态"><el-radio-group v-model="form.status"><el-radio-button value="ENABLED">启用</el-radio-button><el-radio-button value="DISABLED">停用</el-radio-button></el-radio-group></el-form-item></el-form><template #footer><el-button :disabled="saving" @click="open=false">取消</el-button><el-button type="primary" :loading="saving" @click="save">保存</el-button></template></el-dialog>
</template>
<style scoped>
.taxonomy-tabs{padding:0 25px;flex-shrink:0}.taxonomy-error{margin:0 16px 14px;width:auto;flex-shrink:0}.taxonomy-filters>.el-select{max-width:180px}.taxonomy-cards{padding:0 16px 16px}.taxonomy-cards article{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:16px;border:1px solid #e5ece6;border-radius:8px;margin-top:12px}.taxonomy-cards strong{font-size:14px;overflow-wrap:anywhere}.taxonomy-cards small{display:block;color:#93a095;font-size:11px;margin-top:8px}.taxonomy-note{flex-shrink:0;color:#94a297;line-height:1.8;font-size:11px;margin:0;padding:0 22px 16px}
@media(max-width:960px){.taxonomy-panel .taxonomy-filters{grid-template-columns:minmax(0,1fr) auto auto;padding-bottom:12px}.taxonomy-panel .taxonomy-filters>.el-input{grid-column:1/-1}.taxonomy-panel .taxonomy-filters>.el-select{max-width:none}.taxonomy-panel .taxonomy-filters>.el-button,.taxonomy-panel .taxonomy-filters>.text-button{grid-column:auto}}
</style>
