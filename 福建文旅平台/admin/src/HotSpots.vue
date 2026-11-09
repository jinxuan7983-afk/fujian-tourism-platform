<script setup>
import { computed } from 'vue'
const props = defineProps({ rows: { type: Array, default: () => [] } })
const maximum = computed(() => Math.max(0, ...props.rows.map(row => row.heatScore)))
const items = computed(() => props.rows.map(row => ({ ...row, width: maximum.value ? row.heatScore / maximum.value * 100 : 0 })))
</script>

<template>
  <section class="hot-spots" aria-label="近30天景点热度">
    <h3>近 30 天景点热度</h3><p>热度 = ln(1 + 有效浏览) + 2 × ln(1 + 当前收藏)。只展示已发布景点。</p>
    <ol v-if="items.length"><li v-for="(row, index) in items" :key="row.spotId"><span class="rank">{{ index + 1 }}</span><div class="hot-body"><div class="hot-name"><strong>{{ row.name }}</strong><span>{{ row.heatScore.toFixed(2) }}</span></div><div class="heat-track" aria-hidden="true"><div :style="{ width: row.width + '%' }"></div></div><small>{{ row.viewCount }} 次浏览 · {{ row.favoriteCount }} 个收藏</small></div></li></ol>
    <p v-else>暂无已发布景点。</p>
  </section>
</template>

<style scoped>
.hot-spots{min-width:0}.hot-spots h3{font-size:16px;margin:0 0 10px}.hot-spots p{font-size:12px;color:#7f9088;line-height:1.8;margin:0 0 14px}ol{list-style:none;margin:0;padding:0}li{display:flex;gap:13px;padding:13px 0;border-bottom:1px solid #edf1ee}.rank{color:#91a59b;font-family:serif;width:20px;padding-top:2px}.hot-body{min-width:0;flex:1}.hot-name{display:flex;justify-content:space-between;gap:10px;font-size:13px}.hot-name strong{overflow-wrap:anywhere;font-weight:500}.hot-name span{color:#628276;flex-shrink:0}.heat-track{height:5px;background:#eff3ee;border-radius:3px;overflow:hidden;margin:10px 0}.heat-track>div{height:100%;background:#86aa91;border-radius:3px}small{font-size:11px;color:#8b9c92}
</style>
