function validId(value) { return /^[1-9]\d{0,18}$/.test(value || '') && !(value.length === 19 && value > '9223372036854775807') }
function decodeQuery(value) { if (typeof value !== 'string') return ''; try { return decodeURIComponent(value) } catch (_) { return '' } }
function validDate(value) { if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false; const time = Date.parse(value + 'T00:00:00+08:00'); return Number.isFinite(time) && new Date(time + 8 * 3600000).toISOString().slice(0,10) === value }
function addDays(value, days) { return new Date(Date.parse(value + 'T00:00:00+08:00') + (days * 24 + 8) * 3600000).toISOString().slice(0,10) }
function nights(checkIn, checkOut) { return validDate(checkIn) && validDate(checkOut) ? (Date.parse(checkOut + 'T00:00:00+08:00') - Date.parse(checkIn + 'T00:00:00+08:00')) / 86400000 : NaN }
function staySelection(options, today) {
  const count = nights(options.checkIn, options.checkOut), quantity = String(options.quantity || '')
  if (!validDate(today) || !Number.isFinite(count) || count < 1 || count > 14 || !/^[1-5]$/.test(quantity) || options.checkIn < today || options.checkOut > addDays(today, 90)) return null
  return { checkIn: options.checkIn, checkOut: options.checkOut, quantity: Number(quantity), nightCount: count }
}
function stayDates(checkIn, checkOut, today) {
  const maxDate = addDays(today, 89)
  const arrival = validDate(checkIn) && checkIn >= today && checkIn <= maxDate ? checkIn : addDays(today, 1)
  const minCheckout = addDays(arrival, 1)
  const lastNightLimit = addDays(arrival, 14)
  const bookingLimit = addDays(today, 90)
  const maxCheckout = lastNightLimit < bookingLimit ? lastNightLimit : bookingLimit
  const departure = validDate(checkOut) && checkOut >= minCheckout && checkOut <= maxCheckout ? checkOut : minCheckout
  const dates = { checkIn: arrival, checkOut: departure, minDate: today, maxDate, minCheckout, maxCheckout }
  if ((checkIn || checkOut) && (arrival !== checkIn || departure !== checkOut)) {
    dates.dateNotice = '原日期已不在当前可选范围，已更新日期，请核对。'
  }
  return dates
}
function stayDateChange(field, value, selection, today) {
  const checkIn = field === 'checkIn' ? value : selection.checkIn
  const checkOut = field === 'checkOut' ? value : selection.checkOut
  const dates = stayDates(checkIn, checkOut, today)
  if (dates.checkIn !== checkIn) return { dateNotice: '请选择预订窗口内的入住日期。' }
  if (field === 'checkOut' && dates.checkOut !== checkOut) {
    if (!validDate(checkOut)) return { dateNotice: '请选择有效的离店日期。' }
    if (checkOut < dates.minCheckout) return { dateNotice: '离店至少比入住晚一天。' }
    return { dateNotice: `离店最晚可选${dates.maxCheckout}。` }
  }
  if (field === 'checkIn') {
    const previousNights = nights(selection.checkIn, selection.checkOut)
    if (dates.checkOut !== checkOut) {
      const stayLength = previousNights >= 1 && previousNights <= 14 ? previousNights : 1
      const preferredDeparture = addDays(checkIn, stayLength)
      dates.checkOut = preferredDeparture <= dates.maxCheckout ? preferredDeparture : dates.maxCheckout
      const updatedNights = nights(checkIn, dates.checkOut)
      const reason = updatedNights < stayLength ? '受预订窗口限制，' : ''
      return { ...dates, dateNotice: `${reason}离店日已调整为${dates.checkOut}，共${updatedNights}晚。报价将按新日期重新计算。` }
    }
    const updatedNights = nights(checkIn, checkOut)
    if (checkIn !== selection.checkIn) {
      return { ...dates, dateNotice: `离店日仍为${checkOut}，当前共${updatedNights}晚。报价将按新日期重新计算。` }
    }
  }
  return { ...dates, dateNotice: '' }
}
function stayQuoteView(quote, selection, money) {
  const unknown = { available: false, amountText: '', roomTypeId: '', status: null, statusText: '报价暂不可用，进入详情重新查询' }
  if (!quote || quote.checkIn !== selection.checkIn || quote.checkOut !== selection.checkOut || quote.quantity !== selection.quantity || quote.nightCount !== selection.nightCount) return unknown
  if (quote.status === 'AVAILABLE') {
    if (!validId(quote.roomTypeId) || !Number.isSafeInteger(quote.amountCents) || quote.amountCents < 0) return unknown
    return { available: true, amountText: money(quote.amountCents), roomTypeId: quote.roomTypeId, status: quote.status, statusText: '' }
  }
  const labels = { NO_ROOMS: '暂无可预订房型', CUTOFF: '所选入住日已结束，请修改入住日期', UNAVAILABLE: '所选日期或间数暂无可订房型' }
  if (typeof quote.status !== 'string' || !Object.prototype.hasOwnProperty.call(labels, quote.status)) return unknown
  return { ...unknown, status: quote.status, statusText: labels[quote.status] }
}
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
module.exports = { validId, validDate, addDays, nights, staySelection, stayDates, stayDateChange, stayQuoteView, bookingTarget, decodeQuery, availabilityView }
