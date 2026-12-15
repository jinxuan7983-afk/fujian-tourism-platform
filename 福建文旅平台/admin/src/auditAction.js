const labels = {
  ORDER_PHONE_VIEW: '查看联系电话', ORDER_CANCEL: '取消订单', ORDER_CHECK_IN: '登记入住',
  ORDER_NO_SHOW: '登记未入住', ORDER_DEMO_REFUND: '同意模拟退款', ORDER_REFUND_REJECT: '驳回退款',
  ORDER_COMPLETE: '完成订单', CHANGE_PASSWORD: '修改管理员密码', USER_STATUS: '变更账号状态',
  NOTE_REVIEW: '审核游记', NOTE_HIDE: '下架游记', COMMENT_REVIEW: '审核评论', COMMENT_HIDE: '隐藏评论',
  ROOM_CALENDAR: '维护房量', TICKET_CALENDAR: '维护票量'
}
const resources = { SPOT: '景点', HOTEL: '酒店', TAXONOMY: '分类标签', TICKET: '票种', ROOM: '房型',
  ARTICLE: '文章', ACTIVITY: '活动', AUDIO: '音频' }

export function actionName({ action, targetId }) {
  if (action === 'ORDER_COMPLETE') {
    if (targetId?.startsWith('T')) return '核销门票'
    if (targetId?.startsWith('H')) return '办理退房'
  }
  if (Object.hasOwn(labels, action)) return labels[action]
  const match = /^([A-Z]+)_(CREATE|UPDATE|STATUS)$/.exec(action)
  if (!match || !resources[match[1]]) return action
  const name = resources[match[1]]
  if (match[2] === 'STATUS') return '变更' + name + '状态'
  return (match[2] === 'CREATE' ? '新增' : '编辑') + name
}
