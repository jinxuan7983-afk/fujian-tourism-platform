<script setup>
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElUpload } from './workspaceElements'
import { ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { request } from './api'
const props = defineProps({ modelValue: { type: String, default: '' }, disabled: Boolean })
const emit = defineEmits(['update:modelValue', 'uploading'])
const editor = ref(), uploading = ref(false)
let range = null, active = true
function remember() { const selected = window.getSelection(); if (selected.rangeCount && editor.value?.contains(selected.anchorNode)) range = selected.getRangeAt(0).cloneRange() }
function restore() { editor.value.focus(); if (range && editor.value.contains(range.startContainer)) { const selected = window.getSelection(); selected.removeAllRanges(); selected.addRange(range) } }
function input() { remember(); emit('update:modelValue', editor.value.innerHTML) }
function format(command, value) { if (props.disabled) return; restore(); document.execCommand(command, false, value); input() }
function paste(event) { event.preventDefault(); if (props.disabled) return; document.execCommand('insertText', false, event.clipboardData.getData('text/plain')); input() }
async function upload(options) {
  if (props.disabled || uploading.value) return
  uploading.value = true; emit('uploading', true)
  try {
    const data = new FormData(); data.append('file', options.file); data.append('purpose', 'RESOURCE_IMAGE')
    const asset = await request('/assets', { method: 'POST', body: data })
    if (!active) return
    restore()
    const image = document.createElement('img'); image.setAttribute('data-asset-id', asset.id); image.src = asset.previewUrl; image.alt = '正文图片'
    const selected = window.getSelection()
    if (selected.rangeCount && editor.value.contains(selected.anchorNode)) { const current = selected.getRangeAt(0); current.deleteContents(); current.insertNode(image); current.setStartAfter(image); current.collapse(true); selected.removeAllRanges(); selected.addRange(current) }
    else editor.value.append(image)
    input(); options.onSuccess?.(asset)
  } catch (e) { ElMessage.error(e.message); options.onError?.(e) }
  finally { uploading.value = false; emit('uploading', false) }
}
function sync() { if (editor.value && editor.value.innerHTML !== props.modelValue) { editor.value.innerHTML = props.modelValue; range = null } }
watch(() => props.modelValue, sync)
onMounted(sync)
onBeforeUnmount(() => { active = false })
</script>
<template>
  <div class="rich-editor">
    <div class="rich-tools" role="toolbar" aria-label="正文排版">
      <el-button size="small" :disabled="disabled" @mousedown.prevent @click="format('bold')">加粗</el-button>
      <el-button size="small" :disabled="disabled" @mousedown.prevent @click="format('formatBlock','h2')">标题</el-button>
      <el-button size="small" :disabled="disabled" @mousedown.prevent @click="format('formatBlock','p')">段落</el-button>
      <el-button size="small" :disabled="disabled" @mousedown.prevent @click="format('insertUnorderedList')">列表</el-button>
      <el-upload :disabled="disabled || uploading" :show-file-list="false" accept="image/png,image/jpeg,image/webp" :http-request="upload"><el-button size="small" :disabled="disabled" :loading="uploading" @mousedown="remember">插入图片</el-button></el-upload>
    </div>
    <div ref="editor" class="rich-body" :contenteditable="!disabled" role="textbox" aria-label="正文内容" aria-multiline="true" @input="input" @mouseup="remember" @keyup="remember" @paste="paste"></div>
    <p class="rich-hint">支持段落、标题、列表和图片。图片上传完成后再保存。</p>
  </div>
</template>
<style scoped>
.rich-editor{width:100%;border:1px solid #dce6df;border-radius:7px;overflow:hidden}.rich-tools{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:10px;background:#f5f8f4;border-bottom:1px solid #e5ece6}.rich-tools .el-button{margin-left:0}.rich-body{min-height:240px;max-height:480px;overflow:auto;padding:14px;outline:none;font-size:14px;line-height:1.9;overflow-wrap:anywhere}.rich-body:focus{box-shadow:inset 0 0 0 1px #438273}.rich-body:empty:before{content:'写下这份资讯或活动的详细介绍…';color:#a1aea5}.rich-body:deep(img){max-width:100%;height:auto;display:block;margin:12px 0;border-radius:5px}.rich-hint{color:#8d9c91;font-size:11px;margin:0;padding:9px 14px;border-top:1px solid #edf1ed}
</style>
