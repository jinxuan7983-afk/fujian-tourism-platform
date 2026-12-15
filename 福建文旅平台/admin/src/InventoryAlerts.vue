<script setup>
import { shallowRef, useTemplateRef } from 'vue'
import InventoryCalendar from './InventoryCalendar.vue'

const props = defineProps({ rows: { type: Array, required: true } })
const emit = defineEmits(['refresh'])
const selected = shallowRef(null)
const region = useTemplateRef('region')
function openFirst() {
  region.value?.scrollIntoView({ block: 'nearest' })
  selected.value = props.rows[0] ?? null
}
defineExpose({ openFirst })
function closeCalendar() {
  selected.value = null
  emit('refresh')
}
</script>

<template>
  <section ref="region" class="inventory-alerts">
    <h3>近期库存提醒 · {{ rows.length }}</h3>
    <p>未来 30 天可订不足 7 天。按可订天数从少到多排列。门票从明天算起，住宿从今天算起。请先核对停售和售罄日期。</p>
    <ul>
      <li v-for="row in rows" :key="row.kind + row.productId">
        <div><strong>{{ row.resourceName }} · {{ row.productName }}</strong>
          <span>可订 {{ row.availableDays }} 天　未配置 {{ 30 - row.configuredDays }} 天</span>
        </div>
        <el-button plain @click="selected = row">查看日历</el-button>
      </li>
    </ul>
    <InventoryCalendar v-if="selected" :kind="selected.kind" :product="{ id: selected.productId, name: selected.productName }"
      :upcoming="true" @close="closeCalendar"/>
  </section>
</template>

<style scoped>
.inventory-alerts{margin:0 clamp(15px,3vw,25px) 24px;padding:16px 20px;background:#fffaf1;border:1px solid #eadfc9;border-radius:10px}
h3{margin:0;font-size:16px;color:#704d25}
p,span{font-size:13px;line-height:1.6;color:#776042}
ul{margin:0;padding:0;max-height:300px;overflow:auto}
li{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;padding:12px 0;gap:10px;border-top:1px solid #eadfc9}
li>div{min-width:0;flex:1 1 180px}
strong{font-size:14px;display:block;overflow-wrap:anywhere}
</style>
