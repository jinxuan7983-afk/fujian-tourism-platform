// 视野沿用 MapService 的福建导览范围。表单可继续手填范围外的合法经纬度。
export const provinceCenter = { latitude: 25.95, longitude: 118.2 }

export function mapPoint(value) {
  const latitude = +Number(value?.latitude).toFixed(6)
  const longitude = +Number(value?.longitude).toFixed(6)
  if (!(latitude >= 23.3 && latitude <= 28.6 && longitude >= 115.6 && longitude <= 120.8)) return null
  return { latitude, longitude }
}

// 与后端 MapService.wgsToGcj / gcjToWgs 的备用路线转换一致。
// 仅在地图投影边界做转换，地点搜索、标注、回填始终保留 GCJ02。
const rad = Math.PI / 180
function wgsToGcj(lat, lng) {
  const x = lng - 105, y = lat - 35
  const sin = n => Math.sin(n * Math.PI)
  const common = 2 / 3 * (20 * sin(6 * x) + 20 * sin(2 * x))
  const dy = -100 + 2*x + 3*y + 0.2*y*y + 0.1*x*y + 0.2*Math.sqrt(Math.abs(x)) + common
    + 2 / 3 * (20*sin(y) + 40*sin(y/3) + 160*sin(y/12) + 320*sin(y/30))
  const dx = 300 + x + 2*y + 0.1*x*x + 0.1*x*y + 0.1*Math.sqrt(Math.abs(x)) + common
    + 2 / 3 * (20*sin(x) + 40*sin(x/3) + 150*sin(x/12) + 300*sin(x/30))
  const e = 0.006693421622965943
  const magic = 1 - e * Math.sin(lat * rad) ** 2
  const radius = 6378245 / Math.sqrt(magic)
  return {
    latitude: lat + dy * magic / (radius * (1 - e) * rad),
    longitude: lng + dx / (radius * Math.cos(lat * rad) * rad)
  }
}

// Web Mercator 全图像素，原点位于西北角。
export function project({ latitude, longitude }, zoom) {
  let lat = latitude, lng = longitude
  for (let i = 0; i < 2; i++) {
    const gcj = wgsToGcj(lat, lng)
    lat -= gcj.latitude - latitude
    lng -= gcj.longitude - longitude
  }
  const world = 256 * 2 ** zoom
  return {
    x: world * (lng + 180) / 360,
    y: world * (1 - Math.asinh(Math.tan(lat * rad)) / Math.PI) / 2
  }
}

export function unproject({ x, y }, zoom) {
  const world = 256 * 2 ** zoom
  const lng = x * 360 / world - 180
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / world))) / rad
  return mapPoint(wgsToGcj(lat, lng))
}

// 只列出当前视口内的标准瓦片，不预取相邻区域。
export function visibleTiles({ x, y }, zoom, width, height) {
  const result = []
  if (width <= 0 || height <= 0) return result
  const left = Math.round(x - width / 2), top = Math.round(y - height / 2)
  for (let col = Math.floor(left / 256); col * 256 < left + width; col++) {
    for (let row = Math.floor(top / 256); row * 256 < top + height; row++) {
      result.push({
        url: `https://tile.openstreetmap.org/${zoom}/${col}/${row}.png`,
        style: { left: `${col * 256 - left}px`, top: `${row * 256 - top}px` }
      })
    }
  }
  return result
}
