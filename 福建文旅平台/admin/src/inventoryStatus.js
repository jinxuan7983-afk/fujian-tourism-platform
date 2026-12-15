export const stockLabels = {
  available: '正常', low: '余量低', sold: '售罄', paused: '暂停', missing: '未配置'
}
export function stockStatus(day, changed = false) {
  if (day.version == null && !changed && !day.filled) return 'missing'
  if (day.saleStatus !== 'OPEN') return 'paused'
  const remaining = day.totalCount - day.heldCount - day.soldCount
  if (!Number.isFinite(remaining) || remaining <= 0) return 'sold'
  return remaining <= 5 ? 'low' : 'available'
}
