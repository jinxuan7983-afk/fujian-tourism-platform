const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const flow = require('../miniprogram/utils/login-flow')
const session = require('../miniprogram/utils/session')
let stored, calls, pages
beforeEach(() => {
  stored = null; calls = []; pages = []
  global.getCurrentPages = () => pages
  global.wx = {
    getStorageSync: () => stored, setStorageSync: (_, value) => { stored = value }, removeStorageSync: () => { stored = null },
    navigateTo: value => calls.push(['navigateTo', value]), navigateBack: value => calls.push(['navigateBack', value]),
    switchTab: value => calls.push(['switchTab', value]), redirectTo: value => calls.push(['redirectTo', value])
  }
})
test('仅接收已实现公开页面，保留内容筛选并规范参数顺序', () => {
  for (const url of ['/pages/index/index', '/pages/me/index', '/pages/spot/detail?id=2', '/pages/content/detail?type=articles&id=44']) assert.equal(flow.safeReturn(url), url)
  assert.equal(flow.safeReturn(encodeURIComponent('/pages/content/list?city=福州&type=activities&phase=ENDED')), '/pages/content/list?type=activities&phase=ENDED&city=%E7%A6%8F%E5%B7%9E')
})
test('拒绝外站、路径穿越、未知及重复参数，不携带凭证返回', () => {
  for (const value of [null, {}, 'https://example.com', '//example.com', '/pages/../admin', '/pages/auth/index', '/pages/spot/detail?id=2&id=3', '/pages/me/index?token=secret', '/pages/content/list?type=articles&__proto__=x', '/pages/content/list?type=articles&city=%0A', '/pages/content/list?type=articles&city=%zz', '/pages/content/list?type=articles??x', '/pages/content/list?type=unknown']) assert.equal(flow.safeReturn(value), '/pages/index/index')
})
test('详情编号只允许正整数字符串且不超过数据库上限', () => {
  for (const id of ['0','01','-1','1.0','NaN','9223372036854775808','10000000000000000000']) assert.equal(flow.safeReturn('/pages/spot/detail?id='+id), '/pages/index/index')
  assert.equal(flow.safeReturn('/pages/spot/detail?id=9223372036854775807'), '/pages/spot/detail?id=9223372036854775807')
})
test('游客跳转登录只返回false；已有身份不导航、不自动提交业务', () => {
  assert.equal(flow.open('/pages/me/index'), false)
  assert.deepEqual(calls, [['navigateTo', { url:'/pages/auth/index?returnTo=%2Fpages%2Fme%2Findex' }]])
  calls = []; session.save({ token:'test-token', subjectType:'USER', expiresAt:new Date(Date.now()+60000).toISOString() })
  assert.equal(flow.open('/pages/me/index'), true); assert.deepEqual(calls, [])
})
test('成功后返回完全相同的上一页，保留页面内未提交数据', () => {
  pages = [{ route:'pages/content/list', options:{type:'activities',city:'福州',phase:'ENDED'} }, {route:'pages/auth/index'}]
  flow.finish('/pages/content/list?city=福州&phase=ENDED&type=activities')
  assert.deepEqual(calls, [['navigateBack',{delta:1}]])
})
test('相同路由但详情编号不同必须打开正确详情', () => {
  pages = [{ route:'pages/spot/detail', options:{id:'2'} }, {route:'pages/auth/index'}]
  flow.finish('/pages/spot/detail?id=3')
  assert.deepEqual(calls, [['redirectTo',{url:'/pages/spot/detail?id=3'}]])
})
test('登录独立进入时返回tab；非法返回地址回首页', () => {
  flow.finish('/pages/me/index'); flow.finish('https://example.com')
  assert.deepEqual(calls, [['switchTab',{url:'/pages/me/index'}], ['switchTab',{url:'/pages/index/index'}]])
})
test('编辑资料是可独立打开的回跳页，拒绝身份和其他附加参数', () => {
  const target = '/pages/me/edit'
  assert.equal(flow.safeReturn(encodeURIComponent(target)), target)
  for (const suffix of ['?token=secret', '?id=7', '?returnTo=%2Fpages%2Fme%2Findex']) {
    assert.equal(flow.safeReturn(target + suffix), '/pages/index/index')
  }
  pages = [{ route: 'pages/me/edit' }, { route: 'pages/auth/index' }]
  flow.finish(target)
  pages = [{ route: 'pages/me/index' }, { route: 'pages/auth/index' }]
  flow.finish(target)
  assert.deepEqual(calls, [['navigateBack', { delta: 1 }], ['redirectTo', { url: target }]])
})
test('取消登录仅返回浏览；独立登录页取消回首页', () => {
  pages = [{route:'pages/spot/detail',options:{id:'2'}},{route:'pages/auth/index'}]
  flow.cancel(); pages = [{route:'pages/auth/index'}]; flow.cancel()
  assert.deepEqual(calls, [['navigateBack',{delta:1}],['switchTab',{url:'/pages/index/index'}]])
})
test('M2登录返回保留原预订页面与订单目标，拒绝额外身份或凭证参数', () => {
  const booking = '/pages/booking/index?scenicId=289&ticketProductId=2', number = 'T' + 'a'.repeat(32)
  assert.equal(flow.safeReturn('/pages/booking/index?ticketProductId=2&scenicId=289'), booking)
  assert.equal(flow.safeReturn('/pages/orders/index'), '/pages/orders/index')
  assert.equal(flow.safeReturn('/pages/orders/detail?orderNo=' + number), '/pages/orders/detail?orderNo=' + number)
  pages = [{ route:'pages/booking/index', options:{scenicId:'289',ticketProductId:'2'}, unsavedContact:'保留草稿' }, {route:'pages/auth/index'}]
  flow.finish(booking); assert.deepEqual(calls, [['navigateBack',{delta:1}]]); assert.equal(pages[0].unsavedContact, '保留草稿')
  for (const url of [booking+'&userId=9', booking+'&token=secret', '/pages/orders/index?userId=9', '/pages/orders/detail?orderNo='+number+'&token=secret', '/pages/booking/index?scenicId=0&ticketProductId=2']) assert.equal(flow.safeReturn(url), '/pages/index/index')
})
test('M5社区登录返回保留编辑目标与详情编号，拒绝额外参数', () => {
  assert.equal(flow.safeReturn('/pages/community/list'), '/pages/community/list')
  assert.equal(flow.safeReturn('/pages/community/detail?id=12'), '/pages/community/detail?id=12')
  assert.equal(flow.safeReturn('/pages/community/edit'), '/pages/community/edit')
  assert.equal(flow.safeReturn('/pages/community/edit?id=12'), '/pages/community/edit?id=12')
  for (const url of ['/pages/community/mine', '/pages/community/comments', '/pages/community/favorites']) assert.equal(flow.safeReturn(url), url)
  pages = [{ route:'pages/community/detail', options:{id:'12'} }, { route:'pages/auth/index' }]
  flow.finish('/pages/community/detail?id=12'); assert.deepEqual(calls, [['navigateBack',{delta:1}]])
  for (const url of ['/pages/community/detail?id=0', '/pages/community/edit?token=secret', '/pages/community/mine?userId=9', '/pages/community/detail?id=1&id=2']) assert.equal(flow.safeReturn(url), '/pages/index/index')
})
test('未指定票种的门票链接登录后回到原表单，仍拒绝无效与额外参数', () => {
  const target = '/pages/booking/index?scenicId=28'
  pages = [{ route: 'pages/booking/index', options: { scenicId: '28' } }, { route: 'pages/auth/index' }]
  assert.equal(flow.safeReturn(target), target)
  flow.finish(target)
  assert.deepEqual(calls, [['navigateBack', { delta: 1 }]])
  for (const suffix of ['&ticketProductId=', '&ticketProductId=0', '&name=example', '&scenicId=29']) {
    assert.equal(flow.safeReturn(target + suffix), '/pages/index/index')
  }
})
