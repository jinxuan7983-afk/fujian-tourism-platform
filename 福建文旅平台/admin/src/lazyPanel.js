import { defineAsyncComponent, h } from 'vue'

const Pending = () => h('div', { class: 'panel-feedback', role: 'status' }, '正在加载…')
const Failed = () => h('div', { class: 'panel-feedback', role: 'alert' }, [
  '页面资源加载失败，请检查本地服务。 ',
  h('button', { type: 'button', class: 'text-button', onClick: () => location.reload() }, '重新加载工作台')
])

export function lazyPanel(loader) {
  return defineAsyncComponent({
    loader,
    delay: 200,
    timeout: 30000,
    loadingComponent: Pending,
    errorComponent: Failed
  })
}
