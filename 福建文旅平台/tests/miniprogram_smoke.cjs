// 微信开发者工具官方自动化SDK；不替换wx.login或微信凭证交换。
// 先执行cli auto --project <小程序目录> --auto-port 19420。
const automator = require('miniprogram-automator')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const automationPort = Number(process.env.WECHAT_AUTOMATION_PORT || 19420)
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
const report = { at: new Date().toISOString(), environment: '微信开发者工具模拟器', mockedWechat: false, checks: [] }
const check = (name, pass) => { report.checks.push({ name, pass: !!pass }); if (!pass) throw new Error(name) }
async function settled(page, complete = () => true) {
  for (let n = 0; n < 80; n++) { const data = await page.data(); if (n > 0 && !data.loading && !data.busy && complete(data)) return data; await new Promise(resolve => setTimeout(resolve, 300)) }
  throw new Error('页面等待超时')
}
;(async () => {
  let mini
  try {
    mini = await automator.connect({ wsEndpoint: `ws://127.0.0.1:${automationPort}` })
    const info = await mini.systemInfo(); report.SDKVersion = info.SDKVersion; report.platform = info.platform
    const home = await mini.reLaunch('/pages/index/index'); const data = await settled(home)
    check('首页编译与后端景点加载', !data.error && data.items.length > 0)
    await mini.screenshot({ path: path.join(root, '验收记录', `微信小程序_首页_${stamp}.png`) })
    const detail = await mini.navigateTo('/pages/spot/detail?id=' + data.items[0].id)
    const detailData = await settled(detail, value => !!value.spot || !!value.error)
    check('景点详情页面编译与公开数据加载', !detailData.error && detailData.spot.id === data.items[0].id)
    let me = await mini.switchTab('/pages/me/index'); const account = await settled(me)
    check('我的页面编译与登录或资料入口', !!(await me.$(account.loggedIn ? '#me-edit-profile' : '#me-guest-login')))
    if (process.argv.includes('--login')) {
      const before = await me.data()
      if (before.loggedIn) { await (await me.$('#profile-logout')).tap(); const reset = await settled(me, data => !data.loggedIn || !!data.error); if (reset.loggedIn) throw new Error('验收准备阶段退出未成功') }
      await (await me.$('#me-guest-login')).tap()
      let auth
      for (let n = 0; n < 40; n++) { auth = await mini.currentPage(); if (auth.path === 'pages/auth/index') break; await new Promise(resolve => setTimeout(resolve, 250)) }
      check('微信登录动作先进入独立登录页', auth.path === 'pages/auth/index')
      await (await auth.$('.primary')).tap()
      for (let n = 0; n < 100; n++) { const current = await mini.currentPage(); if (current.path === 'pages/me/index') { me = current; break } const state = await current.data(); if (!state.busy && state.error) { report.pageError = state.error; break } await new Promise(resolve => setTimeout(resolve, 300)) }
      const logged = await settled(me, data => data.loggedIn || !!data.error || !!report.pageError)
      if (logged.error) report.pageError = logged.error
      check('真实wx.login及后端微信交换成功', logged.loggedIn && !!logged.profile && !logged.error)
      check('个人资料不含openid或微信会话密钥', !Object.hasOwn(logged.profile, 'openid') && !Object.hasOwn(logged.profile, 'session_key'))
      await mini.screenshot({ path: path.join(root, '验收记录', `微信小程序_登录_${stamp}.png`) })
      await mini.switchTab('/pages/index/index')
      me = await mini.switchTab('/pages/me/index'); const refreshed = await settled(me)
      check('登录后GET me刷新资料', refreshed.loggedIn && !refreshed.error)
      await (await me.$('#profile-logout')).tap(); const exited = await settled(me, data => !data.loggedIn || !!data.error)
      check('退出后返回游客状态', !exited.loggedIn && !exited.error)
    }
    await mini.screenshot({ path: path.join(root, '验收记录', `微信小程序_我的_${stamp}.png`) })
  } catch (error) { report.failure = String(error.message).slice(0, 300); process.exitCode = 1 }
  finally {
    if (mini) await mini.disconnect()
    const file = path.join(root, '验收记录', `微信小程序_${stamp}.json`)
    fs.writeFileSync(file, JSON.stringify(report, null, 2))
    console.log(JSON.stringify({ checks: report.checks.length, passed: report.checks.filter(item => item.pass).length, failure: report.failure, report: file }))
  }
})()
