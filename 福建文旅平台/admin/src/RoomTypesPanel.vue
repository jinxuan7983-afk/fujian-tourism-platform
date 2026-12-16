<script setup>
import { ElAlert, ElDialog, ElOption, ElPagination, ElSelect } from './workspaceElements'
import { ElTag } from 'element-plus/es/components/tag/index'
import 'element-plus/es/components/tag/style/css'
import { ref, reactive, onMounted, onBeforeUnmount } from 'vue'
import { toQuery } from './api/query'
import { request } from './api'
import { bookingError } from './booking'
import RoomEditor from './RoomEditor.vue'
import InventoryCalendar from './InventoryCalendar.vue'
const props = defineProps({ hotel: { type: Object, required: true } })
const emit = defineEmits(['close'])
const rows = ref([]), total = ref(0), page = ref(1), status = ref(''), loading = ref(false), error = ref(''), editor = ref(null), calendar = ref(null)
let sequence = 0, alive = true
async function load() { const current = ++sequence; loading.value = true; error.value = ''; try { const data = await request('/admin/room-types?' + toQuery({ hotelId: props.hotel.id, page: page.value, size: 10, status: status.value })); if (alive && current === sequence) { rows.value = data.items; total.value = data.total } } catch (e) { if (alive && current === sequence) error.value = bookingError(e) } finally { if (alive && current === sequence) loading.value = false } }
function search() { page.value = 1; load() }
function saved() { editor.value = null; load() }
onMounted(load); onBeforeUnmount(() => { alive = false; ++sequence })
</script>
<template>
  <el-dialog :model-value="true" :title="`${hotel.name} · 房型与房量`" width="min(980px,96vw)" :close-on-click-modal="false" :close-on-press-escape="!editor && !calendar" :show-close="!editor && !calendar" @close="emit('close')"><div class="rooms-tools"><el-select v-model="status" clearable placeholder="全部房型状态" aria-label="房型状态筛选" @change="search"><el-option label="启用" value="ENABLED"/><el-option label="停用" value="DISABLED"/></el-select><el-button :loading="loading" @click="load">刷新房型</el-button><el-button type="primary" @click="editor = {}">新增房型</el-button></div><el-alert v-if="error" :title="error" type="error" :closable="false"/><div v-loading="loading" class="rooms-list"><article v-for="room in rows" :key="room.id" class="room-card"><div><strong>{{ room.name }}</strong><el-tag :type="room.status === 'ENABLED' ? 'success' : 'info'">{{ room.status === 'ENABLED' ? '启用' : '停用' }}</el-tag></div><p>{{ room.bedDescription }} · 每间最多{{ room.maxGuests }}人</p><p>{{ room.facilities }}</p><div class="room-actions"><el-button @click="editor = room">编辑房型</el-button><el-button type="primary" plain @click="calendar = room">逐夜房量</el-button></div></article><div v-if="!loading && !rows.length" class="catalog-empty">暂无房型，请先新增演示房型</div></div><div class="rooms-pagination"><span>共 {{ total }} 个房型</span><el-pagination v-model:current-page="page" :page-size="10" :total="total" layout="prev, pager, next" :pager-count="5" @current-change="load"/></div><RoomEditor v-if="editor" :hotel="hotel" :room="editor.id ? editor : undefined" @close="editor = null" @saved="saved"/><InventoryCalendar v-if="calendar" :product="calendar" kind="room-types" @close="calendar = null"/></el-dialog>
</template>
<style scoped>
.rooms-tools{display:flex;flex-wrap:wrap;gap:12px;margin-bottom:18px}.rooms-tools :deep(.el-select){width:180px;max-width:100%}.rooms-tools :deep(.el-button){margin-left:0}.rooms-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;min-height:100px;max-height:58vh;overflow:auto}.room-card{border:1px solid #e4ebe0;border-radius:12px;padding:18px;min-width:0}.room-card>div:first-child{display:flex;justify-content:space-between;gap:12px}.room-card strong,.room-card p{overflow-wrap:anywhere}.room-card p{font-size:12px;color:#81927a;line-height:1.8}.room-actions{display:flex;flex-wrap:wrap;gap:10px}.room-actions :deep(.el-button){margin-left:0}.rooms-pagination{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:18px;font-size:12px;color:#81927a}@media(max-width:650px){.rooms-list{grid-template-columns:minmax(0,1fr)}.rooms-tools :deep(.el-select){width:100%}}
</style>
