function loginError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function isDevtools() {
  try {
    const info = typeof wx.getDeviceInfo === 'function' ? wx.getDeviceInfo() : wx.getSystemInfoSync()
    return info.platform === 'devtools'
  } catch (error) { return false }
}

function getWechatCode() {
  return new Promise((resolve, reject) => {
    if (typeof wx.login !== 'function') {
      reject(loginError('WECHAT_LOGIN_UNAVAILABLE', '当前环境无法使用微信登录，请关闭小程序后重新进入'))
      return
    }
    wx.login({
      timeout: 10000,
      success(value) {
        if (value && typeof value.code === 'string' && value.code.trim()) { resolve(value.code); return }
        reject(loginError('WECHAT_CODE_EMPTY', isDevtools()
          ? '微信开发者工具未返回登录凭证，请退出并重新扫码登录开发者工具后再试'
          : '微信未返回登录凭证，请关闭小程序后重新进入再试'))
      },
      fail(value) {
        const message = value && typeof value.errMsg === 'string' ? value.errMsg : ''
        if (/timeout|timed out/i.test(message)) reject(loginError('WECHAT_LOGIN_TIMEOUT', '微信登录超时，请检查网络后重试'))
        else if (/cancel|deny/i.test(message)) reject(loginError('WECHAT_LOGIN_CANCELLED', '已取消微信登录'))
        else reject(loginError('WECHAT_LOGIN_FAILED', '微信登录失败，请检查网络后重试'))
      }
    })
  })
}

module.exports = { getWechatCode }
