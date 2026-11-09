<script setup>
import { ref, reactive, computed, onMounted, onBeforeUnmount } from 'vue'
import { toQuery } from './api/query'
import { ElMessage, ElMessageBox } from 'element-plus'
import { request, token } from './api'
import UsersPanel from './UsersPanel.vue'
import ContentPanel from './ContentPanel.vue'
import TaxonomyPanel from './TaxonomyPanel.vue'
import TicketsPanel from './TicketsPanel.vue'
import HotelsPanel from './HotelsPanel.vue'
import OrdersPanel from './OrdersPanel.vue'
import AudioManager from './AudioManager.vue'
import CommunityPanel from './CommunityPanel.vue'
import StatsPanel from './StatsPanel.vue'
import OperationLogsPanel from './OperationLogsPanel.vue'
import { loadDictionary } from './dictionaries.js'
import { useResponsiveList } from './useResponsiveList.js'

const profile = ref(null), booting = ref(true), busy = ref(false), loading = ref(false)
const section = ref('spots'), rows = ref([]), total = ref(0), categories = ref([]), tags = ref([])
const layoutMedia = window.matchMedia('(max-width: 960px)')
const compactLayout = ref(layoutMedia.matches)
function updateLayout(event) { compactLayout.value = event.matches }
const { listElement: spotList, useCards: useSpotCards } = useResponsiveList(
  () => compactLayout.value, 300 + 110 + 130 + 110 + 160 + 150
)
const page = ref(1), drawer = ref(false), saving = ref(false), formRef = ref(), editingId = ref(null)
const login = reactive({ username: 'admin', password: '' })
const loginNotice = ref(''), passwordOpen = ref(false), passwordSaving = ref(false), passwordFormRef = ref(), passwordError = ref('')
const passwordForm = reactive({ oldPassword: '', newPassword: '', confirmPassword: '' })
const passwordRules = {
  oldPassword: [{ required: true, message: '请输入原密码', trigger: 'blur' }],
  newPassword: [{ validator: (_rule, value, done) => {
    if (!value || value.length < 8 || !/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) return done(new Error('至少8个字符，须同时包含字母和数字'))
    if (new TextEncoder().encode(value).length > 72) return done(new Error('密码过长，请缩短后重试'))
    if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) return done(new Error('密码不能含控制字符'))
    if (value === passwordForm.oldPassword) return done(new Error('新密码不能与原密码相同'))
    done()
  }, trigger: 'blur' }],
  confirmPassword: [{ validator: (_rule, value, done) => done(value && value === passwordForm.newPassword ? undefined : new Error('两次输入的新密码不一致')), trigger: 'blur' }]
}
const filters = reactive({ keyword: '', city: '', categoryId: '', status: '' })
const counts = reactive({ all: 0, published: 0, draft: 0, hidden: 0 })
const cities = ['福州', '厦门', '泉州', '漳州', '莆田', '三明', '南平', '龙岩', '宁德']
const labels = { DRAFT: '草稿', PUBLISHED: '已发布', HIDDEN: '已下架' }
const blank = () => ({ categoryId: '', name: '', city: '福州', address: '', latitude: undefined, longitude: undefined, summary: '', description: '', openHours: '', foodIntro: '', coverAssetId: '', galleryAssetIds: [], tagIds: [] })
const form = reactive(blank()), coverPreview = ref(''), galleryPreviews = ref([])
const title = computed(() => ({ spots: '景点资源', taxonomy: '分类与标签', users: '用户管理', content: '资讯与活动', tickets: '门票与库存', hotels: '酒店住宿', orders: '预订订单', community: '内容审核', stats: '数据看板', logs: '操作日志' })[section.value])
const rules = Object.fromEntries(['categoryId','name','city','address','latitude','longitude','summary','description','openHours','coverAssetId'].map(key => [key, [{ required: true, message: '请完整填写此项', trigger: 'blur' }]]))
let sequence = 0
function notify(error) { ElMessage.error(`${error.message}${error.requestId ? `（追踪编号 ${error.requestId}）` : ''}`) }
async function signIn() {
  if (!login.username.trim() || !login.password) return ElMessage.warning('请输入账号和密码')
  busy.value = true
  try { const data = await request('/admin/auth/login', { method: 'POST', body: login }); sessionStorage.setItem('fujian.admin.token', data.token); profile.value = data.profile; login.password = ''; loginNotice.value = ''; await reload() }
  catch (e) { notify(e) } finally { busy.value = false }
}
async function signOut() {
  try { await request('/admin/auth/logout', { method: 'POST' }) } catch (e) { notify(e) }
  sessionStorage.removeItem('fujian.admin.token'); expired()
}
function resetPasswordForm() { Object.assign(passwordForm, { oldPassword: '', newPassword: '', confirmPassword: '' }); passwordError.value = ''; passwordFormRef.value?.clearValidate() }
function expired() { ++sequence; profile.value = null; rows.value = []; drawer.value = false; passwordOpen.value = false; resetPasswordForm() }
function openPassword() { resetPasswordForm(); passwordOpen.value = true }
async function changePassword() {
  if (passwordSaving.value) return
  try { await passwordFormRef.value.validate() } catch { return }
  if (passwordSaving.value) return
  passwordSaving.value = true; passwordError.value = ''
  try {
    const username = profile.value.username
    await request('/admin/me/password', { method: 'POST', body: { oldPassword: passwordForm.oldPassword, newPassword: passwordForm.newPassword } })
    sessionStorage.removeItem('fujian.admin.token'); expired(); login.username = username; login.password = ''
    loginNotice.value = '密码已修改，所有旧会话已退出。请使用新密码重新登录。'
    ElMessage.success('密码已修改，请重新登录')
  } catch (error) {
    if (passwordOpen.value) passwordError.value = `${error.message}${error.requestId ? `（追踪编号 ${error.requestId}）` : ''}`
    else notify(error)
  }
  finally { passwordSaving.value = false }
}
async function dictionaries() {
  const [c, t] = await Promise.all([loadDictionary('categories', request), loadDictionary('tags', request)])
  categories.value = c; tags.value = t
}
async function load() {
  const current = ++sequence; loading.value = true
  try {
    const query = toQuery({ page: page.value, size: 10, ...filters })
    const data = await request(`/admin/spots?${query}`)
    if (current === sequence) { rows.value = data.items; total.value = data.total }
  } catch (e) { if (current === sequence) notify(e) } finally { if (current === sequence) loading.value = false }
}
async function metrics() {
  const results = await Promise.all(['', 'PUBLISHED', 'DRAFT', 'HIDDEN'].map(status => request(`/admin/spots?size=1&status=${status}`)))
  ;['all', 'published', 'draft', 'hidden'].forEach((key, i) => { counts[key] = results[i].total })
}
async function reload() { try { await Promise.all([dictionaries(), load(), metrics()]) } catch (e) { notify(e) } }
function search() { page.value = 1; load() }
function clear() { Object.assign(filters, { keyword: '', city: '', categoryId: '', status: '' }); search() }
async function edit(row) {
  editingId.value = row?.id || null; Object.keys(form).forEach(key => delete form[key]); Object.assign(form, blank()); coverPreview.value = ''; galleryPreviews.value = []
  if (row) {
    try {
      const detail = await request(`/admin/spots/${row.id}`)
      Object.keys(blank()).forEach(key => { form[key] = detail[key] ?? blank()[key] })
      form.version = detail.version; coverPreview.value = detail.coverUrl; galleryPreviews.value = detail.galleryUrls || []
    } catch (e) { return notify(e) }
  }
  drawer.value = true
}
async function uploadFile(options, gallery = false) {
  if (gallery && form.galleryAssetIds.length >= 9) return ElMessage.warning('最多上传9张相册图片')
  const data = new FormData(); data.append('file', options.file); data.append('purpose', 'RESOURCE_IMAGE')
  try {
    const asset = await request('/assets', { method: 'POST', body: data })
    if (gallery) { form.galleryAssetIds.push(asset.id); galleryPreviews.value.push(asset.previewUrl) }
    else { form.coverAssetId = asset.id; coverPreview.value = asset.previewUrl; formRef.value?.clearValidate('coverAssetId') }
    options.onSuccess(asset)
  } catch (e) { options.onError(e); notify(e) }
}
async function save() {
  try { await formRef.value.validate() } catch { return }
  saving.value = true
  try {
    await request(`/admin/spots${editingId.value ? `/${editingId.value}` : ''}`, { method: editingId.value ? 'PUT' : 'POST', body: form })
    drawer.value = false; ElMessage.success(editingId.value ? '景点已保存' : '草稿已创建，发布后小程序可见'); await reload()
  } catch (e) { notify(e) } finally { saving.value = false }
}
async function changeStatus(row) {
  const hiding = row.status === 'PUBLISHED'
  try {
    let reason
    if (hiding) { const answer = await ElMessageBox.prompt('下架后，小程序列表、详情及该引用的媒体访问将受限。', '下架景点', { inputPlaceholder: '请填写下架原因', inputValidator: value => !!value?.trim() || '请填写原因', confirmButtonText: '确认下架', cancelButtonText: '取消' }); reason = answer.value }
    else await ElMessageBox.confirm(`确认发布“${row.name}”？发布后可在小程序浏览。`, '发布景点', { confirmButtonText: '确认发布', cancelButtonText: '取消' })
    await request(`/admin/spots/${row.id}/status`, { method: 'PATCH', body: { version: row.version, status: hiding ? 'HIDDEN' : 'PUBLISHED', ...(reason ? { reason } : {}) } })
    ElMessage.success(hiding ? '已下架' : '已发布'); await reload()
  } catch (e) { if (e !== 'cancel' && e !== 'close') notify(e) }
}
function switchSection(value) { section.value = value }
function showGuide() { ElMessageBox.alert('在微信开发者工具中导入 miniprogram 目录，填写你的小程序 AppID。开发工具接口地址默认为 http://127.0.0.1:8081；真机需单独配置可访问的 HTTPS 地址。', '小程序预览', { confirmButtonText: '知道了' }) }
onMounted(async () => {
  layoutMedia.addEventListener('change', updateLayout)
  window.addEventListener('auth-expired', expired)
  if (token()) { try { profile.value = await request('/admin/me'); await reload() } catch { sessionStorage.removeItem('fujian.admin.token') } }
  booting.value = false
})
onBeforeUnmount(() => { window.removeEventListener('auth-expired', expired); layoutMedia.removeEventListener('change', updateLayout) })
</script>

<template>
  <div v-if="booting" class="startup">正在连接文旅工作台…</div>
  <main v-else-if="!profile" class="login-screen">
    <section class="login-story"><span class="eyebrow">FUJIAN · CULTURE & TRAVEL</span><div class="seal large">闽</div><h1>一程山海，<br>万般福建。</h1><p>让每一处值得被看见的风景，<br>都有一个通向旅人的入口。</p><span class="story-foot">山海闽行 / 文旅资源工作台</span></section>
    <section class="login-side"><div class="login-box"><span class="eyebrow">RESOURCE WORKSPACE</span><h2>欢迎回到山海闽行</h2><p>登录后管理文旅资源、票务住宿与演示订单。</p><p v-if="loginNotice" class="login-notice" role="status">{{ loginNotice }}</p><el-form @submit.prevent="signIn" label-position="top"><el-form-item label="管理员账号"><el-input v-model="login.username" autocomplete="username" placeholder="请输入账号" size="large" /></el-form-item><el-form-item label="密码"><el-input v-model="login.password" type="password" autocomplete="current-password" show-password placeholder="请输入密码" size="large" /></el-form-item><el-button type="primary" size="large" native-type="submit" :loading="busy" class="login-button">进入工作台 <span>→</span></el-button></el-form><p class="login-note">文旅资源维护 · 票务住宿与演示订单</p></div></section>
  </main>
  <div v-else class="workspace" :class="{ compact: compactLayout }">
    <aside class="sidebar"><div class="brand"><span class="seal">闽</span><div><strong>山海闽行</strong><small>文旅管理工作台</small></div></div><div class="nav-label">资源工作区</div><button :class="['nav-item', { active: section === 'spots' }]" @click="switchSection('spots')"><span>▦</span> 景点资源 <small>{{ counts.all }}</small></button><button :class="['nav-item', { active: section === 'taxonomy' }]" @click="switchSection('taxonomy')"><span>⌘</span> 分类与标签</button><button :class="['nav-item', { active: section === 'users' }]" @click="switchSection('users')"><span>♧</span> 用户管理</button><button :class="['nav-item', { active: section === 'content' }]" @click="switchSection('content')"><span>▤</span> 资讯与活动</button><button :class="['nav-item', { active: section === 'tickets' }]" @click="switchSection('tickets')"><span>▣</span> 门票与库存</button><button :class="['nav-item', { active: section === 'hotels' }]" @click="switchSection('hotels')"><span>⌂</span> 酒店住宿</button><button :class="['nav-item', { active: section === 'orders' }]" @click="switchSection('orders')"><span>☷</span> 预订订单</button><button :class="['nav-item', { active: section === 'community' }]" @click="switchSection('community')"><span>✎</span> 内容审核</button><button :class="['nav-item', { active: section === 'stats' }]" @click="switchSection('stats')"><span>◷</span> 数据看板</button><button :class="['nav-item', { active: section === 'logs' }]" @click="switchSection('logs')"><span>≡</span> 操作日志</button><div class="sidebar-note"><span class="tiny-dot"></span> 资源与演示预订<p>从一处风景，<br>开启一段福建旅程。</p><div class="mountain-lines"></div></div><div class="sidebar-foot">FUJIAN TOURISM<br><span>DESIGN & DEVELOPMENT · 2026</span></div></aside>
    <div class="main-shell"><header class="topbar"><span>文旅平台 <span class="divider">/</span> {{ title }}</span><div class="top-actions"><span class="environment"><i></i> 本地开发</span><span class="avatar">{{ profile.displayName.slice(0,1) }}</span><span>{{ profile.displayName }}</span><button class="text-button" @click="openPassword">修改密码</button><button class="text-button" @click="signOut">退出</button></div></header>
      <main class="content"><div class="page-heading"><div><div class="eyebrow">{{ section === 'stats' ? 'TRAVEL ANALYTICS' : section === 'logs' ? 'OPERATION AUDIT' : section === 'community' ? 'CONTENT MODERATION' : section === 'users' ? 'VISITOR MANAGEMENT' : section === 'spots' ? 'DESTINATION MANAGEMENT' : 'CONTENT ORGANIZATION' }}</div><h1>{{ title }}<span class="title-dot">.</span></h1><p>{{ section === 'stats' ? '用可复算的数据，了解平台的访问与演示预订。' : section === 'logs' ? '检索管理操作，追溯内容与业务状态的变化。' : section === 'tickets' ? '维护演示票种与逐日库存，清晰呈现每一次预订。' : section === 'hotels' ? '维护酒店房型与逐晚房量，安排一段福建旅居。' : section === 'orders' ? '查看演示订单快照，追踪每一次状态变化。' : section === 'community' ? '先审后发，让每一段旅程分享都经得起阅读。' : section === 'content' ? '从文旅资讯到城市活动，发现福建的更多可能。' : section === 'users' ? '查看游客资料，妥善管理账号使用状态。' : section === 'spots' ? '整理福建山海与人文，让每一次出发都有迹可循。' : '以清晰的分类和标签，连接每一处风景。' }}</p></div><el-button plain @click="showGuide">↗ 小程序预览</el-button></div>
        <template v-if="section === 'spots'"><section class="metrics"><article v-for="metric in [{key:'all',label:'全部景点',note:'已录入资源'},{key:'published',label:'已发布',note:'小程序公开可见'},{key:'draft',label:'草稿',note:'待完善与发布'},{key:'hidden',label:'已下架',note:'保留维护记录'}]" :key="metric.key"><div class="metric-top">{{ metric.label }}<i :class="metric.key"></i></div><strong>{{ counts[metric.key] }}</strong><small>{{ metric.note }}</small></article></section>
        <section class="resource-panel"><div class="panel-heading"><div><h2>景点目录</h2><span>管理资源内容、图片与展示状态</span></div><el-button type="primary" @click="edit()">＋ 新建景点</el-button></div><div class="filters"><el-input v-model="filters.keyword" aria-label="搜索景点" placeholder="搜索景点名称或简介" clearable @keyup.enter="search" @clear="search" /><el-select v-model="filters.city" placeholder="全部城市" clearable @change="search"><el-option v-for="city in cities" :key="city" :label="city" :value="city" /></el-select><el-select v-model="filters.categoryId" placeholder="全部分类" clearable @change="search"><el-option v-for="category in categories" :key="category.id" :label="category.name" :value="category.id" /></el-select><el-select v-model="filters.status" placeholder="全部状态" clearable @change="search"><el-option v-for="(label,key) in labels" :key="key" :label="label" :value="key" /></el-select><el-button @click="search">查询</el-button><button class="text-button" @click="clear">重置</button></div>
        <div ref="spotList" :class="['catalog-list', { 'catalog-list--cards': useSpotCards }]">
          <el-table v-if="!useSpotCards" :data="rows" height="100%" v-loading="loading" empty-text="还没有景点，点击“新建景点”开始整理。"><el-table-column label="景点信息" min-width="300"><template #default="{row}"><div class="spot-cell"><img :src="row.coverUrl" alt="景点封面" @error="event => event.target.style.visibility='hidden'"><div><strong>{{ row.name }}</strong><span>{{ row.summary }}</span></div></div></template></el-table-column><el-table-column prop="city" label="所在城市" width="110" /><el-table-column prop="categoryName" label="资源分类" width="130" show-overflow-tooltip /><el-table-column label="状态" width="110"><template #default="{row}"><span :class="['status',row.status]"><i></i>{{ labels[row.status] }}</span></template></el-table-column><el-table-column label="最后更新" min-width="160"><template #default="{row}">{{ row.updatedAt?.slice(0,16).replace('T',' ') }}</template></el-table-column><el-table-column label="操作" width="150" fixed="right"><template #default="{row}"><div class="row-actions"><button class="row-action" @click="edit(row)">编辑</button><button :class="['row-action', { danger: row.status === 'PUBLISHED' }]" @click="changeStatus(row)">{{ row.status === 'PUBLISHED' ? '下架' : '发布' }}</button></div></template></el-table-column></el-table>
          <div v-else class="spot-cards" v-loading="loading">
            <article v-for="row in rows" :key="row.id" class="spot-card">
              <div class="spot-card-heading"><img :src="row.coverUrl" alt="景点封面" @error="event => event.target.style.visibility='hidden'"><strong>{{ row.name }}</strong><span :class="['status',row.status]"><i></i>{{ labels[row.status] }}</span></div>
              <p class="spot-card-summary">{{ row.summary }}</p>
              <dl class="spot-card-meta"><div><dt>所在城市</dt><dd>{{ row.city }}</dd></div><div><dt>资源分类</dt><dd>{{ row.categoryName }}</dd></div><div class="spot-card-updated"><dt>最后更新</dt><dd>{{ row.updatedAt?.slice(0,16).replace('T',' ') }}</dd></div></dl>
              <div class="row-actions"><button class="row-action" @click="edit(row)">编辑</button><button :class="['row-action', { danger: row.status === 'PUBLISHED' }]" @click="changeStatus(row)">{{ row.status === 'PUBLISHED' ? '下架' : '发布' }}</button></div>
            </article>
            <div v-if="!loading && !rows.length" class="catalog-empty">还没有景点，点击“新建景点”开始整理。</div>
          </div>
        </div><div class="pagination"><span>共 {{ total }} 条资源 · 每页 10 条</span><el-pagination v-model:current-page="page" :page-size="10" :total="total" layout="prev, pager, next" @current-change="load" /></div></section><p class="bottom-note">内容发布前，请核对地址、开放说明与图片来源。演示预订不产生真实门票或扣款。</p></template>
        <TaxonomyPanel v-else-if="section === 'taxonomy'" :compact="compactLayout" @changed="dictionaries" />
        <UsersPanel v-else-if="section === 'users'" :compact="compactLayout" />
        <ContentPanel v-else-if="section === 'content'" :compact="compactLayout" />
        <HotelsPanel v-else-if="section === 'hotels'" :compact="compactLayout"/><TicketsPanel v-else-if="section === 'tickets'" :compact="compactLayout" />
        <OrdersPanel v-else-if="section === 'orders'" :compact="compactLayout" />
        <CommunityPanel v-else-if="section === 'community'" :compact="compactLayout" />
        <StatsPanel v-else-if="section === 'stats'" />
        <OperationLogsPanel v-else-if="section === 'logs'" :compact="compactLayout" />
      </main><footer class="workspace-footer"><span>山海闽行 · 福建文旅平台</span><span>让风景与旅人相遇</span></footer>
    </div>
    <el-drawer v-model="drawer" :title="editingId ? '编辑景点' : '新建景点'" size="min(760px, 100vw)" :close-on-click-modal="false" destroy-on-close><p class="drawer-intro">先完善资源资料，再发布到小程序。新景点默认保存为草稿。</p><el-form ref="formRef" :model="form" :rules="rules" label-position="top" @submit.prevent="save"><div class="form-section-label">01 / 基本信息</div><el-form-item label="景点名称" prop="name"><el-input v-model="form.name" maxlength="100" show-word-limit placeholder="输入完整的景点名称" /></el-form-item><div class="form-grid"><el-form-item label="所在城市" prop="city"><el-select v-model="form.city"><el-option v-for="city in cities" :key="city" :value="city" :label="city" /></el-select></el-form-item><el-form-item label="景点分类" prop="categoryId"><el-select v-model="form.categoryId" placeholder="选择分类"><el-option v-for="category in categories" :key="category.id" :value="category.id" :label="category.name" :disabled="category.status !== 'ENABLED'" /></el-select></el-form-item></div><el-form-item label="特色标签"><el-select v-model="form.tagIds" multiple placeholder="选择与景点相符的标签（最多10个）" :multiple-limit="10"><el-option v-for="tag in tags" :key="tag.id" :value="tag.id" :label="tag.name" :disabled="tag.status !== 'ENABLED'" /></el-select></el-form-item><el-form-item label="详细地址" prop="address"><el-input v-model="form.address" maxlength="255" placeholder="填写具体街道和地点" /></el-form-item><div class="form-grid"><el-form-item label="纬度（GCJ02）" prop="latitude"><el-input-number v-model="form.latitude" :min="-90" :max="90" :precision="6" :controls="false" /></el-form-item><el-form-item label="经度（GCJ02）" prop="longitude"><el-input-number v-model="form.longitude" :min="-180" :max="180" :precision="6" :controls="false" /></el-form-item></div><div class="form-section-label">02 / 图片与介绍</div><el-form-item label="封面图片" prop="coverAssetId"><el-upload :show-file-list="false" accept="image/png,image/jpeg,image/webp" :http-request="options => uploadFile(options)" class="cover-upload"><img v-if="coverPreview" :src="coverPreview" alt="封面预览"><div v-else class="upload-placeholder"><span>＋</span>上传景点封面<small>JPEG / PNG / 静态WebP · 不超过5MB</small></div></el-upload><el-input v-model="form.coverAssetId" class="asset-field" aria-label="封面文件编号" readonly /></el-form-item><el-form-item label="景点相册（选填，最多9张）"><div class="gallery-editor"><div v-for="(url,index) in galleryPreviews" :key="form.galleryAssetIds[index]" class="gallery-thumb"><img :src="url" alt="相册图片"><button type="button" aria-label="移除此图片" @click="form.galleryAssetIds.splice(index,1); galleryPreviews.splice(index,1)">×</button></div><el-upload v-if="form.galleryAssetIds.length < 9" :show-file-list="false" accept="image/png,image/jpeg,image/webp" :http-request="options => uploadFile(options,true)"><el-button>＋ 添加图片</el-button></el-upload></div></el-form-item><el-form-item label="列表简介" prop="summary"><el-input v-model="form.summary" type="textarea" :rows="2" maxlength="500" show-word-limit placeholder="用简短文字概括景点特色" /></el-form-item><el-form-item label="景点介绍" prop="description"><el-input v-model="form.description" type="textarea" :rows="6" maxlength="30000" placeholder="介绍景点的人文、自然特色与游览体验" /></el-form-item><el-form-item label="开放说明" prop="openHours"><el-input v-model="form.openHours" maxlength="255" placeholder="请填写已核对的信息，演示数据需明确标注" /></el-form-item><el-form-item label="周边美食（选填）"><el-input v-model="form.foodIntro" type="textarea" :rows="2" maxlength="5000" /></el-form-item></el-form><template v-if="editingId"><div class="form-section-label">03 / 讲解音频</div><AudioManager :spot-id="String(editingId)" /></template><template #footer><div class="drawer-footer"><span>保存不会自动发布新景点</span><el-button @click="drawer=false">取消</el-button><el-button type="primary" :loading="saving" @click="save">保存{{ editingId ? '修改' : '草稿' }}</el-button></div></template></el-drawer>
    <el-dialog v-model="passwordOpen" title="修改密码" width="min(440px,94vw)" :close-on-click-modal="!passwordSaving" :close-on-press-escape="!passwordSaving" :show-close="!passwordSaving" @closed="resetPasswordForm">
      <p class="password-notice">修改成功后，当前账号的所有登录会话都会退出。</p>
      <el-alert v-if="passwordError" :title="passwordError" type="error" :closable="false" show-icon class="password-error" />
      <el-form ref="passwordFormRef" :model="passwordForm" :rules="passwordRules" label-position="top" :disabled="passwordSaving" @submit.prevent="changePassword">
        <el-form-item label="原密码" prop="oldPassword"><el-input v-model="passwordForm.oldPassword" type="password" autocomplete="current-password" show-password maxlength="72" placeholder="请输入原密码" /></el-form-item>
        <el-form-item label="新密码" prop="newPassword"><el-input v-model="passwordForm.newPassword" type="password" autocomplete="new-password" show-password maxlength="72" placeholder="至少8个字符，包含字母和数字" /></el-form-item>
        <el-form-item label="确认新密码" prop="confirmPassword"><el-input v-model="passwordForm.confirmPassword" type="password" autocomplete="new-password" show-password maxlength="72" placeholder="请再次输入新密码" @keyup.enter="changePassword" /></el-form-item>
      </el-form>
      <template #footer><el-button :disabled="passwordSaving" @click="passwordOpen=false">取消</el-button><el-button type="primary" :loading="passwordSaving" @click="changePassword">确认修改</el-button></template>
    </el-dialog>
  </div>
</template>
