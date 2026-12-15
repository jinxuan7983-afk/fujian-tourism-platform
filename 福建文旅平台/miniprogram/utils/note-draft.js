// 本机草稿与服务端新建回执分开存放。只缓存可编辑字段与资源编号，不缓存登录凭据、签名链接或临时路径。
const validId = id => typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id) &&
  (id.length < 19 || id <= '9223372036854775807')
function scope(runtime, owner) {
  if (!runtime.apiBase || runtime.deploymentMode === 'lan' || !validId(owner)) return ''
  return ['fujian-note-draft-v1', runtime.deploymentMode || 'local', runtime.sessionNamespace || '',
    runtime.apiBase, owner].map(encodeURIComponent).join(':')
}

function valid(item) {
  return item && Number.isSafeInteger(item.version) && item.version >= 0 &&
    typeof item.title === 'string' && item.title.length <= 60 &&
    typeof item.content === 'string' && item.content.length <= 10000 &&
    (item.scenicId === '' || validId(item.scenicId)) &&
    Array.isArray(item.imageAssetIds) && item.imageAssetIds.length <= 9 &&
    item.imageAssetIds.every(validId) && new Set(item.imageAssetIds).size === item.imageAssetIds.length
}

function snapshot(data) {
  return { version: data.version, title: data.title, content: data.content,
    scenicId: data.scenicId, imageAssetIds: data.images.map(image => image.id) }
}

function matches(item, data) {
  return item.title.trim() === data.title && item.content.trim() === data.content &&
    item.scenicId === data.scenicId && item.imageAssetIds.join(',') === data.images.map(image => image.id).join(',')
}

// 同一篇游记可能同时有两个编辑页。写入和删除前都检查当前值，避免旧页面覆盖新页面。
function conflict() {
  return Object.assign(new Error('本机草稿已在其他页面修改，请重新打开核对。'), { code: 'LOCAL_DRAFT_CONFLICT' })
}

function open(storage, namespace, id) {
  const key = namespace + ':' + (id || 'new')
  function read() {
    const item = storage.getStorageSync(key)
    return valid(item) ? item : null
  }
  let current = read()
  function verify() {
    if (JSON.stringify(read()) !== JSON.stringify(current)) throw conflict()
  }
  return {
    id, get current() { return current }, verify,
    write(item) {
      if (!valid(item)) throw new Error('草稿内容超出可保存范围。')
      verify()
      storage.setStorageSync(key, item)
      current = item
    },
    clear() {
      if (!current) return
      verify()
      storage.removeStorageSync(key)
      current = null
    }
  }
}

function clearOwner(storage, runtime, owner) {
  const namespace = scope(runtime, owner)
  if (!namespace) return
  try {
    for (const key of storage.getStorageInfoSync().keys) {
      if (key.startsWith(namespace + ':')) storage.removeStorageSync(key)
    }
  } catch (_) { /* 本地缓存异常不能阻塞退出。 */ }
}

module.exports = { scope, open, snapshot, matches, clearOwner, conflict }
