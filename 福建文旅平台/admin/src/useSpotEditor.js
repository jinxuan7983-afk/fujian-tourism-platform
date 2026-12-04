import { reactive, ref } from 'vue'

const blank = () => ({
  categoryId: '', name: '', city: '福州', address: '', latitude: undefined, longitude: undefined,
  summary: '', description: '', openHours: '', foodIntro: '', coverAssetId: '', galleryAssetIds: [], tagIds: []
})

export function useSpotEditor(request, notify, onSaved) {
  const drawer = ref(false), formRef = ref(null), editingId = ref(null)
  const saving = ref(false), uploading = ref(false)
  const form = reactive(blank()), coverPreview = ref(''), galleryPreviews = ref([])
  let sequence = 0

  function closeEditor() {
    ++sequence
    drawer.value = false
    saving.value = false
    uploading.value = false
    editingId.value = null
  }

  async function edit(row) {
    if (drawer.value) return
    const current = ++sequence
    try {
      const detail = row ? await request(`/admin/spots/${row.id}`) : null
      if (current !== sequence) return
      if (row && String(detail?.id) !== String(row.id)) throw new Error('景点详情编号不一致，请重新打开')
      const values = blank()
      for (const key of Object.keys(values)) form[key] = detail?.[key] ?? values[key]
      if (detail) form.version = detail.version
      else delete form.version
      coverPreview.value = detail?.coverUrl || ''
      galleryPreviews.value = detail?.galleryUrls || []
      editingId.value = detail?.id ?? null
      drawer.value = true
    } catch (error) { if (current === sequence) notify(error) }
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
    saving.value = true
    try {
      try { await formRef.value.validate() } catch { return }
      if (current !== sequence) return
      await request(`/admin/spots${id ? '/' + id : ''}`, { method: id ? 'PUT' : 'POST', body: { ...form } })
      if (current !== sequence) return
      closeEditor()
      await onSaved(id)
    } catch (error) { if (current === sequence) notify(error) }
    finally { if (current === sequence) saving.value = false }
  }

  return { drawer, formRef, editingId, form, coverPreview, galleryPreviews, saving, uploading, edit, uploadFile, save, closeEditor }
}
