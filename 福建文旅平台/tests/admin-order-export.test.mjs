import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { exportOrderWorkbook } from '../admin/src/orderWorkbook.js'

const { unzipSync, strFromU8 } = createRequire(new URL('../admin/package.json', import.meta.url))('fflate')
const order = {
  orderNo: '00000000000000001', orderType: 'HOTEL', productName: '双床房', resourceName: '海湾 & <测试>',
  checkIn: '2026-12-13', checkOut: '2026-12-14', createdAt: '2026-12-12T23:02+08:00',
  quantity: 2, amountCents: 32999, status: 'CONFIRMED', refundStatus: 'NONE',
  contactPhoneMasked: '*******6789', contactPhone: '1'.repeat(11), contactName: '不得导出的姓名'
}

function pageData(page, total) {
  const size = 50
  const offset = (page - 1) * size
  const items = Array.from({ length: Math.min(size, total - offset) }, (_, i) => ({
    ...order, orderNo: String(offset + i + 1).padStart(17, '0')
  }))
  return { page, size, total, items }
}

async function decode(blob) {
  assert.equal(blob.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()))
  const xml = Object.values(files).map(bytes => strFromU8(bytes)).join('\n')
  assert.doesNotMatch(xml, /1{11}|不得导出的姓名|<f[ >]|<hyperlink|TargetMode="External"/)
  assert.match(strFromU8(files['xl/workbook.xml']), /演示预订订单/)
  return strFromU8(files['xl/worksheets/sheet1.xml'])
}

test('按筛选逐页请求订单列表，导出完整工作簿，仅保留脱敏电话，日期与金额使用数值单元格', async () => {
  const calls = [], progress = []
  const query = 'type=HOTEL&status=CONFIRMED&overdue=true'
  const signal = new AbortController().signal
  const blob = await exportOrderWorkbook(async (path, options) => {
    const url = new URL(path, 'https://example.invalid')
    assert.equal(url.pathname, '/admin/orders')
    assert.equal(options.signal, signal)
    const page = Number(url.searchParams.get('page'))
    assert.equal(url.searchParams.toString(), query + '&size=50&page=' + page)
    calls.push(page)
    const data = pageData(page, 101)
    data.items[0].coverUrl = 'ignore-' + calls.length
    return data
  }, { query, total: 101, signal, onProgress: n => progress.push(n) })
  assert.deepEqual(calls, [1, 2, 3, 1])
  assert.deepEqual(progress, [50, 100, 101])
  const sheet = await decode(blob)
  assert.equal(sheet.match(/<row /g).length, 102)
  assert.match(sheet, /<autoFilter ref="A1:M102"/)
  assert.match(sheet, /<c r="A2" t="inlineStr"[^<]*<is><t [^>]+>00000000000000001</)
  assert.match(sheet, /00000000000000101</)
  assert.match(sheet, /海湾 &amp; &lt;测试&gt;/)
  assert.match(sheet, /待入住/)
  assert.match(sheet, /\*{7}6789/)
  assert.match(sheet, /<c r="I2" s="2"><v>329\.99<\/v>/)
  assert.match(sheet, /<c r="E2" s="3"><v>\d+<\/v>/)
  const serial = Number(sheet.match(/<c r="M2" s="4"><v>([\d.]+)</)[1])
  assert.equal(new Date(Math.round((serial - 25569) * 86400000)).toISOString(), '2026-12-12T23:02:00.000Z')
})

test('门票核销与退款中文显示，公式前缀按文本写入，异常手机号字段不回退到明文', async () => {
  const data = pageData(1, 2)
  for (const row of data.items) Object.assign(row, {
    orderType: 'TICKET', useDate: '2026-12-14', status: 'COMPLETED', contactPhoneMasked: order.contactPhone,
    productName: '+SUM(A1:A2)\u0000', resourceName: '古城</t><f>1</f>'
  })
  data.items[0].orderNo = '=2+3'
  Object.assign(data.items[1], { status: 'CANCELLED', refundStatus: 'REFUNDED', contactPhoneMasked: '130****6789' })
  const sheet = await decode(await exportOrderWorkbook(async () => data, { total: 2 }))
  assert.match(sheet, /<c r="A2" t="inlineStr"[^<]*<is><t [^>]+>=2\+3</)
  assert.match(sheet, /\+SUM\(A1:A2\)</)
  assert.match(sheet, /已核销/)
  assert.match(sheet, /已模拟退款/)
  assert.equal(sheet.match(/\*{7}6789/g).length, 1)
  assert.doesNotMatch(sheet, /130\*|r="F2"|r="F3"/)
})

test('总数漂移、页码异常、短页、重复订单或复核首页变更均中止，不交付部分文件', async () => {
  for (const mutate of [
    data => { data.total++ },
    data => { data.page-- },
    data => { data.items.pop() },
    data => { data.items[0].orderNo = order.orderNo },
    (data, call) => { if (call === 3) data.items[0].status = 'CHECKED_IN' }
  ]) {
    let call = 0
    await assert.rejects(exportOrderWorkbook(async () => {
      const data = pageData(++call === 2 ? 2 : 1, 51)
      if (call > 1) mutate(data, call)
      return data
    }, { total: 51 }), /重新查询/)
  }
})

test('请求失败或中途取消后停止读取，忽略迟到响应', async () => {
  const controller = new AbortController()
  let calls = 0
  await assert.rejects(exportOrderWorkbook(async () => {
    calls++
    controller.abort()
    return pageData(1, 51)
  }, { total: 51, signal: controller.signal }), { name: 'AbortError' })
  assert.equal(calls, 1)
  await assert.rejects(exportOrderWorkbook(async () => {
    if (++calls === 3) throw new Error('网络错误')
    return pageData(1, 51)
  }, { total: 51 }), /网络错误/)
  assert.equal(calls, 3)
})

test('无数据、超出单表容量及非法金额不会生成文件', async () => {
  for (const total of [0, 1048576]) {
    await assert.rejects(exportOrderWorkbook(() => assert.fail('不应请求'), { total }), /没有可导出|单表上限/)
  }
  const data = pageData(1, 1)
  data.items[0].amountCents = '=2+3'
  await assert.rejects(exportOrderWorkbook(async () => data, { total: 1 }), /金额异常/)
})
