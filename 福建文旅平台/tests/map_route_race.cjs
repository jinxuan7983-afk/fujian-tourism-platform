// Real rendered map + real loopback HTTP. Payloads are controlled fictional test routes.
// No route-provider, wx.login, GPS or database calls; production map code is not instrumented.
// The IDE and native map may independently use platform/tiles networking outside this fixture service.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),net=require('node:net')
const crypto=require('node:crypto'),{spawn}=require('node:child_process')
const automator=require('miniprogram-automator'),{awaitProject}=require('./tc04_real_login.cjs')
const root=path.resolve(__dirname,'..'),before=process.argv.includes('--before')
const run=process.env.MAP_RACE_RUN||new Date().toISOString().replace(/[:.]/g,'')+'-'+crypto.randomBytes(4).toString('hex')
const dir=path.join(root,'.local','map-race-'+run),project=path.join(dir,'miniprogram')
fs.mkdirSync(dir,{recursive:true})
const output=path.join(root,'验收记录','M6_地图竞态_原生受控_'+run+'.json')
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const prior='验收记录/脚本快照/地图竞态_修复前_20261026/'
const mapFile=before?prior+'index.js':'miniprogram/pages/map/index.js'
const wxmlFile=before?prior+'index.wxml':'miniprogram/pages/map/index.wxml'
const files=[path.relative(root,__filename),'tests/tc04_real_login.cjs',mapFile,wxmlFile,
 'miniprogram/app.js','miniprogram/app.json','miniprogram/project.config.json',
 'miniprogram/utils/api.js','miniprogram/utils/session.js','miniprogram/utils/map.js',
 'miniprogram/pages/map/index.wxss','miniprogram/assets/brand/marker.png']
const report={at:new Date().toISOString(),runId:run,variant:before?'original-map-reproduction':'fixed-map',complete:false,
 scope:'SDK-rendered production map with fictional controlled HTTP responses; not provider, GPS or phone acceptance',
 sourceFiles:Object.fromEntries(files.map(file=>[file.replaceAll('\\','/'),sha(path.join(root,file))])),
 checks:[],requests:[],screenshots:[],externalRouteProviderRequests:0,loginCalls:0,databaseCalls:0,
 mapInputMethod:'official SDK Element.trigger tap with fixed fictional coordinates; selection/buttons use Element.tap'}
const save=()=>fs.writeFileSync(output,JSON.stringify(report,null,2))
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
function check(name,passed,evidence){report.checks.push({name,passed:!!passed,evidence});save();if(!passed)throw Error(name)}
async function until(read,predicate,seconds=12){
 const end=Date.now()+seconds*1000
 while(Date.now()<end){const value=await read();if(predicate(value))return value;await sleep(100)}
 throw Error('Controlled map observation timed out')
}
const spots=[{id:'101',name:'竞态验收虚构景点A',latitude:26.0806,longitude:119.2965,categoryName:'本地受控测试'},
 {id:'102',name:'竞态验收虚构景点B',latitude:26.0908,longitude:119.2910,categoryName:'本地受控测试'},
 ...Array.from({length:6},(_,index)=>({id:String(103+index),name:'搜索展开验收虚构景点'+(index+1),
  latitude:26.10+index*0.002,longitude:119.30+index*0.002,categoryName:'本地受控测试'}))]
const jobs=[];let listFailure=false,server,mini,verified=false,cli
function respond(res,entry,status,data,code='OK'){
 if(res.destroyed||res.writableEnded)return false
 entry.status=status;entry.releasedAt=new Date().toISOString();entry.responseCode=code
 const body={code,requestId:entry.id,serverTime:new Date().toISOString(),data,
  message:code==='OK'?'成功':'本地受控测试：请求失败'}
 res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','X-Request-Id':entry.id});res.end(JSON.stringify(body));save();return true
}
function release(job,kind='success'){
 job.expectedKind=kind;job.entry.responseKind=kind
 if(job.res.destroyed||job.res.writableEnded)throw Error('Controlled response socket already closed')
 if(kind==='failure'){respond(job.res,job.entry,504,null,'UPSTREAM_TIMEOUT');return}
 const q=job.query,mode=q.get('mode'),target=spots.find(s=>s.id===q.get('toSpotId'))
 respond(job.res,job.entry,200,{provider:'CONTROLLED_TEST',fixtureRequestId:job.entry.id,mode,distanceMeters:mode==='DRIVING'?2100:1200,
  durationSeconds:600,points:[{latitude:Number(q.get('fromLatitude')),longitude:Number(q.get('fromLongitude'))},
   {latitude:target.latitude,longitude:target.longitude}],steps:[]})
}
async function fresh(){
 const page=await mini.reLaunch('/pages/map/index')
 await until(()=>page.data(),d=>!d.loading&&d.spots.length===spots.length)
 if(!before){await (await page.$('.tool-button')).tap();await until(()=>page.data(),d=>d.pickingOrigin)}
 await (await page.$('map')).trigger('tap',{latitude:26.079,longitude:119.295})
 await (await page.$$('.spot-chip'))[0].tap()
 await until(()=>page.data(),d=>d.target?.id==='101'&&d.origin?.latitude===26.079)
 return page
}
async function start(page){
 const number=jobs.length+1;await (await page.$('.primary')).tap()
 await until(async()=>jobs.length,n=>n===number)
 return jobs[number-1]
}
async function handled(job){
 const observed=await until(()=>mini.evaluate(number=>getApp().globalData.mapRaceResponses.find(e=>e.number===number),job.number),v=>!!v?.settled)
 const expected=job.expectedKind==='success'?'resolved':'rejected',status=job.expectedKind==='success'?200:504
 check('实际HTTP结算对应受控响应 '+job.number,observed.settled===expected&&job.entry.status===status&&!!job.entry.finishedAt
  &&(expected==='resolved'?observed.responseRequestId===job.entry.id&&observed.provider==='CONTROLLED_TEST'
   :observed.errorCode==='UPSTREAM_TIMEOUT'&&observed.requestId===job.entry.id&&observed.statusCode===504),
  {requestId:job.entry.id,httpStatus:job.entry.status,expectedKind:expected,observed})
 await sleep(150)
}
async function shot(label){
 const filename='M6_地图竞态_'+label+'_'+run+'.png'
 await mini.screenshot({path:path.join(root,'验收记录',filename)});report.screenshots.push({file:filename,sha256:sha(path.join(root,'验收记录',filename))});save()
}
async function main(){
 server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1'),entry={id:crypto.randomUUID(),path:u.pathname,query:u.search,
   at:new Date().toISOString(),authorizationPresent:!!req.headers.authorization}
  report.requests.push(entry);res.on('finish',()=>{entry.finishedAt=new Date().toISOString();save()})
  if(entry.authorizationPresent){respond(res,entry,400,null,'UNEXPECTED_CREDENTIAL');return}
  if(u.pathname==='/api/v1/map/spots')respond(res,entry,listFailure?503:200,listFailure?null:{items:spots,truncated:false},listFailure?'UPSTREAM_UNAVAILABLE':'OK')
  else if(u.pathname==='/api/v1/routes'){jobs.push({number:jobs.length+1,entry,res,query:u.searchParams});save()}
  else respond(res,entry,404,null,'CONTROLLED_ENDPOINT_ONLY')
 })
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));report.httpPort=server.address().port
 const portProbe=net.createServer();await new Promise(resolve=>portProbe.listen(0,'127.0.0.1',resolve))
 report.automationPort=portProbe.address().port;await new Promise(resolve=>portProbe.close(resolve));save()
 fs.cpSync(path.join(root,'miniprogram'),project,{recursive:true,filter:p=>!p.endsWith('project.private.config.json')})
 fs.copyFileSync(path.join(root,mapFile),path.join(project,'pages/map/index.js'))
 fs.copyFileSync(path.join(root,wxmlFile),path.join(project,'pages/map/index.wxml'))
 const app=fs.readFileSync(path.join(project,'app.js'),'utf8')
 if(app.split('http://127.0.0.1:8081/api/v1').length!==2)throw Error('Unexpected production API declaration')
 fs.writeFileSync(path.join(project,'app.js'),app.replace('http://127.0.0.1:8081/api/v1','http://127.0.0.1:'+report.httpPort+'/api/v1')
  .replace("mapTargetId: ''","mapTargetId: '',verificationRunId:"+JSON.stringify(run)+',mapRaceResponses:[]'))
 const appConfig=JSON.parse(fs.readFileSync(path.join(project,'app.json'),'utf8'));appConfig.pages=['pages/map/index'];delete appConfig.tabBar
 fs.writeFileSync(path.join(project,'app.json'),JSON.stringify(appConfig,null,2))
 const sessionFile=path.join(project,'utils/session.js'),session=fs.readFileSync(sessionFile,'utf8')
 if(session.split('fujian-tourism-user-session').length!==2)throw Error('Unexpected session key declaration')
 fs.writeFileSync(sessionFile,session.replace('fujian-tourism-user-session','map-race-session-'+run))
 // Passive Promise observer in the private API copy; delegates every real HTTP request/result unchanged.
 fs.appendFileSync(path.join(project,'utils/api.js'),`\nconst mapRaceDelegate=module.exports.request;
module.exports.request=function(path,options){
 if(!path.startsWith('/routes?'))return mapRaceDelegate(path,options);
 const log=getApp().globalData.mapRaceResponses,entry={number:log.length+1,settled:false};log.push(entry);
 return mapRaceDelegate(path,options).then(value=>{entry.responseRequestId=value.fixtureRequestId;entry.provider=value.provider;entry.settled='resolved';return value},error=>{entry.errorCode=error.code;entry.requestId=error.requestId;entry.statusCode=error.statusCode;entry.settled='rejected';throw error});
};\n`)
 const configFile=path.join(project,'project.config.json'),config=JSON.parse(fs.readFileSync(configFile,'utf8'))
 config.projectname='map-race-'+run;fs.writeFileSync(configFile,JSON.stringify(config,null,2))
 report.privateCopyFiles=Object.fromEntries(['app.js','app.json','project.config.json','utils/session.js','utils/api.js','pages/map/index.js','pages/map/index.wxml'].map(p=>[p,sha(path.join(project,p))]));save()
 const ps='C:/Users/15987/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe'
 const q=s=>"'"+s.replaceAll("'","''")+"'",log=fs.openSync(path.join(dir,'ide-private.log'),'w')
 try{
  cli=spawn(ps,['-NoLogo','-NoProfile','-Command',"& 'D:/Program Files/微信web开发者工具/cli.bat' auto --project "+q(project)+' --auto-port '+report.automationPort],{cwd:root,windowsHide:true,stdio:['ignore',log,log]})
  const exit=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{cli.kill();reject(Error('CLI timeout'))},90000);cli.on('error',e=>{clearTimeout(timer);reject(e)});cli.on('exit',code=>{clearTimeout(timer);resolve(code)})})
  check('官方CLI打开本轮副本',exit===0)
 }finally{fs.closeSync(log)}
 const end=Date.now()+60000
 while(!mini){try{mini=await automator.connect({wsEndpoint:'ws://127.0.0.1:'+report.automationPort})}catch(e){if(Date.now()>end)throw e;await sleep(500)}}
 const appReadyDeadline=Date.now()+70000;report.appReadinessTimeouts=0
 while(true){
  try{await awaitProject(mini,run);break}
  catch(error){
   if(error.message!=='timeout waiting for automator response'||Date.now()>=appReadyDeadline)throw error
   report.appReadinessTimeouts++;save();await sleep(500)
  }
 }
 verified=true;report.SDKVersion=(await mini.systemInfo()).SDKVersion
 check('编译运行标记及实际地图源码匹配',sha(path.join(project,'pages/map/index.js'))===report.sourceFiles[mapFile])
 let page=await fresh()
 if(!before){
  await (await page.$('.spot-search-input')).input('本地受控测试')
  let searchState=await until(()=>page.data(),d=>d.spotKeyword==='本地受控测试'&&d.filteredSpots.length===spots.length)
  check('受控八景点分类搜索默认渲染六项',searchState.filteredSpots.length===8&&(await page.$$('.spot-chip')).length===6,
   {fixtureScope:'fictional local HTTP only',matches:searchState.filteredSpots.length})
  await (await page.$('.more-spots')).tap();await until(()=>page.data(),d=>d.showAllSpots)
  check('真实控件展开搜索结果显示全部八项',(await page.$$('.spot-chip')).length===8)
  await mini.callWxMethod('pageScrollTo',{selector:'.spots',duration:0});await shot('分类搜索展开八项')
  await (await page.$('.more-spots')).tap();searchState=await until(()=>page.data(),d=>!d.showAllSpots)
  check('真实控件收起搜索结果且保留关键词',(await page.$$('.spot-chip')).length===6&&searchState.spotKeyword==='本地受控测试')
  await shot('分类搜索收起六项')
  await (await page.$('.clear-search')).tap();searchState=await until(()=>page.data(),d=>d.spotKeyword==='')
  check('清空搜索保留八景点与已选起终点',searchState.filteredSpots.length===8&&(await page.$$('.spot-chip')).length===6&&searchState.target?.id==='101'&&searchState.origin?.latitude===26.079)
 }
 const baseline=await start(page);release(baseline);await handled(baseline)
 let state=await until(()=>page.data(),d=>!!d.route||!!d.routeError)
 check('受控正常路线能够渲染',state.route?.provider==='CONTROLLED_TEST'&&state.routeText?.distanceText==='1.2 公里',
  {routePresent:!!state.route,routeError:state.routeError,planning:state.planning})
 page=await fresh();let old=await start(page)
 await (await page.$$('.spot-chip'))[1].tap()
 state=await until(()=>page.data(),d=>d.target?.id==='102')
 check('目标已实际改变且旧HTTP仍在等待',old.entry.status===undefined,{targetId:state.target.id,oldResponseReleased:false})
 release(old);await handled(old)
 state=await page.data();await shot(before?'修复前错配':'更换目标后旧响应丢弃')
 check('更换目标后迟到成功不显示旧路线',state.target.id==='102'&&!state.route&&!state.routeText&&!state.polyline.length,
  {targetId:state.target?.id,routePresent:!!state.route,routeError:state.routeError,polylineCount:state.polyline.length,planning:state.planning})
 page=await fresh();old=await start(page)
 await (await page.$$('.mode'))[1].tap();await until(()=>page.data(),d=>d.mode==='DRIVING');let latest=await start(page)
 release(old);await handled(old);state=await page.data()
 check('旧finally不清除新请求等待状态',state.planning&&!state.route,{mode:state.mode,planning:state.planning})
 release(latest);await handled(latest);state=await page.data()
 check('最新驾车路线显示正确',state.route?.mode==='DRIVING'&&state.route.provider==='CONTROLLED_TEST'&&state.routeText.distanceText==='2.1 公里'&&!state.planning)
 await shot('最新路线保留')
 page=await fresh();old=await start(page)
 await (await page.$$('.mode'))[1].tap();await until(()=>page.data(),d=>d.mode==='DRIVING');latest=await start(page)
 release(latest);await handled(latest);release(old,'failure');await handled(old);state=await page.data()
 check('旧失败不覆盖已完成的新路线',state.route?.mode==='DRIVING'&&!state.routeError&&!state.requestId&&!state.planning)
 page=await fresh();old=await start(page)
 if(before){const rows=await page.$$('.row');await (await rows[1].$('.action')).tap()}
 else await (await page.$('.target-row .action')).tap()
 await until(()=>page.data(),d=>d.target===null)
 release(old);await handled(old);state=await page.data()
 check('清除目标后迟到响应不恢复路线',state.target===null&&state.route===null&&!state.routeText&&!state.polyline.length)
 page=await fresh();listFailure=true
 if(before)await (await page.$('picker')).trigger('change',{value:1})
 else await (await page.$('.refresh-spots')).tap()
 state=await until(()=>page.data(),d=>!d.loading&&!!d.error&&d.cityIndex===(before?1:0))
 check('列表刷新失败仍保留当前起终点',state.target?.id==='101'&&state.origin?.latitude===26.079,
  {cityIndex:state.cityIndex,targetId:state.target?.id,originPresent:!!state.origin})
 const listId=state.listRequestId;await (await page.$$('.mode'))[1].tap();await until(()=>page.data(),d=>d.mode==='DRIVING');old=await start(page);release(old,'failure');await handled(old)
 state=await page.data();const texts=await page.$$('.error-actions text');let copyLinks=0
 for(const text of texts)if((await text.text()).includes('复制追踪编号'))copyLinks++
 check('列表和路线两类追踪编号分别保留并渲染',!!listId&&state.listRequestId===listId&&!!state.requestId&&state.requestId!==listId&&copyLinks===2,
  {listRequestId:listId,routeRequestId:state.requestId,renderedCopyActions:copyLinks})
 await shot('列表与路线错误编号分离');listFailure=false
 check('全部业务HTTP只在本轮匿名受控服务',report.requests.every(r=>!r.authorizationPresent&&r.path.startsWith('/api/v1/')))
 report.complete=true
}
main().catch(error=>{report.complete=false;report.failure={name:error.name,message:error.message};save()})
 .finally(async()=>{
  for(const job of jobs)if(!job.res.writableEnded&&!job.res.destroyed)respond(job.res,job.entry,503,null,'TEST_CLEANUP')
  if(mini)try{if(verified)await mini.close();else await mini.disconnect();report.ownedTestWindowClosed=verified}catch(e){report.complete=false;report.closeFailure=e.name}
  if(cli&&cli.exitCode===null)cli.kill()
  if(server){await new Promise(resolve=>server.close(resolve));server.closeAllConnections();report.httpServerStopped=true}
  report.sourceFilesUnchanged=Object.entries(report.sourceFiles).every(([p,h])=>sha(path.join(root,p))===h)
  report.complete=report.complete&&report.sourceFilesUnchanged&&report.checks.every(c=>c.passed)
  report.finishedAt=new Date().toISOString();save()
  console.log(JSON.stringify({runId:run,complete:report.complete,report:output,checks:report.checks.length}))
  process.exitCode=report.complete?0:1
 })
