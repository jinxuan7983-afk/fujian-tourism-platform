// 仅允许从当前景点的公开列表进入已注册的详情页。
const targets = {
  hotels: '/pages/hotel/detail?id=',
  guides: '/pages/content/detail?type=articles&id=',
  notes: '/pages/community/detail?id='
}

function listPath(kind, scenicId) {
  if (!/^[1-9]\d*$/.test(scenicId)) return ''
  if (kind === 'guides') return `/articles?page=1&size=2&category=GUIDE&scenicId=${scenicId}`
  if (kind === 'hotels' || kind === 'notes') return `/${kind}?page=1&size=2&scenicId=${scenicId}`
  return ''
}

function cards(kind, result, spot, media) {
  if (!Array.isArray(result?.items)) throw new Error('关联内容暂不可用')
  const rows = []
  for (const item of result.items) {
    if (!/^[1-9]\d*$/.test(item?.id) || rows.some(row => row.id === String(item.id))) continue
    if (item.scenicId != null && String(item.scenicId) !== String(spot.id)) continue
    // 旧服务可能忽略 scenicId，未提及景点的普通攻略不能列为关联攻略。
    if (kind === 'guides' && (item.category !== 'GUIDE' || !spot.name
      || ![item.title, item.summary].some(text => typeof text === 'string' && text.includes(spot.name)))) continue
    const title = kind === 'hotels' ? item.name : item.title
    const subtitle = kind === 'hotels' ? item.address : kind === 'guides' ? item.summary : item.excerpt
    if (typeof title !== 'string' || !title.trim()) continue
    rows.push({
      id: String(item.id), title: title.trim(), subtitle: typeof subtitle === 'string' ? subtitle : '',
      coverUrl: typeof item.coverUrl === 'string' && item.coverUrl ? media(item.coverUrl) : ''
    })
    if (rows.length === 2) break
  }
  return rows
}

function detailPath(group, id) {
  if (!group || !Object.prototype.hasOwnProperty.call(targets, group.kind) || !group.items.some(row => row.id === id)) return ''
  return targets[group.kind] + id
}

module.exports = { listPath, cards, detailPath }
