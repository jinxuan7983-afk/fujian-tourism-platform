<script setup>
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { ElAlert, ElDialog, ElInputNumber, ElOption, ElPagination, ElSelect, ElUpload } from './workspaceElements'
import { ElTag } from 'element-plus/es/components/tag/index'
import 'element-plus/es/components/tag/style/css'
import { ref, reactive, onMounted, onBeforeUnmount } from 'vue'
import { toQuery } from './api/query'
import { request } from './api'
import { bookingError } from './booking'

const props = defineProps({ spotId: { type: String, required: true } })
const rows = ref([]), total = ref(0), page = ref(1), status = ref(''), loading = ref(false), error = ref('')
const editor = ref(null), formRef = ref(), saving = ref(false), uploading = ref(false)
let sequence = 0, alive = true

const clock = seconds => {
  const value = Math.max(0, Math.round(Number(seconds) || 0))
  return Math.floor(value / 60) + ':' + String(value % 60).padStart(2, '0')
}
const size = bytes => bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + ' MB' : Math.round(bytes / 1024) + ' KB'

async function load() {
  if (!props.spotId) return
  const current = ++sequence
  loading.value = true; error.value = ''
  try {
    const data = await request('/admin/spots/' + props.spotId + '/audios?' + toQuery({ page: page.value, size: 10, status: status.value }))
    if (alive && current === sequence) { rows.value = data.items; total.value = data.total }
  } catch (e) { if (alive && current === sequence) error.value = bookingError(e) }
  finally { if (alive && current === sequence) loading.value = false }
}
function search() { page.value = 1; load() }
function openNew() { editor.value = reactive({ id: '', assetId: '', title: '', transcript: '', sortOrder: 0, status: 'ENABLED', durationSeconds: 0, mimeType: '' }) }
function openEdit(row) { editor.value = reactive({ id: row.id, assetId: row.assetId, title: row.title, transcript: row.transcript, sortOrder: row.sortOrder, status: row.status, version: row.version, durationSeconds: row.durationSeconds, mimeType: row.mimeType }) }

async function pickAudio(options) {
  const file = options.file
  if (!file) return
  if (file.size > 20 * 1024 * 1024) { ElMessage.error('音频文件不能超过 20MB'); return }
  if (!/\.(mp3|m4a)$/i.test(file.name || '')) { ElMessage.error('请选择 MP3 或 M4A 文件'); return }
  uploading.value = true
  try {
    const body = new FormData(); body.append('file', file); body.append('purpose', 'AUDIO')
    const asset = await request('/assets', { method: 'POST', body })
    if (!editor.value) openNew()
    editor.value.assetId = asset.id
    editor.value.durationSeconds = asset.durationSeconds
    editor.value.mimeType = asset.mimeType
    if (!editor.value.title) editor.value.title = String(file.name).replace(/\.(mp3|m4a)$/i, '').slice(0, 100)
    ElMessage.success(`音频已上传，时长 ${clock(asset.durationSeconds)}，请补充标题与文字稿后保存`)
  } catch (e) { ElMessage.error(bookingError(e)) }
  finally { uploading.value = false; options.onError?.() }
}

async function save() {
  if (!editor.value) return
  try { await formRef.value?.validate() } catch (e) { return }
  saving.value = true
  try {
    const body = { assetId: editor.value.assetId, title: editor.value.title, transcript: editor.value.transcript, sortOrder: Number(editor.value.sortOrder) || 0, status: editor.value.status }
    if (editor.value.id) { body.version = editor.value.version; await request('/admin/audios/' + editor.value.id, { method: 'PUT', body }); ElMessage.success('讲解已更新') }
    else { await request('/admin/spots/' + props.spotId + '/audios', { method: 'POST', body }); ElMessage.success('讲解已添加') }
    editor.value = null; search()
  } catch (e) { ElMessage.error(bookingError(e)) }
  finally { saving.value = false }
}

async function toggle(row) {
  const next = row.status === 'ENABLED' ? 'DISABLED' : 'ENABLED'
  try {
    if (next === 'DISABLED') await ElMessageBox.confirm('停用后小程序立即不再提供这条讲解，已发布的景点仍可浏览。', '停用讲解', { confirmButtonText: '确认停用', cancelButtonText: '取消' })
    await request('/admin/audios/' + row.id, { method: 'PUT', body: { assetId: row.assetId, title: row.title, transcript: row.transcript, sortOrder: row.sortOrder, status: next, version: row.version } })
    ElMessage.success(next === 'ENABLED' ? '讲解已启用' : '讲解已停用'); load()
  } catch (e) { if (e !== 'cancel' && e !== 'close') ElMessage.error(bookingError(e)) }
}

const rules = { title: [{ required: true, message: '请填写讲解标题', trigger: 'blur' }], transcript: [{ required: true, message: '请填写讲解文字稿', trigger: 'blur' }] }
onMounted(load)
onBeforeUnmount(() => { alive = false; ++sequence })
</script>

<template>
  <div class="audio-manager">
    <div class="audio-tools">
      <div class="audio-caption">上传后由管理员填写标题与文字稿，时长取文件本身信息；停用或景点下架后小程序不再提供。</div>
      <el-select v-model="status" clearable placeholder="全部状态" aria-label="讲解状态筛选" @change="search"><el-option label="启用" value="ENABLED" /><el-option label="停用" value="DISABLED" /></el-select>
      <el-upload :show-file-list="false" accept="audio/mpeg,audio/mp4,.mp3,.m4a" :http-request="pickAudio"><el-button :loading="uploading" type="primary" plain>＋ 上传音频</el-button></el-upload>
    </div>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <div v-loading="loading" class="audio-list">
      <article v-for="row in rows" :key="row.id" class="audio-card">
        <div class="audio-head"><strong>{{ row.title }}</strong><el-tag :type="row.status === 'ENABLED' ? 'success' : 'info'" size="small">{{ row.status === 'ENABLED' ? '启用' : '停用' }}</el-tag></div>
        <p class="audio-meta">{{ clock(row.durationSeconds) }} · {{ row.mimeType === 'audio/mp4' ? 'M4A' : 'MP3' }} · {{ size(row.sizeBytes) }} · 排序 {{ row.sortOrder }}</p>
        <p class="audio-transcript">{{ row.transcript }}</p>
        <div class="audio-actions"><el-button size="small" @click="openEdit(row)">编辑</el-button><el-button size="small" :type="row.status === 'ENABLED' ? 'warning' : 'success'" plain @click="toggle(row)">{{ row.status === 'ENABLED' ? '停用' : '启用' }}</el-button></div>
      </article>
      <div v-if="!loading && !rows.length" class="catalog-empty">还没有讲解音频，上传 MP3 或 M4A 后添加第一条讲解。</div>
    </div>
    <div class="audio-pagination"><span>共 {{ total }} 条讲解</span><el-pagination v-model:current-page="page" :page-size="10" :total="total" layout="prev, pager, next" :pager-count="5" @current-change="load" /></div>

    <el-dialog v-model="editor" :title="editor?.id ? '编辑讲解' : '新增讲解'" width="min(620px, 96vw)" :close-on-click-modal="false" append-to-body>
      <el-form v-if="editor" ref="formRef" :model="editor" :rules="rules" label-position="top" @submit.prevent="save">
        <el-form-item label="音频文件">
          <div class="audio-file"><span v-if="editor.assetId">已选音频 · {{ clock(editor.durationSeconds) }} · {{ editor.mimeType === 'audio/mp4' ? 'M4A' : 'MP3' }}</span><span v-else>尚未选择音频</span><el-upload :show-file-list="false" accept="audio/mpeg,audio/mp4,.mp3,.m4a" :http-request="pickAudio"><el-button :loading="uploading" size="small">{{ editor.assetId ? '替换音频' : '选择音频' }}</el-button></el-upload></div>
        </el-form-item>
        <el-form-item label="讲解标题" prop="title"><el-input v-model="editor.title" maxlength="100" show-word-limit placeholder="例如：三坊七巷·衣锦坊的来历" /></el-form-item>
        <el-form-item label="讲解文字稿" prop="transcript"><el-input v-model="editor.transcript" type="textarea" :rows="6" maxlength="20000" show-word-limit placeholder="与音频内容一致的文字稿，便于无障碍阅读与检索" /></el-form-item>
        <div class="audio-form-row"><el-form-item label="排序（越小越靠前）"><el-input-number v-model="editor.sortOrder" :min="-9999" :max="9999" :controls="false" /></el-form-item><el-form-item label="状态"><el-select v-model="editor.status"><el-option label="启用" value="ENABLED" /><el-option label="停用" value="DISABLED" /></el-select></el-form-item></div>
      </el-form>
      <template #footer><el-button @click="editor = null">取消</el-button><el-button type="primary" :loading="saving" @click="save">保存讲解</el-button></template>
    </el-dialog>
  </div>
</template>

<style scoped>
.audio-manager{margin-top:6px}
.audio-tools{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:14px}
.audio-caption{flex:1 1 260px;min-width:0;font-size:12px;line-height:1.8;color:#7d8f72}
.audio-tools :deep(.el-select){width:150px;max-width:100%}
.audio-tools :deep(.el-button){margin-left:0}
.audio-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;min-height:80px;max-height:44vh;overflow:auto}
.audio-card{border:1px solid #e4ebe0;border-radius:12px;padding:14px;min-width:0}
.audio-head{display:flex;justify-content:space-between;gap:10px;align-items:flex-start}
.audio-head strong{overflow-wrap:anywhere}
.audio-meta{margin-top:6px;font-size:12px;color:#81927a}
.audio-transcript{margin-top:6px;font-size:12px;line-height:1.8;color:#6f8066;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.audio-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.audio-actions :deep(.el-button){margin-left:0}
.audio-pagination{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:14px;font-size:12px;color:#81927a}
.audio-file{display:flex;flex-wrap:wrap;gap:12px;align-items:center;font-size:13px;color:#6f8066}
.audio-form-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
@media(max-width:650px){.audio-list{grid-template-columns:minmax(0,1fr)}.audio-form-row{grid-template-columns:minmax(0,1fr)}.audio-tools :deep(.el-select){width:100%}}
</style>
