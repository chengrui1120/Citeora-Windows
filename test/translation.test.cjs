'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { translate, askAI } = require('../src/core/translation.cjs')

const google = { provider: 'google', source: 'auto', target: 'zh-CN', text: 'A simple test.' }
const fake = 'mock-only-value'
const openai = { ...google, provider: 'openai', model: 'test-model', key: fake }

function mockRequests(t, handle) {
  return t.mock.method(globalThis, 'fetch', async (link, options) => {
    const url = new URL(link)
    const payload = options?.body && JSON.parse(options.body)
    const result = handle({ url, options, payload })
    return result instanceof Response ? result : Response.json(result)
  })
}

test('Google sends only the selected text and language pair to a fixed endpoint', async t => {
  const fetch = mockRequests(t, () => [[['简单'], ['测试。']]])
  const result = await translate({ ...google, endpoint: 'https://example.org', key: fake })
  assert.equal(result, '简单测试。')
  assert.equal(fetch.mock.callCount(), 1)
  const [address, options] = fetch.mock.calls[0].arguments
  const url = new URL(address)
  assert.equal(url.origin, 'https://translate.googleapis.com')
  assert.equal(url.searchParams.get('sl'), 'auto')
  assert.equal(url.searchParams.get('tl'), 'zh-CN')
  assert.equal(url.searchParams.get('q'), google.text)
  assert.equal(options.headers.Authorization, undefined)
  assert.equal(options.redirect, 'manual')
  assert.equal(options.credentials, 'omit')
  assert.ok(options.signal instanceof AbortSignal)
  assert.ok(!JSON.stringify(fetch.mock.calls[0].arguments).includes(fake))
})

test('MyMemory requires a source, decodes entities, preserves Unicode and bounds each query', async t => {
  const requests = []
  const fetch = mockRequests(t, ({ url }) => {
    requests.push(url)
    const q = url.searchParams.get('q')
    return { responseStatus: 200, responseData: { translatedText: q === 'short' ? 'A &amp; B &#33;' : q } }
  })
  const options = { ...google, provider: 'mymemory', endpoint: 'https://example.org/', key: fake }
  await assert.rejects(translate(options), /源语言/)
  assert.equal(fetch.mock.callCount(), 0)
  const text = '  多语言 🐱 字符。\nA second sentence! '.repeat(100) + '测'.repeat(1100)
  assert.equal(await translate({ ...options, text, source: 'en' }), text)
  assert.ok(requests.length > 2)
  for (const url of requests) {
    assert.equal(url.origin, 'https://api.mymemory.translated.net')
    assert.equal(url.searchParams.get('langpair'), 'en|zh-CN')
    assert.ok(Buffer.byteLength(url.searchParams.get('q')) <= 480)
    assert.ok(!url.href.includes(fake))
  }
  assert.equal(await translate({ ...options, source: 'en', text: 'short' }), 'A & B !')
})

test('DeepL posts JSON, keeps the key in headers and maps Chinese variants', async t => {
  const calls = []
  mockRequests(t, args => {
    calls.push(args)
    return { translations: [{ text: '测试。' }] }
  })
  const options = { ...google, provider: 'deepl' }
  await assert.rejects(translate(options), /密钥/)
  assert.equal(calls.length, 0)
  assert.equal(await translate({ ...options, key: fake }), '测试。')
  assert.equal(calls[0].url.href, 'https://api-free.deepl.com/v2/translate')
  assert.equal(calls[0].options.headers.Authorization, 'DeepL-Auth-Key ' + fake)
  assert.deepEqual(calls[0].payload, { text: [google.text], target_lang: 'ZH-HANS' })
  await translate({ ...options, key: fake, source: 'en-GB', target: 'zh-TW', endpoint: 'https://example.org/t' })
  assert.equal(calls[1].url.href, 'https://example.org/t')
  assert.equal(calls[1].payload.source_lang, 'EN')
  assert.equal(calls[1].payload.target_lang, 'ZH-HANT')
})

test('LibreTranslate permits custom loopback services and optional keys', async t => {
  const calls = []
  mockRequests(t, args => {
    calls.push(args)
    return { translatedText: '测试。' }
  })
  const options = { ...google, provider: 'libre' }
  assert.equal(await translate(options), '测试。')
  assert.equal(calls[0].url.href, 'https://libretranslate.com/translate')
  assert.deepEqual(calls[0].payload, { q: google.text, format: 'text', source: 'auto', target: 'zh' })
  await translate({ ...options, target: 'zh-TW', endpoint: 'http://127.0.0.1:5000', key: fake })
  assert.equal(calls[1].url.href, 'http://127.0.0.1:5000/translate')
  assert.equal(calls[1].payload.api_key, fake)
  assert.equal(calls[1].payload.target, 'zt')
})

test('OpenAI translation uses chat completions without exposing a key in the prompt', async t => {
  const calls = []
  mockRequests(t, args => {
    calls.push(args)
    return { choices: [{ message: { content: ' 中文译文。 ' } }] }
  })
  assert.equal(await translate(openai), '中文译文。')
  assert.equal(calls[0].url.href, 'https://api.openai.com/v1/chat/completions')
  assert.equal(calls[0].options.headers.Authorization, 'Bearer ' + fake)
  assert.equal(calls[0].payload.messages[1].content, openai.text)
  assert.equal(calls[0].payload.messages[0].role, 'system')
  assert.match(calls[0].payload.messages[0].content, /zh-CN/)
  assert.equal(calls[0].payload.model, openai.model)
  assert.ok(!JSON.stringify(calls[0].payload).includes(fake))
  await translate({ ...openai, endpoint: 'http://[::1]:3000/v1/chat/completions/', key: '' })
  assert.equal(calls[1].url.href, 'http://[::1]:3000/v1/chat/completions')
  assert.equal(calls[1].options.headers.Authorization, undefined)
})

test('AI question and document are passed as separate fields to the chosen endpoint', async t => {
  const calls = []
  mockRequests(t, args => {
    calls.push(args)
    return { choices: [{ message: { content: '摘要文字' } }] }
  })
  const prompt = '总结主要结果'
  const context = 'A test document.'
  const endpoint = 'http://localhost:11434/v1/'
  assert.equal(await askAI({ prompt, context, model: 'demo', endpoint }), '摘要文字')
  assert.equal(calls[0].url.href, endpoint + 'chat/completions')
  const [system, user] = calls[0].payload.messages
  assert.equal(system.role, 'system')
  assert.equal(user.role, 'user')
  assert.deepEqual(JSON.parse(user.content), { question: prompt, document: context })
  await assert.rejects(askAI({ prompt: '', context, model: 'demo', endpoint }), /问题/)
  await assert.rejects(askAI({ prompt, context: 'x'.repeat(60001), model: 'demo', endpoint }), /60000/)
  assert.equal(calls.length, 1)
})

test('invalid language, size, endpoint, model and key are rejected without network calls', async t => {
  const fetch = mockRequests(t, () => ({}))
  await assert.rejects(translate({ ...google, provider: 'other' }), /翻译服务/)
  await assert.rejects(translate({ ...google, target: 'auto' }), /语言/)
  await assert.rejects(translate({ ...google, text: '' }), /输入/)
  await assert.rejects(translate({ ...google, text: '字'.repeat(20001) }), /20000/)
  await assert.rejects(translate({ ...openai, model: '' }), /模型/)
  await assert.rejects(translate({ ...openai, key: '' }), /密钥/)
  for (const endpoint of ['file:///a', 'http://example.org/', 'http://localhost.other/', 'https://name:pw@example.org/', 'https://example.org/?api_key=mock']) {
    await assert.rejects(translate({ ...openai, endpoint }), /服务地址/)
  }
  assert.equal(await translate({ ...google, source: 'en', target: 'en' }), google.text)
  assert.equal(fetch.mock.callCount(), 0)
})

test('service errors, redirects and timeouts produce readable errors with no leaked details', async t => {
  const responses = [
    () => new Response(fake, { status: 307, headers: { Location: 'https://example.org/redirect' } }),
    () => new Response(fake, { status: 401 }),
    () => new Response(fake, { status: 429 }),
    () => new Response(fake, { headers: { 'Content-Length': '4000000' } }),
    () => new Response(fake),
    () => ({ choices: [{ finish_reason: 'length', message: { content: fake } }] }),
    () => { throw new DOMException(fake, 'TimeoutError') },
    () => { throw new Error(fake) }
  ]
  const fetch = mockRequests(t, () => responses.shift()())
  for (const expected of [/重定向/, /密钥/, /频繁/, /过大/, /格式/, /限制/, /超时/, /网络/]) {
    await assert.rejects(translate(openai), error => {
      assert.match(error.message, expected)
      assert.ok(!error.message.includes(fake))
      return true
    })
  }
  assert.equal(fetch.mock.callCount(), 8)
})
