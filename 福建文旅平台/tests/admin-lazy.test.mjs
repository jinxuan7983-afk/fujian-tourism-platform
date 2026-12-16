import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { lazyPanel } from '../admin/src/lazyPanel.js'

const fromAdmin = createRequire(new URL('../admin/package.json', import.meta.url))
const { createSSRApp, h } = fromAdmin('vue')
const { renderToString } = fromAdmin('vue/server-renderer')

test('异步面板首次渲染才加载，保留待办参数、事件与模块缓存', async () => {
  let loads = 0
  const actions = []
  const Panel = lazyPanel(async () => {
    loads++
    return {
      props: ['initialTask'],
      emits: ['task'],
      setup(props, { emit }) {
        emit('task', props.initialTask)
        return () => h('strong', props.initialTask)
      }
    }
  })
  assert.equal(loads, 0)
  for (const initialTask of ['ticket', 'refund']) {
    const app = createSSRApp(() => h(Panel, { initialTask, onTask: key => actions.push(key) }))
    assert.equal(await renderToString(app), '<strong>' + initialTask + '</strong>')
  }
  assert.deepEqual(actions, ['ticket', 'refund'])
  assert.equal(loads, 1)
})

test('生产入口不预载工作区，进入景点页不加载其他面板、日期选择器和 Excel 编码器', async t => {
  const { build } = await import(pathToFileURL(fromAdmin.resolve('vite')).href)
  const { output } = await build({
    root: fileURLToPath(new URL('../admin/', import.meta.url)),
    logLevel: 'silent',
    build: { write: false, reportCompressedSize: false }
  })
  const scripts = output.filter(file => file.type === 'chunk')
  const names = new Map(scripts.map(chunk => [chunk.fileName, chunk]))
  // 统计所有静态依赖，避免单独拆出供应商文件就被误判为首屏提速。
  function initial(root) {
    const chunks = new Set()
    function visit(chunk) {
      if (chunks.has(chunk)) return
      chunks.add(chunk)
      for (const path of chunk.imports) visit(names.get(path))
    }
    visit(root)
    return [...chunks]
  }
  // 工作区也提供共享依赖时 Rollup 可将 facadeModuleId 留空，实际源码仍在 modules 中。
  const moduleIds = chunk => Object.keys(chunk.modules).map(id => id.replaceAll('\\', '/'))
  function dynamicEntry(filename) {
    const found = scripts.find(chunk => chunk.isDynamicEntry &&
      moduleIds(chunk).some(id => id.endsWith('/' + filename)))
    assert.ok(found, filename + ' 应可按需加载')
    return found
  }
  const source = chunk => moduleIds(chunk).join('\n')
  const login = initial(scripts.find(chunk => chunk.isEntry))
  const workspace = initial(dynamicEntry('AdminWorkspace.vue'))
  assert.doesNotMatch(login.map(source).join('\n'), /AdminWorkspace\.vue|components\/table\//)
  const first = [...new Set([...login, ...workspace])]
  assert.doesNotMatch(first.map(source).join('\n'), /\w+Panel\.vue|date-picker\/|orderWorkbook\.js|fflate\/|AudioManager\.vue|CoordinatePicker\.vue/)
  const panels = ['Taxonomy', 'Users', 'Content', 'Tickets', 'Hotels', 'Orders', 'Community', 'Stats', 'OperationLogs']
  const entries = panels.map(name => dynamicEntry(name + 'Panel.vue'))
  assert.equal(new Set(entries).size, panels.length, '每个导航面板应有独立的加载入口')
  assert.ok(!initial(dynamicEntry('OrdersPanel.vue')).includes(dynamicEntry('orderWorkbook.js')),
    '只查看订单不应加载 Excel 编码器')
  const bytes = chunks => chunks.reduce((size, chunk) => size + gzipSync(chunk.code).length, 0)
  t.diagnostic('登录页 JS gzip ' + bytes(login) + ' 字节，含景点页 ' + bytes(first) + ' 字节')
  assert.ok(bytes(first) < 385280, '登录和景点页的总加载量应低于第三阶段单包基线')
})
