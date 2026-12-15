<script setup>
import { computed, shallowRef, watch } from 'vue'
import { orderTrend } from './analytics'

const props = defineProps({ rows: { type: Array, required: true } })
const graph = computed(() => orderTrend(props.rows))
const index = shallowRef(0)
watch(() => props.rows, rows => { index.value = Math.max(0, rows.length - 1) }, { immediate: true })
const current = computed(() => graph.value.points[index.value])
const selectedText = computed(() => current.value
  ? `${current.value.date}，创建 ${current.value.createdCount} 单，曾确认 ${current.value.confirmedCount} 单`
  : '')

function pointAt(event) {
  const { left, width } = event.currentTarget.getBoundingClientRect()
  if (width) index.value = Math.round(Math.min(1, Math.max(0, (event.clientX - left) / width)) * (props.rows.length - 1))
}
</script>

<template>
  <section class="trend" aria-label="订单趋势">
    <div class="heading">
      <h3>订单趋势 <small>单位为单</small></h3>
      <div v-if="current" class="selection">
        <time :datetime="current.date">{{ current.date }}</time>
        <span class="created">创建 {{ current.createdCount }}</span>
        <span class="confirmed">曾确认 {{ current.confirmedCount }}</span>
      </div>
    </div>
    <p v-if="!current">所选区间暂无订单记录。</p>
    <template v-else>
      <div class="chart">
        <div class="axis" aria-hidden="true"><span>{{ graph.peak }}</span><span>0</span></div>
        <div class="plot" role="slider" tabindex="0" aria-label="按日期查看订单，使用左右方向键切换"
          :aria-valuemin="1" :aria-valuemax="rows.length" :aria-valuenow="index + 1" :aria-valuetext="selectedText"
          @pointermove="pointAt" @pointerdown="pointAt"
          @keydown.left.prevent="index = Math.max(0, index - 1)" @keydown.right.prevent="index = Math.min(rows.length - 1, index + 1)"
          @keydown.home.prevent="index = 0" @keydown.end.prevent="index = rows.length - 1">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <polyline class="created" :points="graph.created" />
            <polyline class="confirmed" :points="graph.confirmed" />
          </svg>
          <div aria-hidden="true" class="cursor" :style="{ left: current.x + '%' }">
            <i class="created" :style="{ top: current.createdY + '%' }"></i>
            <i class="confirmed" :style="{ top: current.confirmedY + '%' }"></i>
          </div>
        </div>
        <div class="dates" aria-hidden="true">
          <span>{{ rows[0].date }}</span>
          <span v-if="rows.length > 1">{{ rows[rows.length - 1].date }}</span>
        </div>
      </div>
      <p>创建按下单日统计，曾确认按首次支付日统计，包含后来取消的订单。指向图表或按左右方向键查看每日单量。</p>
    </template>
  </section>
</template>

<style scoped>
.trend{min-width:0;padding:18px clamp(12px,2vw,24px);margin-bottom:22px;border:1px solid #dce9e1;border-radius:12px}
.heading,.selection,.dates{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;justify-content:space-between}
h3{font-size:16px;margin:0}
small,.selection,.dates,.axis,p{font-size:12px;color:#617b6f;font-weight:400;font-variant-numeric:tabular-nums}
p{line-height:1.7;margin:12px 0 0}
.created{color:#19765e}
.confirmed{color:#b5601c}
.selection span{font-weight:600}
.selection span::before{content:"";display:inline-block;vertical-align:middle;width:18px;margin-right:6px;border-top:2px solid currentColor}
.selection .confirmed::before{border-top-style:dashed}
.chart{display:grid;grid-template-columns:auto minmax(0,1fr);gap:14px;margin:24px 6px 0 0}
.axis{display:flex;flex-direction:column;justify-content:space-between;align-items:flex-end;margin:-6px 0}
.plot{height:155px;position:relative;touch-action:pan-y;cursor:crosshair;border-block:1px solid #dbe7df;background:linear-gradient(#edf3ef 1px,transparent 1px) 0 0/100% 25%}
.plot:focus-visible{outline:2px solid #26765e;outline-offset:6px}
svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
polyline{stroke:currentColor;stroke-width:2;fill:none;stroke-linejoin:round;vector-effect:non-scaling-stroke}
polyline.confirmed{stroke-dasharray:6 4}
.cursor{position:absolute;top:0;bottom:0;width:1px;background:#9cbaaa}
.cursor i{position:absolute;width:9px;height:9px;border-radius:50%;transform:translate(-50%,-50%);background:currentColor;border:1px solid #fff}
.dates{grid-column:2}
.dates span:only-child{margin:auto}
</style>
