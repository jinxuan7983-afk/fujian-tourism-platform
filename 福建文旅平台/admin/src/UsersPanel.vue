<script setup>
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElAlert, ElDialog, ElDrawer, ElOption, ElPagination, ElSelect, ElTable, ElTableColumn } from './workspaceElements'
import { ElAvatar } from 'element-plus/es/components/avatar/index'
import { ElDescriptions, ElDescriptionsItem } from 'element-plus/es/components/descriptions/index'
import { ElTag } from 'element-plus/es/components/tag/index'
import 'element-plus/es/components/avatar/style/css'
import 'element-plus/es/components/descriptions/style/css'
import 'element-plus/es/components/descriptions-item/style/css'
import 'element-plus/es/components/tag/style/css'
import { ref, reactive, onMounted, onBeforeUnmount } from 'vue'
import { toQuery } from './api/query'
import { request } from './api'
import { useResponsiveList } from './useResponsiveList.js'

const props = defineProps({ compact: Boolean })
const { listElement, useCards } = useResponsiveList(() => props.compact, 220 + 110 + 160 + 160 + 150)
const rows = ref([]), total = ref(0), page = ref(1), loading = ref(false), error = ref('')
const filters = reactive({ keyword: '', status: '' })
const detailOpen = ref(false), detail = ref(null), detailLoading = ref(false), detailError = ref('')
const statusOpen = ref(false), target = ref(null), reason = ref(''), saving = ref(false), statusError = ref('')
let sequence = 0, detailSequence = 0, active = true
const time = value => value ? value.slice(0, 16).replace('T', ' ') : '尚未登录'
const label = value => value === 'ENABLED' ? '已启用' : '已禁用'
const message = e => `${e.message}${e.requestId ? `（追踪编号 ${e.requestId}）` : ''}`
async function load() {
  const current = ++sequence
  loading.value = true; error.value = ''
  try {
    const data = await request(`/admin/users?${toQuery({ ...filters, page: page.value, size: 10 })}`)
    if (!active || current !== sequence) return
    rows.value = data.items; total.value = data.total
    if (page.value > 1 && !rows.value.length) { page.value = Math.max(1, Math.ceil(total.value / 10)); return load() }
  } catch (e) { if (active && current === sequence) { rows.value = []; total.value = 0; error.value = message(e) } }
  finally { if (current === sequence) loading.value = false }
}
function search() { page.value = 1; load() }
function reset() { Object.assign(filters, { keyword: '', status: '' }); search() }
async function showDetail(row) {
  const current = ++detailSequence
  detailOpen.value = true; detail.value = null; detailError.value = ''; detailLoading.value = true
  try { const data = await request(`/admin/users/${row.id}`); if (active && current === detailSequence) detail.value = data }
  catch (e) { if (active && current === detailSequence) detailError.value = message(e) }
  finally { if (current === detailSequence) detailLoading.value = false }
}
function changeStatus(row) {
  target.value = { ...row }; reason.value = ''; statusError.value = ''; statusOpen.value = true
}
async function submitStatus() {
  if (saving.value) return
  if (!reason.value.trim()) { statusError.value = '请填写操作原因'; return }
  saving.value = true; statusError.value = ''
  try {
    const data = await request(`/admin/users/${target.value.id}/status`, { method: 'PATCH', body: {
      version: target.value.version, status: target.value.status === 'ENABLED' ? 'DISABLED' : 'ENABLED', reason: reason.value.trim()
    } })
    if (!active) return
    statusOpen.value = false
    if (detail.value?.id === data.id) detail.value = data
    ElMessage.success(`用户${label(data.status)}`)
    await load()
  } catch (e) {
    if (!active) return
    statusError.value = message(e)
    if (e.code === 'VERSION_CONFLICT' || e.code === 'STATE_CONFLICT') {
      // 关闭旧确认，展示当前版本；须再次选择操作，避免把旧意图直接应用到新状态。
      statusOpen.value = false; ElMessage.warning('用户信息已更新，请核对当前详情后重新操作')
      await Promise.all([load(), showDetail(target.value)])
    }
  } finally { saving.value = false }
}
onMounted(load)
onBeforeUnmount(() => { active = false; sequence++; detailSequence++ })
</script>

<template>
  <section class="resource-panel users-panel">
    <div class="panel-heading"><div><h2>游客账号</h2><span>查询微信用户，管理账号使用状态</span></div><el-button :loading="loading" @click="load">刷新</el-button></div>
    <form class="filters user-filters" @submit.prevent="search">
      <el-input v-model="filters.keyword" aria-label="搜索游客昵称" placeholder="搜索游客昵称" maxlength="50" clearable @clear="search" />
      <el-select v-model="filters.status" aria-label="游客状态" placeholder="全部状态" clearable @change="search"><el-option label="已启用" value="ENABLED" /><el-option label="已禁用" value="DISABLED" /></el-select>
      <el-button native-type="submit">查询</el-button><button type="button" class="text-button" @click="reset">重置</button>
    </form>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon class="user-error" />
    <div ref="listElement" :class="['catalog-list', { 'catalog-list--cards': useCards }]" v-loading="loading">
      <el-table v-if="!useCards" :data="rows" height="100%" :empty-text="error ? '查询失败，请重试' : '没有符合条件的游客'">
        <el-table-column label="游客信息" min-width="220"><template #default="{row}"><div class="user-identity"><el-avatar :src="row.avatarUrl || undefined" :size="38">旅</el-avatar><div><strong>{{ row.nickname }}</strong><small>编号 {{ row.id }}</small></div></div></template></el-table-column>
        <el-table-column label="账号状态" width="110"><template #default="{row}"><el-tag :type="row.status === 'ENABLED' ? 'success' : 'info'">{{ label(row.status) }}</el-tag></template></el-table-column>
        <el-table-column label="创建时间" min-width="160"><template #default="{row}">{{ time(row.createdAt) }}</template></el-table-column>
        <el-table-column label="最近登录" min-width="160"><template #default="{row}">{{ time(row.lastLoginAt) }}</template></el-table-column>
        <el-table-column label="操作" width="150" fixed="right"><template #default="{row}"><div class="row-actions"><button class="row-action" @click="showDetail(row)">详情</button><button class="row-action" :class="{danger:row.status==='ENABLED'}" @click="changeStatus(row)">{{ row.status === 'ENABLED' ? '禁用' : '启用' }}</button></div></template></el-table-column>
      </el-table>
      <div v-else class="user-cards">
        <article v-for="row in rows" :key="row.id" class="user-card">
          <div class="user-card-heading"><div class="user-identity"><el-avatar :src="row.avatarUrl || undefined" :size="38">旅</el-avatar><div><strong>{{ row.nickname }}</strong><small>编号 {{ row.id }}</small></div></div><el-tag :type="row.status === 'ENABLED' ? 'success' : 'info'">{{ label(row.status) }}</el-tag></div>
          <dl class="user-dates"><div><dt>创建时间</dt><dd>{{ time(row.createdAt) }}</dd></div><div><dt>最近登录</dt><dd>{{ time(row.lastLoginAt) }}</dd></div></dl>
          <div class="row-actions"><el-button size="small" @click="showDetail(row)">详情</el-button><el-button size="small" :type="row.status === 'ENABLED' ? 'default' : 'primary'" @click="changeStatus(row)">{{ row.status === 'ENABLED' ? '禁用' : '启用' }}</el-button></div>
        </article><div v-if="!loading && !rows.length" class="catalog-empty">{{ error ? '查询失败，请重试' : '没有符合条件的游客' }}</div>
      </div>
    </div>
    <div class="pagination"><span>共 {{ total }} 位游客 · 每页 10 条</span><el-pagination v-model:current-page="page" :page-size="10" :total="total" :pager-count="5" layout="prev, pager, next" @current-change="load" /></div>
    <p class="user-footnote">禁用会撤销该游客的全部会话；账号资料和历史关联数据保留。</p>
  </section>
  <el-drawer v-model="detailOpen" title="游客详情" size="min(480px, 100vw)" destroy-on-close>
    <div v-loading="detailLoading" class="user-detail">
      <el-alert v-if="detailError" :title="detailError" type="error" :closable="false" />
      <template v-if="detail"><div class="user-identity detail-identity"><el-avatar :src="detail.avatarUrl || undefined" :size="54">旅</el-avatar><div><strong>{{ detail.nickname }}</strong><small>游客编号 {{ detail.id }}</small></div></div>
        <el-descriptions :column="1" border><el-descriptions-item label="状态">{{ label(detail.status) }}</el-descriptions-item><el-descriptions-item label="创建时间">{{ time(detail.createdAt) }}</el-descriptions-item><el-descriptions-item label="最近登录">{{ time(detail.lastLoginAt) }}</el-descriptions-item><el-descriptions-item label="订单数量">{{ detail.orderCount }}</el-descriptions-item><el-descriptions-item label="游记数量">{{ detail.noteCount }}</el-descriptions-item><el-descriptions-item label="资料版本">{{ detail.version }}</el-descriptions-item></el-descriptions>
        <p class="user-module-note">启用或禁用账号，均会保留历史关联记录。</p>
        <el-button :disabled="saving" :type="detail.status === 'ENABLED' ? 'default' : 'primary'" @click="changeStatus(detail)">{{ detail.status === 'ENABLED' ? '禁用此游客' : '启用此游客' }}</el-button>
      </template>
    </div>
  </el-drawer>
  <el-dialog v-model="statusOpen" :title="target?.status === 'ENABLED' ? '确认禁用游客' : '确认启用游客'" width="min(440px,94vw)" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" destroy-on-close>
    <p class="user-confirm">{{ target?.nickname }}（编号 {{ target?.id }}）</p>
    <p class="user-confirm-hint">{{ target?.status === 'ENABLED' ? '禁用后，该游客的全部会话立即失效。账号资料和历史关联数据保留。' : '启用后，游客需重新进行微信登录。原有会话不会恢复。' }}</p>
    <el-alert v-if="statusError" :title="statusError" type="error" :closable="false" class="user-error" />
    <el-form label-position="top" @submit.prevent="submitStatus"><el-form-item label="操作原因（必填）"><el-input v-model="reason" aria-label="操作原因" type="textarea" :rows="3" maxlength="255" show-word-limit :disabled="saving" placeholder="请填写本次操作的原因" /></el-form-item></el-form>
    <template #footer><el-button :disabled="saving" @click="statusOpen=false">取消</el-button><el-button type="primary" :loading="saving" @click="submitStatus">{{ target?.status === 'ENABLED' ? '确认禁用' : '确认启用' }}</el-button></template>
  </el-dialog>
</template>

<style scoped>
.user-identity{display:flex;align-items:center;gap:12px;min-width:0}.user-identity>.el-avatar{flex:none;background:#eaf1e8;color:#708a74}.user-identity>div{min-width:0}.user-identity strong{display:block;color:#304a3b;font-size:13px;overflow-wrap:anywhere}.user-identity small{display:block;color:#98a69d;font-size:11px;margin-top:7px}
.user-filters>.el-input{flex:2}.user-filters>.el-select{max-width:180px}.user-error{flex-shrink:0;margin:0 16px 14px;width:auto}.user-footnote{flex-shrink:0;margin:0;padding:0 22px 16px;color:#94a297;font-size:11px;line-height:1.8}.user-cards{padding:0 16px 16px}.user-card{border:1px solid #e5ece6;border-radius:8px;padding:16px;margin-top:12px;min-width:0}.user-card-heading{display:flex;align-items:center;justify-content:space-between;gap:10px}.user-card-heading>.el-tag{flex:none}.user-dates{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;font-size:12px;margin:18px 0}.user-dates dt{color:#98a69c;font-size:11px;margin-bottom:5px}.user-dates dd{margin:0;color:#526b5c;overflow-wrap:anywhere}.user-card .row-actions{justify-content:flex-end;border-top:1px solid #edf1ed;padding-top:12px}.user-detail{min-height:120px}.detail-identity{margin-bottom:24px}.detail-identity strong{font-size:18px}.user-module-note,.user-confirm-hint{color:#839388;font-size:12px;line-height:1.9;margin:20px 0}.user-confirm{overflow-wrap:anywhere;line-height:1.8}
@media(max-width:960px){.users-panel .user-filters{grid-template-columns:minmax(0,1fr) auto auto;padding-bottom:12px}.users-panel .user-filters>.el-input{grid-column:1/-1}.users-panel .user-filters>.el-select{max-width:none}.users-panel .user-filters>.el-button,.users-panel .user-filters>.text-button{grid-column:auto}}
@media(max-width:520px){.user-card{padding:12px}.user-card-heading{gap:8px}.user-identity{gap:8px}}
</style>
