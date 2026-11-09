const { test } = require('node:test')
const assert = require('node:assert/strict')
test('景点编辑字典读取第50项之后的分类和标签', async () => {
  const { loadDictionary } = await import('../admin/src/dictionaries.js')
  const source = Array.from({ length: 103 }, (_, i) => ({ id: String(i + 1), name: `分类${i + 1}`, status: i === 100 ? 'DISABLED' : 'ENABLED' }))
  const calls = []
  const result = await loadDictionary('categories', async path => {
    calls.push(path); const query = new URL('http://fixture.local' + path).searchParams
    const page = Number(query.get('page')); return { total: source.length, items: source.slice((page - 1) * 50, page * 50) }
  })
  assert.equal(result.length, 103); assert.equal(result.at(-1).id, '103'); assert.equal(result[100].status, 'DISABLED'); assert.equal(calls.length, 3)
})
test('分页字典保持唯一编号并拒绝未知字典类型', async () => {
  const { loadDictionary } = await import('../admin/src/dictionaries.js')
  const result = await loadDictionary('tags', async path => ({ total: 51, items: path.includes('page=1') ? [{ id: '1' }, { id: '2' }] : [{ id: '2' }, { id: '51' }] }))
  assert.deepEqual(result.map(item => item.id), ['1', '2', '51'])
  await assert.rejects(() => loadDictionary('users', () => {}), /未知数据字典/)
})
