function format(day, money) {
  let statusText
  if (day.saleStatus === 'UNCONFIGURED') statusText = '所选日期尚未开放预订，请更换日期'
  else if (day.saleStatus === 'CLOSED') statusText = '所选日期暂停预订，请更换日期'
  else if (day.saleStatus === 'OPEN' && day.availableCount <= 0) statusText = '所选日期已售罄，请更换日期'
  else if (day.saleStatus === 'OPEN' && !day.bookable) statusText = '所选日期已过预订截止时间，请更换日期'
  else if (day.bookable) statusText = `可售 ${day.availableCount} 份`
  else statusText = '所选日期暂不可预订，请更换日期'
  return Object.assign({}, day, { statusText, priceText: day.priceCents == null ? '暂无报价' : money(day.priceCents) })
}
module.exports = { format }
