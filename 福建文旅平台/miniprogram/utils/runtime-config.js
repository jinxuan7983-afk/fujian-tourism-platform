const namespacePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function invalid(message) {
  const error = new Error(message)
  error.code = 'INVALID_DEPLOYMENT_CONFIG'
  return error
}

function cloudBase(value) {
  if (typeof value !== 'string') throw invalid('云环境必须配置 HTTPS API 地址')
  const match = value.match(/^https:\/\/([a-z0-9.-]+)(?::([1-9]\d{0,4}))?\/api\/v1$/i)
  if (!match) throw invalid('云 API 地址须为 HTTPS 域名加 /api/v1，不能包含凭据、查询参数或片段')
  const host = match[1].toLowerCase(), labels = host.split('.')
  if (host.length > 253 || labels.length < 2 || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
    || !/[a-z]/i.test(labels[labels.length - 1]) || host === 'localhost' || host.endsWith('.localhost')) {
    throw invalid('云 API 必须使用有效域名，不能使用本机回环或 IP 地址')
  }
  if (match[2] && Number(match[2]) > 65535) throw invalid('云 API 端口不正确')
  return 'https://' + host + (match[2] ? ':' + match[2] : '') + '/api/v1'
}

function localBase(value) {
  if (typeof value !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/api\/v1$/.test(value)) {
    throw invalid('本地环境只允许电脑回环 API；云端地址请显式选择 cloud 模式')
  }
  const port = Number(value.match(/:(\d+)\/api/)[1])
  if (port > 65535) throw invalid('本地 API 端口不正确')
  return value
}

function lanBase(value) {
  const match = typeof value === 'string' && value === value.trim()
    && value.match(/^http:\/\/((?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}):([1-9]\d{0,4})\/api\/v1$/)
  if (!match) throw invalid('局域网调试须使用 http://局域网IP:端口/api/v1')
  const octets = match[1].split('.').map(Number)
  const [first, second] = octets
  const privateAddress = first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168)
  if (!privateAddress || octets.some(octet => octet > 255) || Number(match[2]) > 65535) {
    throw invalid('局域网调试须使用有效的私有 IPv4 地址及端口')
  }
  return value
}

function validate(config, defaultLocalBase) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw invalid('缺少小程序部署配置')
  if (config.mode === 'cloud') {
    const apiBase = cloudBase(config.apiBase)
    if (typeof config.sessionNamespace !== 'string' || !namespacePattern.test(config.sessionNamespace)) {
      throw invalid('云环境必须配置独立的会话命名空间，仅允许 1 至 64 位字母、数字、点、下划线或连字符')
    }
    return { deploymentMode: 'cloud', apiBase, sessionNamespace: config.sessionNamespace }
  }
  if (config.mode === 'local') {
    const configured = config.apiBase
    if (configured !== undefined && typeof configured !== 'string') throw invalid('本地 API 地址配置不正确')
    return { deploymentMode: 'local', apiBase: localBase(configured || defaultLocalBase), sessionNamespace: '' }
  }
  if (config.mode === 'lan') return { deploymentMode: 'lan', apiBase: lanBase(config.apiBase), sessionNamespace: '' }
  throw invalid('小程序部署模式必须显式为 local、lan 或 cloud')
}

function createRuntime(config, defaultLocalBase) { return validate(config, defaultLocalBase) }

module.exports = { validate, createRuntime }
