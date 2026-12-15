import { onScopeDispose, reactive, shallowReactive, shallowRef } from 'vue'
import { toQuery } from './api/query.js'
import { addDays, errorText, rangeError, today } from './analytics.js'

const sections = ['overview', 'orders', 'users', 'hot']
const blank = () => ({ loading: false, data: null, error: '' })

export function useAnalytics(request) {
  const endDate = today()
  const dates = reactive({ startDate: addDays(endDate, -6), endDate })
  const applied = shallowRef(null)
  const validation = shallowRef('')
  const panels = shallowReactive(Object.fromEntries(sections.map(key => [key, blank()])))
  const pending = new Map()

  onScopeDispose(() => {
    for (const controller of pending.values()) controller.abort()
    pending.clear()
  })

  async function retry(key) {
    if (!applied.value || !sections.includes(key)) return
    const path = key === 'hot' ? 'hot-spots?days=30&limit=10' : `${key}?${toQuery(applied.value)}`
    pending.get(key)?.abort()
    const controller = new AbortController()
    pending.set(key, controller)
    panels[key] = { ...blank(), loading: true }
    try {
      const data = await request('/admin/stats/' + path, { signal: controller.signal })
      if (controller.signal.aborted) return
      if (!data || (key === 'overview' ? typeof data !== 'object' || Array.isArray(data) : !Array.isArray(data))) {
        throw new Error('返回的统计数据格式不正确')
      }
      panels[key] = { ...blank(), data }
    } catch (cause) {
      if (!controller.signal.aborted) panels[key] = { ...blank(), error: errorText(cause) }
    } finally {
      if (pending.get(key) === controller) pending.delete(key)
    }
  }

  function load() {
    validation.value = rangeError(dates.startDate, dates.endDate)
    if (validation.value) return
    applied.value = { ...dates }
    return Promise.allSettled(sections.map(retry))
  }

  return { dates, applied, panels, validation, load, retry }
}
