'use strict'

// The original Google option remains keyless. googleapi uses Cloud Translation
// Basic. The two DeepLX-compatible protocols talk to a user-managed server.
const freeBytes = Object.freeze({
  googleapi: 4800, bing: 3000, youdao: 1000, huoshanweb: 3000,
  deeplx: 4500, deeplcustom: 4500, mtranserver: 4500
})

function language(lang, simplified, traditional) {
  const base = lang.split('-')[0]
  if (base !== 'zh' || !simplified) return base
  return ['zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant'].includes(lang) ? traditional : simplified
}

function bearer(key) {
  const token = key?.trim()
  if (!token) return undefined
  return /^Bearer\s/i.test(token) ? token : 'Bearer ' + token
}

function deepLXTarget(lang) {
  if (['en-GB', 'en-US', 'pt-BR', 'pt-PT'].includes(lang)) return lang.toUpperCase()
  return language(lang, 'zh-Hans', 'zh-Hant').toUpperCase()
}

async function freeSegment(config, text, { jsonRequest, ensure, nonempty, endpointFor, decodeEntities }) {
  const { provider, source, target, key, endpoint, domain } = config
  if (provider === 'googleapi') {
    ensure(key?.trim(), '请先配置 Google Cloud Translation 密钥')
    const url = new URL('https://translation.googleapis.com/language/translate/v2')
    const payload = { q: text, target: language(target, 'zh-CN', 'zh-TW'), format: 'text' }
    if (source !== 'auto') payload.source = language(source, 'zh-CN', 'zh-TW')
    const data = await jsonRequest(url, { payload, headers: { 'X-Goog-Api-Key': key.trim() } })
    return decodeEntities(nonempty(data?.data?.translations?.[0]?.translatedText))
  }
  if (provider === 'bing') {
    const url = new URL('https://edge.microsoft.com/translate/translatetext')
    url.search = new URLSearchParams({
      from: language(source, 'zh-Hans', 'zh-Hant'), to: language(target, 'zh-Hans', 'zh-Hant'),
      isEnterpriseClient: 'false'
    })
    const data = await jsonRequest(url, { payload: [text] })
    return nonempty(data?.[0]?.translations?.[0]?.text)
  }
  if (provider === 'youdao') {
    const url = new URL('https://aidemo.youdao.com/trans')
    const body = new URLSearchParams({
      from: language(source, 'zh-CHS', 'zh-CHT'), to: language(target, 'zh-CHS', 'zh-CHT'), q: text
    }).toString()
    const data = await jsonRequest(url, { body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })
    const lines = data?.translation
    ensure((data?.errorCode == null || String(data.errorCode) === '0') &&
      Array.isArray(lines) && lines.every(line => typeof line === 'string'),
      '有道翻译未返回译文，请检查语言组合或切换翻译服务')
    return nonempty(lines.join('\n'))
  }
  if (provider === 'huoshanweb') {
    const url = new URL('https://translate.volcengine.com/crx/translate/v1/')
    const data = await jsonRequest(url, {
      payload: { source_language: language(source), target_language: language(target, 'zh', 'zh-Hant'), text }
    })
    return nonempty(data?.translation)
  }
  if (provider === 'mtranserver') {
    const url = endpointFor(provider, endpoint?.trim() || 'http://localhost:8989/translate')
    if (url.pathname === '/') url.pathname = '/translate'
    const map = lang => domain === 'script' ? language(lang, 'zh-Hans', 'zh-Hant') : language(lang)
    const data = await jsonRequest(url, {
      payload: { text, from: map(source), to: map(target) }, auth: bearer(key), timeout: 120000
    })
    return nonempty(data?.result)
  }
  ensure(provider === 'deeplx' || provider === 'deeplcustom', '请选择翻译服务')
  const custom = provider === 'deeplcustom'
  if (custom) ensure(endpoint?.trim(), '请先配置 DeepL 自定义服务地址')
  const url = endpointFor(provider, endpoint?.trim() || 'http://localhost:1188/translate')
  if (!custom && url.pathname === '/') url.pathname = '/translate'
  const payload = {
    text,
    source_lang: !custom && source === 'auto' ? 'auto' : language(source).toUpperCase(),
    target_lang: custom ? language(target).toUpperCase() : deepLXTarget(target)
  }
  const data = await jsonRequest(url, { payload, auth: custom ? undefined : bearer(key) })
  ensure(data?.code == null || Number(data.code) === 200, '服务未返回译文。')
  return nonempty(data?.data)
}

module.exports = { freeSegment, freeBytes }
