import test from 'node:test'
import assert from 'node:assert/strict'
import { toQuery } from '../admin/src/api/query.js'

test('清除下拉后的 undefined 不应进入查询串', () => {
  assert.equal(toQuery({ page: 1, size: 10, city: undefined, categoryId: undefined, status: undefined }), 'page=1&size=10')
})

test('空字符串与 null 被跳过，0 与 false 保留', () => {
  assert.equal(toQuery({ keyword: '', city: null, categoryId: '', page: 2 }), 'page=2')
  assert.equal(toQuery({ page: 0, flag: false }), 'page=0&flag=false')
})

test('字符串去空白，中文按 URL 编码', () => {
  assert.equal(toQuery({ city: ' 福州 ', keyword: ' 三坊七巷 ' }), 'city=%E7%A6%8F%E5%B7%9E&keyword=%E4%B8%89%E5%9D%8A%E4%B8%83%E5%B7%B7')
})

test('清空分类后请求不再携带 categoryId', () => {
  const query = toQuery({ page: 1, size: 10, keyword: '', city: '福州', categoryId: undefined, status: '' })
  assert.equal(query, 'page=1&size=10&city=%E7%A6%8F%E5%B7%9E')
  assert.ok(!query.includes('undefined'))
})
