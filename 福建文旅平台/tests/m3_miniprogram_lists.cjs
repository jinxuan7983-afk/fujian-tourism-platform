// 官方SDK实际页面+本机HTTP；合成身份仅用于鉴权，不替换业务API、wx.login或弹窗。
const fs = require('node:fs'), path = require('node:path'), automator = require('miniprogram-automator')
const root = path.resolve(__dirname, '..'), fixture = JSON.parse(fs.readFileSync(path.join(root,'.local/m3-fixture.json'),'utf8'))
const report = { at:new Date().toISOString(), method:'official SDK rendered pages / actual localhost APIs', identityMode:fixture.identityMode, checks:[] }
let mini, original, prepared=false, injected=false
function check(name,pass,detail){report.checks.push({name,pass:Boolean(pass),...(detail?{detail}:{})});if(!pass)throw new Error(name)}
async function settled(page,predicate=()=>true){for(let n=0;n<70;n++){const d=await page.data();if(n&&!d.loading&&predicate(d)){if(d.error)throw new Error(d.error);return d}await new Promise(r=>setTimeout(r,150))}throw new Error('页面未完成加载: '+page.path)}
async function current(route){for(let n=0;n<70;n++){const p=await mini.currentPage();if(p?.path===route)return p;await new Promise(r=>setTimeout(r,150))}throw new Error('跳转未完成: '+route)}
async function run(){
 report.phase='connect';mini=await automator.connect({wsEndpoint:'ws://127.0.0.1:19420'})
 report.SDKVersion=(await mini.systemInfo()).SDKVersion
 original=await mini.callWxMethod('getStorageSync','fujian-tourism-user-session')
 fs.writeFileSync(path.join(root,'.local/m3-list-session-before.json'),JSON.stringify(original))
 prepared=true
 await mini.callWxMethod('setStorageSync','fujian-tourism-user-session',fixture.session);injected=true
 report.phase='hotel navigation';const list=await mini.reLaunch('/pages/hotel/list?keyword='+encodeURIComponent('山海客栈1019223717'))
 report.phase='hotel data';const hotels=await settled(list,d=>d.items.length===1)
 check('酒店关键词筛选实际显示既有发布酒店',hotels.items[0].id===fixture.hotelId)
 report.phase='query button';const query=await list.$('.hotel-search button'), size=await query.size()
 check('住宿查询按钮已收窄且可点击',size.width<140&&size.height>=30,{width:size.width,height:size.height})
 await mini.screenshot({path:path.join(root,'验收记录/M3_最终住宿查询按钮.png')})
 const orders=await mini.reLaunch('/pages/orders/index')
 await settled(orders,d=>d.items.length===10)
 await(await orders.$('button[data-type="HOTEL"]')).tap()
 let d=await settled(orders,d=>d.type==='HOTEL'&&d.items.length===10)
 check('本人订单住宿筛选和首屏十条',d.items.every(o=>o.orderType==='HOTEL')&&d.hasMore)
 await mini.pageScrollTo(99999)
 // 滚动本身可以触发onReachBottom；仅在仍显示手动入口时再点击。
 const more=await orders.$('.load-more');if(more)await more.tap()
 d=await settled(orders,d=>d.page===2&&!d.hasMore)
 check('继续加载第二页完整无重复',d.items.length>=14&&new Set(d.items.map(o=>o.orderNo)).size===d.items.length,{count:d.items.length})
 check('住宿列表含入住离店晚数间数且仅脱敏电话',d.items.every(o=>o.dateText.includes('入住')&&o.dateText.includes('离店')&&o.quantityText.includes('间')&&!('contactPhone'in o)&&o.contactPhoneMasked==='*******1234'))
 const desktop=d.items.find(o=>o.orderNo==='He07d726f02214e809fe93989517c961f')
 check('昨日桌面三晚订单恢复显示已取消742元',desktop?.status==='CANCELLED'&&desktop.amountCents===74200&&desktop.nightCount===3)
 await mini.pageScrollTo(0)
 await mini.screenshot({path:path.join(root,'验收记录/M3_本人住宿订单筛选.png')})
 await(await orders.$('.booking-card[data-number="'+desktop.orderNo+'"]')).tap()
 const detail=await current('pages/orders/detail'), od=await settled(detail,p=>!!p.order)
 check('列表重新打开H订单详情，三晚快照与释放状态一致',od.order.orderNo===desktop.orderNo&&od.order.status==='CANCELLED'&&od.order.inventoryLines.length===3&&od.order.inventoryLines.every(i=>i.state==='RELEASED'))
 // 等待视图层文字完成渲染；部分IDE版本在刚redirect后的SDK截图会一直不回调。
 report.phase='detail rendered';const title=await(await detail.$('.booking-title')).text()
 check('重新打开详情的视图标题为已取消',title==='已取消')
 report.complete=true
}
;(async()=>{try{await run()}catch(e){report.failure=e.message}finally{
 if(mini&&prepared){try{const now=await mini.callWxMethod('getStorageSync','fujian-tourism-user-session');if(injected&&now?.token===fixture.session.token){if(original)await mini.callWxMethod('setStorageSync','fujian-tourism-user-session',original);else await mini.callWxMethod('removeStorageSync','fujian-tourism-user-session');report.sessionRestored=true}else report.sessionRestored='external change preserved';await mini.reLaunch('/pages/index/index')}catch(e){report.cleanupFailure=e.message}}
 if(mini)await mini.disconnect()
 const name='M3_小程序列表与恢复_'+new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d+Z$/,'Z')+'.json'
 fs.writeFileSync(path.join(root,'验收记录',name),JSON.stringify(report,null,2))
 console.log(JSON.stringify({checks:report.checks.length,passed:report.checks.filter(c=>c.pass).length,failure:report.failure,report:name,cleanup:report.sessionRestored}))
 process.exitCode=report.complete&&!report.cleanupFailure?0:1
}})()
