// Actual wx.login credentials + independent HTTP sockets. No mock or main writes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http')
const automator=require('miniprogram-automator')
function recordResult(result,tokens,privateDir){
 const data=result.body.data||{}
 if(result.status===200&&result.body.code==='OK'&&data.token)tokens.push(data.token)
 fs.writeFileSync(path.join(privateDir,'tokens-private.json'),JSON.stringify(tokens))
 return {status:result.status,code:result.body.code,requestId:result.body.requestId,headerRequestId:result.headerRequestId,
  subjectType:data.subjectType,userId:data.profile?.id,timing:result.timing}
}
async function revokeTokens(tokens,request,report){
 for(const token of tokens){try{
  const out=await request('/auth/logout',undefined,token),me=await request('/me',undefined,token,'GET')
  const value={logoutStatus:out.status,oldTokenStatus:me.status,oldTokenCode:me.body.code};report.logout.push(value)
  if(out.status!==200||me.status!==401||me.body.code!=='UNAUTHENTICATED')report.complete=false
 }catch(error){report.complete=false;report.sessionCleanupFailure=error.name}}
}
async function awaitProject(mini,runId){
 const deadline=Date.now()+45000
 while(true){
  const marker=await mini.evaluate(()=>{
   const app=getApp();return app&&app.globalData?app.globalData.verificationRunId:null
  })
  if(marker===runId)return
  if(marker!==undefined&&marker!==null)throw Error('Different project marker; do not request credentials')
  if(Date.now()>=deadline)throw Error('App not ready; no credentials requested')
  await new Promise(resolve=>setTimeout(resolve,500))
 }
}
async function run(cfg){
const privateDir=cfg.privateDirectory, tokens=[],codes=[]
const report={at:new Date().toISOString(),runId:cfg.runId,complete:false,mockedWechat:false,
  sourceSha256:crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'),checks:[],concurrent:[],logout:[]}
let mini
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const save=()=>fs.writeFileSync(path.join(privateDir,'client-report.json'),JSON.stringify(report,null,2))
function check(name,ok,value){report.checks.push({name,passed:!!ok,evidence:value});save();if(!ok)throw Error(name)}
function request(route,body,token,method='POST'){
 return new Promise((resolve,reject)=>{
  const data=body===undefined?undefined:Buffer.from(JSON.stringify(body)),start=performance.now()
  const timing={startMonotonicMs:start,startedAtEpochMs:Date.now()}
  const req=http.request({hostname:'127.0.0.1',port:cfg.backendPort,path:'/api/v1'+route,method,agent:false,
   headers:{'Content-Type':'application/json',...(data?{'Content-Length':data.length}:{}),...(token?{Authorization:'Bearer '+token}:{})}},res=>{
   timing.responseMonotonicMs=performance.now();const chunks=[]
   res.on('aborted',()=>reject(Error('HTTP response aborted')));res.on('error',reject)
   res.on('data',b=>chunks.push(b));res.on('end',()=>{
    timing.endMonotonicMs=performance.now()
    try{resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks)),headerRequestId:res.headers['x-request-id'],timing})}catch(e){reject(e)}
   })
  })
  req.on('socket',socket=>socket.on('connect',()=>{timing.localPort=socket.localPort;timing.connectedMonotonicMs=performance.now()}))
  req.on('finish',()=>{timing.sentMonotonicMs=performance.now()});req.on('error',reject)
  req.setTimeout(16000,()=>req.destroy(Error('HTTP timeout')));req.end(data)
 })
}
async function code(){
 const value=await mini.callWxMethod('login')
 check('真实wx.login返回凭证 '+(codes.length+1),typeof value?.code==='string'&&!!value.code.trim())
 codes.push(value.code);fs.writeFileSync(path.join(privateDir,'codes-private.json'),JSON.stringify(codes));return value.code
}
function record(result){
 return recordResult(result,tokens,privateDir)
}
function allowedProfile(value){return value&&Object.keys(value).sort().join(',')==='avatarUrl,id,nickname,status'
 &&typeof value.id==='string'&&typeof value.nickname==='string'&&value.status==='ENABLED'}
async function phase(name){
 fs.writeFileSync(path.join(privateDir,'phase-'+name+'.json'),JSON.stringify({phase:name,at:new Date().toISOString()}))
 const deadline=Date.now()+20000
 while(!fs.existsSync(path.join(privateDir,'ack-'+name+'.json'))){if(Date.now()>deadline)throw Error('SQL phase confirmation timeout');await sleep(100)}
 if(JSON.parse(fs.readFileSync(path.join(privateDir,'ack-'+name+'.json'),'utf8')).confirmed!==true)throw Error('SQL phase confirmation failed')
}
async function main(){
 const readyDeadline=Date.now()+60000;let attempts=0
 // CLI success can precede the automation listener. Retry connection only, never login.
 while(!mini){
  attempts++
  try{mini=await automator.connect({wsEndpoint:'ws://127.0.0.1:'+cfg.automationPort})}
  catch(error){if(Date.now()>=readyDeadline)throw error;await sleep(500)}
 }
 report.automationConnectionAttempts=attempts
 await awaitProject(mini,cfg.runId)
 check('本轮编译运行标记匹配',await mini.evaluate(()=>getApp().globalData.verificationRunId)===cfg.runId)
 const info=await mini.callWxMethod('getAccountInfoSync')
 check('实际微信AppID匹配后端配置',info?.miniProgram?.appId===cfg.appId)
 report.SDKVersion=(await mini.systemInfo()).SDKVersion
 const first=await code(),second=await code();check('两个真实凭证彼此不同',first!==second)
 let release;const barrier=new Promise(resolve=>{release=resolve})
 const jobs=[first,second].map(value=>(async()=>{await barrier;const result=await request('/auth/wechat',{code:value});return {result,summary:record(result)}})())
 report.barrierReleasedEpochMs=Date.now();release()
 const settled=await Promise.allSettled(jobs)
 for(const value of settled)if(value.status==='fulfilled')report.concurrent.push(value.value.summary)
 check('两条真实首次认证均成功',settled.every(v=>v.status==='fulfilled')&&report.concurrent.length===2
  &&report.concurrent.every(r=>r.status===200&&r.code==='OK'&&r.subjectType==='USER'),report.concurrent)
 check('两次首次资料只含允许字段及字符串Token',settled.every(v=>allowedProfile(v.value.result.body.data.profile)
  &&typeof v.value.result.body.data.token==='string'&&v.value.result.body.data.token.length>=32))
 check('真实首次登录返回同一用户及两个会话',report.concurrent[0].userId===report.concurrent[1].userId&&new Set(tokens).size===2)
 const pair=report.concurrent
 check('独立连接及真实客户端请求重叠',new Set(pair.map(r=>r.timing.localPort)).size===2
  &&Math.max(...pair.map(r=>r.timing.sentMonotonicMs))<Math.min(...pair.map(r=>r.timing.responseMonotonicMs))
  &&pair.every(r=>r.requestId&&r.requestId===r.headerRequestId))
 await phase('concurrent')
 const third=await request('/auth/wechat',{code:await code()}),again=record(third);report.again=again
 check('再次真实登录仍是同一用户',again.status===200&&again.code==='OK'&&again.userId===pair[0].userId)
 check('真实用户会话为七天且资料没有微信标识',Math.abs(Date.parse(third.body.data.expiresAt)-Date.parse(third.body.serverTime)-604800000)<5000
  &&allowedProfile(third.body.data.profile)&&typeof third.body.data.token==='string')
 for(const token of tokens){const me=await request('/me',undefined,token,'GET');check('真实会话可读本人资料且无额外微信字段',me.status===200&&me.body.data.id===pair[0].userId&&allowedProfile(me.body.data))}
 await phase('again')
 const replay=await request('/auth/wechat',{code:first});report.replay=record(replay)
 check('已用凭证重放被应用拒绝',replay.status===401&&replay.body.code==='UNAUTHENTICATED')
 await phase('replay');report.complete=true
}
await main().catch(error=>{report.complete=false;report.failure={type:error.name,code:'REAL_LOGIN_NOT_COMPLETED'};fs.writeFileSync(path.join(privateDir,'client-failure-private.txt'),error.stack||error.name)})
 .finally(async()=>{
  await revokeTokens(tokens,request,report)
  if(mini)try{await mini.disconnect()}catch(error){report.complete=false;report.disconnectFailure=error.name}
  report.finishedAt=new Date().toISOString();save()
  console.log(JSON.stringify({complete:report.complete,checks:report.checks.length,concurrentStatuses:report.concurrent.map(r=>r.status)}))
 })
return report.complete?0:1
}
module.exports={recordResult,revokeTokens,awaitProject}
if(require.main===module){
 const cfg=JSON.parse(fs.readFileSync(process.env.TC04_CONFIG,'utf8'))
 run(cfg).then(code=>{process.exitCode=code}).catch(()=>{process.exitCode=1})
}
