import { computed, onScopeDispose, reactive, ref, shallowRef, toRaw } from 'vue'
import { bookingError, businessDay, orderStatusFilters } from './booking.js'
import { toQuery } from './api/query.js'

export function useOrderQueue(request) {
  const filters = reactive({ orderNo: '', userId: '', type: '', status: '', refundStatus: '',
    startDate: '', endDate: '', serviceDate: '', dateKind: '' })
  const statusOptions = computed(() => orderStatusFilters(filters.type))
  const rows = shallowRef([]), selected = shallowRef(null)
  const page = ref(1), total = ref(0), loading = ref(false), error = ref('')
  const size = 10
  const query = computed(() => toQuery({ ...filters, orderNo: filters.orderNo?.trim().replace(/[ -]/g, '') }))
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
    for (const key of Object.keys(filters)) filters[key] = ''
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
  return { filters, statusOptions, filtersChanged, rows, selected, page, size, total, loading, error,
    load, search, task, reset, changeType, openOrder }
}
