// 官方SDK驱动真实小程序与HTTP后端。仅修改本地测试配置模拟断网，不替换wx或HTTP返回。
const automator = require('miniprogram-automator')
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const root = path.resolve(__dirname, '..'), base = 'http://127.0.0.1:8081/api/v1'
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
const report = { time:new Date().toISOString(), scope:'M1原生页面、真实后端发布下架闭环；不替换微信或业务响应；不代替原生头像选择人工验收', checks:[], screenshots:[] }
const check = (name, value) => { report.checks.push({name,pass:!!value}); if (!value) throw new Error(name) }
let token, mini, originalBase, preparedStorage=false, category, tag, fixtures=[]
async function http(method, route, body, auth=false, expected=200) {
  const headers={}; if (auth) headers.Authorization='Bearer '+token
  let data; if (body instanceof FormData) data=body; else if (body!==undefined) { headers['Content-Type']='application/json'; data=JSON.stringify(body) }
  const res=await fetch(base+route,{method,headers,body:data,signal:AbortSignal.timeout(15000)})
  const value=await res.json()
  if (res.status!==expected) throw new Error(`${method} ${route.split('?')[0]}: ${res.status} ${value.code}`)
  return value.data
}
async function settled(page) {
  for(let n=0;n<100;n++) { const d=await page.data(); if(n>0&&!d.loading&&!d.busy) return d; await new Promise(resolve=>setTimeout(resolve,250)) }
  throw new Error('页面等待超时：'+page.path)
}
async function route(target) {
  for(let n=0;n<40;n++) { const page=await mini.currentPage(); if(page.path===target) return page; await new Promise(resolve=>setTimeout(resolve,250)) }
  throw new Error('未返回指定页面：'+target)
}
async function shot(label) {
  const name=`M1_小程序${label}_${stamp}.png`; await mini.screenshot({path:path.join(root,'验收记录',name)}); report.screenshots.push(name)
}
async function closedPort() {
  const port=await new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const value=server.address().port;server.close(error=>error?reject(error):resolve(value))})})
  return port
}
async function main() {
  const config=JSON.parse(fs.readFileSync(path.join(root,'.local/runtime.json'),'utf8').replace(/^\uFEFF/,''))
  token=(await http('POST','/admin/auth/login',{username:config.adminUser,password:config.adminPassword})).token
  const name='M1原生验收'+stamp.slice(4,15)
  category=await http('POST','/admin/categories',{name,sortOrder:-100,status:'ENABLED'},true,201)
  tag=await http('POST','/admin/tags',{name,status:'ENABLED'},true,201)
  const form=new FormData();form.set('purpose','RESOURCE_IMAGE');form.set('file',new Blob([fs.readFileSync(path.join(root,'.local/m1-placeholder.png'))],{type:'image/png'}),'m1-original-placeholder.png')
  const asset=await http('POST','/assets',form,true,201)
  const write={categoryId:category.id,name:name+'01',city:'福州',address:'本机验收虚构地址，不用于出行',latitude:26,longitude:119,summary:'M1原生自动化临时夹具，不是真实景点。',description:'验证发布、小程序查询、详情和下架。',openHours:'测试数据',foodIntro:'',coverAssetId:asset.id,galleryAssetIds:[],tagIds:[tag.id]}
  const draft=await http('POST','/admin/spots',write,true,201); fixtures.push(draft)
  mini=await automator.connect({wsEndpoint:`ws://127.0.0.1:${Number(process.env.WECHAT_AUTOMATION_PORT||19420)}`})
  const info=await mini.systemInfo();report.SDKVersion=info.SDKVersion;report.platform=info.platform
  originalBase=await mini.evaluate(()=>getApp().globalData.apiBase)
  await mini.evaluate(()=>{const app=getApp();app.globalData._m1PreviousSession=wx.getStorageSync('fujian-tourism-user-session');wx.removeStorageSync('fujian-tourism-user-session')});preparedStorage=true
  let home=await mini.reLaunch('/pages/index/index');await settled(home)
  const search=await home.$('.search-box input');await search.input(name);await (await home.$('.search-box button')).tap()
  let state=await settled(home)
  check('草稿在真实小程序搜索不可见且显示空态',!state.error&&state.total===0&&state.items.length===0&&!!(await home.$('.state-box button')))
  for(let i=0;i<11;i++) {
    const row=i===0?draft:await http('POST','/admin/spots',{...write,name:name+String(i+1).padStart(2,'0')},true,201)
    if(i) fixtures.push(row)
    fixtures[i]=await http('PATCH',`/admin/spots/${row.id}/status`,{version:row.version,status:'PUBLISHED'},true)
  }
  await home.callMethod('loadCategories');await (await home.$('picker')).trigger('change',{value:'1'});await settled(home)
  await (await home.$(`.category[data-id="${category.id}"]`)).tap();await settled(home)
  await search.input(name);await (await home.$('.search-box button')).tap();state=await settled(home)
  check('城市分类关键词组合查询只显示固定的11条发布夹具',!state.error&&state.total===11&&state.items.length===10&&state.items.every(x=>x.city==='福州'&&x.categoryId===category.id&&x.name.startsWith(name)))
  const firstIds=state.items.map(x=>x.id)
  check('同热度值以id稳定升序',firstIds.every((id,i)=>!i||BigInt(firstIds[i-1])<BigInt(id)))
  await (await home.$('.load-more')).tap();state=await settled(home)
  check('第二页合并11条无重复且加载入口结束',state.page===2&&state.items.length===11&&new Set(state.items.map(x=>x.id)).size===11&&!state.hasMore)
  await search.input('找不到的M1'+stamp);await (await home.$('.search-box button')).tap();state=await settled(home)
  check('无匹配显示清空筛选入口',!state.error&&state.total===0&&state.items.length===0&&!!(await home.$('.state-box button')))
  await (await home.$('.state-box button')).tap();state=await settled(home)
  check('清空筛选恢复公开浏览',!state.error&&state.items.length>0&&!state.keyword&&!state.categoryId&&state.cityIndex===0)
  const explore=await (await home.$('.search-box button')).size()
  check('首页探索按钮尺寸受控',Number(explore.width)>40&&Number(explore.width)<100&&Number(explore.height)<50)
  const detail=await mini.navigateTo('/pages/spot/detail?id='+draft.id);state=await settled(detail)
  check('发布后原生详情读取真实数据',!state.error&&state.spot?.id===draft.id)
  const share=await detail.$('.share-button'),shareSize=await share.size()
  check('景点分享按钮尺寸和文字居中',Number(shareSize.width)<300&&Number(shareSize.height)>25&&Number(shareSize.height)<65&&await share.style('align-items')==='center'&&await share.style('justify-content')==='center')
  await mini.pageScrollTo(9999);await shot('详情分享')
  // 登录取消保留上一页实例，避免丢失原有筛选和滚动等页面状态。
  home=await mini.switchTab('/pages/index/index');await settled(home)
  await (await home.$('.search-box input')).input(name);await (await home.$('.search-box button')).tap();await settled(home)
  let auth=await mini.navigateTo('/pages/auth/index?returnTo='+encodeURIComponent('/pages/index/index'))
  state=await settled(auth)
  check('独立登录页编译且未自动调用微信登录',!state.busy&&!state.error&&!!(await auth.$('.primary'))&&!!(await auth.$('.cancel')))
  await shot('独立登录')
  await auth.callMethod('cancel');home=await route('pages/index/index');state=await settled(home)
  check('取消登录返回同一浏览页并保留搜索内容',state.keyword===name&&!state.error&&state.total===11)
  let me=await mini.switchTab('/pages/me/index');state=await settled(me)
  check('游客我的页提供微信登录入口',!state.loggedIn&&!!(await me.$('.primary')))
  await me.callMethod('login');auth=await route('pages/auth/index');await settled(auth)
  check('我的页真实登录动作进入独立登录页',auth.path==='pages/auth/index')
  await auth.callMethod('cancel');me=await route('pages/me/index');state=await settled(me)
  check('取消后仍是游客且没有自动保存资料',!state.loggedIn&&!state.profile&&!state.busy)
  const publicBefore=await http('GET','/spots/'+draft.id)
  fixtures[0]=await http('PATCH',`/admin/spots/${draft.id}/status`,{version:fixtures[0].version,status:'HIDDEN',reason:'M1原生验收结束'},true)
  const hidden=await mini.navigateTo('/pages/spot/detail?id='+draft.id);state=await settled(hidden)
  check('下架后旧详情在小程序拒绝访问并显示实际requestId',!!state.error&&state.unavailable&&!state.spot&&!!state.requestId)
  const oldMedia=await fetch('http://127.0.0.1:8081'+publicBefore.coverUrl)
  check('下架后该引用原媒体地址失效',oldMedia.status===404)
  const other=await http('GET','/spots/'+fixtures[1].id)
  check('共享同图的其他发布景点不受下架影响',(await fetch('http://127.0.0.1:8081'+other.coverUrl)).status===200)
  home=await mini.switchTab('/pages/index/index');await settled(home)
  const port=await closedPort();report.networkFault={method:'临时把本地apiBase指向经关闭的随机回环端口',port}
  await mini.evaluate(value=>{getApp().globalData.apiBase=value},`http://127.0.0.1:${port}/api/v1`)
  await home.callMethod('search');state=await settled(home)
  check('真实连接失败显示重试且不伪造requestId',!!state.error&&!state.requestId&&!state.loading&&!!(await home.$('.state-box button')))
  await shot('网络失败')
  await mini.evaluate(value=>{getApp().globalData.apiBase=value},originalBase)
  await (await home.$('.state-box button')).tap();state=await settled(home)
  check('恢复后重试成功且清除网络错误',!state.error&&state.total===10&&state.items.length===10)
}
;(async()=>{
  try {await main()}catch(error){report.failure=String(error.message).slice(0,300);process.exitCode=1}
  finally {
    if(mini) {
      try {
        if(originalBase) await mini.evaluate(value=>{getApp().globalData.apiBase=value},originalBase)
        if(preparedStorage) await mini.evaluate(()=>{const app=getApp(),before=app.globalData._m1PreviousSession;if(before)wx.setStorageSync('fujian-tourism-user-session',before);else wx.removeStorageSync('fujian-tourism-user-session');delete app.globalData._m1PreviousSession})
        await mini.reLaunch('/pages/index/index')
      } catch(error){report.restoreFailure=String(error.message);process.exitCode=1}
      await mini.disconnect()
    }
    for(const row of fixtures) if(row.status==='PUBLISHED') try {await http('PATCH',`/admin/spots/${row.id}/status`,{version:row.version,status:'HIDDEN',reason:'M1原生自动化临时夹具收尾'},true)}catch(error){report.cleanupFailure=String(error.message);process.exitCode=1}
    for(const [kind,row] of [['categories',category],['tags',tag]]) if(row) try {await http('PUT',`/admin/${kind}/${row.id}`,{name:row.name,status:'DISABLED',version:row.version,...(kind==='categories'?{sortOrder:row.sortOrder}:{})},true)}catch(error){report.cleanupFailure=String(error.message);process.exitCode=1}
    if(token) await http('POST','/admin/auth/logout',undefined,true).catch(()=>{})
    report.fixtureIds=fixtures.map(x=>x.id);report.passed=report.checks.filter(x=>x.pass).length;report.total=report.checks.length
    const file=path.join(root,'验收记录',`M1_原生闭环_${stamp}.json`);fs.writeFileSync(file,JSON.stringify(report,null,2))
    console.log(JSON.stringify({passed:report.passed,total:report.total,failure:report.failure,restoreFailure:report.restoreFailure,cleanupFailure:report.cleanupFailure,report:file}))
  }
})()
