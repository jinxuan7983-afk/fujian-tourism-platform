// Official SDK drives rendered controls. Windows handles real confirmation
// dialogs separately; never mock wx.login, wx.showModal or the HTTP backend.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const root=path.resolve(__dirname,'..'),active=JSON.parse(fs.readFileSync(path.join(root,'.local/demo/active.json'),'utf8'))
const directory=path.join(root,'.local/demo',active.runId)
const fixture=JSON.parse(fs.readFileSync(path.join(directory,'fixture-private.json'),'utf8'))
const state=JSON.parse(fs.readFileSync(path.join(directory,'status.json'),'utf8'))
if(state.status!=='ready'||state.apiPort!==18095||[3306,3307].includes(state.dbPort))throw Error('Expected ready independent demo')
const report={at:new Date().toISOString(),runId:active.runId,scope:'desktop WeChat simulator, synthetic gateway identities, actual isolated backend; NOT real WeChat login or phone test',driverSha256:crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'),checks:[],screenshots:[]}
const output=path.join(root,'验收记录','T40_小程序演示复现_'+active.runId+'.json')
let mini,originalHash
function hash(value){return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')}
function save(){fs.writeFileSync(output,JSON.stringify(report,null,2))}
function check(name,passed,evidence){report.checks.push({name,passed:!!passed,...(evidence===undefined?{}:{evidence})});save();if(!passed)throw Error(name);return {name,passed:true}}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function settled(page,predicate=()=>true){for(let i=0;i<120;i++){const value=await page.data();if(i&&!value.loading&&!value.busy&&!value.saving&&!value.submitting&&!value.quoteLoading&&predicate(value)){if(value.error)throw Error(value.error);return value}await sleep(150)}throw Error('Page not settled: '+page.path)}
module.exports={fixture,report,root,check,settled,sleep,
 async connect(){mini=await require('miniprogram-automator').connect({wsEndpoint:'ws://127.0.0.1:19429'});originalHash=hash(await mini.callWxMethod('getStorageSync','fujian-tourism-user-session'));report.SDKVersion=(await mini.systemInfo()).SDKVersion;save();return mini},
 async shot(label){const file='T40_'+label+'_'+active.runId+'.png';await mini.screenshot({path:path.join(root,'验收记录',file)});report.screenshots.push(file);save();return file},
 async tapText(page,text){for(const element of await page.$$('button'))if((await element.text()).trim()===text)return element.tap();throw Error('Rendered button not found: '+text)},
 async finish(){check('正式小程序会话摘要保持',originalHash===hash(await mini.callWxMethod('getStorageSync','fujian-tourism-user-session')));report.finishedAt=new Date().toISOString();save();await mini.disconnect()}
}
