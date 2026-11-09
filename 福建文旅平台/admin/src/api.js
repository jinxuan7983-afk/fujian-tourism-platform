export const token = () => sessionStorage.getItem('fujian.admin.token') || ''
export async function request(path, options = {}) {
  const headers = { ...options.headers }
  if (token()) headers.Authorization = `Bearer ${token()}`
  if (options.body && !(options.body instanceof FormData)) headers['Content-Type'] = 'application/json'
  let response
  try { response = await fetch(`/api/v1${path}`, { ...options, headers, body: options.body instanceof FormData ? options.body : options.body ? JSON.stringify(options.body) : undefined }) }
  catch { throw new Error('网络连接失败，请确认后端已启动') }
  const result = await response.json().catch(() => null)
  if (!response.ok || result?.code !== 'OK') {
    const error = new Error(result?.message || '请求失败，请稍后重试')
    Object.assign(error, { code: result?.code, requestId: result?.requestId, details: result?.errorDetails })
    if (response.status === 401 && path !== '/admin/auth/login') { sessionStorage.removeItem('fujian.admin.token'); window.dispatchEvent(new Event('auth-expired')) }
    throw error
  }
  return result.data
}
