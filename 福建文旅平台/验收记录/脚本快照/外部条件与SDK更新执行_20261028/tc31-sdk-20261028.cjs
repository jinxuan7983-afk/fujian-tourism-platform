const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn}=require('node:child_process')
const root=path.resolve(__dirname,'..'),run='20261028T191129+0800-978965c8',dir=path.join(root,'.local','resilience-'+run)
const cfg=JSON.parse(fs.readFileSync(path.join(dir,'runtime-private.json'),'utf8'));if(cfg.runId!==run)throw Error('Different owned runtime')
const automator=require(path.join(root,'tests/node_modules/miniprogram-automator')),{awaitProject}=require(path.join(root,'tests/tc04_real_login.cjs'))
const output=path.join(root,'验收记录','M6_TC31_SDK更新执行_'+run+'.json'),sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
const r={runId:run,at:new Date().toISOString(),scope:'single prerequisite recheck after SDK3.17.4 to3.17.5 update; not natural600s expiry acceptance',complete:false,scenarioPassed:false,driverSha256:sha(__filename),probeSha256:sha(path.join(root,'tests/tc31_stream_probe.cjs'))};fs.writeFileSync(output,JSON.stringify(r,null,2),{flag:'wx'});let mini,verified=false
const save=()=>fs.writeFileSync(output,JSON.stringify(r,null,2)),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function processRun(exe,args,label,timeout){const log=fs.openSync(path.join(dir,label+'-private.log'),'w');try{const child=spawn(exe,args,{cwd:path.join(root,'tests'),windowsHide:true,stdio:['ignore',log,log]});return await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.kill();reject(Error(label+' timed out'))},timeout);child.on('error',e=>{clearTimeout(timer);reject(e)});child.on('exit',code=>{clearTimeout(timer);resolve(code)})})}finally{fs.closeSync(log)}}
async function connect(){for(let i=0;i<40;i++){try{return await automator.connect({wsEndpoint:'ws://127.0.0.1:19441'})}catch{await sleep(500)}}throw Error('Owned SDK endpoint unavailable')}
async function main(){
 const quote=s=>"'"+s.replaceAll("'","''")+"'"
 r.cliExitCode=await processRun('C:/Users/15987/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe',['-NoProfile','-Command',"& 'D:/Program Files/微信web开发者工具/cli.bat' auto --project "+quote(cfg.projects.TC31.path)+' --auto-port 19441'],'sdk-bootstrap',90000);save();if(r.cliExitCode!==0)throw Error('CLI failed')
 mini=await connect();const deadline=Date.now()+70000;r.readinessTimeouts=0
 while(true){try{await awaitProject(mini,run);break}catch(e){if(e.message!=='timeout waiting for automator response'||Date.now()>=deadline)throw e;r.readinessTimeouts++;save()}}
 verified=true;r.SDKVersion=(await mini.systemInfo()).SDKVersion;save();if(r.SDKVersion!=='3.17.5')throw Error('SDK version does not match changed prerequisite')
 await mini.disconnect();mini=null
 r.probeExitCode=await processRun('D:/Program Files/nodejs/node.exe',[path.join(root,'tests/tc31_stream_probe.cjs')],'sdk-probe',210000);save()
 const file=path.join(root,'验收记录','M6_TC31_M4A能力探测_'+run+'.json'),p=JSON.parse(fs.readFileSync(file,'utf8'));r.probeFile=path.basename(file);r.probeReportSha256=sha(file);r.capabilityPassed=!!p.capabilityPassed;r.scenarioPassed=false;r.complete=true
}
main().catch(e=>{r.failureType=e.name;r.failure=String(e.message).slice(0,140)}).finally(async()=>{
 try{if(!mini&&verified)mini=await connect();if(mini){if(verified){await awaitProject(mini,run);await mini.close();r.ownedWindowClosed=true}else await mini.disconnect()}}catch(e){r.cleanupFailure=e.name;r.complete=false}
 r.finishedAt=new Date().toISOString();save();console.log(JSON.stringify({runId:run,complete:r.complete,SDKVersion:r.SDKVersion,probeExitCode:r.probeExitCode,capabilityPassed:r.capabilityPassed,failure:r.failure}));process.exitCode=r.complete?0:1
})
