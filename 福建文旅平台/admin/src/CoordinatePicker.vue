<script setup>
import { ElDialog } from './workspaceElements'
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { request } from './api'
import { toQuery } from './api/query'
import CoordinateMap from './CoordinateMap.vue'
import { mapPoint } from './coordinateMap'

const props = defineProps({ latitude: Number, longitude: Number, city: String, disabled: Boolean })
const emit = defineEmits(['confirm'])
const visible = shallowRef(false)
const point = shallowRef(null)
const spots = shallowRef([])
const keyword = shallowRef('')
const results = shallowRef([])
const searching = shallowRef(false)
const hint = shallowRef('')
const localHint = shallowRef('')
const localResults = computed(() => spots.value.filter(place => place.name.includes(keyword.value.trim())))
let localController, searchController

function places(data) {
  return (data?.items ?? []).flatMap(place => {
    const position = mapPoint(place)
    return position && place.name ? [{ ...place, ...position }] : []
  })
}
function clearSearch() {
  searchController?.abort()
  results.value = []
  hint.value = ''
  searching.value = false
}
function cancelRequests() {
  localController?.abort()
  clearSearch()
}
onBeforeUnmount(cancelRequests)
watch(() => props.city, () => { visible.value = false })
watch(visible, open => { if (!open) cancelRequests() }, { flush: 'sync' })

async function open() {
  if (props.disabled || visible.value) return
  point.value = mapPoint(props)
  spots.value = []
  keyword.value = ''
  localHint.value = '正在加载本地参考点…'
  visible.value = true
  localController = new AbortController()
  const { signal } = localController
  try {
    const data = await request('/map/spots?' + toQuery({ city: props.city }), { signal })
    if (signal.aborted) return
    spots.value = places(data)
    localHint.value = data.truncated ? '仅显示前 200 个本地景点' : ''
  } catch {
    if (!signal.aborted) localHint.value = '本地景点暂不可用，可点图或返回手填坐标。'
  }
}
async function search() {
  const query = keyword.value.trim()
  if (!query || searching.value) return
  clearSearch()
  searching.value = true
  searchController = new AbortController()
  const { signal } = searchController
  try {
    const data = await request('/map/places?' + toQuery({ keyword: query, city: props.city }), { signal })
    if (signal.aborted) return
    results.value = places(data)
    if (!results.value.length) hint.value = '未找到地点，请换个名称。'
  } catch {
    if (!signal.aborted) hint.value = '在线搜索不可用，可选本地景点或返回手填坐标。'
  } finally {
    if (!signal.aborted) searching.value = false
  }
}
function confirm() {
  const coords = mapPoint(point.value)
  if (!visible.value || !coords || props.disabled) return
  emit('confirm', coords)
  visible.value = false
}
</script>

<template>
  <div class="picker-entry">
    <el-button plain type="primary" native-type="button" :disabled="disabled" @click="open">地图选点</el-button>
    <span>也可直接填写上方经纬度</span>
    <el-dialog v-model="visible" append-to-body destroy-on-close title="地图选点" top="5vh"
               width="min(930px, 96vw)" :close-on-click-modal="false">
      <div class="picker-layout">
        <div class="picker-side">
          <div class="picker-search">
            <el-input v-model="keyword" maxlength="48" clearable :placeholder="`搜索${city || '福建'}地点`"
                      aria-label="地点名称" @input="clearSearch" @keydown.enter.prevent="search"/>
            <el-button :loading="searching" :disabled="!keyword.trim()" @click="search">在线搜索</el-button>
          </div>
          <div class="picker-list">
            <p v-if="hint" role="status">{{ hint }}</p>
            <button v-for="(item,index) in results" :key="index" class="place-option" type="button" @click="point = item">
              {{ item.name }}<small>{{ item.address || '在线搜索结果' }}</small>
            </button>
            <strong class="local-title">{{ city || '福建' }} · 本地景点</strong>
            <p v-if="localHint" role="status">{{ localHint }}</p>
            <p v-else-if="!localResults.length">暂无匹配景点</p>
            <button v-for="spot in localResults" :key="spot.id" class="place-option" type="button" @click="point = spot">
              {{ spot.name }}
            </button>
          </div>
        </div>
        <CoordinateMap v-if="visible" :point="point" :places="spots" @select="point = $event"/>
      </div>
      <div class="picker-summary" role="status">
        <strong>{{ point?.name || (point ? '当前选点' : '请选择地点') }}</strong>
        <span v-if="point">GCJ02 · 纬度 {{ point.latitude.toFixed(6) }} · 经度 {{ point.longitude.toFixed(6) }}</span>
        <span>点击地图或拖动到目标位置，方向键微调。确认后仅回填坐标，仍需保存表单。</span>
      </div>
      <template #footer>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :disabled="!point || disabled" @click="confirm">确认回填</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.picker-entry{grid-column:1/-1;display:flex;align-items:center;gap:10px;flex-wrap:wrap;color:#657a73;font-size:12px;margin-bottom:18px}
.picker-layout{display:grid;grid-template-columns:260px minmax(0,1fr);gap:16px}
.picker-side{min-width:0}
.picker-search{display:flex;gap:6px}
.picker-search :deep(.el-input){min-width:0}
.picker-list{margin-top:10px;overflow:auto;max-height:clamp(220px,42vh,420px);line-height:1.6}
.local-title{display:block;color:#61756f;font-size:13px;padding:6px 8px}
.place-option{display:block;width:100%;text-align:left;color:#174e45;background:white;border:0;border-bottom:1px solid #edf5f1;padding:9px 8px;overflow-wrap:anywhere}
.place-option:hover,.place-option:focus-visible{background:#edf5f1;outline-offset:-3px}
.place-option small{display:block;color:#61756f;line-height:1.5}
.picker-summary{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;margin-top:12px;padding:10px 14px;border-radius:8px;background:#edf5f1;color:#174e45;line-height:1.6;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.picker-summary span:last-child{width:100%;font-size:12px;color:#536962}
@media(max-width:720px){.picker-layout{grid-template-columns:minmax(0,1fr);gap:10px}.picker-list{max-height:110px}.picker-summary{margin-top:6px}}
</style>
