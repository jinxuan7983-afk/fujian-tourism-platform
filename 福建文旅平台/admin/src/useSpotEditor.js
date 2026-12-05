import { reactive, ref } from 'vue'

const blank = () => ({
  categoryId: '', name: '', city: '福州', address: '', latitude: undefined, longitude: undefined,
  summary: '', description: '', openHours: '', foodIntro: '', coverAssetId: '', galleryAssetIds: [], tagIds: []
})

const creationKeyPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const savedMessage = '上次提交已保存，已打开原景点。请核对资料后再编辑。'

export function useSpotEditor(request, notify, onSaved, { activeAdmin, storage }) {
  const drawer = ref(false), formRef = ref(null), editingId = ref(null)
  const saving = ref(false), uploading = ref(false)
  const checkingCreation = ref(false), receiptNotice = ref('')
  const form = reactive(blank()), coverPreview = ref(''), galleryPreviews = ref([])
  let sequence = 0
  let creationIntent = null

  function receiptStorageKey(admin) {
    if (!admin) throw new Error('请重新登录后再保存景点')
    return 'fujian.admin.spot-creation.' + encodeURIComponent(admin)
  }

  function storedKey(admin) {
    const key = storage().getItem(receiptStorageKey(admin))
    return creationKeyPattern.test(key || '') ? key : null
  }

  function forget(admin, key) {
    try {
      if (storedKey(admin) === key) storage().removeItem(receiptStorageKey(admin))
    } catch (_) {
      // An unremoved key can be checked again without creating a duplicate.
    }
  }

  async function fetchDetail(id) {
    const detail = await request(`/admin/spots/${id}`)
    if (String(detail?.id) !== String(id)) throw new Error('景点详情编号不一致，请重新打开')
    return detail
  }

  async function findCreated(key) {
    const data = await request(`/admin/spots?page=1&size=1&creationKey=${key}`)
    if (data?.creationKey !== key || !Array.isArray(data.items) || data.items.length > 1) {
      throw new Error('未能核对上次提交，请稍后重试')
    }
    if (!data.items.length) return null
    const id = data.items[0]?.id
    if (!/^[1-9]\d*$/.test(String(id))) throw new Error('未能核对上次提交，请稍后重试')
    return fetchDetail(id)
  }

  function showDetail(detail) {
    const values = blank()
    for (const key of Object.keys(values)) form[key] = detail?.[key] ?? values[key]
    if (detail) form.version = detail.version
    else delete form.version
    coverPreview.value = detail?.coverUrl || ''
    galleryPreviews.value = detail?.galleryUrls || []
    editingId.value = detail?.id ?? null
    drawer.value = true
  }

  function closeEditor() {
    ++sequence
    drawer.value = false
    saving.value = false
    uploading.value = false
    checkingCreation.value = false
    receiptNotice.value = ''
    creationIntent = null
    editingId.value = null
  }

  async function edit(row) {
    if (drawer.value) return
    const current = ++sequence
    const admin = activeAdmin()
    checkingCreation.value = !row
    receiptNotice.value = ''
    try {
      const key = row ? null : storedKey(admin)
      const detail = row ? await fetchDetail(row.id) : key ? await findCreated(key) : null
      if (current !== sequence || admin !== activeAdmin()) return
      creationIntent = key && !detail ? { admin, key } : null
      if (key && detail) {
        receiptNotice.value = savedMessage
        forget(admin, key)
      } else if (key) {
        receiptNotice.value = '暂未查到上次提交结果。重新填写后保存会继续核对同一次提交。'
      }
      showDetail(detail)
    } catch (error) { if (current === sequence) notify(error) }
    finally { if (current === sequence) checkingCreation.value = false }
  }

  async function uploadFile(options, gallery = false) {
    if (!drawer.value || saving.value || uploading.value) return
    if (gallery && form.galleryAssetIds.length >= 9) return notify(new Error('最多上传9张相册图片'))
    const current = sequence
    const data = new FormData()
    data.append('file', options.file)
    data.append('purpose', 'RESOURCE_IMAGE')
    uploading.value = true
    try {
      const asset = await request('/assets', { method: 'POST', body: data })
      if (current !== sequence) return
      if (gallery) {
        form.galleryAssetIds.push(asset.id)
        galleryPreviews.value.push(asset.previewUrl)
      } else {
        form.coverAssetId = asset.id
        coverPreview.value = asset.previewUrl
        formRef.value?.clearValidate('coverAssetId')
      }
      return asset
    } catch (error) {
      if (current === sequence) notify(error)
      throw error
    } finally { if (current === sequence) uploading.value = false }
  }

  async function save() {
    if (!drawer.value || !formRef.value || saving.value || uploading.value) return
    const current = sequence
    const id = editingId.value
    const admin = activeAdmin()
    const stillEditing = () => current === sequence && admin === activeAdmin()
    saving.value = true
    try {
      try { await formRef.value.validate() } catch { return }
      if (!stillEditing()) return
      if (id) {
        await request(`/admin/spots/${id}`, { method: 'PUT', body: { ...form } })
      } else {
        const previousKey = (creationIntent?.admin === admin ? creationIntent.key : null) || storedKey(admin)
        if (previousKey) {
          const detail = await findCreated(previousKey)
          if (!stillEditing()) return
          if (detail) {
            showDetail(detail)
            receiptNotice.value = savedMessage
            forget(admin, previousKey)
            creationIntent = null
            return
          }
        }
        const key = previousKey || crypto.randomUUID()
        if (!storedKey(admin)) storage().setItem(receiptStorageKey(admin), key)
        creationIntent = { admin, key }
        const detail = await request('/admin/spots', {
          method: 'POST', headers: { 'Idempotency-Key': key }, body: { ...form }
        })
        if (!stillEditing()) return
        if (!/^[1-9]\d*$/.test(String(detail?.id))) throw new Error('未能确认保存结果，请重试核对')
        forget(admin, key)
      }
      if (!stillEditing()) return
      closeEditor()
      await onSaved(id)
    } catch (error) {
      if (stillEditing()) {
        if (!id && creationIntent) receiptNotice.value = '上次保存尚未确认。可以重试或关闭后重新打开以核对结果。'
        notify(error)
      }
    }
    finally { if (current === sequence) saving.value = false }
  }

  return {
    drawer, formRef, editingId, form, coverPreview, galleryPreviews, saving, uploading,
    checkingCreation, receiptNotice, edit, uploadFile, save, closeEditor
  }
}
