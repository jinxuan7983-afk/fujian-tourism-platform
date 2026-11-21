// M4小程序真实界面操作：导览页标注与规划、景点讲解面板；不伪造wx.request或定位结果。
const automator = require('miniprogram-automator')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const port = Number(process.env.WECHAT_AUTOMATION_PORT || 19420)
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
const report = { at: new Date().toISOString(), environment: '微信开发者工具模拟器', mockedNetwork: false, checks: [] }
const check = (name, pass, detail) => { report.checks.push({ name, pass: !!pass, ...(detail ? { detail } : {}) }); if (!pass) throw new Error(name) }
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

async function settled(page, complete = () => true) {
  for (let n = 0; n < 80; n++) { const data = await page.data(); if (n > 0 && !data.loading && !data.planning && complete(data)) return data; await wait(300) }
  throw new Error('页面等待超时')
}

;(async () => {
  let mini
  try {
    mini = await automator.connect({ wsEndpoint: `ws://127.0.0.1:${port}` })
    const info = await mini.systemInfo()
    report.SDKVersion = info.SDKVersion

    const map = await mini.switchTab('/pages/map/index')
    const mapData = await settled(map, data => data.spots.length > 0 || !!data.error)
    check('导览页编译并加载地图标注', !mapData.error && mapData.markers.length >= 4, { markers: mapData.markers.length })
    check('起点初始为未选择状态', mapData.originText === '请选择起点' && !mapData.origin)
    await mini.screenshot({ path: path.join(root, '验收记录', `M4_小程序导览_${stamp}.png`) })

    const chips = await map.$$('.spot-chip')
    check('景点快捷列表可点击', chips.length >= 4, { chips: chips.length })
    await chips[0].tap()
    await wait(600)
    let data = await map.data()
    check('选择目标景点后地图定位到该点', !!data.target && data.scale === 14, { target: data.target && data.target.name })

    // 真实点击“使用当前位置”：模拟器可能拒绝授权，两种情况都必须保持可浏览状态。
    const locate = await map.$('.locate')
    await locate.tap()
    await wait(1500)
    data = await map.data()
    report.locationMode = data.origin ? '系统定位成功' : '定位未返回可用起点，改为地图选点'
    check('定位失败不阻断地图与目标选择', !!data.target)

    if (!data.origin) {
      const pickOriginButton = await map.$('.map-toolbar .tool-button')
      await pickOriginButton.tap()
      await settled(map, value => value.pickingOrigin)
      const mapView = await map.$('.tour-map')
      await mapView.trigger('tap', { latitude: Number(data.target.latitude) + 0.002, longitude: Number(data.target.longitude) })
      data = await settled(map, value => value.origin && !value.sameEndpoints && !value.pickingOrigin)
      report.manualOriginInput = 'SDK 地图坐标点击事件'
    }
    check('手选起点后显示起点名称', data.originText === '地图选点' || data.originText === '当前位置', { originText: data.originText })

    const modes = await map.$$('.mode')
    await modes[1].tap()
    await wait(400)
    const planButton = await map.$('.primary')
    await planButton.tap()
    data = await settled(map, value => !value.planning && (!!value.routeText || !!value.routeError))
    report.routeMode = data.routeText ? '真实路线成功' : '上游不可用，按契约提示'
    if (data.routeText) {
      check('真实路线显示距离、耗时与折线', data.polyline.length > 0 && /公里|米/.test(data.routeText.distanceText) && /分钟|小时|秒/.test(data.routeText.durationText), data.routeText)
    } else {
      check('上游不可用时提示并保留起终点', !!data.origin && !!data.target && !data.polyline.length, { error: data.routeError })
    }
    await mini.screenshot({ path: path.join(root, '验收记录', `M4_小程序路线_${stamp}.png`) })

    const spotId = process.env.M4_SPOT_ID || '493'
    const detail = await mini.navigateTo('/pages/spot/detail?id=' + spotId)
    const detailData = await settled(detail, value => !!value.spot || !!value.error)
    check('景点详情页编译并加载讲解宿主', !detailData.error && !!detailData.spot)
    await wait(800)
    const panel = await detail.$('audio-panel')
    check('详情页嵌入讲解面板组件', !!panel)
    const audioData = await panel.data()
    check('讲解列表按排序返回标题与时长', audioData.audios.length >= 2 && audioData.audios[0].durationText !== '0:00',
      { titles: audioData.audios.map(item => item.title), first: audioData.audios[0] && audioData.audios[0].timeText })
    const firstHead = await panel.$('.audio-head')
    await firstHead.tap()
    await wait(1500)
    const playing = await panel.data()
    report.audioPlayback = playing.currentId ? '已选择并开始播放' : '点击未生效'
    check('点击讲解后进入播放状态并展示进度条', !!playing.currentId, { currentId: playing.currentId })
    await detail.pageScrollTo(1400).catch(() => {})
    await wait(400)
    await mini.screenshot({ path: path.join(root, '验收记录', `M4_小程序讲解_${stamp}.png`) })

    const transcript = await panel.$('.audio-toggle')
    await transcript.tap()
    await wait(500)
    const expanded = await panel.data()
    check('文字稿可展开', expanded.transcriptId === expanded.currentId)
    report.complete = true
  } catch (error) {
    report.failure = error.message
  }
  // 不调用mini.close()：关闭会同时结束开发者工具的自动化会话，导致后续复核无法连接。
  const file = path.join(root, '验收记录', `M4_小程序桌面操作_${stamp}.json`)
  fs.writeFileSync(file, JSON.stringify(report, null, 2), 'utf8')
  console.log(JSON.stringify({ checks: report.checks.length, passed: report.checks.filter(item => item.pass).length, failure: report.failure, routeMode: report.routeMode, file: path.basename(file) }, null, 0))
  process.exit(report.complete ? 0 : 1)
})()
