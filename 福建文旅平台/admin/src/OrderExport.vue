<script setup>
import { ElMessage } from 'element-plus/es/components/message/index'
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { request } from './api.js'
import { bookingError, businessDay } from './booking.js'

const props = defineProps({
  query: { type: String, required: true },
  total: { type: Number, required: true },
  disabled: Boolean
})
const active = shallowRef(null)
const completed = shallowRef(0)
const unavailable = computed(() => props.disabled || props.total < 1)
const hint = computed(() => active.value
  ? `已读取 ${completed.value} / ${props.total} 笔，点击取消导出`
  : `导出当前筛选的全部 ${props.total} 笔订单，电话仅保留后四位`)

function cancel() {
  active.value?.abort()
}
watch(() => [props.query, props.total, props.disabled], cancel)
onBeforeUnmount(cancel)

function download(file) {
  const link = document.createElement('a')
  link.download = `预订订单-${businessDay()}.xlsx`
  link.href = URL.createObjectURL(file)
  try {
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    // 让浏览器有时间接管下载，再释放二进制对象。
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  }
}

async function toggleExport() {
  if (active.value) return cancel()
  if (unavailable.value) return
  const { query, total } = props
  const controller = new AbortController()
  active.value = controller
  completed.value = 0
  try {
    const { exportOrderWorkbook } = await import('./orderWorkbook.js')
    const file = await exportOrderWorkbook(request, {
      query, total, signal: controller.signal,
      onProgress: count => { completed.value = count }
    })
    if (controller.signal.aborted) return
    download(file)
    ElMessage.success(`已生成 ${total} 笔订单，联系电话已脱敏`)
  } catch (error) {
    if (!controller.signal.aborted) ElMessage.error(`导出失败，${bookingError(error)}`)
  } finally {
    active.value = null
  }
}
</script>

<template>
  <el-button :disabled="unavailable" :title="hint" @click="toggleExport">
    {{ active ? '取消导出' : '导出 Excel' }}
  </el-button>
</template>
