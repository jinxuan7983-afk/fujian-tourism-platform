function forSpot(context, spotId) {
  return context?.active && context.spotId === String(spotId) ? context : null
}

function open(context) {
  if (!context?.active) return
  const { globalData } = getApp()
  globalData.spotSearchReturn = context
  wx.switchTab({
    url: '/pages/index/index',
    fail() {
      if (globalData.spotSearchReturn === context) delete globalData.spotSearchReturn
      wx.showToast({ title: '暂时无法返回，可点底部探索福建', icon: 'none' })
    }
  })
}

module.exports = { forSpot, open }
