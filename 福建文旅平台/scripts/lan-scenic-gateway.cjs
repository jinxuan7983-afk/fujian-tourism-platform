'use strict'

const http = require('node:http')
const { isIPv4 } = require('node:net')
const { pipeline } = require('node:stream')

const publicPaths = new Set(['/api/v1/spots', '/api/v1/categories', '/api/v1/recommendations'])
const positive = /^[1-9]\d{0,18}$/
const responseHeaders = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'x-request-id']

function ipv4Number(address) {
  return address.split('.').reduce((value, octet) => value * 256 + Number(octet), 0)
}

function subnetFor(address, prefixLength) {
  if (!isIPv4(address)) throw new Error('局域网入口要求有效的 IPv4 地址')
  const [first, second] = address.split('.').map(Number)
  const privatePrefix = first === 10 ? 8 : first === 172 && second >= 16 && second <= 31 ? 12 : first === 192 && second === 168 ? 16 : 0
  if (!privatePrefix || !Number.isInteger(prefixLength) || prefixLength < privatePrefix || prefixLength > 32) {
    throw new Error('局域网入口要求有效的私有 IPv4 网段')
  }
  const hostCount = 2 ** (32 - prefixLength)
  const network = Math.floor(ipv4Number(address) / hostCount)
  return remote => isIPv4(remote) && Math.floor(ipv4Number(remote) / hostCount) === network
}

function publicRequest(target) {
  if (typeof target !== 'string' || target.includes('#')) return false
  const queryStart = target.indexOf('?')
  const path = queryStart < 0 ? target : target.slice(0, queryStart)
  if (publicPaths.has(path)) return true
  if (path.startsWith('/api/v1/spots/')) return positive.test(path.slice('/api/v1/spots/'.length))
  if (!path.startsWith('/api/v1/media/') || !positive.test(path.slice('/api/v1/media/'.length)) || queryStart < 0) return false

  const query = new URLSearchParams(target.slice(queryStart + 1))
  return [...query].length === 5 && query.get('scope') === 'PUBLIC' && query.get('subject') === '0'
    && positive.test(query.get('ref') || '') && positive.test(query.get('exp') || '')
    && /^[0-9a-f]{64}$/.test(query.get('signature') || '')
}

function jsonError(response, status, code, message) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  })
  response.end(JSON.stringify({ code, message }))
}

function createGateway({ backendPort, allowsClient }) {
  return http.createServer({ headersTimeout: 5000, requestTimeout: 10000 }, (request, response) => {
    if (!allowsClient(request.socket.remoteAddress)) {
      return jsonError(response, 403, 'LAN_SUBNET_ONLY', '请从同一局域网访问景点')
    }
    if (!['GET', 'HEAD'].includes(request.method) || request.headers['transfer-encoding']
      || Number(request.headers['content-length'] || 0) !== 0) {
      return jsonError(response, 405, 'LAN_READ_ONLY', '局域网调试仅支持浏览公开景点')
    }
    if (!publicRequest(request.url)) {
      return jsonError(response, 404, 'LAN_SCENIC_ONLY', '局域网调试仅提供公开景点和相关图片')
    }

    // The gateway always uses the anonymous catalog and forwards neither client headers nor a request body.
    const upstream = http.request({
      host: '127.0.0.1', port: backendPort, method: request.method, path: request.url,
      timeout: 8000
    }, result => {
      if (result.statusCode >= 300 && result.statusCode < 400) {
        result.destroy()
        return jsonError(response, 502, 'LAN_UPSTREAM_ERROR', '本地景点接口返回了意外响应')
      }
      const headers = { 'Cache-Control': 'no-store' }
      for (const name of responseHeaders) {
        if (result.headers[name] !== undefined) headers[name] = result.headers[name]
      }
      response.writeHead(result.statusCode, headers)
      pipeline(result, response, () => {})
    })
    upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')))
    upstream.on('error', () => {
      if (response.headersSent) response.destroy()
      else if (!response.destroyed) jsonError(response, 502, 'LAN_UPSTREAM_UNAVAILABLE', '本地景点接口暂不可用，请检查项目是否已启动')
    })
    response.on('close', () => { if (!response.writableFinished) upstream.destroy() })
    upstream.end()
  })
}

function port(value) {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) throw new Error('端口必须在 1024 至 65535 之间')
  return parsed
}

if (require.main === module) {
  try {
    const [address, prefix, listenPort, backendPort] = process.argv.slice(2)
    const allowsClient = subnetFor(address, Number(prefix))
    const listener = createGateway({ backendPort: port(backendPort), allowsClient })
    listener.on('error', error => {
      console.error('局域网景点入口启动失败：' + error.message)
      process.exitCode = 1
    })
    listener.listen(port(listenPort), address, () => {
      const { address: host, port: boundPort } = listener.address()
      console.log('局域网景点入口已就绪：http://' + host + ':' + boundPort)
    })
  } catch (error) {
    console.error('局域网景点入口启动失败：' + error.message)
    process.exitCode = 1
  }
}

module.exports = { createGateway, subnetFor }
