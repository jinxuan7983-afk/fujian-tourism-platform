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
const report={at:new Date().toISOString(),runId:run,scope:'Windows WeChat simulator, actual local backend + Tencent routes, fixed public Fuzhou map tap; not physical GPS or Android/iOS',complete:false,
 driverSha256:sha(__filename),sourceSha256:Object.fromEntries(sourcePaths.map(p=>[p,sha(path.join(root,p))])),checks:[],routes:[],screenshots:[],loginCalls:0,gpsCalls:0,routeButtonTaps:0}
const output=path.join(root,'验收记录','M6_腾讯主路径小程序_'+run+(previous?'_resume01':'')+'.json')
if(fs.existsSync(output))throw Error('existing report must not be overwritten')
let mini,cli,verified=false
const save=()=>fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n')
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
function check(name,passed,evidence){report.checks.push({name,passed:!!passed,...(evidence===undefined?{}:{evidence})});save();if(!passed)throw Error(name)}
async function until(fn,predicate){const end=Date.now()+30000;while(true){const value=await fn();if(predicate(value))return value;if(Date.now()>end)throw Error('map observation timeout');await sleep(200)}}
async function shot(name){const filename='M6_腾讯路线_'+name+'_'+run+'.png';await mini.screenshot({path:path.join(root,'验收记录',filename)});report.screenshots.push({file:filename,sha256:sha(path.join(root,'验收记录',filename))});save()}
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
 const page=await mini.reLaunch('/pages/map/index')
 let state=await until(()=>page.data(),d=>!d.loading&&d.spots.length===11)
 check('real public scenic markers rendered',state.markers.length===11&&!state.error)
 await (await page.$('map')).trigger('tap',{latitude:26.0806,longitude:119.2965})
 state=await until(()=>page.data(),d=>!!d.origin)
 check('public landmark selected through rendered map event',state.origin.latitude===26.0806&&state.origin.longitude===119.2965)
 for(const chip of await page.$$('.spot-chip'))if((await chip.text()).includes('福州西湖公园')){await chip.tap();break}
 await until(()=>page.data(),d=>d.target?.id==='2')
 for(const mode of ['WALKING','DRIVING']){
  if(mode==='DRIVING'){for(const item of await page.$$('.mode'))if((await item.text()).trim()==='驾车'){await item.tap();break}await until(()=>page.data(),d=>d.mode==='DRIVING'&&!d.route)}
  report.routeButtonTaps++;save();await (await page.$('button.primary')).tap()
  state=await until(()=>page.data(),d=>!d.planning&&(!!d.route||!!d.routeError))
  check(mode+' real Tencent result in rendered page',state.route?.provider==='TENCENT'&&state.route.mode===mode&&!state.routeError,{error:state.routeError,requestId:state.requestId})
  const route=state.route,summary=state.routeText
  await mini.callWxMethod('pageScrollTo',{scrollTop:0,duration:0});await shot(mode+'_地图')
  const map=await page.$('map')
  let lastPropertyObservation
  const polyline=await until(async()=>{
   const raw=await map.property('polyline');let decoded=raw
   if(typeof raw==='string')try{decoded=JSON.parse(raw)}catch{}
   lastPropertyObservation={rawType:typeof raw,rawIsArray:Array.isArray(raw),rawPreview:JSON.stringify(raw)?.slice(0,800),decodedIsArray:Array.isArray(decoded)}
   report.lastMapPropertyObservation=lastPropertyObservation;save();return decoded
  },p=>Array.isArray(p)&&p.length===1&&p[0]?.points?.length===route.points.length)
  const boundPoints=Array.isArray(polyline)&&polyline.length===1?polyline[0].points:null
  check(mode+' decoded polyline bound to map component',Array.isArray(boundPoints)&&boundPoints.length===route.points.length&&boundPoints.every((p,i)=>p.latitude===route.points[i].latitude&&p.longitude===route.points[i].longitude),
   {points:route.points.length,boundPoints:Array.isArray(boundPoints)?boundPoints.length:null,firstBound:boundPoints?.[0],firstRoute:route.points[0]})
  check(mode+' rendered distance and minute units',summary.distanceText===(route.distanceMeters/1000).toFixed(1)+' 公里'&&summary.durationText===Math.round(route.durationSeconds/60)+' 分钟')
  const heading=await (await page.$('.result-head')).text()
  check(mode+' result text and navigation steps rendered',heading.includes(summary.distanceText)&&heading.includes(summary.durationText)&&(await page.$$('.step')).length===route.steps.length&&!state.routeNotice,{heading,steps:route.steps.length})
  report.routes.push({mode,provider:route.provider,distanceMeters:route.distanceMeters,durationSeconds:route.durationSeconds,pointCount:route.points.length,stepCount:route.steps.length,heading});save()
  await mini.callWxMethod('pageScrollTo',{selector:'.result',duration:0});await shot(mode+'_结果')
 }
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
