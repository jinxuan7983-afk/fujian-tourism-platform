<script setup>
import { ElAlert, ElDialog, ElInputNumber, ElOption, ElSelect } from './workspaceElements'
import { ref, reactive, onBeforeUnmount, computed } from 'vue'
import { request } from './api'
import { bookingError } from './booking'
import AssetImages from './AssetImages.vue'
const props = defineProps({ hotel: { type: Object, required: true }, room: Object })
const emit = defineEmits(['close', 'saved'])
const form = reactive({ name: props.room?.name || '', bedDescription: props.room?.bedDescription || '', maxGuests: props.room?.maxGuests || 2, facilities: props.room?.facilities || '', status: props.room?.status || 'ENABLED' })
const images = ref(props.room?.coverAssetId ? [{ id: props.room.coverAssetId, url: props.room.coverUrl }] : [])
const saving = ref(false), uploading = ref(false), error = ref(''), locked = computed(() => saving.value || uploading.value)
let alive = true
async function save() {
  if (locked.value) return
  if (!form.name.trim() || !form.bedDescription.trim() || !form.facilities.trim() || !Number.isInteger(form.maxGuests)) { error.value = '请完整填写房型名称、床型、入住人数与设施'; return }
  saving.value = true; error.value = ''
  try { await request('/admin/room-types' + (props.room ? '/' + props.room.id : ''), { method: props.room ? 'PUT' : 'POST', body: { ...form, hotelId: props.hotel.id, coverAssetId: images.value[0]?.id || null, ...(props.room ? { version: props.room.version } : {}) } }); if (alive) emit('saved') }
  catch (e) { if (alive) error.value = bookingError(e) }
  finally { if (alive) saving.value = false }
}
onBeforeUnmount(() => { alive = false })
</script>
<template>
  <el-dialog :model-value="true" :title="`${room ? '编辑' : '新增'}房型 · ${hotel.name}`" width="min(660px,96vw)" :close-on-click-modal="false" :show-close="!locked" :close-on-press-escape="!locked" @close="emit('close')"><el-alert v-if="error" :title="error" type="error" :closable="false"/><el-form label-position="top" @submit.prevent="save"><el-form-item label="房型名称" required><el-input v-model="form.name" maxlength="64" :disabled="locked"/></el-form-item><el-form-item label="床型说明" required><el-input v-model="form.bedDescription" maxlength="100" :disabled="locked"/></el-form-item><el-form-item label="每间最多入住人数" required><el-input-number v-model="form.maxGuests" :min="1" :max="20" :precision="0" :disabled="locked"/></el-form-item><el-form-item label="设施说明" required><el-input v-model="form.facilities" type="textarea" maxlength="500" :rows="3" :disabled="locked"/></el-form-item><el-form-item label="房型状态"><el-select v-model="form.status" :disabled="locked"><el-option label="启用" value="ENABLED"/><el-option label="停用" value="DISABLED"/></el-select></el-form-item><el-form-item label="房型图片（可选）"><AssetImages v-model="images" label="上传房型图片" :disabled="saving" @busy="uploading = $event"/></el-form-item></el-form><p class="room-hint">价格按每个住宿日期维护。已有订单的房型保持所属酒店，停用后历史订单仍按快照处理。</p><template #footer><el-button :disabled="locked" @click="emit('close')">取消</el-button><el-button type="primary" :loading="saving" :disabled="locked" @click="save">保存房型</el-button></template></el-dialog>
</template>
<style scoped>.room-hint{font-size:12px;color:#87977f;line-height:1.8}.el-form{margin-top:14px}.el-form :deep(.el-select){width:100%}</style>
