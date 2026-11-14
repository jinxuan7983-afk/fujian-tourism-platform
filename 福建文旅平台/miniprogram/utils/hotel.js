function validId(value) { return /^[1-9]\d{0,18}$/.test(value || '') && !(value.length === 19 && value > '9223372036854775807') }
function decodeQuery(value) { if (typeof value !== 'string') return ''; try { return decodeURIComponent(value) } catch (_) { return '' } }
function validDate(value) { if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false; const time = Date.parse(value + 'T00:00:00+08:00'); return Number.isFinite(time) && new Date(time + 8 * 3600000).toISOString().slice(0,10) === value }
function addDays(value, days) { return new Date(Date.parse(value + 'T00:00:00+08:00') + (days * 24 + 8) * 3600000).toISOString().slice(0,10) }
function nights(checkIn, checkOut) { return validDate(checkIn) && validDate(checkOut) ? (Date.parse(checkOut + 'T00:00:00+08:00') - Date.parse(checkIn + 'T00:00:00+08:00')) / 86400000 : NaN }
function bookingTarget(options) {
  const quantity = String(options.quantity || ''), count = nights(options.checkIn, options.checkOut)
  if (!validId(options.hotelId) || !validId(options.roomTypeId) || !/^[1-5]$/.test(quantity) || count < 1 || count > 14 || !Number.isFinite(count)) return null
  return '/pages/hotel/booking?hotelId=' + options.hotelId + '&roomTypeId=' + options.roomTypeId + '&checkIn=' + options.checkIn + '&checkOut=' + options.checkOut + '&quantity=' + quantity
}
function availabilityView(data, money) {
  const days = data.days.map(day => {
    let statusText = '房量充足'
    if (day.saleStatus === 'UNCONFIGURED') statusText = '尚未开放报价'
    else if (day.saleStatus !== 'OPEN') statusText = '暂未开放预订'
    else if (day.availableCount < data.quantity) statusText = `房量不足（剩余${day.availableCount}间）`
    const hasPrice = day.priceCents != null
    return Object.assign({}, day, {
      statusText, hasPrice,
      priceText: hasPrice ? money(day.priceCents) : '',
      subtotalText: hasPrice ? money(day.priceCents * data.quantity) : ''
    })
  })
  return Object.assign({}, data, {
    days,
    affectedDays: days.filter(day => data.unavailableDates.includes(day.date)),
    cutoffReached: !data.bookable && data.unavailableDates.length === 0,
    hasAmount: data.amountCents != null,
    amountText: data.amountCents != null ? money(data.amountCents) : ''
  })
}
module.exports = { validId, validDate, addDays, nights, bookingTarget, decodeQuery, availabilityView }
