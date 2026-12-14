import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { useSpotEditor as createSpotEditor } from '../admin/src/useSpotEditor.js'
import { useInventoryCalendar } from '../admin/src/useInventoryCalendar.js'
import { addDays } from '../admin/src/booking.js'

const { effectScope } = createRequire(new URL('../admin/package.json', import.meta.url))('vue')

function requests() {
  const calls = []
  const request = (url, options) => new Promise((resolve, reject) => calls.push({ url, options, resolve, reject }))
  return { calls, request }
}

function memoryStorage() {
  const values = new Map()
  return {
    values, getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  }
}

function useSpotEditor(request, notify, onSaved, storage = memoryStorage(), adminId = '42') {
  return createSpotEditor(request, notify, onSaved, { activeAdmin: () => adminId, storage: () => storage })
}

test('保存目标与最新打开的景点一致，即使同版本的旧详情最后返回', async () => {
  const { calls, request } = requests()
  const saved = []
  const editor = useSpotEditor(request, assert.fail, id => saved.push(id))
  const a = editor.edit({ id: '1' }), b = editor.edit({ id: '2' })
  calls[1].resolve({ id: '2', name: 'B', version: 1 })
  await b
  calls[0].resolve({ id: '1', name: 'A', version: 1 })
  await a
  assert.equal(editor.form.name, 'B')
  editor.formRef.value = { validate: async () => true }
  const save = editor.save()
  await Promise.resolve()
  assert.equal(calls[2].url, '/admin/spots/2')
  assert.equal(calls[2].options.body.name, 'B')
  assert.equal(calls[2].options.body.version, 1)
  calls[2].resolve()
  await save
  assert.deepEqual(saved, ['2'])
})

test('迟到的上传不会写入新表单或解锁新表单的上传', async () => {
  const { calls, request } = requests()
  const editor = useSpotEditor(request, assert.fail, assert.fail)
  const file = new Blob(['demo'])
  await editor.edit()
  const first = editor.uploadFile({ file })
  editor.closeEditor()
  await editor.edit()
  const second = editor.uploadFile({ file }, true)
  calls[0].resolve({ id: '1', previewUrl: 'old' })
  await first
  assert.equal(editor.form.coverAssetId, '')
  assert.equal(editor.uploading.value, true)
  await editor.save()
  assert.equal(calls.length, 2)
  calls[1].resolve({ id: '2', previewUrl: 'new' })
  await second
  assert.deepEqual(editor.form.galleryAssetIds, ['2'])
})

test('已关闭的编辑请求不能重新打开抽屉，重复提交只写一次', async () => {
  const { calls, request } = requests()
  const editor = useSpotEditor(request, assert.fail, () => {})
  const pending = editor.edit({ id: '1' })
  editor.closeEditor()
  calls[0].resolve({ id: '1' })
  await pending
  assert.equal(editor.drawer.value, false)
  await editor.edit()
  editor.formRef.value = { validate: async () => true }
  const save = editor.save()
  await editor.save()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].options.method, 'POST')
  calls[1].resolve({ id: '3' })
  await save
})

test('创建回包丢失后重新打开后台，核对并打开原景点', async () => {
  const { calls, request } = requests()
  const storage = memoryStorage()
  const errors = []
  const original = useSpotEditor(request, error => errors.push(error), assert.fail, storage)
  await original.edit()
  original.form.name = '已写入的草稿'
  original.formRef.value = { validate: async () => true }
  const saving = original.save()
  await Promise.resolve()
  const key = calls[0].options.headers['Idempotency-Key']
  assert.match(key, /^[a-f0-9-]{36}$/)
  assert.deepEqual([...storage.values.values()], [key])
  calls[0].reject(new Error('断网'))
  await saving
  assert.equal(errors.length, 1)
  original.closeEditor()

  const reopened = useSpotEditor(request, assert.fail, assert.fail, storage)
  const editing = reopened.edit()
  assert.equal(calls[1].url, '/admin/spots?page=1&size=1&creationKey=' + key)
  calls[1].resolve({ creationKey: key, items: [{ id: '19' }] })
  await Promise.resolve()
  assert.equal(calls[2].url, '/admin/spots/19')
  calls[2].resolve({ id: '19', name: '已写入的草稿', version: 1 })
  await editing
  assert.equal(reopened.editingId.value, '19')
  assert.equal(reopened.form.name, '已写入的草稿')
  assert.match(reopened.receiptNotice.value, /已打开原景点/)
  assert.equal(storage.values.size, 0)
  assert.equal(calls.filter(entry => entry.options?.method === 'POST').length, 1)
})

test('查询暂未返回结果时沿用同一请求号，其他管理员不会继承', async () => {
  const { calls, request } = requests()
  const storage = memoryStorage()
  const editor = useSpotEditor(request, () => {}, () => {}, storage)
  await editor.edit()
  editor.formRef.value = { validate: async () => true }
  const original = editor.save()
  await Promise.resolve()
  const key = calls[0].options.headers['Idempotency-Key']
  calls[0].reject(new Error('等待超时'))
  await original
  editor.closeEditor()

  const other = useSpotEditor(request, assert.fail, assert.fail, storage, '43')
  await other.edit()
  assert.equal(other.editingId.value, null)
  assert.equal(calls.length, 1)

  const reopen = editor.edit()
  calls[1].resolve({ creationKey: key, items: [] })
  await reopen
  const retry = editor.save()
  await Promise.resolve()
  assert.match(calls[2].url, new RegExp(key + '$'))
  calls[2].resolve({ creationKey: key, items: [] })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(calls[3].options.headers['Idempotency-Key'], key)
  calls[3].resolve({ id: '21' })
  await retry
  assert.equal(storage.values.size, 0)
})

for (const kind of ['tickets', 'room-types']) {
  test(`${kind} 日期改变或加载失败后拦截旧库存写入，重试只保存新范围`, async t => {
    const { calls, request } = requests()
    const scope = effectScope()
    t.after(() => scope.stop())
    const calendar = scope.run(() => useInventoryCalendar({ kind, product: { id: '1' } }, request))
    const oldDate = calendar.range.startDate, nextDate = addDays(oldDate, 1)
    const row = date => ({ date, priceCents: 100, totalCount: 5, saleStatus: 'OPEN', version: 1 })
    const initial = calendar.load()
    calls[0].resolve([row(oldDate)])
    await initial
    assert.equal(calendar.canEdit.value, true)
    const late = calendar.load()
    calendar.range.startDate = calendar.range.endDate = nextDate
    calls[1].resolve([row(oldDate)])
    await late
    assert.equal(calendar.canEdit.value, false)
    const failed = calendar.load()
    calls[2].reject(new Error('断网'))
    await failed
    calendar.fill()
    await calendar.save()
    assert.equal(calls.length, 3)
    assert.deepEqual(calendar.days.value, [])
    assert.match(calendar.error.value, /断网/)
    const retry = calendar.load()
    calls[3].resolve([row(nextDate)])
    await retry
    calendar.fill()
    const save = calendar.save()
    assert.equal(calls[4].url, `/admin/${kind}/1/calendar`)
    assert.deepEqual(calls[4].options.body.days.map(day => day.date), [nextDate])
    calls[4].resolve()
    await Promise.resolve()
    calls[5].reject(new Error('读取失败'))
    await save
    assert.match(calendar.error.value, /已保存.*读取失败/)
    assert.equal(calendar.canEdit.value, false)
  })
}

for (const kind of ['tickets', 'room-types']) {
  test(kind + ' 补缺只写入未配置日期，不覆盖已售、关售日期和版本', async t => {
    const scope = effectScope()
    t.after(() => scope.stop())
    const calls = []
    const request = async (url, options) => {
      if (options) { calls.push(options.body.days); return }
      const start = new URL(url, 'http://localhost').searchParams.get('startDate')
      return [
        { date: start, saleStatus: 'CLOSED', priceCents: 9999, totalCount: 10, version: 5 },
        { date: addDays(start, 1), saleStatus: 'OPEN', priceCents: 1600, totalCount: 5, soldCount: 5, version: 6 },
        { date: addDays(start, 2), saleStatus: 'UNCONFIGURED', priceCents: null, totalCount: 0, version: null }
      ]
    }
    const cal = scope.run(() => useInventoryCalendar({ kind, product: { id: '2' } }, request))
    await cal.nextMonth()
    assert.equal(cal.range.endDate, addDays(cal.range.startDate, 29))
    assert.equal(cal.range.startDate, kind === 'tickets' ? addDays(cal.today, 1) : cal.today)
    assert.equal(cal.canSaveMissing.value, false)
    await cal.save(true)
    assert.deepEqual(calls, [])
    cal.fillMissing()
    assert.equal(cal.canSaveMissing.value, true)
    await cal.load()
    assert.equal(cal.canSaveMissing.value, false)
    cal.fillMissing()
    assert.equal(cal.days.value[0].saleStatus, 'CLOSED')
    assert.equal(cal.days.value[1].priceCents, 1600)
    await cal.save(true)
    assert.deepEqual(calls, [[{ ...cal.bulk, date: addDays(cal.range.startDate, 2) }]])
  })
}
