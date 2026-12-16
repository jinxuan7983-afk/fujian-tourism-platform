<script setup>
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { ElAlert, ElDrawer, ElOption, ElPagination, ElSelect, ElTable, ElTableColumn, ElUpload } from './workspaceElements'
import { ElDatePicker } from 'element-plus/es/components/date-picker/index'
import { ElRadioButton, ElRadioGroup } from 'element-plus/es/components/radio/index'
import { ElTabPane, ElTabs } from 'element-plus/es/components/tabs/index'
import 'element-plus/es/components/date-picker/style/css'
import 'element-plus/es/components/radio-button/style/css'
import 'element-plus/es/components/radio-group/style/css'
import 'element-plus/es/components/tab-pane/style/css'
import 'element-plus/es/components/tabs/style/css'
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { toQuery } from './api/query'
import { request } from './api'
import RichEditor from './RichEditor.vue'
import { useResponsiveList } from './useResponsiveList.js'
const props = defineProps({ compact: Boolean })
const { listElement, useCards } = useResponsiveList(() => props.compact, 280 + 120 + 110 + 170 + 150)
const kind = ref('articles'), rows = ref([]), total = ref(0), page = ref(1), loading = ref(false), error = ref('')
const filters = reactive({ keyword: '', category: '', city: '', status: '' })
const open = ref(false), saving = ref(false), editing = ref(null), coverUrl = ref(''), imageBusy = ref(false), bodyBusy = ref(false), formRef = ref(), formError = ref('')
const blank = () => ({ title: '', category: 'NEWS', summary: '', city: '福州', location: '', scenicId: '', startAt: '', endAt: '', coverAssetId: '', content: '' })
const form = reactive(blank()), selectedType = ref('articles'), spotOptions = ref([]), spotLoading = ref(false)
const name = computed(() => kind.value === 'articles' ? '资讯' : '活动')
const editorName = computed(() => selectedType.value === 'articles' ? '资讯' : '活动')
const labels = { DRAFT: '草稿', PUBLISHED: '已发布', HIDDEN: '已下架' }
const phases = { UPCOMING: '即将开始', ONGOING: '进行中', ENDED: '已结束' }
const rules = Object.fromEntries(['title','category','summary','city','location','startAt','endAt','coverAssetId','content'].map(field => [field, [{ required: true, message: '请填写此项', trigger: 'blur' }]]))
const time = value => value ? value.slice(0, 16).replace('T', ' ') : '尚未发布'
const message = e => `${e.message}${e.requestId ? `（追踪编号 ${e.requestId}）` : ''}`
let seq = 0, editSeq = 0, alive = true
async function load() {
  const current = ++seq; loading.value = true; error.value = ''
  try {
    const query = { page: page.value, size: 10, keyword: filters.keyword, status: filters.status, ...(kind.value === 'articles' ? { category: filters.category } : { city: filters.city }) }
    const data = await request(`/admin/${kind.value}?${toQuery(query)}`)
    if (!alive || current !== seq) return
    rows.value = data.items; total.value = data.total
    if (page.value > 1 && !rows.value.length) { page.value = Math.max(1, Math.ceil(total.value / 10)); return load() }
  } catch (e) { if (alive && current === seq) { rows.value = []; total.value = 0; error.value = message(e) } }
  finally { if (current === seq) loading.value = false }
}
function search() { page.value = 1; load() }
function reset() { Object.assign(filters, { keyword: '', category: '', city: '', status: '' }); search() }
watch(kind, () => { editSeq++; reset() })
async function edit(row) {
  const current = ++editSeq, type = kind.value
  selectedType.value = type; editing.value = null; Object.assign(form, blank()); coverUrl.value = ''; formError.value = ''; spotOptions.value = []
  try {
    if (row) {
      const data = await request(`/admin/${type}/${row.id}`)
      if (!alive || current !== editSeq) return
      editing.value = data
      for (const key of Object.keys(form)) if (data[key] !== undefined && data[key] !== null) form[key] = data[key]
      if (data.scenicId) spotOptions.value = [{ id: data.scenicId, name: `关联景点 · 编号 ${data.scenicId}` }]
      coverUrl.value = data.coverUrl
    }
    if (alive && current === editSeq) open.value = true
  } catch (e) { ElMessage.error(message(e)) }
}
async function findSpots(keyword) {
  spotLoading.value = true
  try { const result = await request(`/admin/spots?size=20&keyword=${encodeURIComponent(keyword)}`); spotOptions.value = result.items }
  catch (e) { ElMessage.error(message(e)) }
  finally { spotLoading.value = false }
}
async function uploadCover(options) {
  imageBusy.value = true
  try { const body = new FormData(); body.append('file', options.file); body.append('purpose', 'RESOURCE_IMAGE'); const asset = await request('/assets', { method: 'POST', body }); if (!alive) return; form.coverAssetId = asset.id; coverUrl.value = asset.previewUrl; formRef.value?.clearValidate('coverAssetId'); options.onSuccess?.(asset) }
  catch (e) { ElMessage.error(message(e)); options.onError?.(e) }
  finally { imageBusy.value = false }
}
async function save() {
  if (saving.value || imageBusy.value || bodyBusy.value) return
  if (!await formRef.value.validate().catch(() => false)) return
  const body = { title: form.title, coverAssetId: form.coverAssetId, content: form.content }
  if (selectedType.value === 'articles') Object.assign(body, { category: form.category, summary: form.summary })
  else Object.assign(body, { city: form.city, location: form.location, scenicId: form.scenicId || null, startAt: form.startAt, endAt: form.endAt })
  if (editing.value) body.version = editing.value.version
  saving.value = true; formError.value = ''
  try { await request(`/admin/${selectedType.value}${editing.value ? `/${editing.value.id}` : ''}`, { method: editing.value ? 'PUT' : 'POST', body }); open.value = false; ElMessage.success('内容已保存'); await load() }
  catch (e) { formError.value = message(e); if (e.code === 'VERSION_CONFLICT') formError.value += '；请先复制本次未保存文字，关闭后重新打开最新内容。' }
  finally { saving.value = false }
}
async function changeStatus(row) {
  const status = row.status === 'PUBLISHED' ? 'HIDDEN' : 'PUBLISHED'
  try {
    let reason = ''
    if (status === 'HIDDEN') { const result = await ElMessageBox.prompt('下架后，小程序将不能继续读取此内容和对应图片。', `下架${name.value}`, { inputPlaceholder: '请输入下架原因', inputValidator: value => value?.trim() && value.trim().length <= 255 ? true : '请填写1至255个字符的原因', confirmButtonText: '确认下架', cancelButtonText: '取消' }); reason = result.value.trim() }
    else await ElMessageBox.confirm(`确认将“${row.title}”发布到小程序？`, `发布${name.value}`, { confirmButtonText: '确认发布', cancelButtonText: '取消' })
    await request(`/admin/${kind.value}/${row.id}/status`, { method: 'PATCH', body: { version: row.version, status, reason } }); ElMessage.success(status === 'PUBLISHED' ? '已发布' : '已下架'); await load()
  } catch (e) { if (e === 'cancel' || e === 'close') return; ElMessage.error(message(e)); if (e.code === 'VERSION_CONFLICT') await load() }
}
onMounted(load)
onBeforeUnmount(() => { alive = false; seq++ })
</script>
<template>
  <section class="resource-panel content-panel">
    <div class="panel-heading"><div><h2>资讯与活动</h2><span>记录福建文旅资讯，发布值得参与的活动</span></div><el-button type="primary" @click="edit()">＋ 新建{{ name }}</el-button></div>
    <el-tabs v-model="kind" class="content-tabs"><el-tab-pane label="文旅资讯" name="articles" /><el-tab-pane label="文旅活动" name="activities" /></el-tabs>
    <form class="filters content-filters" @submit.prevent="search"><el-input v-model="filters.keyword" aria-label="搜索内容标题" placeholder="搜索标题" maxlength="50" clearable @clear="search" /><el-select v-if="kind==='articles'" v-model="filters.category" placeholder="全部类型" aria-label="资讯类型" clearable @change="search"><el-option label="文旅资讯" value="NEWS" /><el-option label="旅行攻略" value="GUIDE" /></el-select><el-input v-else v-model="filters.city" aria-label="活动城市" placeholder="活动城市" maxlength="32" clearable @clear="search" /><el-select v-model="filters.status" placeholder="全部状态" aria-label="内容状态" clearable @change="search"><el-option v-for="(label,key) in labels" :key="key" :value="key" :label="label" /></el-select><el-button native-type="submit">查询</el-button><button class="text-button" type="button" @click="reset">重置</button></form>
    <el-alert v-if="error" :title="error" type="error" :closable="false" class="content-error" />
    <div ref="listElement" :class="['catalog-list', { 'catalog-list--cards': useCards }]" v-loading="loading">
      <el-table v-if="!useCards" :data="rows" height="100%" :empty-text="error ? '加载失败，请重试' : '暂无符合条件的内容'">
        <el-table-column :label="name+'内容'" min-width="280"><template #default="{row}"><div class="spot-cell"><img :src="row.coverUrl" alt="内容封面"><div><strong>{{ row.title }}</strong><span>{{ kind==='articles' ? row.summary : row.location }}</span></div></div></template></el-table-column>
        <el-table-column label="类型／城市" width="120"><template #default="{row}">{{ kind==='articles' ? (row.category==='NEWS' ? '文旅资讯' : '旅行攻略') : row.city }}</template></el-table-column>
        <el-table-column label="状态" width="110"><template #default="{row}"><span :class="['status',row.status]"><i></i>{{ labels[row.status] }}</span></template></el-table-column>
        <el-table-column :label="kind==='articles' ? '发布时间' : '活动时间'" min-width="170"><template #default="{row}"><template v-if="kind==='articles'">{{ time(row.publishedAt) }}<small class="content-sub">浏览 {{ row.viewCount }} 次</small></template><template v-else>{{ time(row.startAt) }}<small class="content-sub">{{ phases[row.phase] }} · 至 {{ time(row.endAt) }}</small></template></template></el-table-column>
        <el-table-column label="操作" width="150" fixed="right"><template #default="{row}"><div class="row-actions"><button class="row-action" @click="edit(row)">编辑</button><button class="row-action" :class="{danger:row.status==='PUBLISHED'}" @click="changeStatus(row)">{{ row.status==='PUBLISHED' ? '下架' : '发布' }}</button></div></template></el-table-column>
      </el-table>
      <div v-else class="spot-cards"><article v-for="row in rows" :key="row.id" class="spot-card"><div class="spot-card-heading"><img :src="row.coverUrl" alt="内容封面"><strong>{{ row.title }}</strong><span :class="['status',row.status]">{{ labels[row.status] }}</span></div><p class="spot-card-summary">{{ kind==='articles' ? row.summary : row.city+' · '+row.location }}</p><p class="spot-card-summary">{{ kind==='articles' ? time(row.publishedAt)+' · 浏览 '+row.viewCount+' 次' : time(row.startAt)+' 至 '+time(row.endAt)+' · '+phases[row.phase] }}</p><div class="row-actions"><button class="row-action" @click="edit(row)">编辑</button><button class="row-action" @click="changeStatus(row)">{{ row.status==='PUBLISHED' ? '下架' : '发布' }}</button></div></article><div v-if="!loading && !rows.length" class="catalog-empty">{{ error ? '加载失败，请重试' : '暂无符合条件的内容' }}</div></div>
    </div>
    <div class="pagination"><span>共 {{ total }} 条{{ name }}</span><el-pagination v-model:current-page="page" :page-size="10" :total="total" :pager-count="5" layout="prev, pager, next" @current-change="load" /></div>
  </section>
  <el-drawer v-model="open" :title="(editing ? '编辑' : '新建')+editorName" size="min(760px,100vw)" :close-on-click-modal="false" :close-on-press-escape="!saving && !imageBusy && !bodyBusy" :show-close="!saving && !imageBusy && !bodyBusy" destroy-on-close>
    <p class="drawer-intro">{{ editing?.status === 'PUBLISHED' ? '当前内容已发布，保存修改后会立即更新游客看到的内容。请核对后保存。' : '新内容先保存为草稿，核对后再发布。演示内容请明确注明为测试资料。' }}</p><el-alert v-if="formError" :title="formError" type="error" :closable="false" class="content-error" />
    <el-form ref="formRef" :model="form" :rules="rules" label-position="top" :disabled="saving" @submit.prevent="save">
      <el-form-item label="标题" prop="title"><el-input v-model="form.title" maxlength="100" show-word-limit /></el-form-item>
      <template v-if="selectedType==='articles'"><el-form-item label="资讯类型" prop="category"><el-radio-group v-model="form.category"><el-radio-button value="NEWS">文旅资讯</el-radio-button><el-radio-button value="GUIDE">旅行攻略</el-radio-button></el-radio-group></el-form-item><el-form-item label="内容摘要" prop="summary"><el-input v-model="form.summary" type="textarea" :rows="2" maxlength="300" show-word-limit /></el-form-item></template>
      <template v-else><div class="form-grid"><el-form-item label="举办城市" prop="city"><el-input v-model="form.city" maxlength="32" /></el-form-item><el-form-item label="关联景点（选填）"><el-select v-model="form.scenicId" filterable remote clearable :remote-method="findSpots" :loading="spotLoading" placeholder="输入名称查找景点"><el-option v-for="spot in spotOptions" :key="spot.id" :value="spot.id" :label="spot.name" /></el-select></el-form-item></div><el-form-item label="活动地点" prop="location"><el-input v-model="form.location" maxlength="255" /></el-form-item><div class="form-grid"><el-form-item label="开始时间（北京时间）" prop="startAt"><el-date-picker v-model="form.startAt" type="datetime" value-format="YYYY-MM-DDTHH:mm:ss+08:00" format="YYYY-MM-DD HH:mm" /></el-form-item><el-form-item label="结束时间（北京时间）" prop="endAt"><el-date-picker v-model="form.endAt" type="datetime" value-format="YYYY-MM-DDTHH:mm:ss+08:00" format="YYYY-MM-DD HH:mm" /></el-form-item></div></template>
      <el-form-item label="封面图片" prop="coverAssetId"><el-upload class="cover-upload" :disabled="imageBusy" :show-file-list="false" accept="image/png,image/jpeg,image/webp" :http-request="uploadCover"><img v-if="coverUrl" :src="coverUrl" alt="封面预览"><div v-else class="upload-placeholder"><span>＋</span>{{ imageBusy ? '正在上传…' : '上传封面图片' }}<small>JPEG／PNG／静态WebP，不超过5MB</small></div></el-upload></el-form-item>
      <el-form-item label="正文介绍" prop="content"><RichEditor v-model="form.content" :disabled="saving" @uploading="value=>bodyBusy=value" /></el-form-item>
    </el-form>
    <template #footer><div class="drawer-footer"><span>{{ editing ? '保存修改后保留当前发布状态' : '新内容默认保存为草稿' }}</span><el-button :disabled="saving || imageBusy || bodyBusy" @click="open=false">取消</el-button><el-button type="primary" :loading="saving" :disabled="imageBusy || bodyBusy" @click="save">保存{{ editing ? '修改' : '草稿' }}</el-button></div></template>
  </el-drawer>
</template>
<style scoped>
.content-tabs{padding:0 25px;flex-shrink:0}.content-error{margin:0 16px 14px;width:auto;flex-shrink:0}.content-sub{display:block;font-size:10px;color:#9aa69c;margin-top:6px}.content-filters>.el-input:first-child{flex:2}.content-filters>.el-select{max-width:160px}.form-grid .el-date-editor{width:100%}
@media(max-width:960px){.content-panel .content-filters{grid-template-columns:repeat(2,minmax(0,1fr)) auto auto;padding-bottom:12px}.content-panel .content-filters>.el-input:first-child{grid-column:1/-1}.content-panel .content-filters>.el-input:not(:first-child){grid-column:auto;min-width:0}.content-panel .content-filters>.el-select{max-width:none}.content-panel .content-filters>.el-button,.content-panel .content-filters>.text-button{grid-column:auto}}
@media(max-width:520px){.content-panel .content-filters{grid-template-columns:repeat(2,minmax(0,1fr))}.content-tabs{padding:0 16px}}
</style>
