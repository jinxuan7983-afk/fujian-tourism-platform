<script setup>
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { ElAlert, ElDrawer, ElOption, ElPagination, ElSelect, ElTable, ElTableColumn } from './workspaceElements'
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { toQuery } from './api/query'
import { request } from './api'
import { useResponsiveList } from './useResponsiveList.js'

const props = defineProps({ compact: Boolean })
const { listElement, useCards } = useResponsiveList(() => props.compact, 900)
const tab = ref('notes'), rows = ref([]), total = ref(0), page = ref(1), loading = ref(false), error = ref('')
const noteFilters = reactive({ status: 'PENDING', keyword: '' })
const commentFilters = reactive({ status: 'PENDING' })
const drawer = ref(false), detail = ref(null), detailLoading = ref(false), busy = ref(false)
const noteLabels = { DRAFT: '草稿', PENDING: '待审核', PUBLISHED: '已发布', REJECTED: '已驳回', HIDDEN: '已下架', DELETED: '已删除' }
const commentLabels = { PENDING: '待审核', PUBLISHED: '已发布', REJECTED: '已驳回', HIDDEN: '已下架', DELETED: '已删除' }
const labels = computed(() => tab.value === 'notes' ? noteLabels : commentLabels)
const statuses = computed(() => tab.value === 'notes'
  ? ['PENDING', 'PUBLISHED', 'REJECTED', 'HIDDEN', 'DRAFT']
  : ['PENDING', 'PUBLISHED', 'REJECTED', 'HIDDEN'])
const time = value => value ? value.slice(0, 16).replace('T', ' ') : '—'
const message = e => `${e.message}${e.requestId ? `（追踪编号 ${e.requestId}）` : ''}`
let listSequence = 0, detailSequence = 0
onBeforeUnmount(() => { listSequence++; detailSequence++ })

async function load() {
  const current = ++listSequence
  loading.value = true; error.value = ''
  try {
    const query = toQuery({ page: page.value, size: 10, ...(tab.value === 'notes' ? noteFilters : commentFilters) })
    const data = await request(`/admin/${tab.value}?${query}`)
    if (current !== listSequence) return
    rows.value = data.items; total.value = data.total
  } catch (e) { if (current === listSequence) { rows.value = []; total.value = 0; error.value = message(e) } }
  finally { if (current === listSequence) loading.value = false }
}
function search() { page.value = 1; load() }
function reset() {
  if (tab.value === 'notes') Object.assign(noteFilters, { status: 'PENDING', keyword: '' })
  else Object.assign(commentFilters, { status: 'PENDING' })
  search()
}
watch(tab, () => { detailSequence++; drawer.value = false; page.value = 1; rows.value = []; detail.value = null; load() })
onMounted(load)

async function openNote(row) {
  const current = ++detailSequence
  detail.value = null
  detailLoading.value = true; drawer.value = true
  try { const data = await request(`/admin/notes/${row.id}`); if (current === detailSequence) detail.value = data }
  catch (e) { if (current === detailSequence) { drawer.value = false; ElMessage.error(message(e)) } }
  finally { if (current === detailSequence) detailLoading.value = false }
}
async function reviewNote(decision) {
  if (!detail.value || busy.value) return
  let reason = ''
  if (decision === 'REJECT') {
    try {
      const result = await ElMessageBox.prompt('驳回后作者可修改并重新提交审核。', '驳回游记', {
        inputPlaceholder: '请填写驳回原因（必填，最多255字）',
        inputValidator: value => value?.trim() && value.trim().length <= 255 ? true : '请填写1至255个字符的原因',
        confirmButtonText: '确认驳回', cancelButtonText: '取消'
      })
      reason = result.value.trim()
    } catch { return }
  }
  busy.value = true
  try {
    detail.value = await request(`/admin/notes/${detail.value.id}/review`, { method: 'POST', body: { version: detail.value.version, decision, ...(reason ? { reason } : {}) } })
    ElMessage.success(decision === 'APPROVE' ? '已通过并公开' : '已驳回'); await load()
  } catch (e) { ElMessage.error(message(e)); if (e.code === 'VERSION_CONFLICT') await openNote(detail.value) }
  finally { busy.value = false }
}
async function hideNote() {
  if (!detail.value || busy.value) return
  let reason
  try {
    const result = await ElMessageBox.prompt('下架后小程序不能再读取该游记与图片，作者将无法继续编辑。', '下架游记', {
      inputPlaceholder: '请填写下架原因（必填，最多255字）',
      inputValidator: value => value?.trim() && value.trim().length <= 255 ? true : '请填写1至255个字符的原因',
      confirmButtonText: '确认下架', cancelButtonText: '取消'
    })
    reason = result.value.trim()
  } catch { return }
  busy.value = true
  try {
    detail.value = await request(`/admin/notes/${detail.value.id}/hide`, { method: 'POST', body: { version: detail.value.version, reason } })
    ElMessage.success('已下架'); await load()
  } catch (e) { ElMessage.error(message(e)) }
  finally { busy.value = false }
}
async function reviewComment(row, decision) {
  let reason = ''
  if (decision === 'REJECT') {
    try {
      const result = await ElMessageBox.prompt('驳回后该评论不会公开，作者可在“我的评论”看到原因。', '驳回评论', {
        inputPlaceholder: '请填写驳回原因（必填，最多255字）',
        inputValidator: value => value?.trim() && value.trim().length <= 255 ? true : '请填写1至255个字符的原因',
        confirmButtonText: '确认驳回', cancelButtonText: '取消'
      })
      reason = result.value.trim()
    } catch { return }
  }
  try {
    await request(`/admin/comments/${row.id}/review`, { method: 'POST', body: { version: row.version, decision, ...(reason ? { reason } : {}) } })
    ElMessage.success(decision === 'APPROVE' ? '评论已公开' : '评论已驳回'); await load()
  } catch (e) { ElMessage.error(message(e)); if (e.code === 'VERSION_CONFLICT') await load() }
}
async function hideComment(row) {
  let reason
  try {
    const result = await ElMessageBox.prompt('下架后评论不再公开，作者仍可在“我的评论”看到处理原因。', '下架评论', {
      inputPlaceholder: '请填写下架原因（必填，最多255字）',
      inputValidator: value => value?.trim() && value.trim().length <= 255 ? true : '请填写1至255个字符的原因',
      confirmButtonText: '确认下架', cancelButtonText: '取消'
    })
    reason = result.value.trim()
  } catch { return }
  try {
    await request(`/admin/comments/${row.id}/hide`, { method: 'POST', body: { version: row.version, reason } })
    ElMessage.success('已下架'); await load()
  } catch (e) { ElMessage.error(message(e)) }
}
</script>

<template>
  <section class="resource-panel review-panel">
    <div class="panel-heading"><div><h2>内容审核</h2><span>先审后发：游记与评论通过后才会在小程序公开</span></div>
      <div class="review-tabs"><button :class="['review-tab', { active: tab === 'notes' }]" @click="tab = 'notes'">游记审核</button><button :class="['review-tab', { active: tab === 'comments' }]" @click="tab = 'comments'">评论审核</button></div>
    </div>
    <div class="filters">
      <el-select v-if="tab === 'notes'" v-model="noteFilters.status" placeholder="全部状态" clearable @change="search"><el-option v-for="status in statuses" :key="status" :label="labels[status]" :value="status" /></el-select>
      <el-select v-else v-model="commentFilters.status" placeholder="全部状态" clearable @change="search"><el-option v-for="status in statuses" :key="status" :label="labels[status]" :value="status" /></el-select>
      <el-input v-if="tab === 'notes'" v-model="noteFilters.keyword" placeholder="搜索游记标题" clearable maxlength="50" @keyup.enter="search" @clear="search" />
      <el-button @click="search">查询</el-button><button class="text-button" @click="reset">重置</button>
    </div>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon class="panel-error" />
    <div ref="listElement" :class="['catalog-list', { 'catalog-list--cards': useCards }]">
      <el-table v-if="!useCards" :data="rows" height="100%" v-loading="loading" empty-text="当前筛选下没有待处理内容。">
        <template v-if="tab === 'notes'">
          <el-table-column label="游记" min-width="300"><template #default="{ row }"><div class="review-cell"><strong>{{ row.title || '（无标题草稿）' }}</strong><span>{{ row.authorNickname }} · 点赞 {{ row.likeCount }} · 评论 {{ row.commentCount }}</span></div></template></el-table-column>
          <el-table-column label="状态" width="100"><template #default="{ row }"><span :class="['status', row.status]"><i></i>{{ noteLabels[row.status] }}</span></template></el-table-column>
          <el-table-column label="提交 / 更新" width="170"><template #default="{ row }"><div class="review-time">{{ time(row.submittedAt) }}<small>更新 {{ time(row.updatedAt) }}</small></div></template></el-table-column>
          <el-table-column label="版本" width="70"><template #default="{ row }">v{{ row.version }}</template></el-table-column>
          <el-table-column label="操作" width="160"><template #default="{ row }"><div class="row-actions"><button class="row-action" @click="openNote(row)">审核</button><button v-if="row.status === 'PUBLISHED'" class="row-action danger" @click="openNote(row)">下架</button></div></template></el-table-column>
        </template>
        <template v-else>
          <el-table-column label="评论" min-width="280"><template #default="{ row }"><div class="review-cell"><strong>{{ row.content }}</strong><span>{{ row.nickname }} · {{ time(row.createdAt) }}</span></div></template></el-table-column>
          <el-table-column label="所属游记" min-width="180" show-overflow-tooltip><template #default="{ row }"><div class="review-cell"><span>{{ row.noteTitle || '（已删除）' }}</span><span :class="['status', row.noteStatus]"><i></i>{{ noteLabels[row.noteStatus] }}</span></div></template></el-table-column>
          <el-table-column label="状态" width="100"><template #default="{ row }"><span :class="['status', row.status]"><i></i>{{ commentLabels[row.status] }}</span></template></el-table-column>
          <el-table-column label="操作" width="170"><template #default="{ row }"><div class="row-actions"><button v-if="row.status === 'PENDING'" class="row-action" @click="reviewComment(row, 'APPROVE')">通过</button><button v-if="row.status === 'PENDING'" class="row-action danger" @click="reviewComment(row, 'REJECT')">驳回</button><button v-if="row.status === 'PUBLISHED'" class="row-action danger" @click="hideComment(row)">下架</button></div></template></el-table-column>
        </template>
      </el-table>
      <div v-else class="spot-cards" v-loading="loading">
        <article v-for="row in rows" :key="row.id" class="spot-card">
          <template v-if="tab === 'notes'">
            <div class="spot-card-heading"><strong>{{ row.title || '（无标题草稿）' }}</strong><span :class="['status', row.status]"><i></i>{{ noteLabels[row.status] }}</span></div>
            <p class="spot-card-summary">{{ row.authorNickname }} · 提交 {{ time(row.submittedAt) }} · v{{ row.version }}</p>
            <div class="row-actions"><button class="row-action" @click="openNote(row)">打开审核</button></div>
          </template>
          <template v-else>
            <div class="spot-card-heading"><strong>{{ row.content }}</strong><span :class="['status', row.status]"><i></i>{{ commentLabels[row.status] }}</span></div>
            <p class="spot-card-summary">{{ row.nickname }} · {{ row.noteTitle || '（已删除）' }} · {{ time(row.createdAt) }}</p>
            <div class="row-actions"><button v-if="row.status === 'PENDING'" class="row-action" @click="reviewComment(row, 'APPROVE')">通过</button><button v-if="row.status === 'PENDING'" class="row-action danger" @click="reviewComment(row, 'REJECT')">驳回</button><button v-if="row.status === 'PUBLISHED'" class="row-action danger" @click="hideComment(row)">下架</button></div>
          </template>
        </article>
        <div v-if="!loading && !rows.length" class="catalog-empty">当前筛选下没有待处理内容。</div>
      </div>
    </div>
    <div class="pagination"><span>共 {{ total }} 条 · 每页 10 条</span><el-pagination v-model:current-page="page" :page-size="10" :total="total" layout="prev, pager, next" @current-change="load" /></div>
  </section>

  <el-drawer v-model="drawer" title="游记审核" size="min(720px, 100vw)" :close-on-click-modal="false" destroy-on-close>
    <div v-if="detailLoading" class="catalog-empty">正在读取最新内容…</div>
    <div v-else-if="detail" class="review-detail" v-loading="busy">
      <div class="review-detail-head"><div><span class="eyebrow">TRAVEL NOTE · v{{ detail.version }}</span><h2>{{ detail.title || '（无标题草稿）' }}</h2><p>{{ detail.authorNickname }} · 提交 {{ time(detail.submittedAt) }} · 最近审核 {{ time(detail.reviewedAt) }}</p></div><span :class="['status', detail.status]"><i></i>{{ noteLabels[detail.status] }}</span></div>
      <el-alert v-if="detail.reviewReason" :title="`最近处理原因：${detail.reviewReason}`" type="warning" :closable="false" show-icon />
      <div class="review-body">{{ detail.content }}</div>
      <div v-if="detail.imageUrls?.length" class="review-images"><img v-for="url in detail.imageUrls" :key="url" :src="url" alt="游记图片" /></div>
      <p class="review-meta">关联景点编号：{{ detail.scenicId || '未关联' }} · 图片 {{ detail.imageUrls?.length || 0 }} 张</p>
      <div class="drawer-footer">
        <span>审核与操作记录会写入操作日志</span>
        <template v-if="detail.status === 'PENDING'"><el-button type="danger" plain :loading="busy" @click="reviewNote('REJECT')">驳回</el-button><el-button type="primary" :loading="busy" @click="reviewNote('APPROVE')">通过并公开</el-button></template>
        <el-button v-else-if="detail.status === 'PUBLISHED'" type="danger" plain :loading="busy" @click="hideNote">下架</el-button>
      </div>
    </div>
  </el-drawer>
</template>

<style scoped>
.review-tabs{display:flex;gap:6px}
.review-tab{border:1px solid #e1e8e4;background:#fff;color:#557066;border-radius:6px;padding:7px 14px;font-size:13px}
.review-tab.active{background:#176153;border-color:#176153;color:#fff}
.review-cell{display:flex;flex-direction:column;gap:4px;min-width:0}
.review-cell strong{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.review-cell span{font-size:12px;color:#8b9992}
.review-time{font-size:12px;color:#557066;line-height:1.7}
.review-time small{display:block;color:#9caaa3}
.status.PENDING{color:#a76a12}.status.PENDING i{background:#d59b36}
.status.REJECTED{color:#a33a3a}.status.REJECTED i{background:#c25b5b}
.status.DELETED{color:#8b9992}.status.DELETED i{background:#b6c1bb}
.review-detail{display:flex;flex-direction:column;gap:16px;padding-bottom:12px}
.review-detail-head{display:flex;justify-content:space-between;gap:16px;align-items:flex-start}
.review-detail-head h2{margin:6px 0;font-size:20px}
.review-detail-head p{margin:0;font-size:12px;color:#8b9992}
.review-body{white-space:pre-wrap;line-height:1.9;font-size:14px;color:#31463f;background:#f7faf8;border:1px solid #e8efeb;border-radius:8px;padding:16px;max-height:46vh;overflow:auto}
.review-images{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.review-images img{width:100%;aspect-ratio:1/1;object-fit:cover;border-radius:6px;background:#eef3ef}
.review-meta{margin:0;font-size:12px;color:#8b9992}
.panel-error{margin:0 15px 12px}
</style>
