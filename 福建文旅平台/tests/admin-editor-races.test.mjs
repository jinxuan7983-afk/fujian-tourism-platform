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
    const calendar = scope.run(() => useInventoryCalendar({ kind, product: { id: '1' } }, request, { confirmOverwrite: () => true }))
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
    await Promise.resolve()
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

function inventoryFixture(t, kind, confirmOverwrite = assert.fail) {
  const scope = effectScope()
  t.after(() => scope.stop())
  const writes = []
  const saved = new Map()
  const request = async (url, options) => {
    if (options) {
      writes.push(options.body.days)
      for (const day of options.body.days) saved.set(day.date, { ...day, version: (day.version ?? 0) + 1 })
      return
    }
    const start = new URL(url, 'http://localhost').searchParams.get('startDate')
    return Array.from({ length: 14 }, (_, i) => {
      const date = addDays(start, i)
      return saved.get(date) ?? (i === 0
        ? { date, priceCents: 4500, totalCount: 8, saleStatus: 'CLOSED', version: 4 }
        : { date, priceCents: null, totalCount: 0, saleStatus: 'UNCONFIGURED', version: null })
    })
  }
  const cal = scope.run(() => useInventoryCalendar({ kind, product: { id: '7' } }, request, { confirmOverwrite }))
  cal.range.startDate = addDays(cal.today, 1)
  cal.range.endDate = addDays(cal.today, 14)
  return { cal, writes, saved }
}

for (const kind of ['tickets', 'room-types']) {
  test(kind + ' 普通保存只写有改动的日期，未配置日期和改回原值的日期不写入', async t => {
    const { cal, writes } = inventoryFixture(t, kind)
    await cal.load()
    const [configured, empty] = cal.days.value
    configured.totalCount++
    configured.totalCount--
    assert.equal(cal.changes.value.length, 0)
    await cal.save()
    assert.deepEqual(writes, [])
    configured.priceCents = 4600
    await cal.save()
    assert.deepEqual(writes, [[{ date: configured.date, priceCents: 4600, totalCount: 8, saleStatus: 'CLOSED', version: 4 }]])
    assert.equal(cal.missing.value.length, 13)
    assert.equal(cal.changes.value.length, 0)
    cal.days.value[1].totalCount = 12
    await cal.save()
    assert.deepEqual(writes[1], [{ date: empty.date, priceCents: 0, totalCount: 12, saleStatus: 'CLOSED' }])
    assert.equal(cal.missing.value.length, 12)
  })

  test(kind + ' 批量覆盖先确认摘要，取消后保留编辑，确认后才提交', async t => {
    const prompts = []
    const { cal, writes } = inventoryFixture(t, kind, summary => {
      prompts.push(summary)
      return prompts.length > 1
    })
    await cal.load()
    cal.fill()
    await cal.save()
    assert.match(prompts[0], /变更 14 天，新增 13 天，覆盖已有配置 1 天/)
    assert.match(prompts[0], /1 天改价，1 天调整总量，1 天切换售卖状态/)
    assert.deepEqual(writes, [])
    assert.equal(cal.changes.value.length, 14)
    assert.equal(cal.saving.value, false)
    await cal.save()
    assert.equal(prompts.length, 2)
    assert.equal(writes.length, 1)
    assert.equal(writes[0][0].version, 4)
    assert.equal(writes[0].length, 14)
    assert.equal(cal.changes.value.length, 0)
  })

  test(kind + ' 确认期间阻止双击，日期切换后丢弃迟到的确认', async t => {
    let resolve
    const { cal, writes } = inventoryFixture(t, kind, () => new Promise(done => { resolve = done }))
    await cal.load()
    cal.fill()
    const previous = cal.save()
    assert.equal(cal.saving.value, true)
    await cal.save()
    cal.range.startDate = addDays(cal.today, 2)
    await cal.load()
    resolve(true)
    await previous
    assert.deepEqual(writes, [])
    assert.equal(cal.changes.value.length, 0)
    assert.equal(cal.canEdit.value, true)
  })

  test(kind + ' 仅保存补缺支持明确填入零库存关售，保留已配置日期的未提交草稿', async t => {
    const { cal, writes } = inventoryFixture(t, kind)
    await cal.load()
    cal.days.value[0].priceCents = 4700
    Object.assign(cal.bulk, { priceCents: 0, totalCount: 0, saleStatus: 'CLOSED' })
    cal.fillMissing()
    assert.equal(cal.changes.value.length, 14)
    await cal.save(true)
    assert.equal(writes[0].length, 13)
    assert.ok(writes[0].every(day => day.version == null && day.saleStatus === 'CLOSED'))
    assert.equal(cal.days.value[0].priceCents, 4700)
    assert.equal(cal.changes.value.length, 1)
    await cal.save()
    assert.deepEqual(writes[1], [{ date: cal.range.startDate, priceCents: 4700, totalCount: 8, saleStatus: 'CLOSED', version: 4 }])
  })

  test(kind + ' 仅保存补缺后不把旧草稿套到并发更新的新版本上', async t => {
    const { cal, writes, saved } = inventoryFixture(t, kind)
    await cal.load()
    const date = cal.range.startDate
    cal.days.value[0].priceCents = 4700
    saved.set(date, { date, priceCents: 5000, totalCount: 8, saleStatus: 'CLOSED', version: 5 })
    cal.fillMissing()
    await cal.save(true)
    assert.match(cal.error.value, /其他人修改/)
    assert.equal(cal.days.value[0].priceCents, 5000)
    assert.equal(cal.days.value[0].version, 5)
    assert.equal(cal.changes.value.length, 0)
    await cal.save()
    assert.equal(writes.length, 1)
  })

  test(kind + ' 版本冲突保留本地改动，主动重载后重新建立基准', async t => {
    const { calls, request } = requests()
    const scope = effectScope()
    t.after(() => scope.stop())
    const cal = scope.run(() => useInventoryCalendar({ kind, product: { id: '7' } }, request))
    const date = addDays(cal.today, 1)
    const initial = cal.load()
    const day = { date, priceCents: 4500, totalCount: 8, saleStatus: 'CLOSED', version: 4 }
    calls[0].resolve([day])
    await initial
    cal.days.value[0].priceCents = 4700
    const save = cal.save()
    calls[1].reject({ code: 'VERSION_CONFLICT', message: '日历已变化', details: { conflictDates: [date] } })
    await save
    assert.ok(cal.error.value.includes(date))
    assert.deepEqual(cal.changes.value, [{ ...day, priceCents: 4700 }])
    const reload = cal.load()
    calls[2].resolve([{ ...day, priceCents: 5000, version: 5 }])
    await reload
    assert.equal(cal.changes.value.length, 0)
    assert.equal(cal.error.value, '')
    assert.equal(cal.days.value[0].priceCents, 5000)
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
