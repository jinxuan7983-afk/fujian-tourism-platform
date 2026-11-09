// 对已启动的实际HTTP服务核对通用入口与完整分页字典，不替代浏览器点击验收。
const fs=require('node:fs'),path=require('node:path')
const root=path.resolve(__dirname,'..'),base='http://127.0.0.1:8081/api/v1'
const stamp=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d+Z$/,'Z')
const report={time:new Date().toISOString(),scope:'已部署M1通用契约与真实分页字典，非浏览器视觉验收',checks:[],dictionaries:[]}
let token,fixture
const check=(name,pass)=>{report.checks.push({name,pass:!!pass});if(!pass)throw new Error(name)}
async function call(method,route,body,auth=false,expected=200){
  const headers={'Content-Type':'application/json'};if(auth)headers.Authorization='Bearer '+token
  const response=await fetch(base+route,{method,headers,body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body),signal:AbortSignal.timeout(10000)})
  const result=await response.json();if(response.status!==expected)throw new Error(`${method} ${route.split('?')[0]}: ${response.status} ${result.code}`)
  return result
}
;(async()=>{
 try {
  const {loadDictionary}=await import('../admin/src/dictionaries.js')
  let value=await call('GET','/spots?page=0',undefined,false,400)
  check('实际HTTP参数错误有字段详情和追踪编号',value.code==='INVALID_ARGUMENT'&&value.errorDetails.fieldErrors.length>0&&!!value.requestId&&/\+08:00$/.test(value.serverTime))
  value=await call('POST','/admin/articles','{',false,401)
  check('未登录时先拒绝身份，再解析后台非法请求体',value.code==='UNAUTHENTICATED'&&!!value.requestId)
  const config=JSON.parse(fs.readFileSync(path.join(root,'.local/runtime.json'),'utf8').replace(/^\uFEFF/,''))
  token=(await call('POST','/admin/auth/login',{username:config.adminUser,password:config.adminPassword})).data.token
  for(const type of ['categories','tags']) {
    const first=(await call('GET',`/admin/${type}?size=10&page=1`,undefined,true)).data
    const second=(await call('GET',`/admin/${type}?size=10&page=2`,undefined,true)).data
    check(type+'实际分页总数一致且两页无重复',first.total>10&&second.total===first.total&&first.items.length===10&&second.items.length>0&&!second.items.some(row=>first.items.some(x=>x.id===row.id)))
    let calls=0
    const all=await loadDictionary(type,async route=>{calls++;return(await call('GET',route,undefined,true)).data})
    check(type+'表单加载器遍历完整分页且保留历史停用项',all.length===first.total&&new Set(all.map(x=>x.id)).size===first.total&&all.some(x=>x.status==='DISABLED')&&calls===Math.ceil(first.total/50))
    const disabled=(await call('GET',`/admin/${type}?status=DISABLED&size=50`,undefined,true)).data
    check(type+'状态筛选仅返回停用项',disabled.items.length>0&&disabled.items.every(x=>x.status==='DISABLED'))
    report.dictionaries.push({type,total:first.total,requests:calls,retainedDisabled:true})
  }
  fixture=(await call('POST','/admin/categories',{name:'M1分页验收'+stamp.slice(4,15),sortOrder:0,status:'DISABLED'},true,201)).data
  const original={...fixture}
  fixture=(await call('PUT','/admin/categories/'+fixture.id,{name:fixture.name+'改',sortOrder:0,status:'DISABLED',version:fixture.version},true)).data
  value=await call('PUT','/admin/categories/'+fixture.id,{name:'M1过期编辑不能覆盖',sortOrder:0,status:'ENABLED',version:original.version},true,409)
  check('分类冲突返回VERSION_CONFLICT和最新版本',value.code==='VERSION_CONFLICT'&&value.errorDetails.currentVersion===fixture.version)
  const current=(await call('GET','/admin/categories?keyword='+encodeURIComponent(fixture.name),undefined,true)).data
  check('冲突未覆盖新名称或状态',current.items.some(x=>x.id===fixture.id&&x.name===fixture.name&&x.status==='DISABLED'))
  value=await call('GET','/me',undefined,true,403)
  check('管理员不能作为小程序用户读取资料',value.code==='FORBIDDEN')
  value=await call('GET','/admin/tags?page=100001',undefined,true,400)
  check('分类标签页码上限按契约拒绝',value.code==='INVALID_ARGUMENT'&&!!value.requestId)
 }catch(error){report.failure=String(error.message).slice(0,300);process.exitCode=1}
 finally {
  if(token)await call('POST','/admin/auth/logout',undefined,true).catch(()=>{})
  report.fixtureId=fixture?.id;report.passed=report.checks.filter(x=>x.pass).length;report.total=report.checks.length
  const file=path.join(root,'验收记录',`M1_运行契约与分页_${stamp}.json`);fs.writeFileSync(file,JSON.stringify(report,null,2));console.log(JSON.stringify({passed:report.passed,total:report.total,failure:report.failure,report:file}))
 }
})()
