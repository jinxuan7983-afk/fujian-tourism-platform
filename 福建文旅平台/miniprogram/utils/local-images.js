// 本地真机调试通过 HTTP API 读取签名图片并转换为微信临时文件。
const single = new Set(['coverUrl', 'avatarUrl', 'authorAvatarUrl', 'previewUrl'])
const multiple = new Set(['galleryUrls', 'imageUrls'])
const temporaryFile = /^(wxfile:\/\/|http:\/\/tmp\/)/
// 只对公开列表封面请求缩略图。详情、相册、编辑预览和局域网只读网关仍使用原链接。
function listCovers(value, path) {
  if (!/^\/(spots|recommendations|hotels|notes|articles|activities|me\/favorites)(?:\?|$)/.test(path)) return value
  const rows = Array.isArray(value) ? value : value?.items
  if (!Array.isArray(rows)) return value
  const mapped = rows.map(row => {
    const url = row?.coverUrl
    if (typeof url !== 'string' || !/^\/api\/v1\/media\/[1-9]\d*\?scope=PUBLIC(?:_(?:ARTICLE|ACTIVITY|HOTEL|ROOM|NOTE))?&/.test(url)
      || /[?&]thumbnail=/.test(url)) return row
    return { ...row, coverUrl: url + '&thumbnail=true' }
  })
  return Array.isArray(value) ? mapped : { ...value, items: mapped }
}
function prepare(value, apiBase, richContent = false, deploymentMode, path = '') {
  const lan = deploymentMode === 'lan'
  if (!lan) value = listCovers(value, path)
  const useDownload = lan && typeof wx.downloadFile === 'function'
  if ((!lan && !/^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/.test(apiBase || '')) || (!useDownload && typeof wx.getImageInfo !== 'function')) return value
  let platform
  try { platform = (wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()).platform } catch (_) { return value }
  if (!['android', 'ios'].includes(platform)) return value
  const origin = apiBase.slice(0, -7), pending = new Map()
  const local = source => {
    if (typeof source !== 'string') return Promise.resolve(source)
    const url = source.startsWith('/api/v1/media/') ? origin + source : source
    // Do not turn arbitrary HTTP resources into locally trusted image paths.
    if (!url.startsWith(origin + '/api/v1/media/') || !/^\d+\?/.test(url.slice((origin + '/api/v1/media/').length))) return Promise.resolve(source)
    if (lan && !/[?&]scope=PUBLIC(?:&|$)/.test(url)) return Promise.resolve(source)
    if (!pending.has(url)) pending.set(url, new Promise(resolve => {
      let finished = false
      let download
      const finish = result => { if (!finished) { finished = true; clearTimeout(timer); resolve(result) } }
      const timeout = useDownload ? 5000 : 8000
      const timer = setTimeout(() => { finish(source); download?.abort?.() }, timeout)
      try {
        if (useDownload) {
          download = wx.downloadFile({ url, timeout,
            success: result => finish(result.statusCode === 200 && temporaryFile.test(result.tempFilePath) ? result.tempFilePath : source),
            fail: () => finish(source)
          })
          return
        }
        wx.getImageInfo({ src: url,
          success: result => finish(temporaryFile.test(result.path) ? result.path : source),
          fail: () => finish(source)
        })
      } catch (_) { finish(source) }
    }))
    return pending.get(url)
  }
  const html = async source => {
    const tags = source.match(/<img\b[^>]*>/g) || []
    const replacements = await Promise.all(tags.map(async tag => {
      const match = tag.match(/\bsrc="([^"\s]+)"/)
      if (!match) return tag
      const original = match[1], resolved = await local(original.replace(/&amp;/g, '&'))
      return resolved === original || !temporaryFile.test(resolved) ? tag : tag.replace(original, resolved)
    }))
    let i = 0
    return source.replace(/<img\b[^>]*>/g, () => replacements[i++])
  }
  const walk = async item => {
    if (Array.isArray(item)) return Promise.all(item.map(walk))
    if (!item || typeof item !== 'object') return item
    const pairs = await Promise.all(Object.entries(item).map(async ([key, data]) => [key,
      single.has(key) ? await local(data) : multiple.has(key) && Array.isArray(data) ? await Promise.all(data.map(local))
        : richContent && key === 'content' && typeof data === 'string' ? await html(data) : await walk(data)]))
    return Object.fromEntries(pairs)
  }
  return walk(value)
}
module.exports = { prepare }
