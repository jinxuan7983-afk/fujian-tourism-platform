function hasPrice(day) {
  return Number.isSafeInteger(day.priceCents) && day.priceCents >= 0
}

function canBook(day, quantity, today) {
  return Boolean(day && day.saleStatus === 'OPEN' && day.bookable === true &&
    typeof day.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day.date) && day.date > today &&
    Number.isSafeInteger(day.availableCount) && day.availableCount >= quantity &&
    hasPrice(day) && Number.isSafeInteger(day.priceCents * quantity))
}

function suggestedDates(calendar, quantity, today) {
  return calendar.filter(day => canBook(day, quantity, today))
    .sort((left, right) => left.date.localeCompare(right.date)).slice(0, 3)
}

function format(day, money, today) {
  const priced = hasPrice(day)
  const cutoffReached = Boolean(today && day.date <= today)
  const bookable = day.saleStatus === 'OPEN' && day.bookable === true && priced && !cutoffReached
  let statusText
  if (day.saleStatus === 'UNCONFIGURED') statusText = '所选日期尚未开放预订，请更换日期'
  else if (day.saleStatus === 'CLOSED') statusText = '所选日期暂停预订，请更换日期'
  else if (day.saleStatus === 'OPEN' && day.availableCount <= 0) statusText = '所选日期已售罄，请更换日期'
  else if (day.saleStatus === 'OPEN' && (cutoffReached || !day.bookable)) statusText = '所选日期已过预订截止时间，请更换日期'
  else if (!priced) statusText = '所选日期暂无报价，请更换日期'
  else if (bookable) statusText = `可售 ${day.availableCount} 份`
  else statusText = '所选日期暂不可预订，请更换日期'
  return Object.assign({}, day, {
    bookable,
    statusText,
    priceText: priced ? money(day.priceCents) : '暂无报价'
  })
}
module.exports = { format, canBook, suggestedDates }
