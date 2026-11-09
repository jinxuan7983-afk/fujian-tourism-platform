// Real Tencent routes through the running local backend and rendered map controls.
// Private source copy + separate storage key; no login, GPS, mocks or business writes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),net=require('node:net'),{spawn}=require('node:child_process')
const automator=require('miniprogram-automator'),{awaitProject}=require('./tc04_real_login.cjs')
const root=path.resolve(__dirname,'..'),resumeFile=process.argv[2]
if(resumeFile&&(path.basename(resumeFile)!==resumeFile||!/^M6_腾讯主路径小程序_.*\.json$/.test(resumeFile)))throw Error('resume must name an existing local UI report')
const previous=resumeFile?JSON.parse(fs.readFileSync(path.join(root,'验收记录',resumeFile),'utf8')):null
const run=previous?previous.runId:new Date().toISOString().replace(/[-:.]/g,'')+'-'+crypto.randomBytes(3).toString('hex')
const directory=path.join(root,'.local','tencent-map-ui-'+run),project=path.join(directory,'miniprogram')
fs.mkdirSync(directory,{recursive:true})
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
const sourcePaths=['miniprogram/app.js','miniprogram/app.json','miniprogram/project.config.json','miniprogram/utils/session.js','miniprogram/utils/api.js','miniprogram/utils/map.js','miniprogram/pages/map/index.js','miniprogram/pages/map/index.wxml','miniprogram/pages/map/index.wxss']
const report={at:new Date().toISOString(),runId:run,scope:'Windows WeChat simulator, actual local backend + Tencent routes, fixed public Fuzhou map tap; not physical GPS or Android/iOS; screenshot visual review recorded separately',complete:false,visualReviewRequired:true,
 driverSha256:sha(__filename),sourceSha256:Object.fromEntries(sourcePaths.map(p=>[p,sha(path.join(root,p))])),checks:[],routes:[],screenshots:[],loginCalls:0,gpsCalls:0,routeButtonTaps:0}
const output=path.join(root,'验收记录','M6_腾讯主路径小程序_'+run+(previous?'_resume01':'')+'.json')
if(fs.existsSync(output))throw Error('existing report must not be overwritten')
let mini,cli,verified=false
const save=()=>fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n')
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
function check(name,passed,evidence){report.checks.push({name,passed:!!passed,...(evidence===undefined?{}:{evidence})});save();if(!passed)throw Error(name)}
async function until(fn,predicate){const end=Date.now()+30000;while(true){const value=await fn();if(predicate(value))return value;if(Date.now()>end)throw Error('map observation timeout');await sleep(200)}}
async function shot(name){const filename='M6_腾讯路线_'+name+'_'+run+'.png';await mini.screenshot({path:path.join(root,'验收记录',filename)});report.screenshots.push({file:filename,sha256:sha(path.join(root,'验收记录',filename))});save()}
const pointKey=p=>Number(p.latitude)+','+Number(p.longitude)
const bounds=points=>[Math.min(...points.map(p=>Number(p.latitude))),Math.max(...points.map(p=>Number(p.latitude))),Math.min(...points.map(p=>Number(p.longitude))),Math.max(...points.map(p=>Number(p.longitude)))]
async function main(){
 if(!previous){
 fs.cpSync(path.join(root,'miniprogram'),project,{recursive:true,filter:p=>!p.endsWith('project.private.config.json')})
 const appPath=path.join(project,'app.js'),app=fs.readFileSync(appPath,'utf8')
 if(app.split("mapTargetId: ''").length!==2)throw Error('unexpected app marker location')
 fs.writeFileSync(appPath,app.replace("mapTargetId: ''","mapTargetId: '', verificationRunId: "+JSON.stringify(run)))
 const appJsonPath=path.join(project,'app.json'),appJson=JSON.parse(fs.readFileSync(appJsonPath,'utf8'));appJson.pages=['pages/map/index'];delete appJson.tabBar
 fs.writeFileSync(appJsonPath,JSON.stringify(appJson,null,2))
 const sessionPath=path.join(project,'utils/session.js'),session=fs.readFileSync(sessionPath,'utf8')
 if(session.split('fujian-tourism-user-session').length!==2)throw Error('unexpected session storage declaration')
 fs.writeFileSync(sessionPath,session.replace('fujian-tourism-user-session','tencent-map-ui-session-'+run))
 const configPath=path.join(project,'project.config.json'),config=JSON.parse(fs.readFileSync(configPath,'utf8'));config.projectname='tencent-map-'+run
 fs.writeFileSync(configPath,JSON.stringify(config,null,2))
 report.privateCopySha256=Object.fromEntries(['app.js','app.json','utils/session.js','project.config.json','pages/map/index.js','pages/map/index.wxml'].map(p=>[p,sha(path.join(project,p))]));save()
 const probe=net.createServer();await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(0,'0.0.0.0',resolve)})
 report.automationPort=probe.address().port;await new Promise(resolve=>probe.close(resolve));save()
 const ps='C:/Users/15987/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe'
 const q=s=>"'"+s.replaceAll("'","''")+"'",log=fs.openSync(path.join(directory,'ide-private.log'),'w')
 try{
  cli=spawn(ps,['-NoLogo','-NoProfile','-Command',"& 'D:/Program Files/微信web开发者工具/cli.bat' auto --project "+q(project)+' --auto-port '+report.automationPort],{cwd:root,windowsHide:true,stdio:['ignore',log,log]})
  const code=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{cli.kill();reject(Error('CLI startup timeout'))},90000);cli.on('error',e=>{clearTimeout(timer);reject(e)});cli.on('exit',code=>{clearTimeout(timer);resolve(code)})})
  check('official CLI opened private test project',code===0)
 }finally{fs.closeSync(log)}
 }else{
  report.resumedFrom=resumeFile;report.automationPort=previous.automationPort;report.privateCopySha256=previous.privateCopySha256
  check('existing test project copy verified before reconnect',Object.entries(previous.privateCopySha256).every(([p,h])=>sha(path.join(project,p))===h))
 }
 const deadline=Date.now()+60000
 while(!mini){try{mini=await automator.connect({wsEndpoint:'ws://127.0.0.1:'+report.automationPort})}catch(error){if(Date.now()>deadline)throw error;await sleep(500)}}
 await awaitProject(mini,run);verified=true;report.SDKVersion=(await mini.systemInfo()).SDKVersion
 check('production map source and WXML unchanged in test copy',['pages/map/index.js','pages/map/index.wxml','pages/map/index.wxss'].every(p=>sha(path.join(project,p))===sha(path.join(root,'miniprogram',p))))
 check('actual backend and separate anonymous storage',await mini.evaluate(()=>getApp().globalData.apiBase)==='http://127.0.0.1:8081/api/v1'&&!(await mini.callWxMethod('getStorageSync','tencent-map-ui-session-'+run)))
 // The private app already starts on the map. Avoid relaunching during native startup.
 const page=await until(()=>mini.currentPage(),p=>p?.path==='pages/map/index')
 let state=await until(()=>page.data(),d=>!d.loading&&d.spots.length>6)
 check('real public scenic markers rendered',state.markers.length===state.spots.length&&!state.error,{spots:state.spots.length,markers:state.markers.length})
 check('destination list initially previews six actual controls',(await page.$$('.spot-chip')).length===6&&state.visibleSpots.length===6&&!state.showAllSpots)
 await (await page.$('.more-spots')).tap();state=await until(()=>page.data(),d=>d.showAllSpots)
 check('full destination list expands through its button',(await page.$$('.spot-chip')).length===state.spots.length)
 await (await page.$('.more-spots')).tap();await until(()=>page.data(),d=>!d.showAllSpots)
 check('destination list collapses to six controls',(await page.$$('.spot-chip')).length===6)
 const candidates=['自然风光',...new Set(state.spots.map(s=>s.categoryName).filter(Boolean))]
 const matches=keyword=>state.spots.filter(s=>((s.name||'')+' '+(s.categoryName||'')).includes(keyword))
 const keyword=candidates.find(value=>matches(value).length>0)
 check('category search selects a nonempty category from the actual dataset',!!keyword,{categories:candidates.map(value=>({name:value,count:matches(value).length}))})
 const matchingIds=matches(keyword).map(s=>String(s.id)).sort()
 await (await page.$('.spot-search-input')).input(keyword)
 state=await until(()=>page.data(),d=>d.spotKeyword===keyword&&d.filteredSpots.length===matchingIds.length)
 check('category search uses the loaded actual dataset',JSON.stringify(state.filteredSpots.map(s=>String(s.id)).sort())===JSON.stringify(matchingIds)&&(await page.$$('.spot-chip')).length===Math.min(6,matchingIds.length),{keyword,matches:matchingIds.length})
 if(matchingIds.length>6){
  await (await page.$('.more-spots')).tap();state=await until(()=>page.data(),d=>d.showAllSpots)
  check('search results beyond six are reachable through expand',(await page.$$('.spot-chip')).length===matchingIds.length)
  await (await page.$('.more-spots')).tap();await until(()=>page.data(),d=>!d.showAllSpots)
  check('searched results can collapse without losing the keyword',(await page.$$('.spot-chip')).length===6&&(await page.data()).spotKeyword===keyword)
 }else{
  check('six or fewer category results are fully visible without expansion',!(await page.$('.more-spots'))&&(await page.$$('.spot-chip')).length===matchingIds.length)
  report.searchExpansionCoverage={testedInThisRun:false,keyword,actualMatches:matchingIds.length,
   reason:'Actual public category has six or fewer matches; no business data added.',
   supplementalChecks:['tests/map_route_race.cjs: eight fictional local HTTP spots, rendered search and expand controls','tests/mini-map-ux.test.cjs: local search and list expansion regression']};save()
 }
 await (await page.$('.clear-search')).tap();state=await until(()=>page.data(),d=>d.spotKeyword==='')
 check('clear search restores the initial preview',state.filteredSpots.length===state.spots.length&&(await page.$$('.spot-chip')).length===6)
 await (await page.$('.help-button')).tap();await until(()=>page.data(),d=>d.helpExpanded)
 check('usage help opens from its rendered button',(await (await page.$('.help-box')).text()).includes('无需授权定位'))
 await (await page.$('.help-button')).tap();await until(()=>page.data(),d=>!d.helpExpanded)
 check('usage help closes from the same control',!(await page.$('.help-box')))
 await (await page.$('.tool-button')).tap();await until(()=>page.data(),d=>d.pickingOrigin)
 await (await page.$('map')).trigger('tap',{latitude:26.0806,longitude:119.2965})
 state=await until(()=>page.data(),d=>!!d.origin)
 check('explicit map selection sets public landmark origin and origin marker',state.origin.latitude===26.0806&&state.origin.longitude===119.2965&&!state.pickingOrigin&&state.markers.some(m=>Number(m.id)===0))
 const destination=state.spots.find(s=>s.name.includes('福州西湖公园'))
 check('public destination exists in the loaded dataset',!!destination)
 await (await page.$('.spot-search-input')).input('福州西湖公园')
 await until(()=>page.data(),d=>d.spotKeyword==='福州西湖公园'&&d.visibleSpots.some(s=>String(s.id)===String(destination.id)))
 for(const chip of await page.$$('.spot-chip'))if((await chip.text()).includes('福州西湖公园')){await chip.tap();break}
 await until(()=>page.data(),d=>String(d.target?.id)===String(destination.id))
 await (await page.$('.clear-search')).tap();await until(()=>page.data(),d=>d.spotKeyword==='')
 for(const mode of ['WALKING','DRIVING']){
  if(mode==='DRIVING'){for(const item of await page.$$('.mode'))if((await item.text()).trim()==='驾车'){await item.tap();break}await until(()=>page.data(),d=>d.mode==='DRIVING'&&!d.route)}
  report.routeButtonTaps++;save();await (await page.$('button.primary')).tap()
  state=await until(()=>page.data(),d=>!d.planning&&(!!d.route||!!d.routeError))
  check(mode+' real Tencent result in rendered page',state.route?.provider==='TENCENT'&&state.route.mode===mode&&!state.routeError,{error:state.routeError,requestId:state.requestId})
  const route=state.route,summary=state.routeText
  await mini.callWxMethod('pageScrollTo',{scrollTop:0,duration:0});await shot(mode+'_地图')
  const map=await page.$('map')
  // SDK 0.13.0 serializes this native array property as "[object Object]".
  // Keep the observation, check real page coordinates, and review actual pixels separately.
  const rawPolyline=await map.property('polyline'),polyline=state.polyline
  report.lastMapPropertyObservation={rawType:typeof rawPolyline,rawIsArray:Array.isArray(rawPolyline),rawPreview:JSON.stringify(rawPolyline)?.slice(0,800)};save()
  const boundPoints=Array.isArray(polyline)&&polyline.length===1?polyline[0].points:null
  check(mode+' decoded page polyline coordinates match response',Array.isArray(boundPoints)&&boundPoints.length===route.points.length&&boundPoints.every((p,i)=>p.latitude===route.points[i].latitude&&p.longitude===route.points[i].longitude),
   {points:route.points.length,boundPoints:Array.isArray(boundPoints)?boundPoints.length:null,firstBound:boundPoints?.[0],firstRoute:route.points[0]})
  check(mode+' rendered distance and minute units',summary.distanceText===(route.distanceMeters/1000).toFixed(1)+' 公里'&&summary.durationText===Math.round(route.durationSeconds/60)+' 分钟')
  const heading=await (await page.$('.result-head')).text(),metrics=await (await page.$('.route-metrics')).text()
  check(mode+' result heading, metrics and three-step preview rendered',heading.includes(mode==='WALKING'?'步行路线':'驾车路线')&&metrics.includes(summary.distanceText)&&metrics.includes(summary.durationText)&&(await page.$$('.step')).length===Math.min(3,route.steps.length)&&!state.routeNotice&&!state.plannerExpanded,
   {heading,metrics,steps:route.steps.length,previewSteps:state.visibleSteps.length})
  if(route.steps.length>3){
   await (await page.$('.expand-steps')).tap();await until(()=>page.data(),d=>d.stepsExpanded)
   check(mode+' all navigation steps expand from actual control',(await page.$$('.step')).length===route.steps.length)
   await (await page.$('.expand-steps')).tap();await until(()=>page.data(),d=>!d.stepsExpanded)
   check(mode+' navigation steps collapse back to three',(await page.$$('.step')).length===3)
  }else check(mode+' short route needs no step expansion',!(await page.$('.expand-steps')))
  const fit=state.fitPoints,expected=[...route.points,state.origin,state.target]
  check(mode+' full-route fit retains geometry bounds and both endpoints',fit.length<=6&&JSON.stringify(bounds(fit))===JSON.stringify(bounds(expected))&&fit.some(p=>pointKey(p)===pointKey(state.origin))&&fit.some(p=>pointKey(p)===pointKey(state.target)),{fitPoints:fit,expectedBounds:bounds(expected)})
  const completedRoute=JSON.stringify(route),selectedOrigin=JSON.stringify(state.origin)
  await (await page.$('map')).trigger('tap',{latitude:26.12,longitude:119.32})
  state=await page.data()
  check(mode+' normal map tap protects selected origin and completed route',JSON.stringify(state.origin)===selectedOrigin&&JSON.stringify(state.route)===completedRoute&&!state.pickingOrigin)
  await (await page.$('.tool-button')).tap();await until(()=>page.data(),d=>d.pickingOrigin)
  check(mode+' explicit reselect keeps completed route until confirmation',JSON.stringify((await page.data()).route)===completedRoute)
  await (await page.$('.tool-button')).tap();state=await until(()=>page.data(),d=>!d.pickingOrigin)
  check(mode+' cancelling origin selection restores unchanged journey',JSON.stringify(state.origin)===selectedOrigin&&JSON.stringify(state.route)===completedRoute)
  await (await page.$$('.tool-button'))[1].tap();state=await page.data()
  check(mode+' full-route control reuses completed route',JSON.stringify(state.route)===completedRoute&&JSON.stringify(bounds(state.fitPoints))===JSON.stringify(bounds(expected)))
  report.routes.push({mode,provider:route.provider,distanceMeters:route.distanceMeters,durationSeconds:route.durationSeconds,pointCount:route.points.length,stepCount:route.steps.length,heading,metrics});save()
  await mini.callWxMethod('pageScrollTo',{selector:'.result',duration:0});await shot(mode+'_结果')
 }
 check('exactly two route planning button taps',report.routeButtonTaps===2&&report.routes.length===2)
 report.complete=true
}
main().catch(error=>{report.failure={name:error.name,message:error.message};report.complete=false;save()})
 .finally(async()=>{
  if(mini)try{if(verified)await mini.close();else await mini.disconnect();report.ownedTestWindowClosed=verified}catch(error){report.closeFailure=error.name;report.complete=false}
  if(cli&&cli.exitCode===null)cli.kill()
  report.productionSourcesUnchanged=Object.entries(report.sourceSha256).every(([p,h])=>sha(path.join(root,p))===h)
  report.complete=report.complete&&report.productionSourcesUnchanged&&report.checks.every(c=>c.passed)
  report.finishedAt=new Date().toISOString();save()
  console.log(JSON.stringify({complete:report.complete,runId:run,report:output,checks:report.checks.length,routes:report.routes,failure:report.failure}))
  process.exitCode=report.complete?0:1
 })
