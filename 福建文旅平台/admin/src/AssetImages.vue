<script setup>
import { ref, onBeforeUnmount } from 'vue'
import { request } from './api'
import { bookingError } from './booking'
const props = defineProps({ modelValue: { type: Array, default: () => [] }, max: { type: Number, default: 1 }, label: { type: String, required: true }, disabled: Boolean })
const emit = defineEmits(['update:modelValue', 'busy'])
const busy = ref(false), error = ref('')
let alive = true
async function upload(event) {
  const input = event.target, files = [...input.files]
  if (!files.length || busy.value) return
  if (files.length + props.modelValue.length > props.max) { error.value = `最多选择${props.max}张图片`; input.value = ''; return }
  if (files.some(file => file.size > 5 * 1024 * 1024)) { error.value = '每张图片不能超过5MB'; input.value = ''; return }
  busy.value = true; emit('busy', true); error.value = ''
  let images = [...props.modelValue]
  try {
    for (const file of files) {
      const data = new FormData(); data.append('purpose', 'RESOURCE_IMAGE'); data.append('file', file)
      const asset = await request('/assets', { method: 'POST', body: data })
      if (!alive) return
      images = [...images, { id: asset.id, url: asset.previewUrl }]; emit('update:modelValue', images)
    }
  } catch (e) { if (alive) error.value = bookingError(e) }
  finally { if (alive) { busy.value = false; emit('busy', false); input.value = '' } }
}
function remove(index) { emit('update:modelValue', props.modelValue.filter((_image, position) => position !== index)) }
onBeforeUnmount(() => { alive = false })
</script>
<template>
  <div class="asset-images"><div class="asset-preview"><article v-for="(image,index) in modelValue" :key="image.id"><img :src="image.url" :alt="label"/><el-button size="small" :disabled="disabled || busy" @click="remove(index)">移除图片 {{ index + 1 }}</el-button></article></div><input type="file" :aria-label="label" accept="image/jpeg,image/png,image/webp" :multiple="max > 1" :disabled="disabled || busy || modelValue.length >= max" @change="upload"/><p>JPEG、PNG或静态WebP，每张最多5MB。{{ busy ? '正在上传…' : `最多${max}张，图片保存在本机。` }}</p><p v-if="error" role="alert" class="asset-error">{{ error }}</p></div>
</template>
<style scoped>
.asset-images{width:100%;min-width:0}.asset-preview{display:flex;flex-wrap:wrap;gap:12px;margin-bottom:12px}.asset-preview article{display:grid;gap:6px;width:118px;max-width:100%}.asset-preview img{width:100%;height:84px;object-fit:cover;border-radius:8px;background:#e9eee4}.asset-images input{max-width:100%;font-size:12px}.asset-images p{font-size:12px;color:#87977f;line-height:1.7}.asset-images .asset-error{color:#a24e37}
</style>
