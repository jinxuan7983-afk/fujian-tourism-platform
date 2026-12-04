import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { useSpotEditor } from '../admin/src/useSpotEditor.js'
import { useInventoryCalendar } from '../admin/src/useInventoryCalendar.js'
import { addDays } from '../admin/src/booking.js'

const { effectScope } = createRequire(new URL('../admin/package.json', import.meta.url))('vue')

function requests() {
  const calls = []
  const request = (url, options) => new Promise((resolve, reject) => calls.push({ url, options, resolve, reject }))
  return { calls, request }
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
  calls[1].resolve()
  await save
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
