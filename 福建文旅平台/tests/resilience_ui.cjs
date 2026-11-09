// Official SDK controls with real HTTP and real native modals; no wx mocks.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),automator=require('miniprogram-automator')
const root=path.resolve(__dirname,'..'),active=JSON.parse(fs.readFileSync(path.join(root,'.local/resilience-active.json'),'utf8'))
const cfg=JSON.parse(fs.readFileSync(path.join(active.directory,'runtime-private.json'),'utf8'))
const report={at:new Date().toISOString(),runId:cfg.runId,scope:'desktop official SDK + actual native controls; synthetic identities and isolated real backend; not phone or real WeChat login',driverSha256:crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'),checks:[],audioSamples:[],screenshots:[]}
const file=path.join(root,'验收记录','M6_TC16_TC31_客户端_'+cfg.runId+'.json')
const connections={},original={}
function hash(x){return crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex')}
function save(){fs.writeFileSync(file,JSON.stringify(report,null,2))}
function check(name,ok,evidence){report.checks.push({name,passed:!!ok,...(evidence===undefined?{}:{evidence})});save();if(!ok)throw Error(name);return {name,passed:true}}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function current(mini,route){for(let i=0;i<100;i++){const p=await mini.currentPage();if(!route||p?.path===route)return p;await sleep(100)}throw Error('Expected route: '+route)}
async function settled(page,predicate=()=>true,allowError=false){for(let i=0;i<120;i++){const d=await page.data();if(i&&!d.loading&&!d.busy&&!d.submitting&&!d.saving&&predicate(d)){if(d.error&&!allowError)throw Error(d.error);return d}await sleep(100)}throw Error('Unsettled page '+page.path)}
module.exports={root,cfg,report,check,current,settled,sleep,
 async connect(name,port){const mini=await automator.connect({wsEndpoint:'ws://127.0.0.1:'+port});connections[name]=mini;original[name]=hash(await mini.callWxMethod('getStorageSync','fujian-tourism-user-session'));save();return mini},
 async tapText(page,text){for(const e of await page.$$('button'))if((await e.text()).trim()===text)return e.tap();throw Error('Rendered button missing: '+text)},
 async shot(mini,label){const name='M6_'+label+'_'+cfg.runId+'.png';await mini.screenshot({path:path.join(root,'验收记录',name)});report.screenshots.push(name);save();return name},
 async audioSample(component){const d=await component.data();const value={at:new Date().toISOString(),monotonicMs:performance.now(),playing:d.playing,currentTime:d.currentTime,duration:d.duration,percent:d.percent,notice:d.notice,recovering:d.recovering,currentId:d.currentId};report.audioSamples.push(value);save();return value},
 observe(name,detail){report.observations=report.observations||[];report.observations.push({name,at:new Date().toISOString(),detail});save()},
 async finish(){for(const [name,mini] of Object.entries(connections)){check('正式小程序会话摘要保持 '+name,original[name]===hash(await mini.callWxMethod('getStorageSync','fujian-tourism-user-session')));await mini.disconnect()}report.finishedAt=new Date().toISOString();save()}
}
