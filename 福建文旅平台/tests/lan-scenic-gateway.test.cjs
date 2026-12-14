'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { createGateway, subnetFor } = require('../scripts/lan-scenic-gateway.cjs')

function listen(server, t) {
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())))
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
}

function request(port, path, { method = 'GET', headers, body } = {}) {
  return new Promise((resolve, reject) => {
    const client = http.request({ host: '127.0.0.1', port, path, method, headers }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('error', reject)
      response.on('end', () => resolve({
        status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks)
      }))
    })
    client.on('error', reject)
    client.end(body)
  })
}

test('LAN access is limited to the subnet of the specified private IPv4 address', () => {
  const allowsClient = subnetFor('192.168.29.126', 25)
  assert.equal(allowsClient('192.168.29.126'), true)
  assert.equal(allowsClient('192.168.29.1'), true)
  for (const address of ['192.168.29.129', '192.168.30.3', '10.0.0.2', '127.0.0.1', '::1', undefined]) {
    assert.equal(allowsClient(address), false)
  }
  assert.equal(subnetFor('172.16.23.4', 12)('172.31.255.254'), true)
  for (const [address, prefix] of [['0.0.0.0', 0], ['192.0.2.1', 24], ['127.0.0.1', 24], ['172.31.200.1', 11], ['10.0.0.0', 33]]) {
    assert.throws(() => subnetFor(address, prefix), /局域网入口/)
  }
})

test('list, filter, detail and recommendation requests stream anonymously and reject unrelated requests', async t => {
  const upstreamRequests = []
  const upstream = http.createServer((incoming, response) => {
    upstreamRequests.push(incoming)
    response.setHeader('Content-Type', 'application/json')
    response.setHeader('X-Request-ID', 'fixture')
    response.setHeader('Set-Cookie', 'example=private')
    response.end(JSON.stringify({ code: 'OK' }))
  })
  const backendPort = await listen(upstream, t)
  const gatewayPort = await listen(createGateway({ backendPort, allowsClient: address => address === '127.0.0.1' }), t)
  const allowed = ['/api/v1/spots?page=1&size=10&keyword=%E7%A6%8F%E5%B7%9E', '/api/v1/categories', '/api/v1/recommendations?limit=4', '/api/v1/spots/42']
  for (const target of allowed) {
    const result = await request(gatewayPort, target, {
      headers: { Authorization: 'Bearer fixture-auth', Cookie: 'session=fixture', 'X-Forwarded-For': '203.0.113.4' }
    })
    assert.equal(result.status, 200)
    assert.equal(JSON.parse(result.body).code, 'OK')
    assert.equal(result.headers['x-request-id'], 'fixture')
    assert.equal(result.headers['cache-control'], 'no-store')
    assert.equal(result.headers['set-cookie'], undefined)
  }
  for (const path of ['/api/v1/me', '/api/v1/admin/spots', '/actuator/health', '/api/v1/spots/42/tickets',
    '/api/v1/spots/42/audios', '/api/v1/spots/1/../../admin/spots', '/api/v1/spots/42%2f', '/api/v1/auth/wechat']) {
    assert.equal((await request(gatewayPort, path)).status, 404)
  }
  assert.equal((await request(gatewayPort, '/api/v1/spots', { method: 'POST' })).status, 405)
  assert.equal((await request(gatewayPort, '/api/v1/spots', { headers: { 'Content-Length': '4' }, body: 'test' })).status, 405)
  assert.deepEqual(upstreamRequests.map(item => item.url), allowed)
  for (const item of upstreamRequests) {
    assert.equal(item.headers.authorization, undefined)
    assert.equal(item.headers.cookie, undefined)
    assert.equal(item.headers['x-forwarded-for'], undefined)
  }
})

test('only the signed PUBLIC scenic media format reaches the backend', async t => {
  const upstreamRequests = []
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xe0])
  const backendPort = await listen(http.createServer((incoming, response) => {
    upstreamRequests.push(incoming)
    response.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': image.length })
    response.end(image)
  }), t)
  const gatewayPort = await listen(createGateway({ backendPort, allowsClient: () => true }), t)
  const publicImage = '/api/v1/media/5?scope=PUBLIC&subject=0&ref=3&exp=1800000000&signature=' + 'a'.repeat(64)
  const read = await request(gatewayPort, publicImage)
  assert.equal(read.status, 200)
  assert.equal(read.headers['content-type'], 'image/jpeg')
  assert.equal(read.headers['content-length'], String(image.length))
  assert.deepEqual(read.body, image)
  const head = await request(gatewayPort, publicImage, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.body.length, 0)
  for (const path of [publicImage.replace('scope=PUBLIC', 'scope=PRIVATE'),
    publicImage.replace('scope=PUBLIC', 'scope=PUBLIC_NOTE'), publicImage.replace('subject=0', 'subject=2'),
    publicImage.replace('ref=3', 'ref=0'), publicImage.replace('exp=1800000000', 'exp=-1'), publicImage.slice(0, -1),
    publicImage + '&scope=PRIVATE', publicImage.replace('subject=0', 'scope=PUBLIC')]) {
    assert.equal((await request(gatewayPort, path)).status, 404)
  }
  assert.deepEqual(upstreamRequests.map(item => item.method), ['GET', 'HEAD'])
})

test('out-of-subnet requests stop locally and upstream redirects are never exposed or followed', async t => {
  let visits = 0
  const upstream = http.createServer((_request, response) => {
    visits++
    response.writeHead(302, { Location: 'http://127.0.0.1/unused-target' })
    response.end()
  })
  const backendPort = await listen(upstream, t)
  const restrictedPort = await listen(createGateway({ backendPort, allowsClient: subnetFor('10.13.1.2', 24) }), t)
  const outside = await request(restrictedPort, '/api/v1/spots', { headers: { 'X-Forwarded-For': '10.13.1.3' } })
  assert.equal(outside.status, 403)
  assert.equal(visits, 0)
  const gatewayPort = await listen(createGateway({ backendPort, allowsClient: () => true }), t)
  const result = await request(gatewayPort, '/api/v1/spots')
  assert.equal(result.status, 502)
  assert.equal(result.headers.location, undefined)
  assert.equal(visits, 1)
})
