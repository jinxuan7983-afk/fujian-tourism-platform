/**
 * 组装查询串：跳过 undefined、null 与空字符串。
 *
 * Element Plus 的可清除下拉在点 X 后会把 v-model 置为 undefined，
 * 直接交给 URLSearchParams 会序列化成字符串 "undefined"：
 * 后端把 categoryId=undefined 当编号解析会报“编号格式不正确”，
 * city=undefined 则会静默返回 0 条。所有筛选请求统一走这里。
 */
export function toQuery(params = {}) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue
    const text = typeof value === 'string' ? value.trim() : String(value)
    if (text === '') continue
    search.set(key, text)
  }
  return search.toString()
}
