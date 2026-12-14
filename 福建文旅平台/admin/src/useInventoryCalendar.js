import { computed, onScopeDispose, reactive, ref, watch } from 'vue'
import { addDays, bookingError, businessDay } from './booking.js'

export function useInventoryCalendar(props, request) {
  const today = businessDay()
  const range = reactive({ startDate: today, endDate: addDays(today, 13) })
  const days = ref([]), loading = ref(false), saving = ref(false), error = ref(''), notice = ref('')
  const bulk = reactive({ priceCents: 1200, totalCount: 100, saleStatus: 'OPEN' })
  const editable = computed(() => days.value.filter(day => day.date >= today))
  const missing = computed(() => editable.value.filter(day => day.version == null && (props.kind !== 'tickets' || day.date > today)))
  const canEdit = computed(() => !loading.value && !saving.value && editable.value.length > 0)
  const preparedMissing = ref(false)
  const canSaveMissing = computed(() => canEdit.value && preparedMissing.value && missing.value.length > 0)
  let sequence = 0

  function invalidate() {
    ++sequence
    preparedMissing.value = false
    days.value = []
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
      days.value = data.map(day => ({ ...day, priceCents: day.priceCents ?? 0, saleStatus: day.saleStatus === 'UNCONFIGURED' ? 'CLOSED' : day.saleStatus }))
      return true
    } catch (e) {
      if (current === sequence) error.value = bookingError(e)
      return false
    } finally { if (current === sequence) loading.value = false }
  }

  function fill() {
    if (!canEdit.value) return
    preparedMissing.value = false
    for (const day of editable.value) Object.assign(day, bulk)
    notice.value = '已填入表单，点击“保存日历”后生效。'
  }

  async function nextMonth() {
    if (saving.value || loading.value) return
    range.startDate = props.kind === 'tickets' ? addDays(today, 1) : today
    range.endDate = addDays(range.startDate, 29)
    await load()
  }

  function fillMissing() {
    if (!canEdit.value || !missing.value.length) return
    for (const day of missing.value) Object.assign(day, bulk)
    preparedMissing.value = true
    notice.value = `已填入 ${missing.value.length} 个未配置日期。核对价格和总量后点击“仅保存补缺”。`
  }

  async function save(onlyMissing = false) {
    if (!canEdit.value || (onlyMissing === true && !canSaveMissing.value)) return
    const target = onlyMissing === true ? missing.value : editable.value
    if (!target.length) return
    if (target.some(day => !Number.isInteger(day.priceCents) || !Number.isInteger(day.totalCount))) {
      error.value = '请填写整数价格（分）和总量'
      return
    }
    const current = sequence
    const values = target.map(day => ({
      date: day.date, priceCents: day.priceCents, totalCount: day.totalCount, saleStatus: day.saleStatus,
      ...(day.version == null ? {} : { version: day.version })
    }))
    saving.value = true
    error.value = ''
    notice.value = ''
    try {
      await request(path(), { method: 'PUT', body: { days: values } })
      if (current !== sequence) return
      if (await load()) notice.value = '日历已保存。已有订单的价格快照不受影响。'
      else if (error.value) error.value = `日历已保存，重新读取失败：${error.value}`
    } catch (e) {
      if (current !== sequence) return
      error.value = bookingError(e)
      if (e.code === 'VERSION_CONFLICT') error.value += `；冲突日期：${e.details?.conflictDates?.join('、') || '请重新加载核对'}。当前输入已保留，重新加载会替换输入。`
    } finally { saving.value = false }
  }

  return { missing, canSaveMissing, nextMonth, fillMissing, today, range, days, loading, saving, error, notice, bulk, canEdit, load, fill, save }
}
