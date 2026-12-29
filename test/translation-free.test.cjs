'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { translate } = require('../src/core/translation.cjs')
const { freeBytes } = require('../src/core/translation-free.cjs')

const text = 'A & B + 测试 #1'
const key = 'mock-only-value'
const endpoint = 'https://unused.example.org/not-used'

function intercept(t, respond) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (link, options) => {
    const headers = new Headers(options.headers)
    const payload = headers.get('content-type')?.includes('json') ? JSON.parse(options.body) :
      Object.fromEntries(new URLSearchParams(options.body))
    calls.push({ url: new URL(link), headers, payload, options })
    return Response.json(respond(payload, calls.length))
  })
  return calls
}

test('Cloud Translation Basic sends the key in a header and omits the automatic source', async t => {
  const calls = intercept(t, () => ({ data: { translations: [{ translatedText: '甲 &amp; 乙' }] } }))
  const config = { provider: 'googleapi', text, endpoint, target: 'zh-Hant' }
  await assert.rejects(translate(config), /密钥/)
  assert.equal(calls.length, 0)
  assert.equal(await translate({ ...config, key }), '甲 & 乙')
  assert.equal(calls[0].url.href, 'https://translation.googleapis.com/language/translate/v2')
  assert.equal(calls[0].headers.get('x-goog-api-key'), key)
  assert.deepEqual(calls[0].payload, { format: 'text', target: 'zh-TW', q: text })
  await translate({ ...config, key, source: 'en-GB', target: 'zh-CN' })
  assert.equal(calls[1].payload.source, 'en')
  assert.equal(calls[1].payload.target, 'zh-CN')
})

test('keyless adapters use fixed HTTPS hosts, do not send credentials and respect Chinese language variants', async t => {
  const responses = [
    [{ translations: [{ text: '翻譯' }] }],
    { errorCode: '0', translation: ['第一行', '第二行'] },
    { translation: '翻译' }
  ]
  const calls = intercept(t, () => responses.shift())
  const config = { text, endpoint, key, target: 'zh-TW' }
  assert.equal(await translate({ ...config, provider: 'bing' }), '翻譯')
  assert.equal(calls[0].url.origin, 'https://edge.microsoft.com')
  assert.equal(calls[0].url.searchParams.get('to'), 'zh-Hant')
  assert.deepEqual(calls[0].payload, [text])
  assert.equal(await translate({ ...config, provider: 'youdao', source: 'zh-CN' }), '第一行\n第二行')
  assert.equal(calls[1].url.href, 'https://aidemo.youdao.com/trans')
  assert.match(calls[1].headers.get('content-type'), /x-www-form-urlencoded/)
  assert.deepEqual(calls[1].payload, { from: 'zh-CHS', to: 'zh-CHT', q: text })
  assert.equal(await translate({ ...config, provider: 'huoshanweb', source: 'en-US', target: 'zh-CN' }), '翻译')
  assert.equal(calls[2].url.href, 'https://translate.volcengine.com/crx/translate/v1/')
  assert.deepEqual(calls[2].payload, { source_language: 'en', target_language: 'zh', text })
  for (const { url, options } of calls) {
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.credentials, 'omit')
    assert.ok(!JSON.stringify([url, options]).includes(key))
  }
})

test('self-hosted DeepLX and DeepL custom endpoints remain separate with distinct language and auth rules', async t => {
  const calls = intercept(t, () => ({ code: 200, data: '测试' }))
  const config = { provider: 'deeplcustom', text, key }
  await assert.rejects(translate(config), /地址/)
  assert.equal(calls.length, 0)
  assert.equal(await translate({ ...config, endpoint, source: 'en-US' }), '测试')
  assert.equal(calls[0].url.href, endpoint)
  assert.equal(calls[0].headers.has('authorization'), false)
  assert.deepEqual(calls[0].payload, { source_lang: 'EN', target_lang: 'ZH', text })
  assert.equal(await translate({ ...config, provider: 'deeplx', target: 'zh-HK' }), '测试')
  assert.equal(calls[1].url.href, 'http://localhost:1188/translate')
  assert.equal(calls[1].headers.get('authorization'), 'Bearer ' + key)
  assert.deepEqual(calls[1].payload, { source_lang: 'auto', target_lang: 'ZH-HANT', text })
  await translate({ provider: 'deeplx', text, target: 'en-GB', endpoint: 'http://localhost:1188' })
  assert.equal(calls[2].url.href, 'http://localhost:1188/translate')
  assert.equal(calls[2].payload.target_lang, 'EN-GB')
  assert.equal(calls[2].headers.has('authorization'), false)
})

test('MTranServer allows short or script-specific Chinese and optional bearer authentication', async t => {
  const calls = intercept(t, () => ({ result: '测试' }))
  const config = { provider: 'mtranserver', text, target: 'zh-CN' }
  assert.equal(await translate(config), '测试')
  assert.equal(calls[0].url.href, 'http://localhost:8989/translate')
  assert.deepEqual(calls[0].payload, { text, from: 'auto', to: 'zh' })
  assert.equal(calls[0].headers.has('authorization'), false)
  const local = 'http://127.0.0.1:8989/translate'
  await translate({ ...config, domain: 'script', source: 'zh-TW', key: 'Bearer ' + key, endpoint: local })
  assert.equal(calls[1].url.href, local)
  assert.deepEqual(calls[1].payload, { text, from: 'zh-Hant', to: 'zh-Hans' })
  assert.equal(calls[1].headers.get('authorization'), 'Bearer ' + key)
  await translate({ ...config, key, endpoint: 'http://127.0.0.1:8989' })
  assert.equal(calls[2].url.href, local)
  assert.equal(calls[2].headers.get('authorization'), 'Bearer ' + key)
})

test('custom services reject non-local plain HTTP, embedded secrets and non-HTTP addresses before any request', async t => {
  const calls = intercept(t, () => ({}))
  for (const provider of ['mtranserver', 'deeplcustom', 'deeplx']) {
    for (const address of ['http://example.org', 'https://example.org/?token=fake', 'https://a:b@example.org/', 'file:///test']) {
      await assert.rejects(translate({ provider, endpoint: address, text, key }), /地址/)
    }
  }
  assert.equal(calls.length, 0)
})

test('error responses and malformed results cannot surface arbitrary provider details', async t => {
  intercept(t, () => ({ code: 401, data: key, message: key, errorCode: '103', translation: [key], result: { error: key } }))
  for (const provider of Object.keys(freeBytes)) {
    await assert.rejects(translate({ provider, text, key, endpoint }), error =>
      !error.message.includes(key) && !error.message.includes(text) && !error.message.includes(endpoint))
  }
})

test('multi-byte text is chunked without splitting characters or dropping whitespace', async t => {
  const calls = intercept(t, payload => ({ translation: [payload.q] }))
  const original = '  一个段落 📚 + ＆\n'.repeat(160)
  assert.equal(await translate({ provider: 'youdao', text: original }), original)
  assert.ok(calls.length > 1)
  for (const { payload } of calls) assert.ok(Buffer.byteLength(payload.q) <= freeBytes.youdao)
})
