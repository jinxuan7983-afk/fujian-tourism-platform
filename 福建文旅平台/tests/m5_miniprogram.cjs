// 官方SDK操作隔离副本的真实页面，所有业务请求发往18085；不替换wx.login/业务接口。
const fs=require('node:fs'),path=require('node:path'),automator=require('miniprogram-automator')
const root=path.resolve(__dirname,'..'),config=JSON.parse(fs.readFileSync(path.join(root,'.local/m5-verification.json'),'utf8'))
const stamp=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d+Z$/,'Z')
const project=process.env.M5_MINI_PROJECT || path.join(root,'.local','m5-mini-'+stamp)
const report={at:new Date().toISOString(),method:'official SDK rendered pages, isolated copied project and actual HTTP backend',identityMode:'synthetic user in independent MySQL instance, no WeChat login claim',checks:[]}
let mini,original,injected=false
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
function check(name,pass,detail){report.checks.push({name,pass:!!pass,...(detail?{detail}:{})});if(!pass)throw Error(name)}
async function settled(page,predicate=()=>true){for(let i=0;i<100;i++){const data=await page.data();if(i&&!data.loading&&!data.saving&&!data.submitting&&predicate(data)){if(data.error)throw Error(data.error);return data}await sleep(150)}throw Error('页面未完成加载: '+page.path)}
async function current(route){for(let i=0;i<100;i++){const page=await mini.currentPage();if(page?.path===route)return page;await sleep(150)}throw Error('页面未跳转: '+route)}
async function run(){
 fs.cpSync(path.join(root,'miniprogram'),project,{recursive:true,filter:src=>!src.endsWith('project.private.config.json')})
 const app=path.join(project,'app.js');fs.writeFileSync(app,fs.readFileSync(app,'utf8').replace('127.0.0.1:8081','127.0.0.1:18085'))
 const pc=path.join(project,'project.config.json'),settings=JSON.parse(fs.readFileSync(pc,'utf8'));settings.projectname='M5-isolated-verification';fs.writeFileSync(pc,JSON.stringify(settings,null,2))
 report.phase='launch'
 if(process.env.M5_AUTO_CONNECT!=='1'){
   // Node 24不能直接spawn .bat；通过PowerShell的参数绑定调用官方CLI，再用SDK连接。
   const child=require('node:child_process').spawnSync('pwsh.exe',['-NoProfile','-File',path.join(root,'scripts/Open-M5-Verification.ps1'),'-ProjectPath',project],{encoding:'utf8',timeout:90000,windowsHide:true})
   if(child.status!==0)throw Error('官方CLI未能打开隔离副本，请检查开发者工具已登录且服务端口已启用')
 }
 mini=await automator.connect({wsEndpoint:'ws://127.0.0.1:19425'})
 report.SDKVersion=(await mini.systemInfo()).SDKVersion
 original=await mini.callWxMethod('getStorageSync','fujian-tourism-user-session')
 fs.writeFileSync(path.join(root,'.local/m5-mini-original-session.json'),JSON.stringify(original))
 await mini.callWxMethod('setStorageSync','fujian-tourism-user-session',{subjectType:'USER',token:config.userToken,expiresAt:new Date(Date.now()+3600000).toISOString(),profile:{id:config.userId,nickname:'隔离验收游客'}});injected=true
 report.phase='home';let page=await mini.reLaunch('/pages/index/index'),data=await settled(page,d=>!d.recommendationsLoading)
 check('首页推荐真实加载、可解释理由与唯一景点编号',data.recommendations.length===1&&data.recommendations[0].id===config.spotId&&data.recommendations[0].reasonCode==='HOT')
 await(await page.$('.recommend-card')).tap();page=await current('pages/spot/detail');data=await settled(page,d=>!!d.spot)
 check('推荐卡片进入正确景点并显示本人收藏',data.spot.id===config.spotId&&data.spot.favorite===true)
 page=await mini.reLaunch('/pages/community/list');data=await settled(page,d=>d.items.length>=1);check('社区tab编译并真实读取已审核游记',data.items.some(n=>n.id===config.noteId))
 report.phase='draft';page=await mini.reLaunch('/pages/community/edit');await settled(page)
 const title='隔离验收·原生坊巷游记';await(await page.$('.editor-input')).input(title);await(await page.$('.editor-textarea')).input('这是一篇仅存在于独立验收实例的坊巷游记，用于验证原生界面的保存草稿、提交审核与社区展示，不写入主项目。')
 await(await page.$('.editor-actions .booking-secondary')).tap();data=await settled(page,d=>!!d.id&&d.status==='DRAFT');report.noteId=data.id
 check('原生表单保存草稿返回真实编号和版本',data.title===title&&data.version>=1)
 await(await page.$('.editor-actions .booking-primary')).tap();page=await current('pages/community/mine');data=await settled(page,d=>d.items.some(n=>n.id===report.noteId&&n.status==='PENDING'))
 check('原生提交后我的游记显示待审核',data.items.some(n=>n.id===report.noteId&&n.status==='PENDING'))
 fs.writeFileSync(path.join(root,'.local/m5-native-ready.json'),JSON.stringify({noteId:report.noteId,title}));console.log(JSON.stringify({phase:'awaiting browser review',noteId:report.noteId}))
 report.phase='wait review';const marker=path.join(root,'.local/m5-native-reviewed');let reviewed=false
 for(let i=0;i<900;i++){if(fs.existsSync(marker)&&fs.readFileSync(marker,'utf8').trim()===report.noteId){reviewed=true;break}await sleep(1000)}
 if(!reviewed)throw Error('等待后台真实审核超时')
 report.phase='published';page=await mini.reLaunch('/pages/community/list');data=await settled(page,d=>d.items.some(n=>n.id===report.noteId));check('后台审核后社区列表真实出现原生提交的游记',data.items.some(n=>n.id===report.noteId))
 await(await page.$(`.note-card[data-id="${report.noteId}"]`)).tap();page=await current('pages/community/detail');data=await settled(page,d=>!!d.note&&!d.commentsLoading)
 check('游记详情标题与正文真实渲染',data.note.title===title&&(await(await page.$('.detail-title')).text())===title)
 await(await page.$('.like-bar button')).tap();data=await settled(page,d=>!d.liking&&d.note.liked);check('原生点赞返回服务端目标态与计数',data.note.likeCount===1)
 await(await page.$('.comment-form textarea')).input('隔离实例评论，验证先审后发。');await(await page.$('.comment-form button')).tap();data=await settled(page,d=>!d.sending&&!d.commentText);check('原生评论发送后不直接出现在公开区',data.comments.length===0)
 await mini.screenshot({path:path.join(root,'验收记录','M5_原生游记详情_'+stamp+'.png')})
 page=await mini.reLaunch('/pages/community/comments');data=await settled(page,d=>d.items.length>=1);check('我的评论页面显示本人待审评论',data.items.some(c=>c.status==='PENDING'))
 page=await mini.reLaunch('/pages/community/favorites');data=await settled(page,d=>d.items.length===1);check('我的收藏页编译且读取本人真实关系',data.items[0].spotId===config.spotId)
 await mini.screenshot({path:path.join(root,'验收记录','M5_原生收藏_'+stamp+'.png')})
 report.phase='home screenshot';page=await mini.reLaunch('/pages/index/index');await settled(page,d=>!d.recommendationsLoading)
 await mini.screenshot({path:path.join(root,'验收记录','M5_原生首页推荐_'+stamp+'.png')});report.complete=true
}
;(async()=>{try{await run()}catch(error){report.failure=error.message}finally{
 if(mini&&injected){try{const current=await mini.callWxMethod('getStorageSync','fujian-tourism-user-session');if(current?.token===config.userToken){if(original)await mini.callWxMethod('setStorageSync','fujian-tourism-user-session',original);else await mini.callWxMethod('removeStorageSync','fujian-tourism-user-session');report.sessionRestored=true}await mini.reLaunch('/pages/index/index')}catch(error){report.cleanupFailure=error.message}}
 if(mini)await mini.disconnect()
 const name='M5_原生社区与推荐_'+stamp+'.json';fs.writeFileSync(path.join(root,'验收记录',name),JSON.stringify(report,null,2));console.log(JSON.stringify({checks:report.checks.length,passed:report.checks.filter(r=>r.pass).length,phase:report.phase,failure:report.failure,report:name}));process.exitCode=report.complete?0:1
}})()
