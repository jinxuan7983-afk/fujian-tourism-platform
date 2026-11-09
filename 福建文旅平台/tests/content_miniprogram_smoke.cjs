const automator = require('miniprogram-automator')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
const report = { time: new Date().toISOString(), scope: 'T14原生微信开发工具页面，无微信或HTTP测试替身', checks: [] }
function check(name, condition) { report.checks.push({ name, pass: !!condition }); if (!condition) throw new Error(name) }
async function settled(page, complete = () => true) {
  for (let i = 0; i < 80; i++) { const data = await page.data(); if (i > 0 && !data.loading && complete(data)) return data; await new Promise(resolve => setTimeout(resolve, 250)) }
  throw new Error('页面等待超时')
}
;(async () => {
  let mini
  try {
    mini = await automator.connect({ wsEndpoint: `ws://127.0.0.1:${Number(process.env.WECHAT_AUTOMATION_PORT || 19420)}` })
    const home = await mini.reLaunch('/pages/index/index'); await settled(home)
    const entries = await home.$$('.content-entrances > view'); check('首页显示资讯与活动两个入口', entries.length === 2)
    await mini.screenshot({ path: path.join(root, '验收记录', `资讯活动_小程序首页_${stamp}.png`) })
    const articles = await mini.navigateTo('/pages/content/list?type=articles'); const list = await settled(articles)
    check('资讯列表路由编译并读取已发布内容', articles.path === 'pages/content/list' && list.type === 'articles' && list.items.length > 0 && !list.error)
    const detailPage = await mini.navigateTo('/pages/content/detail?type=articles&id=' + list.items[0].id); const detail = await settled(detailPage)
    check('资讯详情编译并显示标题与正文', !!detail.item && detail.type === 'articles' && !!detail.item.title && !!detail.item.content && !detail.error)
    if (detail.item.content.includes('data-asset-id')) check('正文永久图片生成模拟器可达的完整地址', detail.item.content.includes('src="http://127.0.0.1:8081/api/v1/media/'))
    const share = await (await detailPage.$('.content-share')).size(); check('详情分享按钮尺寸正常', share.height > 25 && share.height < 65 && share.width < 300)
    await mini.screenshot({ path: path.join(root, '验收记录', `资讯活动_小程序资讯详情_${stamp}.png`) })
    const activities = await mini.navigateTo('/pages/content/list?type=activities'); const activityList = await settled(activities)
    check('活动列表读取真实后端数据', activityList.type === 'activities' && activityList.items.length >= 2 && !activityList.error)
    const ended = await mini.navigateTo('/pages/content/list?type=activities&phase=ENDED'); const filtered = await settled(ended)
    check('活动阶段筛选深链只显示结束活动', filtered.phase === 'ENDED' && filtered.items.length > 0 && filtered.items.every(item => item.phase === 'ENDED'))
    const activityDetailPage = await mini.navigateTo('/pages/content/detail?type=activities&id=' + filtered.items[0].id); const activityDetail = await settled(activityDetailPage)
    check('已结束活动保留地点与时间详情', activityDetail.item && activityDetail.item.phase === 'ENDED' && !!activityDetail.item.location && !!activityDetail.item.start && !!activityDetail.item.end)
    check('活动详情不存在报名或付费动作', !(await activityDetailPage.$$('.pay-button')).length && !(await activityDetailPage.$$('.signup-button')).length)
    await mini.screenshot({ path: path.join(root, '验收记录', `资讯活动_小程序活动详情_${stamp}.png`) })
    const invalid = await mini.navigateTo('/pages/content/detail?type=articles&id=9223372036854775807'); const invalidData = await settled(invalid)
    check('不存在或下架内容显示可重试错误并带追踪编号', !!invalidData.error && !invalidData.item && !!invalidData.requestId)
    await mini.screenshot({ path: path.join(root, '验收记录', `资讯活动_小程序错误态_${stamp}.png`) })
    await mini.reLaunch('/pages/index/index')
  } catch (error) { report.failure = error.message; process.exitCode = 1 }
  finally {
    if (mini) mini.disconnect()
    report.passed = report.checks.filter(row => row.pass).length; report.total = report.checks.length
    const destination = path.join(root, '验收记录', `资讯活动_小程序_${stamp}.json`); fs.writeFileSync(destination, JSON.stringify(report, null, 2))
    console.log(JSON.stringify({ passed: report.passed, total: report.total, failure: report.failure, report: destination }))
  }
})()
