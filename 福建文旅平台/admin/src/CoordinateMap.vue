<script setup>
import { ElCheckbox } from 'element-plus/es/components/checkbox/index'
import 'element-plus/es/components/checkbox/style/css'
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { project, provinceCenter, unproject, visibleTiles } from './coordinateMap'

const props = defineProps({ point: Object, places: { type: Array, required: true } })
const emit = defineEmits(['select'])
const viewport = useTemplateRef('viewport')
const size = shallowRef({ width: 0, height: 0 })
const zoom = shallowRef(props.point ? 14 : 8)
const online = shallowRef(false)
const tileError = shallowRef(false)
const outOfRange = shallowRef(false)
const drag = shallowRef(null)
let observer
onMounted(() => {
  observer = new ResizeObserver(([entry]) => { size.value = entry.contentRect })
  observer.observe(viewport.value)
})
onBeforeUnmount(() => observer?.disconnect())

const center = computed(() => props.point ?? props.places[0] ?? provinceCenter)
const pixel = computed(() => project(center.value, zoom.value))
const tiles = computed(() => online.value
  ? visibleTiles(pixel.value, zoom.value, size.value.width, size.value.height) : [])
const markers = computed(() => {
  const { width, height } = size.value
  const labels = []
  return props.places.flatMap(place => {
    const pos = project(place, zoom.value)
    const left = width / 2 + pos.x - pixel.value.x
    const top = height / 2 + pos.y - pixel.value.y
    if (left < 0 || top < 0 || left >= width || top >= height) return []
    // 缩小时仅折叠相邻地名，仍保留圆点和列表入口。
    const compact = left < 64 || left > width - 64 || top < 36
      || labels.some(p => Math.abs(left - p.left) < 132 && Math.abs(top - p.top) < 42)
    if (!compact) labels.push({ left, top })
    return [{ place, compact, style: { left: `${left}px`, top: `${top}px` } }]
  })
})
const scale = computed(() => {
  const meters = 64 * 40075016.69 * Math.cos(center.value.latitude * Math.PI / 180) / (256 * 2 ** zoom.value)
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} 公里` : `${Math.round(meters)} 米`
})
watch(() => props.point, point => {
  outOfRange.value = false
  if (point?.name) zoom.value = 16
})

function selectOffset(dx, dy) {
  const next = unproject({ x: pixel.value.x + dx, y: pixel.value.y + dy }, zoom.value)
  outOfRange.value = !next
  if (next) emit('select', next)
}
function start(event) {
  if (!event.isPrimary || event.button !== 0) return
  viewport.value.setPointerCapture(event.pointerId)
  drag.value = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, dy: 0 }
}
function move(event) {
  const d = drag.value
  if (d?.id !== event.pointerId) return
  drag.value = { ...d, dx: event.clientX - d.x, dy: event.clientY - d.y }
}
function finish(event) {
  if (drag.value?.id !== event.pointerId) return
  move(event)
  const { dx, dy } = drag.value
  drag.value = null
  if (Math.hypot(dx, dy) > 4) return selectOffset(-dx, -dy)
  const rect = viewport.value.getBoundingClientRect()
  selectOffset(event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2)
}
function tileFailed(event) {
  if (!online.value || !tiles.value.some(tile => tile.url === event.target.src)) return
  online.value = false
  tileError.value = true
}
</script>

<template>
  <div class="map-box">
    <div class="map-window">
      <div ref="viewport" class="map-plane" tabindex="0" role="group" aria-label="点击地图或用方向键微调位置"
           @pointerdown="start" @pointermove="move" @pointerup="finish" @lostpointercapture="drag = null"
           @keydown.left.prevent="selectOffset(-1, 0)" @keydown.right.prevent="selectOffset(1, 0)"
           @keydown.up.prevent="selectOffset(0, -1)" @keydown.down.prevent="selectOffset(0, 1)">
        <div class="map-layer" :style="drag && { transform: `translate(${drag.dx}px, ${drag.dy}px)` }">
          <img v-for="tile in tiles" :key="tile.url" :src="tile.url" :style="tile.style" class="map-tile"
               alt="" draggable="false" referrerpolicy="origin" @error="tileFailed">
          <button v-for="marker in markers" :key="marker.place.id" type="button" class="map-spot" :class="{ compact: marker.compact }"
                  :style="marker.style" :title="marker.place.name" @pointerdown.stop @click="emit('select', marker.place)">
            <span class="spot-name">{{ marker.place.name }}</span>
          </button>
        </div>
        <span class="crosshair" :class="{ chosen: point }"></span>
      </div>
      <span class="map-caption">{{ online ? '街道底图' : '本地参考图' }} · 北 ↑</span>
      <div class="map-zoom">
        <button type="button" aria-label="放大地图" :disabled="zoom >= 18" @click="zoom++">＋</button>
        <button type="button" aria-label="缩小地图" :disabled="zoom <= 7" @click="zoom--">−</button>
      </div>
      <span class="map-scale">约 {{ scale }}</span>
      <a v-if="online" class="map-credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>
    </div>
    <p v-if="outOfRange" class="map-warning" role="alert">超出福建导览范围，可返回表单手填坐标。</p>
    <p v-if="tileError" class="map-warning" role="alert">街道底图加载失败，已切回本地参考图。</p>
    <el-checkbox v-model="online" @change="tileError = false">加载街道底图</el-checkbox>
    <span class="map-note">开启后会向 OpenStreetMap 请求可见区域的地图图片。</span>
  </div>
</template>

<style scoped>
.map-box{min-width:0}
.map-window{position:relative;overflow:hidden;border-radius:10px;color:#174e45;background:#edf5f1}
.map-plane{height:clamp(245px,44vh,430px);overflow:hidden;cursor:crosshair;touch-action:none;user-select:none}
.map-plane:focus-visible{outline:3px solid #75a89e;outline-offset:-3px}
.map-layer{position:absolute;inset:0;background-image:linear-gradient(#17615317 1px,transparent 1px),linear-gradient(90deg,#17615317 1px,transparent 1px);background-size:64px 64px;background-position:center}
.map-tile{position:absolute;width:256px;height:256px;max-width:none;pointer-events:none}
.map-spot{position:absolute;transform:translate(-50%,-50%);border:2px solid white;border-radius:50%;width:14px;height:14px;padding:0;background:#176153;box-shadow:0 1px 4px #124b4066}
.map-spot:hover,.map-spot:focus{z-index:1}
.map-spot.compact:not(:hover):not(:focus) .spot-name{clip-path:inset(50%);pointer-events:none}
.spot-name{position:absolute;left:50%;bottom:14px;transform:translateX(-50%);max-width:128px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:#fffffff0;color:#124b40;font-size:12px;padding:3px 6px;border-radius:4px}
.crosshair{position:absolute;left:50%;top:50%;width:18px;height:18px;transform:translate(-50%,-50%);border-radius:50%;border:3px solid #60867d;box-shadow:0 0 0 2px white;pointer-events:none}
.crosshair.chosen{border-color:#c0451a;background:#fff7}
.crosshair.chosen::after{content:'';position:absolute;inset:4px;background:#c0451a;border-radius:50%}
.map-caption,.map-scale,.map-credit,.map-zoom{position:absolute;background:#fffffff2;font-size:12px;padding:4px 6px;border-radius:5px}
.map-caption{top:10px;left:10px;pointer-events:none}
.map-scale{bottom:6px;left:8px;width:64px;text-align:center;padding:3px 0;border-bottom:2px solid currentColor;pointer-events:none}
.map-credit{bottom:6px;right:6px;color:#124b40}
.map-zoom{display:grid;right:10px;top:10px;padding:0;box-shadow:0 2px 10px #124b4020}
.map-zoom button{width:36px;height:36px;background:none;border:0;font-size:21px;color:#176153}
.map-zoom button:disabled{opacity:.35;cursor:default}
.map-warning{color:#a04915;margin:8px 0}
.map-note{margin-left:8px;font-size:12px;color:#61756f;line-height:1.65}
@media(max-width:360px){.map-scale{bottom:35px}}
</style>
