import { computed, onScopeDispose, reactive, ref, shallowRef, toRaw, watch } from 'vue'
import { bookingError, businessDay, orderStatusFilters } from './booking.js'
import { toQuery } from './api/query.js'

export function useOrderQueue(request) {
  const filters = reactive({ orderNo: '', userId: '', type: '', status: '', refundStatus: '',
    startDate: '', endDate: '', serviceDate: '', dateKind: '' })
  const overdue = shallowRef(false)
  // 逾期由服务端按北京时间判断。改变类型或选择互斥的状态时取消该条件，避免残留隐藏筛选。
  watch(() => [filters.type, filters.status, filters.refundStatus], ([type, status, refund]) => {
    if (type !== 'HOTEL' || refund || (status && status !== 'CONFIRMED' && status !== 'CHECKED_IN')) {
      overdue.value = false
    }
  }, { flush: 'sync' })
  const statusOptions = computed(() => orderStatusFilters(filters.type))
  const rows = shallowRef([]), selected = shallowRef(null)
  const page = ref(1), total = ref(0), loading = ref(false), error = ref('')
  const size = 10
  const query = computed(() => toQuery({
    ...filters, orderNo: filters.orderNo?.trim().replace(/[ -]/g, ''), overdue: overdue.value || undefined
  }))
  const submitted = ref('')
  const filtersChanged = computed(() => submitted.value !== query.value)
  let sequence = 0
  onScopeDispose(() => { ++sequence })

  async function load(targetPage = filtersChanged.value ? 1 : page.value) {
    const current = ++sequence
    const snapshot = query.value
    submitted.value = snapshot
    page.value = targetPage
    loading.value = true
    error.value = ''
    // 先撤下旧结果，避免切换待办、翻页或查询失败时仍可对上一批订单操作。
    rows.value = []
    total.value = 0
    try {
      const params = [toQuery({ page: targetPage, size }), snapshot].filter(Boolean).join('&')
      const data = await request(`/admin/orders?${params}`)
      if (current !== sequence) return
      const last = Math.max(1, Math.ceil(data.total / size))
      if (targetPage > last && !filtersChanged.value) return load(last)
      rows.value = data.items
      total.value = data.total
    } catch (cause) {
      if (current === sequence) error.value = bookingError(cause)
    } finally {
      if (current === sequence) loading.value = false
    }
  }

  function search() {
    if (filters.orderNo) filters.orderNo = filters.orderNo.trim().replace(/[ -]/g, '')
    return load(1)
  }
  function clearFilters() {
    overdue.value = false
    for (const key of Object.keys(filters)) filters[key] = ''
  }
  function overdueTask() {
    clearFilters()
    filters.type = 'HOTEL'
    overdue.value = true
    return search()
  }
  function overdueHint(row) {
    if (!overdue.value || row.orderType !== 'HOTEL') return ''
    if (row.status === 'CONFIRMED') return '标记未入住'
    if (row.status === 'CHECKED_IN') return '完成住宿'
    return ''
  }
  function task(type, status, checkOut = false) {
    clearFilters()
    if (!type) filters.refundStatus = 'PENDING'
    else Object.assign(filters, { type, status, serviceDate: businessDay(), dateKind: checkOut ? 'CHECK_OUT' : '' })
    return search()
  }
  function reset() {
    clearFilters()
    return search()
  }
  function changeType(type) {
    filters.dateKind = ''
    if (!orderStatusFilters(type)[filters.status]) filters.status = ''
  }
  function openOrder(row, actionsOnly = false) {
    if (loading.value || error.value || filtersChanged.value || !rows.value.includes(toRaw(row))) return
    selected.value = { orderNo: row.orderNo, actionsOnly }
  }
  return { query, filters, statusOptions, filtersChanged, rows, selected, page, size, total, loading, error,
    load, search, task, overdue, overdueTask, overdueHint, reset, changeType, openOrder }
}
