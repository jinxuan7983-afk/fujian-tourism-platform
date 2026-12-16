<script setup>
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { shallowRef, reactive, onMounted, onBeforeUnmount } from 'vue'
import { request, token } from './api'
import { lazyPanel } from './lazyPanel'

const AdminWorkspace = lazyPanel(() => import('./AdminWorkspace.vue'))
const profile = shallowRef(null)
const booting = shallowRef(true)
const busy = shallowRef(false)
const login = reactive({ username: 'admin', password: '' })
const loginNotice = shallowRef('')

function notify(error) { ElMessage.error(`${error.message}${error.requestId ? `（追踪编号 ${error.requestId}）` : ''}`) }
async function signIn() {
  if (busy.value) return
  if (!login.username.trim() || !login.password) return ElMessage.warning('请输入账号和密码')
  busy.value = true
  try {
    const data = await request('/admin/auth/login', { method: 'POST', body: login })
    sessionStorage.setItem('fujian.admin.token', data.token)
    profile.value = data.profile
    login.password = ''
    loginNotice.value = ''
  }
  catch (e) { notify(e) } finally { busy.value = false }
}
function expired() {
  sessionStorage.removeItem('fujian.admin.token')
  profile.value = null
}
async function signOut() {
  try { await request('/admin/auth/logout', { method: 'POST' }) } catch (e) { notify(e) }
  expired()
}
function passwordChanged() {
  login.username = profile.value.username
  login.password = ''
  loginNotice.value = '密码已修改，所有旧会话已退出。请使用新密码重新登录。'
  expired()
}
function showGuide() { ElMessageBox.alert('在微信开发者工具中导入 miniprogram 目录，填写你的小程序 AppID。开发工具接口地址默认为 http://127.0.0.1:8081；真机需单独配置可访问的 HTTPS 地址。', '小程序预览', { confirmButtonText: '知道了' }) }
onMounted(async () => {
  window.addEventListener('auth-expired', expired)
  if (token()) {
    try { profile.value = await request('/admin/me') } catch { expired() }
  }
  booting.value = false
})
onBeforeUnmount(() => window.removeEventListener('auth-expired', expired))
</script>

<template>
  <div v-if="booting" class="startup">正在连接文旅工作台…</div>
  <main v-else-if="!profile" class="login-screen">
    <section class="login-story"><span class="eyebrow">FUJIAN · CULTURE & TRAVEL</span><div class="seal large">闽</div><h1>一程山海，<br>万般福建。</h1><p>让每一处值得被看见的风景，<br>都有一个通向旅人的入口。</p><span class="story-foot">山海闽行 / 文旅资源工作台</span></section>
    <section class="login-side"><div class="login-box"><span class="eyebrow">RESOURCE WORKSPACE</span><h2>欢迎回到山海闽行</h2><p>登录后管理文旅资源、票务住宿与演示订单。</p><p v-if="loginNotice" class="login-notice" role="status">{{ loginNotice }}</p><el-form @submit.prevent="signIn" label-position="top"><el-form-item label="管理员账号"><el-input v-model="login.username" autocomplete="username" placeholder="请输入账号" size="large" /></el-form-item><el-form-item label="密码"><el-input v-model="login.password" type="password" autocomplete="current-password" show-password placeholder="请输入密码" size="large" /></el-form-item><el-button type="primary" size="large" native-type="submit" :loading="busy" class="login-button">进入工作台 <span>→</span></el-button></el-form><p class="login-note">文旅资源维护 · 票务住宿与演示订单</p></div></section>
  </main>
  <AdminWorkspace v-else :profile="profile" brand="文旅管理工作台" environment=" 本地开发"
    @guide="showGuide" @sign-out="signOut" @password-changed="passwordChanged" />
</template>
