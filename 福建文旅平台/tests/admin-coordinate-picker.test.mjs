import test from 'node:test'
import assert from 'node:assert/strict'
import { mapPoint, project, unproject, visibleTiles } from '../admin/src/coordinateMap.js'

test('地图只回填福建导览范围内的六位 GCJ02 数字，不带搜索元数据', () => {
  assert.deepEqual(mapPoint({ latitude: '26.1234567', longitude: '119.1234561', name: '参考地点', id: 1 }),
    { latitude: 26.123457, longitude: 119.123456 })
  for (const point of [null, {}, { latitude: '', longitude: 119 }, { latitude: 26, longitude: NaN },
    { latitude: 119, longitude: 26 }, { latitude: 23.299999, longitude: 119 }, { latitude: 26, longitude: 120.800001 }]) {
    assert.equal(mapPoint(point), null)
  }
})

test('GCJ02 标注经 WGS84 投影再选取后精度保持，包括导览范围四角', () => {
  const sample = { latitude: 26.07647, longitude: 119.29144 }
  const pixel = project(sample, 15)
  // 固定像素基准可防止两个方向同时漏掉坐标转换而往返测试仍然通过。
  assert.ok(Math.abs(pixel.x - 6973884.499) < 0.02)
  assert.ok(Math.abs(pixel.y - 3564464.388) < 0.02)
  for (const latitude of [23.3, 24.45, 26.07647, 28.6]) {
    for (const longitude of [115.6, 118.0792, 120.8]) {
      for (const zoom of [7, 12, 18]) {
        const point = { latitude, longitude }
        assert.deepEqual(unproject(project(point, zoom), zoom), point)
      }
    }
  }
})

test('地图向右、向上分别增大经度和纬度，放大后每像素对应距离减小', () => {
  const origin = { latitude: 26.1, longitude: 119.25 }
  function offset(zoom) {
    const { x, y } = project(origin, zoom)
    return unproject({ x: x + 40, y: y - 40 }, zoom)
  }
  const near = offset(17)
  assert.ok(near.latitude > origin.latitude && near.longitude > origin.longitude)
  assert.ok(near.latitude < offset(16).latitude && near.longitude < offset(16).longitude)
})

test('仅按当前视口列出瓦片，不附带地点名、坐标参数或认证信息', () => {
  const center = { x: 256 * 103 + 128, y: 256 * 54 + 128 }
  assert.deepEqual(visibleTiles(center, 7, 0, 256), [])
  assert.deepEqual(visibleTiles(center, 7, 256, 256), [
    { url: 'https://tile.openstreetmap.org/7/103/54.png', style: { left: '0px', top: '0px' } }
  ])
  assert.equal(visibleTiles(center, 7, 258, 258).length, 9)
})
