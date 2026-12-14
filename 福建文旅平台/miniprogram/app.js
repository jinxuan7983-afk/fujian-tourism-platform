const { createRuntime } = require('./utils/runtime-config')
const deployment = require('./utils/deployment')

App({
  globalData: {
    ...createRuntime(deployment, 'http://127.0.0.1:8081/api/v1'),
    // 景点详情跳转到导览tab时携带目标景点；导览页读取后立即清空，避免重复定位。
    mapTargetId: ''
  }
})
