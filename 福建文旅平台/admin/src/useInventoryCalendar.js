import { computed, onScopeDispose, reactive, ref, watch } from 'vue'
import { addDays, bookingError, businessDay } from './booking.js'

function fields({ priceCents, totalCount, saleStatus }) {
  return { priceCents, totalCount, saleStatus }
}

function writeValues(day) {
  return { date: day.date, ...fields(day), ...(day.version == null ? {} : { version: day.version }) }
}

function summarize(values, existing, originals) {
  const count = key => existing.filter(day => originals.get(day.date)[key] !== day[key]).length
  const dates = values.map(day => day.date)
  const span = dates.length <= 3 ? dates.join('、') : `${dates[0]} 至 ${dates.at(-1)} 期间`
  return `${span}共变更 ${dates.length} 天，新增 ${dates.length - existing.length} 天，覆盖已有配置 ${existing.length} 天。` +
    `已有日期中，${count('priceCents')} 天改价，${count('totalCount')} 天调整总量，${count('saleStatus')} 天切换售卖状态。`
}

export function useInventoryCalendar(props, request, { confirmOverwrite } = {}) {
  const today = businessDay()
  const range = reactive({ startDate: today, endDate: addDays(today, 13) })
  const days = ref([]), loading = ref(false), saving = ref(false), error = ref(''), notice = ref('')
  const bulk = reactive({ priceCents: 1200, totalCount: 100, saleStatus: 'OPEN' })
  // 每次载入时单独保留可写字段，表单的零值占位不能把未配置日期变成关售日期。
  const originals = new Map()
  const editable = computed(() => days.value.filter(day => day.date >= today))
  const changes = computed(() => editable.value.filter(day => {
    const previous = originals.get(day.date)
    return (day.version == null && day.filled) || day.priceCents !== previous.priceCents ||
      day.totalCount !== previous.totalCount || day.saleStatus !== previous.saleStatus
  }).map(writeValues))
  const missing = computed(() => editable.value.filter(day => day.version == null && (props.kind !== 'tickets' || day.date > today)))
  const canEdit = computed(() => !loading.value && !saving.value && editable.value.length > 0)
  const preparedMissing = ref(false)
  const canSaveMissing = computed(() => canEdit.value && preparedMissing.value && missing.value.length > 0)
  let sequence = 0

  function invalidate() {
    ++sequence
    preparedMissing.value = false
    days.value = []
    originals.clear()
    loading.value = false
    error.value = ''
    notice.value = ''
  }
  watch(() => [props.kind, props.product.id, range.startDate, range.endDate], invalidate, { flush: 'sync' })
  onScopeDispose(invalidate)

  function path() { return `/admin/${props.kind}/${props.product.id}/calendar` }

  async function load() {
    invalidate()
    const current = sequence
    if (!range.startDate || !range.endDate || range.endDate < range.startDate || range.endDate > addDays(range.startDate, 30)) {
      error.value = '每次请选择1至31天'
      return false
    }
    loading.value = true
    try {
      const data = await request(`${path()}?${new URLSearchParams(range)}`)
      if (current !== sequence) return false
      days.value = data.map(day => {
        const row = { ...day, priceCents: day.priceCents ?? 0, saleStatus: day.saleStatus === 'UNCONFIGURED' ? 'CLOSED' : day.saleStatus }
        originals.set(row.date, fields(row))
        return row
      })
      return true
    } catch (e) {
      if (current === sequence) error.value = bookingError(e)
      return false
    } finally { if (current === sequence) loading.value = false }
  }

  function fill() {
    if (!canEdit.value) return
    preparedMissing.value = false
    for (const day of editable.value) Object.assign(day, bulk, { filled: true })
    notice.value = changes.value.length ? '已填入表单，请核对变更日期后保存。' : '填入的值与原配置一致，无需保存。'
  }

  async function nextMonth() {
    if (saving.value || loading.value) return
    range.startDate = props.kind === 'tickets' ? addDays(today, 1) : today
    range.endDate = addDays(range.startDate, 29)
    await load()
  }

  function fillMissing() {
    if (!canEdit.value || !missing.value.length) return
    for (const day of missing.value) Object.assign(day, bulk, { filled: true })
    preparedMissing.value = true
    notice.value = `已填入 ${missing.value.length} 个未配置日期。核对价格和总量后点击“仅保存补缺”。`
  }

  async function save(onlyMissing = false) {
    if (!canEdit.value || (onlyMissing === true && !canSaveMissing.value)) return
    const values = onlyMissing === true ? missing.value.map(writeValues) : changes.value
    if (!values.length) return
    if (values.some(day => !Number.isInteger(day.priceCents) || !Number.isInteger(day.totalCount))) {
      error.value = '请填写整数价格（分）和总量'
      return
    }
    const current = sequence
    const existing = values.filter(day => day.version != null)
    const otherEdits = onlyMissing === true ? changes.value.filter(day => !values.some(item => item.date === day.date)) : []
    saving.value = true
    error.value = ''
    notice.value = ''
    try {
      if (existing.length && (values.length > 1 || editable.value.some(day => day.filled && day.version != null))) {
        const confirmed = await confirmOverwrite?.(summarize(values, existing, originals))
        if (!confirmed || current !== sequence || values !== changes.value) return
      }
      await request(path(), { method: 'PUT', body: { days: values } })
      if (current !== sequence) return
      const refresh = load()
      const refreshSequence = sequence
      const loaded = await refresh
      if (refreshSequence !== sequence) return
      if (!loaded) {
        error.value = `日历已保存，重新读取失败：${error.value}`
        return
      }
      notice.value = `已保存 ${values.length} 天。已有订单的价格快照不受影响。`
      // 只保存补缺时保留其余编辑，禁止把旧草稿套到其他管理员刚更新的版本上。
      for (const draft of otherEdits) {
        const row = days.value.find(day => day.date === draft.date)
        if (row && (row.version ?? null) === (draft.version ?? null)) Object.assign(row, fields(draft))
        else error.value = '部分未提交日期已被其他人修改，已显示最新配置，请重新核对。'
      }
    } catch (e) {
      if (current !== sequence) return
      error.value = bookingError(e)
      if (e.code === 'VERSION_CONFLICT') error.value += `；冲突日期：${e.details?.conflictDates?.join('、') || '请重新加载核对'}。当前输入已保留，重新加载会替换输入。`
    } finally { saving.value = false }
  }

  return { changes, missing, canSaveMissing, nextMonth, fillMissing, today, range, days, loading, saving, error, notice, bulk, canEdit, load, fill, save }
}
