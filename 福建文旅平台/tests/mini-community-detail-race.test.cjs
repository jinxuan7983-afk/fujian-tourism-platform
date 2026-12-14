const { test } = require('node:test'), assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const flush = () => new Promise(resolve => setImmediate(resolve))
const note = (title = '受控公开游记', liked = false) => ({ id: '7', title, content: '自撰受控正文，用于页面时序测试。', imageUrls: [], likeCount: liked ? 1 : 0, liked })
function harness() {
  const storage = new Map(), calls = [], writes = [], toasts = [], navigation = [], pulls = [], scrolls = [], app = { globalData: { apiBase: 'http://fixture.invalid/api/v1' } }
  const done = new WeakSet(); let autoComments = true
  const respond = (job, data, statusCode = 200, code = 'OK') => { assert.ok(job && !done.has(job)); done.add(job); job.success({ statusCode, data: { code, data, message: code === 'OK' ? '成功' : '受控请求失败', requestId: 'controlled-' + code, serverTime: new Date().toISOString() } }) }
  const wx = {
    getStorageSync: k => structuredClone(storage.get(k)), setStorageSync: (k,v) => storage.set(k,structuredClone(v)), removeStorageSync: k => storage.delete(k),
    request(job) { calls.push(job); if (job.url.endsWith('/behaviors')) queueMicrotask(() => respond(job, {})); else if (autoComments && job.method === 'GET' && job.url.includes('/comments?')) queueMicrotask(() => respond(job, { items: [{ id: '51', content: '受控公开评论' }], total: 1 })) },
    showToast: value => toasts.push(value), setNavigationBarTitle: value => navigation.push(value),
    stopPullDownRefresh: () => pulls.push('stop'), pageScrollTo: value => scrolls.push(value.selector)
  }
  const modules = {}
  function load(file) { if (modules[file]) return modules[file]; const target = { exports: {} }; vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/utils',file+'.js'),'utf8'), { module: target, require: name => name === './wechat-login' ? { getWechatCode() { throw Error('No real login in VM') } } : load(name.slice(2)), wx, getApp: () => app, queueMicrotask }); return modules[file] = target.exports }
  const session = load('session'), api = load('api'); let definition
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/pages/community/detail.js'),'utf8'), { Page: v => { definition=v }, require: name => name === '../../utils/login-flow' ? { open: (target, fail) => navigation.push({ login: target, fail }) } : load(name.split('/').at(-1)), wx, getApp: () => app })
  const page = { ...definition, data: structuredClone(definition.data), setData(values, callback) { writes.push(structuredClone(values)); for (const [key,value] of Object.entries(values)) { const parts=key.split('.');let obj=this.data; for (const p of parts.slice(0,-1)) obj=obj[p]; obj[parts.at(-1)]=value } callback?.() } }
  function identity(role, token = role) { if (!role) session.clear(); else session.save({ subjectType: 'USER', token: 'fixture-'+token, expiresAt: new Date(Date.now()+900000).toISOString(), profile: { id: role } }) }
  identity('a'); page.onLoad({ id: '7' }); page.onShow()
  return { page,calls,writes,toasts,navigation,pulls,scrolls,session,api,identity,respond,comments: value => { autoComments=value }, latest: (method='GET',suffix='/notes/7') => calls.findLast(r => r.method===method && r.url.endsWith(suffix)) }
}
async function boot() { const h=harness(); h.respond(h.latest(),note()); await flush(); await flush(); return h }
async function showB(h) { h.page.onHide?.(); h.identity('b'); h.page.onShow(); h.respond(h.latest(),note('B会话读取的公开正文')); await flush(); await flush() }

test('较早详情成功不能在新404后复活正文和评论', async () => {
  const h=await boot(),a=h.page.refresh(),old=h.latest(),b=h.page.refresh(),fresh=h.latest()
  h.respond(fresh,null,404,'NOT_FOUND');await b;h.respond(old,note('已过时的正文'));await a
  assert.equal(h.page.data.note,null);assert.equal(h.page.data.comments.length,0);assert.equal(h.page.data.unavailable,true)
})
test('较早404不能清空已经成功刷新的最新游记', async () => {
  const h=await boot(),a=h.page.refresh(),old=h.latest(),b=h.page.refresh(),fresh=h.latest()
  h.respond(fresh,note('最新正文'));await b;h.respond(old,null,404,'NOT_FOUND');await a
  assert.equal(h.page.data.note?.title,'最新正文');assert.equal(h.page.data.error,'')
})
test('详情刷新按最新请求保留正文及导航标题', async () => {
  const h=await boot(),a=h.page.load(),old=h.latest(),b=h.page.load(),fresh=h.latest()
  h.respond(fresh,note('最新标题'));await b;h.respond(old,note('过时标题'));await a
  assert.equal(h.page.data.note.title,'最新标题');assert.equal(h.navigation.at(-1).title,'最新标题')
})
test('换B身份后迟到A详情不覆盖B的点赞状态', async () => {
  const h=await boot(),a=h.page.refresh(),old=h.latest();await showB(h);h.respond(old,note('A读取的正文',true));await a
  assert.equal(h.page.data.note.liked,false);assert.equal(h.page.data.note.title,'B会话读取的公开正文')
})
for (const event of ['onHide','onUnload']) test(event+'后迟到详情不写页面或记录浏览', async () => {
  const h=await boot(),a=h.page.refresh(),old=h.latest();h.page[event]?.();const count=h.writes.length,behaviors=h.calls.filter(r=>r.url.endsWith('/behaviors')).length
  h.respond(old,note('离开后正文'));await a;assert.equal(h.writes.length,count);assert.equal(h.calls.filter(r=>r.url.endsWith('/behaviors')).length,behaviors)
})
test('旧评论分页在新详情刷新开始后不能回填', async () => {
  const h=await boot();h.comments(false);const a=h.page.loadComments(false),old=h.calls.at(-1),b=h.page.refresh(),fresh=h.latest()
  h.respond(old,{items:[{id:'99',content:'旧分页'}],total:12});await a
  assert.equal(h.page.data.comments.some(r=>r.id==='99'),false)
  h.comments(true);h.respond(fresh,note('新一轮正文'));await b;assert.equal(h.page.data.commentPage,1)
})
test('A点赞迟到失败不能覆盖B错误或提前清B忙状态', async () => {
  const h=await boot(),a=h.page.toggleLike(),old=h.latest('PUT','/notes/7/like');await showB(h)
  const b=h.page.toggleLike(),fresh=h.latest('PUT','/notes/7/like');h.respond(old,null,500,'UPSTREAM_TIMEOUT');await a
  assert.equal(h.page.data.commentError,'');assert.equal(h.page.data.liking,true)
  h.respond(fresh,{liked:true,likeCount:1});await b;assert.equal(h.page.data.note.liked,true)
})
test('A评论迟到失败不能覆盖B或清B发送状态', async () => {
  const h=await boot();h.page.commentInput({detail:{value:'A的评论'}});const a=h.page.submitComment(),old=h.latest('POST','/notes/7/comments');await showB(h)
  h.page.commentInput({detail:{value:'B的新评论'}});const b=h.page.submitComment(),fresh=h.latest('POST','/notes/7/comments');h.respond(old,null,500,'UPSTREAM_TIMEOUT');await a
  assert.equal(h.page.data.commentError,'');assert.equal(h.page.data.sending,true);assert.equal(h.page.data.commentText,'B的新评论')
  h.respond(fresh,{status:'PENDING'});await b;assert.equal(h.page.data.sending,false)
})
test('评论提交等待时继续输入，成功只消费原草稿', async () => {
  const h=await boot();h.page.commentInput({detail:{value:'已发送内容'}});const a=h.page.submitComment(),old=h.latest('POST','/notes/7/comments');h.page.commentInput({detail:{value:'下一条尚未发送'}})
  h.respond(old,{status:'PENDING'});await a;assert.equal(h.page.data.commentText,'下一条尚未发送');assert.equal(h.page.data.comments.length,1)
})
test('当前点赞成功后旧详情不滚回点赞结果', async () => {
  const h=await boot(),a=h.page.refresh(),old=h.latest(),b=h.page.toggleLike();h.respond(h.latest('PUT','/notes/7/like'),{liked:true,likeCount:1});await b
  h.respond(old,note('仍可更新正文',false));await a;assert.equal(h.page.data.note.liked,true);assert.equal(h.page.data.note.likeCount,1);assert.equal(h.page.data.note.title,'仍可更新正文')
})
for (const operation of ['refresh','toggleLike','submitComment']) test('当前'+operation+'遇401会结束等待并提示', async () => {
  const h=await boot();h.page.commentInput({detail:{value:'受控评论'}});const pending=h.page[operation](),job=operation==='refresh'?h.latest():h.latest(operation==='toggleLike'?'PUT':'POST',operation==='toggleLike'?'/notes/7/like':'/notes/7/comments')
  h.respond(job,null,401,'UNAUTHENTICATED');await pending;assert.equal(h.session.get(),null);assert.equal(h.page.data.loading,false);assert.equal(h.page.data.liking,false);assert.equal(h.page.data.sending,false);assert.match(h.page.data.error+h.page.data.commentError,/受控请求失败/)
})
test('当前正常评论只清原输入且不直接公开，点赞和刷新仍可用', async () => {
  const h=await boot();h.page.commentInput({detail:{value:'正常评论'}});const c=h.page.submitComment();h.respond(h.latest('POST','/notes/7/comments'),{status:'PENDING'});await c;assert.equal(h.page.data.commentText,'');assert.match(h.toasts.at(-1).title,/审核/)
  const l=h.page.toggleLike();h.respond(h.latest('PUT','/notes/7/like'),{liked:true,likeCount:1});await l;assert.equal(h.page.data.note.liked,true)
  const r=h.page.refresh();h.respond(h.latest(),note('当前服务端正文',true));await r;assert.equal(h.page.data.note.title,'当前服务端正文');assert.equal(h.page.data.comments.length,1)
})

test('当前评论分页401清会话后结束等待并提示', async () => {
  const h=await boot();h.comments(false);const pending=h.page.loadComments(true),job=h.calls.at(-1)
  h.respond(job,null,401,'UNAUTHENTICATED');await pending
  assert.equal(h.session.get(),null);assert.equal(h.page.data.commentsLoading,false);assert.match(h.page.data.commentsError,/受控请求失败/)
})

test('公开评论翻页失败与提交失败各自提示，翻页重试保留当前评论', async () => {
  const h = await boot()
  h.comments(false)
  const load = h.page.loadComments(false)
  h.respond(h.calls.at(-1), null, 503, 'UPSTREAM_TIMEOUT')
  await load
  assert.match(h.page.data.commentsError, /受控请求失败/)
  assert.equal(h.page.data.commentError, '')
  assert.equal(h.page.data.commentsRetryPage, 2)

  h.page.commentInput({ detail: { value: '准备发表的评论' } })
  const submit = h.page.submitComment()
  h.respond(h.latest('POST', '/notes/7/comments'), null, 400, 'INVALID_CONTENT')
  await submit
  assert.match(h.page.data.commentError, /受控请求失败/)
  assert.match(h.page.data.commentsError, /受控请求失败/)

  const retry = h.page.retryComments()
  h.respond(h.calls.at(-1), { items: [{ id: '52', content: '第二页公开评论' }], total: 11 })
  await retry
  assert.equal(h.page.data.commentsError, '')
  assert.match(h.page.data.commentError, /受控请求失败/)
  assert.deepEqual([...h.page.data.comments.map(item => item.id)], ['51', '52'])
})
test('同身份评论在隐藏时发送成功也消费原草稿，返回后可继续', async () => {
  const h=await boot();h.page.commentInput({detail:{value:'已发送原草稿'}});const pending=h.page.submitComment(),job=h.latest('POST','/notes/7/comments')
  h.page.onHide();const toastCount=h.toasts.length;h.respond(job,{status:'PENDING'});await pending
  assert.equal(h.page.data.commentText,'');assert.equal(h.page.data.sending,false);assert.equal(h.toasts.length,toastCount)
  h.page.onShow();h.respond(h.latest(),note());await flush();assert.equal(h.page.data.commentText,'')
})
test('隐藏发送完成保留后来输入的新草稿', async () => {
  const h=await boot();h.page.commentInput({detail:{value:'已发送原草稿'}});const pending=h.page.submitComment(),job=h.latest('POST','/notes/7/comments')
  h.page.commentInput({detail:{value:'后来输入的新草稿'}});h.page.onHide();h.respond(job,{status:'PENDING'});await pending
  assert.equal(h.page.data.commentText,'后来输入的新草稿');assert.equal(h.page.data.sending,false)
})
for (const operation of ['toggleLike','submitComment']) test('卸载后'+operation+'成功或失败不再写页面或toast', async () => {
  for (const success of [true,false]) {
    const h=await boot();h.page.commentInput({detail:{value:'受控评论'}});const pending=h.page[operation](),job=h.latest(operation==='toggleLike'?'PUT':'POST',operation==='toggleLike'?'/notes/7/like':'/notes/7/comments')
    h.page.onUnload();const writes=h.writes.length,toasts=h.toasts.length;h.respond(job,success?{liked:true,likeCount:1}:null,success?200:500,success?'OK':'UPSTREAM_TIMEOUT');await pending
    assert.equal(h.writes.length,writes);assert.equal(h.toasts.length,toasts)
  }
})
test('首次资料未结束就换B，仍会为B补拉且忽略A结果', async () => {
  const h=harness(),old=h.latest();h.identity('b');h.page.onShow();const fresh=h.latest();assert.notEqual(fresh,old)
  h.respond(fresh,note('首次B正文'));await flush();h.respond(old,note('旧A首次正文',true));await flush()
  assert.equal(h.page.data.note.title,'首次B正文');assert.equal(h.page.data.note.liked,false)
})
test('同用户换新token也拒绝旧个性化结果', async () => {
  const h=await boot(),pending=h.page.refresh(),old=h.latest();h.page.onHide();h.identity('a','a-relogin');h.page.onShow();h.respond(h.latest(),note('新令牌正文'));await flush()
  h.respond(old,note('旧令牌正文',true));await pending;assert.equal(h.page.data.note.title,'新令牌正文');assert.equal(h.page.data.note.liked,false)
})
test('旧A评论分页401不清B也不覆盖B公开评论', async () => {
  const h=await boot();h.comments(false);const pending=h.page.loadComments(true),old=h.calls.at(-1);h.comments(true);await showB(h)
  h.respond(old,null,401,'UNAUTHENTICATED');await pending;assert.equal(h.session.get().profile.id,'b');assert.equal(h.page.data.commentError,'');assert.equal(h.page.data.comments.length,1)
})
test('旧详情结束不提前清新详情loading', async () => {
  const h=await boot(),a=h.page.load(),old=h.latest(),b=h.page.load(),fresh=h.latest();h.respond(old,note('旧正文'));await a;assert.equal(h.page.data.loading,true)
  h.respond(fresh,note('新正文'));await b;assert.equal(h.page.data.loading,false)
})
test('游客点赞与评论均原路登录，不发业务变更', async () => {
  const h=await boot();h.identity(null);h.page.onShow();h.respond(h.latest(),note());await flush();const count=h.calls.length
  await h.page.toggleLike();await h.page.submitComment();assert.equal(h.calls.length,count);assert.equal(h.navigation.filter(v=>v.login==='/pages/community/detail?id=7').length,2)
})

test('游客从评论入口登录后打开编辑框，不自动发送', async () => {
  const h = await boot()
  h.identity(null)
  h.page.onShow()
  h.respond(h.latest(), note())
  await flush()
  assert.equal(h.page.data.commentLoggedIn, false)
  h.page.commentInput({ detail: { value: '游客输入不会写入编辑器' } })
  assert.equal(h.page.data.commentText, '')
  h.page.loginToComment()
  h.page.onHide()
  h.identity('b')
  h.page.onShow()
  h.respond(h.latest(), note())
  await flush()
  assert.equal(h.page.data.commentLoggedIn, true)
  assert.equal(h.page.data.commentFocused, true)
  assert.deepEqual(h.scrolls, ['#note-comment-editor'])
  assert.equal(h.latest('POST', '/notes/7/comments'), undefined)
  h.page.commentBlur()
  assert.equal(h.page.data.commentFocused, false)
})

test('游客取消评论登录后保持浏览，后续从点赞登录不会定位评论框', async () => {
  const h = await boot()
  h.identity(null)
  h.page.onShow()
  h.respond(h.latest(), note())
  await flush()
  h.page.loginToComment()
  h.page.onHide()
  h.page.onShow()
  h.respond(h.latest(), note())
  await flush()
  assert.equal(h.page.data.commentLoggedIn, false)
  await h.page.toggleLike()
  await showB(h)
  assert.equal(h.page.data.commentLoggedIn, true)
  assert.equal(h.page.data.commentFocused, false)
  assert.deepEqual(h.scrolls, [])
})

test('游客连续点击评论只打开一次登录页，打开失败后可以重试', async () => {
  const h = await boot()
  h.identity(null)
  h.page.onShow()
  h.respond(h.latest(), note())
  await flush()
  h.page.loginToComment()
  h.page.loginToComment()
  const requests = () => h.navigation.filter(item => item.login)
  assert.equal(requests().length, 1)
  requests()[0].fail()
  assert.match(h.toasts.at(-1).title, /重试/)
  h.page.loginToComment()
  assert.equal(requests().length, 2)
})

test('评论输入时会话已过期，立即恢复登录入口并提示', async () => {
  const h = await boot()
  h.page.commentInput({ detail: { value: '当前账号的草稿' } })
  const expired = h.session.get()
  expired.expiresAt = '2000-01-01T00:00:00Z'
  h.session.save(expired)
  h.page.setData({ commentFocused: true })
  h.page.commentInput({ detail: { value: '旧输入事件' } })
  assert.equal(h.page.data.commentLoggedIn, false)
  assert.equal(h.page.data.commentFocused, false)
  assert.equal(h.page.data.commentText, '')
  assert.match(h.toasts.at(-1).title, /登录已过期/)
})

test('关联景点显示当前公开名称，旧景点响应和下架名称不保留', async () => {
  const h = await boot()
  const first = h.page.refresh()
  h.respond(h.latest(), { ...note(), scenicId: '42' })
  await first
  const old = h.latest('GET', '/spots/42')
  assert.equal(old.header.Authorization, undefined)
  const second = h.page.refresh()
  h.respond(h.latest(), { ...note(), scenicId: '43' })
  await second
  h.respond(old, { name: '原关联景点' })
  h.respond(h.latest('GET', '/spots/43'), { name: '三坊七巷' })
  await flush()
  assert.equal(h.page.data.scenicName, '三坊七巷')
  const third = h.page.refresh()
  h.respond(h.latest(), { ...note(), scenicId: '43' })
  await third
  h.respond(h.latest('GET', '/spots/43'), null, 404, 'NOT_FOUND')
  await flush()
  assert.equal(h.page.data.scenicName, '')
  assert.equal(h.page.data.scenicUnavailable, true)
  assert.ok(h.page.data.note)
})
test('评论空白及超500字符不发请求，重复发送受抑制', async () => {
  const h=await boot(),count=h.calls.length;h.page.commentInput({detail:{value:'   '}});await h.page.submitComment();h.page.commentInput({detail:{value:'字'.repeat(501)}});await h.page.submitComment();assert.equal(h.calls.length,count)
  h.page.commentInput({detail:{value:'单次发送'}});const pending=h.page.submitComment(),job=h.latest('POST','/notes/7/comments');await h.page.submitComment();assert.equal(h.calls.length,count+1);h.respond(job,{status:'PENDING'});await pending
})
test('首次加载被隐藏后返回仍显示loading，迟到首轮不回填', async () => {
  const h=harness(),old=h.latest();h.page.onHide();h.page.onShow();const fresh=h.latest();assert.equal(h.page.data.loading,true)
  h.respond(old,note('旧首轮'));await flush();assert.equal(h.page.data.loading,true);h.respond(fresh,note('恢复首轮'));await flush();assert.equal(h.page.data.note.title,'恢复首轮')
})
test('首次加载中会话本地过期，拒绝旧200并以游客重新读取', async () => {
  const h=harness(),old=h.latest(),expired=h.session.get();expired.expiresAt='2000-01-01T00:00:00Z';h.session.save(expired)
  h.respond(old,note('过期身份结果',true));await flush();const fresh=h.latest();assert.notEqual(fresh,old);assert.equal(fresh.header.Authorization,undefined);assert.equal(h.page.data.loading,true)
  h.respond(fresh,note('游客结果'));await flush();assert.equal(h.page.data.loading,false);assert.equal(h.page.data.note.title,'游客结果');assert.equal(h.page.data.note.liked,false)
})
test('评论加载中本地会话过期，结束旧等待并重新读游客正文评论', async () => {
  const h=await boot();h.comments(false);const pending=h.page.loadComments(true),old=h.calls.at(-1),expired=h.session.get();expired.expiresAt='2000-01-01T00:00:00Z';h.session.save(expired)
  h.respond(old,{items:[{id:'99',content:'过时响应'}],total:1});await flush();const fresh=h.latest();assert.equal(fresh.header.Authorization,undefined)
  h.comments(true);h.respond(fresh,note('游客正文'));await pending;assert.equal(h.page.data.commentsLoading,false);assert.equal(h.page.data.comments.some(v=>v.id==='99'),false)
})
test('点赞完成后新发详情仍采用最新服务端点赞数', async () => {
  const h=await boot(),like=h.page.toggleLike();h.respond(h.latest('PUT','/notes/7/like'),{liked:true,likeCount:1});await like
  const refresh=h.page.refresh();h.respond(h.latest(),{...note('新的服务端正文'),likeCount:9});await refresh;assert.equal(h.page.data.note.liked,false);assert.equal(h.page.data.note.likeCount,9)
})
for (const event of ['onHide','onUnload']) test('下拉刷新在'+event+'后不调用全局收尾', async () => {
  const h=await boot(),pending=h.page.onPullDownRefresh(),old=h.latest();h.page[event]();h.respond(old,note());await pending;assert.equal(h.pulls.length,0)
})
test('旧下拉请求完成不结束新下拉，当前结束只调用一次', async () => {
  const h=await boot(),a=h.page.onPullDownRefresh(),old=h.latest(),b=h.page.onPullDownRefresh(),fresh=h.latest();h.respond(old,note('旧拉取'));await a;assert.equal(h.pulls.length,0)
  h.respond(fresh,note('当前拉取'));await b;assert.equal(h.pulls.length,1)
})
