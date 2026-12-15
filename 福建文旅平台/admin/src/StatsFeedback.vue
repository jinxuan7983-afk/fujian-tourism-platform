<script setup>
defineProps({ panel: { type: Object, required: true }, label: { type: String, required: true } })
defineEmits(['retry'])
</script>

<template>
  <div v-if="panel.error || panel.loading" class="feedback" role="status">
    <span v-if="panel.loading">正在加载{{ label }}…</span>
    <template v-else>
      <span>{{ label }}加载失败。{{ panel.error }}</span>
      <el-button plain @click="$emit('retry')">重试{{ label }}</el-button>
    </template>
  </div>
</template>

<style scoped>
.feedback{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;font-size:13px;padding:14px 16px;line-height:1.6;color:#526f60;background:#f4f8f5;margin-bottom:18px;border-radius:8px;overflow-wrap:anywhere}
</style>
