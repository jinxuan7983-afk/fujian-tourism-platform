// USB 真机调试仍使用电脑回环 HTTP；新版微信 image 组件拒绝直接显示 HTTP。
// 仅将本机 API 的签名图片读取为微信临时文件，HTTPS、音频及其他地址保持原状。
const single = new Set(['coverUrl', 'avatarUrl', 'authorAvatarUrl', 'previewUrl'])
const multiple = new Set(['galleryUrls', 'imageUrls'])
function prepare(value, apiBase, richContent = false) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/.test(apiBase || '') || typeof wx.getImageInfo !== 'function') return value
  let platform
  try { platform = (wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()).platform } catch (_) { return value }
  if (!['android', 'ios'].includes(platform)) return value
  const origin = apiBase.slice(0, -7), pending = new Map()
  const local = source => {
    if (typeof source !== 'string') return Promise.resolve(source)
    const url = source.startsWith('/api/v1/media/') ? origin + source : source
    // Do not turn arbitrary HTTP resources into locally trusted image paths.
    if (!url.startsWith(origin + '/api/v1/media/') || !/^\d+\?/.test(url.slice((origin + '/api/v1/media/').length))) return Promise.resolve(source)
    if (!pending.has(url)) pending.set(url, new Promise(resolve => {
      let finished = false
      const finish = result => { if (!finished) { finished = true; clearTimeout(timer); resolve(result) } }
      const timer = setTimeout(() => finish(source), 8000)
      try {
        wx.getImageInfo({ src: url,
          success: result => finish(result.path && /^(wxfile:\/\/|http:\/\/tmp\/)/.test(result.path) ? result.path : source),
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
      return resolved === original || !/^(wxfile:\/\/|http:\/\/tmp\/)/.test(resolved) ? tag : tag.replace(original, resolved)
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
