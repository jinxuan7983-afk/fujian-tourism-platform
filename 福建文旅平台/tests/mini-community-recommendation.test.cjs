const { test } = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path')
function harness(file, { storage = new Map(), runtime = {}, user = '1' } = {}) {
  let definition, responder = async () => ({}), identity = { profile: { id: user } }, nextKey = 1
  const calls = [], navigation = [], events = [], toasts = []
  const dependencies = {
    '../../utils/api': { spot: x => x, media: x => x, request: async (url, options) => { calls.push({ url, ...options }); return responder(url, options) } },
    '../../utils/session': { get: () => identity }, '../../utils/community': { note: x => x, dateText: x => x, excerpt: x => x, STATUS: {}, identityKey: value => value ? value.profile.id + ':' + (value.token || '') : '' },
    '../../utils/login-flow': { open: x => { navigation.push(x); return false } },
    '../../utils/behavior': { recordPage: (...args) => events.push(args.slice(1)), uuid: () => 'key-' + nextKey++ },
    '../../utils/community-receipt': require('../miniprogram/utils/community-receipt')
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/' + file + '.js'),'utf8'), { require: name => dependencies[name], Page: x => { definition = x }, getApp: () => ({globalData:{logoutVersion:0,...runtime}}), setTimeout: cb => cb(), clearTimeout() {}, wx: { setNavigationBarTitle() {}, showToast: x => toasts.push(x), redirectTo: x => navigation.push(x.url), navigateTo: x => navigation.push(x.url), getStorageSync: key => storage.get(key), setStorageSync: (key,value) => storage.set(key,value), removeStorageSync: key => storage.delete(key) } })
  const page = { ...definition, _owner: '1:', data: structuredClone(definition.data), setData(values) { for (const [key,value] of Object.entries(values)) { const parts=key.replace(/\[(\d+)\]/g,'.$1').split('.'); let parent=this.data; for(const part of parts.slice(0,-1)) parent=parent[part]; parent[parts.at(-1)]=value } } }
  return { page, calls, navigation, events, toasts, storage, respond: fn => { responder=fn }, identity: value => { identity=value } }
}
const deferred = () => { let resolve, reject; const promise=new Promise((a,b)=>{resolve=a;reject=b}); return { promise, resolve, reject } }
async function editorHarness() {
  const h=harness('community/edit');h.respond(async()=>({items:[],total:0}));h.page.onLoad({});h.page.onShow();await new Promise(setImmediate);h.calls.length=0;return h
}

test('首页推荐使用返回理由和景点编号，点击进入真实景点详情', async () => {
  const h=harness('index/index');h.respond(async()=>[{spot:{id:'8',name:'鼓浪屿',coverUrl:'url'},reasonCode:'HOT',reasonText:'近期受到旅人关注',score:1}]);await h.page.loadRecommendations()
  assert.equal(h.page.data.recommendations[0].id,'8');assert.equal(h.page.data.recommendations[0].reasonText,'近期受到旅人关注');assert.equal(h.page.data.recommendationsLoading,false)
  h.page.open({currentTarget:{dataset:{id:'8'}}});assert.equal(h.navigation[0],'/pages/spot/detail?id=8')
})
test('较早推荐响应不能覆盖新请求，推荐失败不影响景点目录', async () => {
  const h=harness('index/index'),old=deferred();let count=0;h.respond(()=>++count===1?old.promise:Promise.resolve([{spot:{id:'2'}}]))
  const a=h.page.loadRecommendations();await h.page.loadRecommendations();old.resolve([{spot:{id:'1'}}]);await a;assert.equal(h.page.data.recommendations[0].id,'2')
  h.page.data.items=[{id:'3'}];h.respond(async()=>{throw new Error('推荐连接失败')});await h.page.loadRecommendations();assert.equal(h.page.data.recommendations.length,0);assert.equal(h.page.data.items[0].id,'3');assert.match(h.page.data.recommendationsError,/连接失败/)
})
test('游记详情成功才记NOTE事件，下架后清除正文与旧评论', async () => {
  const h=harness('community/detail');h.page._id='7';h.respond(async url=>url.includes('/comments')?{items:[],total:0}:{id:'7',title:'坊巷游记'})
  await h.page.load();assert.equal(h.events.length,1);assert.deepEqual(h.events[0],['NOTE','7'])
  h.page.data.comments=[{content:'旧评论'}];h.respond(async()=>{throw Object.assign(new Error('已下架'),{code:'NOT_FOUND'})});await h.page.refresh()
  assert.equal(h.page.data.note,null);assert.equal(h.page.data.comments.length,0);assert.equal(h.page.data.unavailable,true);assert.equal(h.events.length,1)
})
test('游客点赞只进入登录页；登录用户提交明确目标态，重复点击被抑制', async () => {
  const h=harness('community/detail');h.page._id='7';h.page.data.note={liked:false,likeCount:0};h.identity(null);await h.page.toggleLike();assert.equal(h.calls.length,0);assert.equal(h.navigation[0],'/pages/community/detail?id=7')
  h.identity({profile:{id:'1'}});const wait=deferred();h.respond(()=>wait.promise);const first=h.page.toggleLike();await h.page.toggleLike();assert.equal(h.calls.length,1);assert.equal(h.calls[0].data.liked,true);wait.resolve({liked:true,likeCount:1});await first;assert.equal(h.page.data.note.likeCount,1)
})
test('评论提交保持先审后发，不直接追加公开评论', async () => {
  const h=harness('community/detail');h.page._id='7';h.page.data.note={id:'7'};h.page.data.commentText='想去看看';h.respond(async()=>({status:'PENDING'}));await h.page.submitComment();assert.equal(h.calls[0].data.content,'想去看看');assert.equal(h.page.data.comments.length,0);assert.equal(h.page.data.commentText,'');assert.match(h.toasts[0].title,/审核/)
})
test('新游记先保存草稿再按服务端版本提交，重复提交被抑制', async () => {
  const h=await editorHarness(),wait=deferred();h.page.data.title='三坊七巷';h.page.data.content='这是一篇用于隔离测试的游记正文，达到提交所需的最小长度。';h.page.data.dirty=true
  h.respond((url)=>url.endsWith('/submit')?wait.promise:Promise.resolve({id:'9',version:3,status:'DRAFT',title:h.page.data.title,content:h.page.data.content,imageAssetIds:[]}));const pending=h.page.submit();await new Promise(setImmediate);await h.page.submit();assert.equal(h.calls.length,2);assert.equal(h.calls[0].method,'POST');assert.equal(h.calls[1].data.version,3);wait.resolve({id:'9',version:4,status:'PENDING'});await pending;assert.equal(h.navigation[0],'/pages/community/mine')
})
test('评论响应丢失时用原请求号重试，成功后再次评论使用新请求号', async () => {
  const h=harness('community/detail')
  h.page._id='7'
  h.page.data.note={id:'7'}
  const lost=new Error('网络连接失败')
  h.respond(async()=>{throw lost})
  h.page.data.commentText='想去看看'
  await h.page.submitComment()
  assert.equal(h.page.data.commentText,'想去看看')
  assert.equal(h.page.data.sending,false)
  h.respond(async()=>({id:'1',status:'PENDING'}))
  await h.page.submitComment()
  assert.equal(h.calls.length,2)
  assert.equal(h.calls[1].creationKey,h.calls[0].creationKey)
  assert.ok(h.calls[1].creationKey)
  h.page.data.commentText='想去看看'
  await h.page.submitComment()
  assert.notEqual(h.calls[2].creationKey,h.calls[1].creationKey)
})
test('评论已提交但回包丢失，重新打开时显示上次结果且不会重发', async () => {
  const first = harness('community/detail')
  first.page._id = '7'
  first.page.data.note = { id: '7' }
  first.page.data.commentText = '仅输入框内的评论正文'
  first.respond(async () => { throw new Error('网络连接失败') })
  await first.page.submitComment()
  const key = first.calls[0].creationKey
  assert.deepEqual([...first.storage.values()], [key])
  assert.doesNotMatch(JSON.stringify([...first.storage]), /仅输入框内/)
  first.page.onUnload()

  const next = harness('community/detail', { storage: first.storage })
  next.respond(async url => url === '/me/comments?creationKey=' + key
    ? { creationKey: key, result: { id: '51', status: 'PENDING' } }
    : url === '/notes/7' ? { id: '7', title: '测试游记' } : { items: [], total: 0 })
  next.page.onLoad({ id: '7' })
  next.page.onShow()
  await new Promise(setImmediate)
  assert.match(next.page.data.commentNotice, /已找到上次发送的评论/)
  assert.equal(next.page.data.commentChecking, false)
  next.page.data.commentText = '不应自动重发的评论'
  await next.page.submitComment()
  assert.equal(next.calls.filter(call => call.method === 'POST').length, 0)
  assert.equal(first.storage.size, 0)
  next.page.writeAnotherComment()
  assert.equal(next.page.data.commentNotice, '')
})
test('评论核对未查到时仍使用原编号，另一账号或环境不查询该回执', async () => {
  const { slot } = require('../miniprogram/utils/community-receipt')
  const runtime = { apiBase: 'http://127.0.0.1:8081/api/v1' }
  const key = '3b930b60-22ab-46e7-a385-06f9b789df0e'
  const storage = new Map([[slot(runtime, '1', 'comment:7'), key]])
  const init = async params => {
    const h = harness('community/detail', { storage, runtime, ...params })
    h.respond(async url => url.startsWith('/me/comments?')
      ? { creationKey: key, result: null }
      : url === '/notes/7' ? { id: '7', title: '测试游记' } : { items: [], total: 0 })
    h.page.onLoad({ id: '7' })
    await new Promise(setImmediate)
    return h
  }
  for (const options of [{ user: '2' }, { runtime: { apiBase: 'https://dev.example/api/v1', deploymentMode: 'cloud' } }]) {
    const other = await init(options)
    assert.equal(other.calls.some(call => call.url.startsWith('/me/comments?')), false)
  }
  const same = await init({ runtime: { apiBase: 'http://127.0.0.1:18081/api/v1' } })
  assert.equal(same.calls.some(call => call.url === '/me/comments?creationKey=' + key), true)
  same.page.data.commentText = '重新输入'
  same.respond(async () => ({ id: '55', status: 'PENDING' }))
  await same.page.submitComment()
  assert.equal(same.calls.at(-1).creationKey, key)
})
test('草稿已保存但回包丢失，从新建入口找回原草稿后使用更新而非新建', async () => {
  const first = await editorHarness()
  first.page.change({ title: '原始草稿', content: '仅输入框内的游记正文' })
  first.respond(async () => { throw new Error('网络连接失败') })
  await first.page.save()
  const key = first.calls[0].creationKey
  assert.deepEqual([...first.storage.values()], [key])
  assert.doesNotMatch(JSON.stringify([...first.storage]), /仅输入框内/)
  first.page.onUnload()
  const next = harness('community/edit', { storage: first.storage })
  next.respond(async url => url.startsWith('/spots?') ? { items: [], total: 0 }
    : url === '/me/notes?creationKey=' + key ? { creationKey: key, result: { id: '9', status: 'DRAFT' } }
      : { id: '9', title: '原始草稿', content: '已保存的正文', version: 3, status: 'DRAFT', imageAssetIds: [] })
  next.page.onLoad({})
  await new Promise(setImmediate)
  assert.equal(next.page.data.id, '9')
  assert.match(next.page.data.notice, /已找回/)
  assert.equal(first.storage.size, 0)
  next.page.change({ title: '继续编辑' })
  await next.page.save()
  assert.equal(next.calls.at(-1).url, '/me/notes/9')
  assert.equal(next.calls.at(-1).method, 'PUT')
  assert.equal(next.calls.at(-1).data.version, 3)
})
test('新建草稿响应丢失后，先重放原内容再把后续编辑保存到同一篇', async () => {
  const h=await editorHarness()
  h.page.change({ title: '原始标题', content: '原始草稿正文。' })
  const lost=new Error('网络连接失败')
  h.respond(async()=>{throw lost})
  await h.page.save()
  h.page.change({ title: '更新标题' })
  h.respond(async(_url,options)=>({ ...options.data, id:'9', version:options.method==='POST'?2:3, status:'DRAFT' }))
  await h.page.save()
  assert.equal(h.calls.length,2)
  assert.equal(h.calls[1].method,'POST')
  assert.equal(h.calls[1].data.title,'原始标题')
  assert.ok(h.calls[1].creationKey)
  assert.equal(h.calls[1].creationKey,h.calls[0].creationKey)
  assert.equal(h.page.data.title,'更新标题')
  assert.equal(h.page.data.dirty,true)
  await h.page.save()
  assert.equal(h.calls[2].url,'/me/notes/9')
  assert.equal(h.calls[2].method,'PUT')
  assert.equal(h.calls[2].data.title,'更新标题')
  assert.equal(h.calls[2].data.version,2)
  assert.equal(h.page.data.dirty,false)
})
test('游记版本冲突保留作者输入与图片，不自动覆盖新版本', async () => {
  const h=await editorHarness();h.page._id='9';h.page.data.version=3;h.page.data.title='尚未保存的标题';h.page.data.images=[{id:'11',url:'private'}];h.respond(async()=>{throw Object.assign(new Error('版本已更新'),{code:'VERSION_CONFLICT'})});await h.page.save();assert.equal(h.page.data.title,'尚未保存的标题');assert.equal(h.page.data.images[0].id,'11');assert.equal(h.page.data.version,3);assert.equal(h.page.data.saving,false)
})
test('下架收藏禁止打开详情，但允许幂等取消本人关系', async () => {
  const h=harness('community/favorites');h.page.data.items=[{spotId:'3',available:false}];h.page.open({currentTarget:{dataset:{index:0}}});assert.equal(h.navigation.length,0)
  h.respond(async url=>url.includes('?')?{items:[],total:0}:{spotId:'3',favorite:false});await h.page.remove({currentTarget:{dataset:{id:'3'}}});assert.equal(h.calls[0].data.favorite,false);assert.equal(h.page.data.items.length,0)
})
test('社区本人列表退出或换账号后，旧响应不能填回原账号内容', async () => {
  for (const name of ['mine','comments','favorites']) {
    const h=harness('community/'+name),pending=deferred();h.respond(()=>pending.promise)
    const load=h.page.load(true);h.identity(null);h.page.onShow();pending.resolve({items:[{id:'9',spotId:'3',title:'旧身份内容'}],total:1});await load
    assert.equal(h.page.data.items.length,0);assert.equal(h.page.data.loggedIn,false)
    h.identity({profile:{id:'2'}});h.respond(async()=>({items:[],total:0}));h.page.onShow();await new Promise(setImmediate);assert.equal(h.page.data.items.length,0)
  }
})
test('编辑页在保存期间退出，不再自动提交到新账号，回页清除原草稿', async () => {
  const h=await editorHarness(),pending=deferred();h.page.data.title='原账号草稿';h.page.data.content='这是一段达到二十字以上的草稿内容，只属于原账号，不应传给其他账号。';h.page.data.dirty=true;h.respond(()=>pending.promise)
  const submit=h.page.submit();h.identity({profile:{id:'2'}});pending.resolve({id:'8',version:1,status:'DRAFT',imageAssetIds:[]});await submit
  assert.equal(h.calls.length,1);assert.equal(h.navigation.length,0);h.page.onShow();assert.equal(h.page.data.title,'');assert.equal(h.page.data.content,'');assert.equal(h.page.data.images.length,0);assert.equal(h.page.data.unavailable,true)
})
test('更多评论加载第二页且保持第一页，重复点击不重复请求', async () => {
  const h=harness('community/detail'),pending=deferred();h.page._id='7';Object.assign(h.page.data,{note:{id:'7'},comments:[{id:'1'}],commentPage:1,hasMore:true});h.respond(()=>pending.promise)
  h.page.moreComments();h.page.moreComments();assert.equal(h.calls.length,1);assert.match(h.calls[0].url,/page=2/);pending.resolve({items:[{id:'2'}],total:12});await new Promise(setImmediate);assert.equal(h.page.data.comments.length,2);assert.equal(h.page.data.commentPage,2)
})
