import { createApp } from 'vue'
import { provideGlobalConfig } from 'element-plus/es/components/config-provider/index'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import { ElButton } from 'element-plus/es/components/button/index'
import { ElForm } from 'element-plus/es/components/form/index'
import { ElInput } from 'element-plus/es/components/input/index'
import { ElLoading } from 'element-plus/es/components/loading/index'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/form/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/loading/style/css'
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/message-box/style/css'
import 'element-plus/es/components/form-item/style/css'
import App from './App.vue'
import './style.css'

const app = createApp(App)
provideGlobalConfig({ locale: zhCn }, app, true)
app.use(ElButton).use(ElInput).use(ElForm)
app.use(ElLoading).use(ElMessage).use(ElMessageBox).mount('#app')
