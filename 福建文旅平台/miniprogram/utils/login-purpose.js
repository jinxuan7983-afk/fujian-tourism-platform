const GENERAL = '登录后可查看和管理订单、收藏景点、保存和管理游记，也可以设置头像和昵称。'
const PURPOSES = {
  '/pages/me/messages': '登录后可查看你的订单、退款和游记审核消息。',
  '/pages/me/edit': '登录后可修改头像和昵称。',
  '/pages/orders/index': '登录后可查看和管理你的订单。',
  '/pages/orders/detail': '登录后可查看和管理你的订单。',
  '/pages/spot/detail': '登录后可收藏这个景点，方便下次查看。',
  '/pages/booking/index': '登录后可继续门票预订。',
  '/pages/hotel/booking': '登录后可继续住宿预订。',
  '/pages/community/edit': '登录后可保存和管理你的游记。',
  '/pages/community/mine': '登录后可保存和管理你的游记。',
  '/pages/community/detail': '登录后可为游记点赞、发表评论。',
  '/pages/community/comments': '登录后可查看和管理你的评论。',
  '/pages/community/favorites': '登录后可查看和管理你收藏的景点。'
}

// target 由登录页先经 login-flow.safeReturn 规范化；只选择固定文案，不展示参数。
function forTarget(target) {
  const route = typeof target === 'string' ? target.split('?')[0] : ''
  return Object.prototype.hasOwnProperty.call(PURPOSES, route) ? PURPOSES[route] : GENERAL
}

module.exports = { forTarget }
