// Harness failure-path tests; these do not represent real WeChat acceptance.
const test=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {recordResult,revokeTokens}=require('./tc04_real_login.cjs')

test('unexpected successful consumed-code replay is recorded and revoked with earlier sessions',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tc04-cleanup-'))
 try{
  const tokens=[],report={complete:true,logout:[]},calls=[]
  for(const token of ['first-session','second-session','again-session','unexpected-replay-session']){
   recordResult({status:200,body:{code:'OK',data:{token}}},tokens,dir)
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'tokens-private.json'))),tokens)
  await revokeTokens(tokens,async(route,body,token)=>{
   calls.push([route,token]);return route==='/auth/logout'?{status:200}:{status:401,body:{code:'UNAUTHENTICATED'}}
  },report)
  assert.equal(report.complete,true)
  assert.equal(report.logout.length,4)
  assert.deepEqual(calls.filter(([route])=>route==='/auth/logout').map(([,token])=>token),tokens)
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
})

test('a failed logout or still-valid token cannot pass and does not skip later sessions',async()=>{
 const report={complete:true,logout:[]},called=[]
 await revokeTokens(['network-failure','still-valid','last-session'],async(route,body,token)=>{
  if(route==='/auth/logout')called.push(token)
  if(token==='network-failure')throw Error('fixture network failure')
  return route==='/auth/logout'?{status:200}:{status:token==='still-valid'?200:401,body:{code:token==='still-valid'?'OK':'UNAUTHENTICATED'}}
 },report)
 assert.equal(report.complete,false)
 assert.equal(report.sessionCleanupFailure,'Error')
 assert.deepEqual(called,['network-failure','still-valid','last-session'])
 assert.equal(report.logout.length,2)
})
