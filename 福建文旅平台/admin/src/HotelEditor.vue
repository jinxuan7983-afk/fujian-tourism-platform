<script setup>
import { ElAlert, ElDialog, ElInputNumber, ElOption, ElSelect } from './workspaceElements'
import { ref, reactive, onMounted, onBeforeUnmount, computed } from 'vue'
import { toQuery } from './api/query'
import { request } from './api'
import { bookingError } from './booking'
import AssetImages from './AssetImages.vue'
import CoordinatePicker from './CoordinatePicker.vue'
const props = defineProps({ hotelId: String })
const emit = defineEmits(['close', 'saved'])
const form = reactive({ name: '', city: '福州', scenicId: '', address: '', latitude: undefined, longitude: undefined, description: '' })
const cover = ref([]), gallery = ref([]), spots = ref([]), loading = ref(false), saving = ref(false), coverBusy = ref(false), galleryBusy = ref(false), error = ref('')
const locked = computed(() => saving.value || coverBusy.value || galleryBusy.value)
const cities = ['福州','厦门','泉州','漳州','莆田','三明','南平','龙岩','宁德']
let alive = true, searchSequence = 0
async function findSpots(keyword = '') { const current = ++searchSequence; try { const data = await request('/admin/spots?' + toQuery({ keyword, size: 50 })); if (alive && current === searchSequence) spots.value = data.items } catch (e) { if (alive) error.value = bookingError(e) } }
async function load() {
  loading.value = true
  try {
    await findSpots()
    if (props.hotelId) {
      const hotel = await request('/admin/hotels/' + props.hotelId); if (!alive) return
      for (const field of Object.keys(form)) form[field] = hotel[field] ?? ''
      form.version = hotel.version; form.latitude = Number(hotel.latitude); form.longitude = Number(hotel.longitude)
      cover.value = [{ id: hotel.coverAssetId, url: hotel.coverUrl }]; gallery.value = hotel.galleryAssetIds.map((id,index) => ({ id, url: hotel.galleryUrls[index] }))
      if (hotel.scenicId && !spots.value.some(spot => spot.id === hotel.scenicId)) { const spot = await request('/admin/spots/' + hotel.scenicId); if (alive) spots.value.push(spot) }
    }
  } catch (e) { if (alive) error.value = bookingError(e) }
  finally { if (alive) loading.value = false }
}
async function save() {
  if (locked.value || loading.value) return
  if (['name','city','address','description'].some(field => !form[field].trim()) || !Number.isFinite(form.latitude) || !Number.isFinite(form.longitude) || !cover.value.length) { error.value = '请完整填写酒店名称、地址、坐标、介绍并上传封面'; return }
  saving.value = true; error.value = ''
  try {
    const body = { ...form, scenicId: form.scenicId || null, coverAssetId: cover.value[0].id, galleryAssetIds: gallery.value.map(image => image.id) }
    await request('/admin/hotels' + (props.hotelId ? '/' + props.hotelId : ''), { method: props.hotelId ? 'PUT' : 'POST', body })
    if (alive) emit('saved')
  } catch (e) { if (alive) error.value = bookingError(e) + (e.code === 'VERSION_CONFLICT' ? '；当前输入已保留，请关闭后重新打开核对。' : '') }
  finally { if (alive) saving.value = false }
}
onMounted(load); onBeforeUnmount(() => { alive = false; ++searchSequence })
</script>
<template>
  <el-dialog :model-value="true" :title="hotelId ? '编辑酒店' : '新增酒店草稿'" width="min(820px,96vw)" :close-on-click-modal="false" :show-close="!locked" :close-on-press-escape="!locked" @close="emit('close')"><el-alert v-if="error" :title="error" type="error" :closable="false"/><el-form v-loading="loading" label-position="top" class="hotel-form" @submit.prevent="save"><el-form-item label="酒店名称" required><el-input v-model="form.name" maxlength="100" :disabled="locked"/></el-form-item><el-form-item label="城市" required><el-select v-model="form.city" :disabled="locked"><el-option v-for="city in cities" :key="city" :label="city" :value="city"/></el-select></el-form-item><el-form-item label="关联景点（可选）"><el-select v-model="form.scenicId" filterable remote clearable :remote-method="findSpots" :disabled="locked" placeholder="搜索关联景点"><el-option v-for="spot in spots" :key="spot.id" :label="spot.name" :value="spot.id"/></el-select></el-form-item><el-form-item label="详细地址" required><el-input v-model="form.address" maxlength="255" :disabled="locked"/></el-form-item><el-form-item label="纬度（GCJ02）" required><el-input-number v-model="form.latitude" :min="-90" :max="90" :precision="6" :controls="false" :disabled="locked"/></el-form-item><el-form-item label="经度（GCJ02）" required><el-input-number v-model="form.longitude" :min="-180" :max="180" :precision="6" :controls="false" :disabled="locked"/></el-form-item><CoordinatePicker :latitude="form.latitude" :longitude="form.longitude" :city="form.city" :disabled="locked || loading" @confirm="point => Object.assign(form, point)" /><el-form-item label="酒店介绍" required class="wide"><el-input v-model="form.description" type="textarea" :rows="5" maxlength="10000" show-word-limit :disabled="locked"/></el-form-item><el-form-item label="酒店封面" required class="wide"><AssetImages v-model="cover" label="上传酒店封面" :disabled="saving" @busy="coverBusy = $event"/></el-form-item><el-form-item label="酒店相册" class="wide"><AssetImages v-model="gallery" label="上传酒店相册" :max="9" :disabled="saving" @busy="galleryBusy = $event"/></el-form-item></el-form><p class="hotel-hint">新增后先保存草稿，再发布。下架酒店会停止新预订，已有订单按预订快照处理。</p><template #footer><el-button :disabled="locked" @click="emit('close')">取消</el-button><el-button type="primary" :loading="saving" :disabled="loading || locked" @click="save">保存酒店</el-button></template></el-dialog>
</template>
<style scoped>
.hotel-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 20px;margin-top:14px}.hotel-form .wide{grid-column:1/-1}.hotel-form :deep(.el-select),.hotel-form :deep(.el-input-number){width:100%}.hotel-form :deep(.el-form-item){min-width:0}.hotel-hint{font-size:12px;color:#87977f;line-height:1.8}@media(max-width:600px){.hotel-form{grid-template-columns:minmax(0,1fr)}}
</style>
