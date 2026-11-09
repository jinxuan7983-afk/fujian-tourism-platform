// 编辑表单需要保留已停用的历史选项；完整读取分页，避免只显示前50项。
export async function loadDictionary(type, fetcher) {
  if (!['categories', 'tags'].includes(type)) throw new Error('未知数据字典')
  const first = await fetcher(`/admin/${type}?page=1&size=50`)
  const result = [...first.items]
  const pages = Math.ceil(first.total / 50)
  for (let page = 2; page <= pages; page++) result.push(...(await fetcher(`/admin/${type}?page=${page}&size=50`)).items)
  return result.filter((item, index, all) => all.findIndex(other => other.id === item.id) === index)
}
