// 官方开发者工具wx.login + 真实后端；不模拟微信，不输出code、Token或用户标识。
const automator = require('miniprogram-automator')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const port = Number(process.env.WECHAT_AUTOMATION_PORT || 19420)
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
const report = { at: new Date().toISOString(), environment: '微信开发者工具wx.login与真实HTTP后端', mockedWechat: false, checks: [] }
const check = (name, pass) => { report.checks.push({ name, pass: !!pass }); if (!pass) throw new Error(name) }
async function call(method, url, data, token) {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = 'Bearer ' + token
  const response = await fetch('http://127.0.0.1:8081/api/v1' + url, { method, headers, body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(12000) })
  return { status: response.status, body: await response.json() }
}
async function timeout(promise) { return Promise.race([promise, new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('开发者工具wx.login等待超时')), 15000); timer.unref() })]) }
;(async () => {
  let mini, token
  try {
    mini = await automator.connect({ wsEndpoint: `ws://127.0.0.1:${port}` })
    const wx = await timeout(mini.callWxMethod('login'))
    report.wxLogin = { hasCode: typeof wx?.code === 'string' && !!wx.code.trim(), codeType: typeof wx?.code, successCallback: wx?.errMsg === 'login:ok' }
    check('真实wx.login返回可用code', report.wxLogin.hasCode)
    const login = await call('POST', '/auth/wechat', { code: wx.code })
    report.loginStatus = login.status; report.loginCode = login.body.code
    check('真实微信凭证交换与用户会话创建', login.status === 200 && login.body.code === 'OK' && login.body.data.subjectType === 'USER')
    token = login.body.data.token
    check('资料未暴露openid或微信会话密钥', !Object.hasOwn(login.body.data.profile, 'openid') && !Object.hasOwn(login.body.data.profile, 'session_key'))
    const me = await call('GET', '/me', null, token)
    check('真实用户会话可读取个人资料', me.status === 200 && me.body.data.id === login.body.data.profile.id)
    const logout = await call('POST', '/auth/logout', null, token)
    check('真实用户当前会话退出成功', logout.status === 200)
    const revoked = await call('GET', '/me', null, token)
    check('退出后旧Token已失效', revoked.status === 401 && revoked.body.code === 'UNAUTHENTICATED')
    const replay = await call('POST', '/auth/logout', null, token)
    check('退出请求可幂等重放', replay.status === 200)
    token = null
    const againWx = await timeout(mini.callWxMethod('login'))
    if (typeof againWx?.code !== 'string' || !againWx.code.trim()) throw new Error('再次wx.login没有返回有效code，未请求业务后端')
    const again = await call('POST', '/auth/wechat', { code: againWx.code })
    check('再次真实登录对应同一用户', again.status === 200 && again.body.data.profile.id === login.body.data.profile.id)
    token = again.body.data.token
    check('用户会话期限为7天', Math.abs(Date.parse(again.body.data.expiresAt) - Date.now() - 7 * 24 * 3600000) < 60000)
    const againLogout = await call('POST', '/auth/logout', null, token)
    check('再次登录产生的会话已退出', againLogout.status === 200)
    token = null
  } catch (error) { report.failure = String(error.message).slice(0, 300); process.exitCode = 1 }
  finally {
    if (token) { try { await call('POST', '/auth/logout', null, token) } catch (error) { report.sessionCleanup = '需检查退出结果' } }
    if (mini) await mini.disconnect()
    const file = path.join(root, '验收记录', `微信真实登录_${stamp}.json`)
    fs.writeFileSync(file, JSON.stringify(report, null, 2))
    console.log(JSON.stringify({ checks: report.checks.length, passed: report.checks.filter(item => item.pass).length, failure: report.failure, report: file }))
  }
})()
