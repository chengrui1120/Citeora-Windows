'use strict'

// All account data and Electron surfaces here are fakes. Only the short-lived
// 127.0.0.1 callback listener uses an actual socket.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { EventEmitter, once } = require('node:events')
const http = require('node:http')
const { createServer } = require('node:net')
const auth = require('../src/core/huawei-auth.cjs')

const config = { clientId: 'demo-client_2026', redirectUri: 'https://app.example.test/return', container: 'applicationData' }
const endpoint = 'https://oauth-login.cloud.huawei.com/oauth2/v3/'
const code = 'SYNTHETIC-CODE+1/2='
const token = 'SYNTHETIC-TOKEN'
const callback = (req, values = {}) => req.config.redirectUri + '?' +
  new URLSearchParams({ state: req.state, code, ...values })
const response = (body, status = 200) => ({ ok: status === 200, status, json: async () => body })

test.beforeEach(t => {
  // Fail closed even if a future code path accidentally omits the injected fetch.
  t.mock.method(globalThis, 'fetch', async () => { throw Error('External network disabled in Huawei tests') })
})

test('validates public client configuration and limits redirect targets and containers', () => {
  assert.deepEqual(auth.validate({ ...config, clientId: '  ' + config.clientId, other: 'ignored' }), config)
  const local = { ...config, redirectUri: 'http://127.0.0.1:48210/callback', container: 'drive' }
  assert.deepEqual(auth.validate(local), local)
  for (const clientId of ['', 'abc', 'com.citeora.client', 'bad id', 'x'.repeat(129)]) {
    assert.throws(() => auth.validate({ ...config, clientId }), /Client ID/)
  }
  for (const redirectUri of ['', 'relative', 'file:///tmp/callback', 'http://example.test/cb',
    'http://localhost:48210/cb', 'http://127.0.0.1/cb', 'http://127.0.0.1:1023/cb',
    'https://name@example.test/cb', 'https://example.test/a b', 'https://example.test/a\\b',
    config.redirectUri + '?q=1', config.redirectUri + '#fragment', config.redirectUri + 'a'.repeat(1025)]) {
    assert.throws(() => auth.validate({ ...config, redirectUri }), /回调地址/)
  }
  for (const container of ['', 'drive.write', 'toString', '__proto__', undefined]) {
    assert.throws(() => auth.validate({ ...config, container }), /授权范围/)
  }
})

test('uses a fresh verifier, S256 challenge, state, nonce and only the chosen Drive scope', () => {
  const previous = auth.authorizeRequest(config)
  for (const [container, scope] of [['applicationData', 'drive.appdata'], ['drive', 'drive.readonly']]) {
    const req = auth.authorizeRequest({ ...config, container })
    const url = new URL(req.url), p = url.searchParams
    assert.equal(url.origin + url.pathname, endpoint + 'authorize')
    assert.equal(p.get('response_type'), 'code')
    assert.equal(p.get('client_id'), config.clientId)
    assert.equal(p.get('redirect_uri'), config.redirectUri)
    assert.equal(p.get('scope'), 'openid https://www.huawei.com/auth/' + scope)
    assert.equal(p.get('access_type'), 'online')
    assert.match(req.verifier, /^[A-Za-z0-9._~-]{43,128}$/)
    assert.equal(p.get('code_challenge_method'), 'S256')
    assert.equal(p.get('code_challenge'), createHash('sha256').update(req.verifier).digest('base64url'))
    assert.ok(!req.url.includes(req.verifier))
    assert.equal(p.get('state'), req.state)
    assert.ok(req.state && p.get('nonce') && req.state !== p.get('nonce'))
    assert.notEqual(req.verifier, previous.verifier)
    assert.notEqual(req.state, previous.state)
    assert.notEqual(p.get('nonce'), new URL(previous.url).searchParams.get('nonce'))
  }
})

test('rejects mismatched callbacks, missing or duplicate values and explicit denial before exchange', async () => {
  const req = auth.authorizeRequest(config)
  const url = callback(req)
  assert.equal(auth.callbackCode(req, url), code)
  for (const other of ['invalid URL', 'https://app.example.test:8443/return', 'https://app.example.test/other',
    'https://other.example.test/return', 'http://app.example.test/return', 'https://name@app.example.test/return',
    url + '#fragment']) assert.equal(auth.callbackMatches(config.redirectUri, other), false)
  for (const value of [url.replace('app.example.test', 'other.test'), callback(req, { state: 'expired' }),
    config.redirectUri + '?code=demo', url + '&state=' + req.state, url + '&code=duplicate',
    callback(req, { code: '' }), callback(req, { code: 'x'.repeat(8193) }), callback(req, { error: 'access_denied' }),
    callback(req, { error: 'other', error_description: token })]) {
    await assert.rejects(auth.exchange(req, value), err => {
      assert.match(err.message, /授权|回调/)
      assert.ok(!err.message.includes(token))
      return true
    })
  }
  assert.equal(globalThis.fetch.mock.callCount(), 0)
})

test('exchanges the code as form data with PKCE, no client secret, redirects or saved credentials', async () => {
  const req = auth.authorizeRequest(config)
  const start = Date.now()
  const calls = []
  const result = await auth.exchange(req, callback(req), { fetchImpl: async (url, options) => {
    calls.push({ url, options })
    return response({ access_token: token, token_type: 'Bearer', expires_in: 7200, refresh_token: 'unused' })
  } })
  assert.equal(calls.length, 1)
  const [{ url, options }] = calls
  assert.equal(url, endpoint + 'token')
  assert.equal(options.method, 'POST')
  assert.equal(options.headers['Content-Type'], 'application/x-www-form-urlencoded')
  assert.deepEqual(Object.fromEntries(options.body), { grant_type: 'authorization_code', code,
    client_id: config.clientId, redirect_uri: config.redirectUri, code_verifier: req.verifier })
  assert.equal(options.credentials, 'omit')
  assert.equal(options.cache, 'no-store')
  assert.equal(options.redirect, 'error')
  assert.ok(options.signal instanceof AbortSignal)
  assert.deepEqual(Object.keys(result).sort(), ['expiresAt', 'token'])
  assert.equal(result.token, token)
  assert.ok(result.expiresAt >= start + 3595000 && result.expiresAt <= Date.now() + 3595000)
})

test('exchange failures omit provider text, local request details and transient tokens', async () => {
  const req = auth.authorizeRequest(config)
  const detail = [token, code, req.verifier, req.state].join(' ')
  for (const fetchImpl of [
    async () => { throw Error(detail) },
    async () => ({ ok: true, json: async () => { throw Error(detail) } }),
    async () => response({ error: 'invalid_grant', error_description: detail }, 400),
    async () => response({ access_token: token, token_type: 'unknown' }),
    async () => response({ access_token: token + '\n' }),
    async () => response({ access_token: token, expires_in: 3 }),
    async () => response({ access_token: token, expires_in: 'NaN' }),
    async () => response(null)
  ]) {
    await assert.rejects(auth.exchange(req, callback(req), { fetchImpl }), err => {
      assert.match(err.message, /华为/)
      for (const part of [token, code, req.verifier, req.state]) assert.ok(!String(err).includes(part))
      return true
    })
  }
  const controller = new AbortController()
  await assert.rejects(auth.exchange(req, callback(req), { signal: controller.signal, fetchImpl: async () => {
    controller.abort()
    return response({ access_token: token })
  } }), /取消/)
})

async function freePort(port = 0) {
  const server = createServer()
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const selected = server.address().port
  await new Promise(resolve => server.close(resolve))
  return selected
}

function localRequest(port, path, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, agent: false, ...options }, res => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { text += chunk })
      res.once('end', () => resolve({ status: res.statusCode, headers: res.headers, text }))
    })
    req.once('error', reject)
    req.setTimeout(2000, () => req.destroy(Error('Loopback timeout')))
    req.end()
  })
}

async function startLoopback(t) {
  const port = await freePort()
  const request = auth.authorizeRequest({ ...config, redirectUri: 'http://127.0.0.1:' + port + '/return' })
  const opened = Promise.withResolvers()
  const controller = new AbortController()
  t.after(() => controller.abort())
  const pending = auth.loopback(request, opened.resolve, controller.signal)
  pending.catch(opened.reject)
  assert.equal(await opened.promise, request.url)
  return { pending, controller, request, port }
}

test('IPv4 loopback keeps listening after unrelated requests and stops after the correct callback', { timeout: 6000 }, async t => {
  const { pending, request, port } = await startLoopback(t)
  const value = callback(request)
  const path = '/return' + new URL(value).search
  for (const [target, options] of [['/other', {}], ['/return?state=wrong', {}],
    [path, { method: 'POST' }], [path, { headers: { host: 'example.test' } }]]) {
    assert.equal((await localRequest(port, target, options)).status, 404)
  }
  const reply = await localRequest(port, path)
  assert.equal(reply.status, 200)
  assert.equal(reply.headers['cache-control'], 'no-store')
  assert.equal(reply.headers['referrer-policy'], 'no-referrer')
  assert.ok(!reply.text.includes(code) && !reply.text.includes(request.state))
  assert.equal(await pending, value)
  assert.equal(await freePort(port), port)
})

test('loopback cancellation and failure to open the browser release the callback port', { timeout: 6000 }, async t => {
  const { pending, controller, request, port } = await startLoopback(t)
  controller.abort()
  await assert.rejects(pending, /取消/)
  assert.equal(await freePort(port), port)
  await assert.rejects(auth.loopback(request, async () => { throw Error(token) }, new AbortController().signal),
    /无法打开系统浏览器/)
  assert.equal(await freePort(port), port)
})
function mockElectron(failLoad = false) {
  const state = { cleared: 0, destroyed: false }
  const isolated = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler(fn) { state.permission = fn },
    setPermissionCheckHandler(fn) { state.check = fn },
    webRequest: { onBeforeRequest(fn) { state.before = fn } },
    async clearStorageData() { state.cleared++ }
  })
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      state.options = options
      state.win = this
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler(fn) { state.popup = fn }
      })
    }
    async loadURL(url) {
      state.loaded = url
      if (failLoad) throw Error(token)
    }
    setTitle(title) { state.title = title }
    isDestroyed() { return state.destroyed }
    destroy() {
      state.destroyed = true
      this.emit('closed')
    }
  }
  const context = {
    parent: {}, BrowserWindow,
    session: { fromPartition(partition, options) {
      state.partition = partition
      state.cache = options.cache
      return isolated
    } }
  }
  function navigate(url, resourceType = 'mainFrame') {
    const calls = []
    state.before({ url, resourceType }, decision => calls.push(decision))
    assert.equal(calls.length, 1)
    return calls[0]
  }
  function cleaned() {
    assert.equal(state.destroyed, true)
    assert.equal(state.cleared, 1)
    assert.equal(state.before, null)
  }
  return { context, state, isolated, navigate, cleaned }
}

test('HTTPS uses an ephemeral sandbox, blocks permission prompts, downloads and popups, intercepts return navigation', async () => {
  const { context, state, isolated, navigate, cleaned } = mockElectron()
  const request = auth.authorizeRequest(config)
  const pending = auth.loginWindow(request, context, new AbortController().signal)
  assert.equal(state.loaded, request.url)
  assert.equal(state.options.parent, context.parent)
  assert.equal(state.options.modal, true)
  assert.match(state.partition, /^huawei-login-[a-f0-9]+$/)
  assert.equal(state.cache, false)
  const prefs = state.options.webPreferences
  assert.equal(prefs.session, isolated)
  assert.equal(prefs.preload, undefined)
  for (const key of ['contextIsolation', 'sandbox', 'webSecurity']) assert.equal(prefs[key], true)
  for (const key of ['nodeIntegration', 'allowRunningInsecureContent', 'webviewTag', 'devTools']) assert.equal(prefs[key], false)
  assert.deepEqual(state.popup({ url: request.url }), { action: 'deny' })
  assert.equal(state.check(), false)
  let decision, stopped = 0
  state.permission(null, 'notifications', value => { decision = value })
  assert.equal(decision, false)
  const event = { preventDefault() { stopped++ } }
  isolated.emit('will-download', event)
  state.win.emit('page-title-updated', event)
  assert.equal(stopped, 2)
  state.win.webContents.emit('did-navigate', {}, request.url)
  assert.ok(state.title.endsWith(new URL(request.url).hostname))
  assert.deepEqual(navigate(request.url), { cancel: false })
  assert.deepEqual(navigate('https://id.hicloud.com/login'), { cancel: false })
  assert.deepEqual(navigate(callback(request), 'image'), {})
  assert.equal(state.destroyed, false)
  assert.deepEqual(navigate(callback(request)), { cancel: true })
  assert.equal(await pending, callback(request))
  cleaned()
})

test('HTTPS blocks unrelated top-level destinations and cleans up cancelled and failed windows', async () => {
  const req = auth.authorizeRequest(config)
  const partitions = new Set()
  for (const url of ['http://id.huawei.com/login', 'https://id.huawei.com:8443/login',
    'https://other.example.test/', 'https://id.huawei.com.example.test/', 'https://app.example.test/other']) {
    const mock = mockElectron()
    const pending = auth.loginWindow(req, mock.context, new AbortController().signal)
    assert.ok(!partitions.has(mock.state.partition))
    partitions.add(mock.state.partition)
    assert.deepEqual(mock.navigate(url), { cancel: true })
    await assert.rejects(pending, /跳转被阻止/)
    mock.cleaned()
  }
  for (const mode of ['abort', 'close', 'load error']) {
    const mock = mockElectron(mode === 'load error')
    const controller = new AbortController()
    const pending = auth.loginWindow(req, mock.context, controller.signal)
    if (mode === 'abort') controller.abort()
    if (mode === 'close') mock.state.win.destroy()
    await assert.rejects(pending, mode === 'load error' ? /无法打开华为官方授权页/ : /取消/)
    mock.cleaned()
  }
})

test('mocked HTTPS login validates the callback before any token request', async () => {
  globalThis.fetch.mock.mockImplementation(async () => response({ access_token: token }))
  for (const valid of [false, true]) {
    const mock = mockElectron()
    const pending = auth.login(config, mock.context, new AbortController().signal)
    const state = new URL(mock.state.loaded).searchParams.get('state')
    mock.navigate(callback({ config, state: valid ? state : 'wrong' }))
    if (valid) assert.equal((await pending).token, token)
    else await assert.rejects(pending, /失效/)
    assert.equal(globalThis.fetch.mock.callCount(), valid ? 1 : 0)
    mock.cleaned()
  }
})

test('login routes an uppercase HTTP loopback URI to the mock shell and exchanges the returned code', { timeout: 6000 }, async t => {
  const port = await freePort()
  const redirectUri = 'HTTP://127.0.0.1:' + port + '/return'
  const controller = new AbortController()
  t.after(() => controller.abort())
  const opened = Promise.withResolvers()
  globalThis.fetch.mock.mockImplementation(async () => response({ access_token: token }))
  const pending = auth.login({ ...config, redirectUri }, { shell: { openExternal: opened.resolve } }, controller.signal)
  pending.catch(opened.reject)
  const url = new URL(await opened.promise)
  assert.equal(url.searchParams.get('redirect_uri'), redirectUri)
  const query = new URLSearchParams({ state: url.searchParams.get('state'), code })
  const reply = await localRequest(port, '/return?' + query)
  assert.equal(reply.status, 200)
  assert.equal((await pending).token, token)
  const [{ arguments: [target, options] }] = globalThis.fetch.mock.calls
  assert.equal(target, endpoint + 'token')
  assert.equal(options.body.get('redirect_uri'), redirectUri)
  assert.equal(options.body.get('code'), code)
  assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'),
    url.searchParams.get('code_challenge'))
})
