import { Zip, ZipDeflate, strToU8 } from 'fflate'
import { refundLabel, statusLabel } from './booking.js'

const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageRels = 'http://schemas.openxmlformats.org/package/2006/relationships'
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const headers = ['订单编号', '类型', '景点或酒店', '票种或房型', '使用或入住日', '离店日', '数量', '单位', '演示金额（元）', '订单状态', '退款状态', '联系电话（脱敏）', '创建时间']
const widths = [40, 10, 30, 28, 17, 15, 9, 9, 19, 19, 22, 22, 23]
const letters = 'ABCDEFGHIJKLM'

const parts = {
  '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="${mime}.main+xml"/>
    <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
    <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  </Types>`,
  '_rels/.rels': `<Relationships xmlns="${packageRels}">
    <Relationship Id="rId1" Type="${relNs}/officeDocument" Target="xl/workbook.xml"/>
  </Relationships>`,
  'xl/workbook.xml': `<workbook xmlns="${sheetNs}" xmlns:r="${relNs}">
    <sheets><sheet name="演示预订订单" sheetId="1" r:id="rId1"/></sheets>
  </workbook>`,
  'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packageRels}">
    <Relationship Id="rId1" Type="${relNs}/worksheet" Target="worksheets/sheet1.xml"/>
    <Relationship Id="rId2" Type="${relNs}/styles" Target="styles.xml"/>
  </Relationships>`,
  'xl/styles.xml': `<styleSheet xmlns="${sheetNs}">
    <numFmts count="2">
      <numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>
      <numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/>
    </numFmts>
    <fonts count="2">
      <font><sz val="11"/><name val="Microsoft YaHei"/></font>
      <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/></font>
    </fonts>
    <fills count="3">
      <fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
      <fill><patternFill patternType="solid"><fgColor rgb="FF24564A"/><bgColor indexed="64"/></patternFill></fill>
    </fills>
    <borders count="1"><border/></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="5">
      <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
      <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
      <xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
      <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
      <xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    </cellXfs>
    <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
  </styleSheet>`
}

// 用户输入始终写成内联字符串，保留前导零和公式前缀，禁止生成公式或外部链接。
function escapeText(value) {
  return String(value ?? '').replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/_x([0-9a-f]{4})_/gi, '_x005F_x$1_')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function rowXml(index, cells) {
  const body = cells.map((value, column) => {
    const ref = letters[column] + index
    if (index > 1 && ['E', 'F', 'M'].includes(ref[0])) {
      if (ref[0] === 'F' && value === '') return ''
      // Excel 不保存时区。自然日按原值写入，创建时间换算为北京时间后取整到秒。
      const timestamp = ref[0] === 'M'
      const seconds = Math.floor(Date.parse(value) / 1000) + (timestamp ? 8 * 3600 : 0)
      if (!Number.isFinite(seconds)) throw new Error('订单日期异常，请刷新后重试')
      return `<c r="${ref}" s="${timestamp ? 4 : 3}"><v>${seconds / 86400 + 25569}</v></c>`
    }
    if (index > 1 && (ref[0] === 'G' || ref[0] === 'I')) {
      if (!Number.isSafeInteger(value) || value < 0) throw new Error('订单数量或金额异常，请刷新后重试')
      return ref[0] === 'G' ? `<c r="${ref}"><v>${value}</v></c>`
        : `<c r="${ref}" s="2"><v>${(value / 100).toFixed(2)}</v></c>`
    }
    return `<c r="${ref}" t="inlineStr" s="${index === 1 ? 1 : 0}"><is><t xml:space="preserve">${escapeText(value)}</t></is></c>`
  })
  return `<row r="${index}"${index === 1 ? ' ht="24" customHeight="1"' : ''}>${body.join('')}</row>`
}

function orderCells(row) {
  const hotel = row.orderType === 'HOTEL'
  if (!hotel && row.orderType !== 'TICKET') throw new Error('订单类型异常，请刷新后重试')
  const phone = row.contactPhoneMasked
  const masked = typeof phone === 'string' && /^(?:\*{7}|\d{3}\*{4})\d{4}$/.test(phone) ? '*******' + phone.slice(-4) : ''
  return [row.orderNo, hotel ? '住宿' : '门票', row.resourceName, row.productName,
    hotel ? row.checkIn : row.useDate, hotel ? row.checkOut : '', row.quantity, hotel ? '间' : '份',
    row.amountCents, statusLabel(row.orderType, row.status), refundLabel(row), masked,
    row.createdAt]
}

// 分页写入并压缩工作表，不汇总所有订单明细。
export function createOrderWorkbook() {
  const chunks = []
  const zip = new Zip((error, bytes) => {
    if (error) throw error
    chunks.push(bytes)
  })
  for (const [path, xml] of Object.entries(parts)) {
    const file = new ZipDeflate(path)
    zip.add(file)
    file.push(strToU8(xml), true)
  }
  const sheet = new ZipDeflate('xl/worksheets/sheet1.xml', { level: 3 })
  zip.add(sheet)
  const cols = widths.map((width, i) => `<col min="${i+1}" max="${i+1}" width="${width}" customWidth="1"/>`).join('')
  sheet.push(strToU8(`<worksheet xmlns="${sheetNs}">
    <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
    <cols>${cols}</cols><sheetData>${rowXml(1, headers)}`))
  let index = 1
  return {
    append(rows) {
      sheet.push(strToU8(rows.map(row => rowXml(++index, orderCells(row))).join('')))
    },
    finish() {
      sheet.push(strToU8(`</sheetData><autoFilter ref="A1:M${index}"/></worksheet>`), true)
      zip.end()
      return new Blob(chunks, { type: mime })
    }
  }
}

// 列表采用偏移分页。跨页时复核首批可导出字段，忽略与表格无关的临时封面链接。
export async function exportOrderWorkbook(request, { query, total, signal, onProgress }) {
  if (!Number.isSafeInteger(total) || total < 1) throw new Error('当前没有可导出的订单')
  if (total > 1048575) throw new Error('订单数超出 Excel 单表上限，请缩小筛选范围')
  const size = 50
  const params = new URLSearchParams(query)
  params.set('size', size)
  params.delete('revealPhone')
  const changed = '订单列表已变化，请重新查询后再导出'
  async function read(page) {
    signal?.throwIfAborted()
    params.set('page', page)
    const data = await request(`/admin/orders?${params}`, { signal })
    signal?.throwIfAborted()
    const expected = Math.min(size, total - (page - 1) * size)
    if (data?.total !== total || data.page !== page || data.size !== size ||
        !Array.isArray(data.items) || data.items.length !== expected) throw new Error(changed)
    return data.items
  }

  const book = createOrderWorkbook()
  const seen = new Set()
  let first
  for (let page = 1; page <= Math.ceil(total / size); page++) {
    const rows = await read(page)
    for (const row of rows) {
      const id = row?.orderNo
      if (typeof id !== 'string' || !id.trim() || seen.has(id)) throw new Error(changed)
      seen.add(id)
    }
    if (page === 1 && total > size) first = JSON.stringify(rows.map(orderCells))
    book.append(rows)
    onProgress?.(seen.size)
  }
  if (first && first !== JSON.stringify((await read(1)).map(orderCells))) throw new Error(changed)
  signal?.throwIfAborted()
  return book.finish()
}
