'use strict'

const { createHash, createHmac, randomUUID, randomInt } = require('node:crypto')
const keyedBytes = Object.freeze({
  deepl: 12000, deeplpro: 12000, microsoft: 12000, niutranspro: 4800,
  caiyun: 3000, youdaozhiyun: 4500, baidu: 5500, baidufield: 5500,
  tencent: 1800, aliyun: 4800, xftrans: 3000
})
const formHeaders = { 'Content-Type': 'application/x-www-form-urlencoded' }
const baiduLanguages = {
  ja: 'jp', ko: 'kor', fr: 'fra', es: 'spa', ar: 'ara', bg: 'bul', et: 'est', da: 'dan',
  fi: 'fin', ro: 'rom', sl: 'slo', sv: 'swe', vi: 'vie', hy: 'arm', eu: 'baq', ca: 'cat',
  hr: 'hrv', is: 'ice', lv: 'lav', lt: 'lit', ms: 'may', fa: 'per', sr: 'srp', uk: 'ukr',
  nb: 'nob', no: 'nor', he: 'heb', 'pt-BR': 'pot'
}
function language(lang, provider) {
  const main = lang.split('-')[0]
  if (main === 'zh') {
    const trad = ['zh-Hant', 'zh-TW', 'zh-HK', 'zh-MO'].includes(lang)
    switch (provider) {
      case 'microsoft': return trad ? 'zh-Hant' : 'zh-Hans'
      case 'caiyun': return trad ? 'zh-Hant' : 'zh'
      case 'youdaozhiyun': return trad ? 'zh-CHT' : 'zh-CHS'
      case 'baidu':
      case 'niutranspro':
      case 'baidufield': return trad ? 'cht' : 'zh'
      case 'tencent': return trad ? 'zh-TW' : 'zh'
      case 'aliyun': return trad ? 'zh-tw' : 'zh'
      case 'xftrans': return 'cn'
    }
  }
  if (provider === 'baidu' || provider === 'baidufield') return baiduLanguages[lang] || baiduLanguages[main] || main
  if (provider === 'microsoft' && lang === 'pt-PT') return lang
  if (provider === 'microsoft' && main === 'no') return 'nb'
  return main
}

const sha256 = (value, format = 'hex') => createHash('sha256').update(value).digest(format)
const hmac = (key, value, format) => createHmac('sha256', key).update(value).digest(format)
const form = fields => ({ headers: formHeaders, body: new URLSearchParams(fields).toString() })

// TC3 signs the exact UTF-8 bytes sent to Tencent Cloud.
function tencentRequest([id, secret, region, project], { source, target, text }, ensure) {
  const url = new URL('https://tmt.tencentcloudapi.com/')
  ensure(/^\d{1,10}$/.test(project || '0'), '请检查腾讯云项目编号')
  ensure(/^[a-z0-9-]+$/.test(region), '请检查腾讯云地域')
  const body = JSON.stringify({ SourceText: text, Source: source, Target: target, ProjectId: Number(project || 0) })
  const timestamp = Math.floor(Date.now() / 1000)
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10)
  const type = 'application/json; charset=utf-8'
  const signed = 'content-type;host'
  const canonical = ['POST', '/', '', 'content-type:' + type + '\nhost:' + url.host + '\n', signed, sha256(body)].join('\n')
  const scope = date + '/tmt/tc3_request'
  const input = ['TC3-HMAC-SHA256', timestamp, scope, sha256(canonical)].join('\n')
  const signingKey = hmac(hmac(hmac('TC3' + secret, date), 'tmt'), 'tc3_request')
  const auth = 'TC3-HMAC-SHA256 Credential=' + id + '/' + scope +
    ', SignedHeaders=' + signed + ', Signature=' + hmac(signingKey, input, 'hex')
  const headers = {
    'Content-Type': type, 'X-TC-Action': 'TextTranslate', 'X-TC-Version': '2018-03-21',
    'X-TC-Region': region, 'X-TC-Timestamp': String(timestamp)
  }
  return [url, { headers, body, auth }]
}

// Alibaba Cloud RPC uses ACS3, with the form in the signed POST body.
function aliyunRequest([id, secret], { source, target, text }) {
  const url = new URL('https://mt.aliyuncs.com/')
  const { body } = form({
    FormatType: 'text', Scene: 'general', SourceLanguage: source, SourceText: text, TargetLanguage: target
  })
  const headers = {
    'content-type': formHeaders['Content-Type'], host: url.host, 'x-acs-action': 'TranslateGeneral',
    'x-acs-content-sha256': sha256(body), 'x-acs-date': new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    'x-acs-signature-nonce': randomUUID(), 'x-acs-version': '2018-10-12'
  }
  const names = Object.keys(headers).sort()
  const lines = names.map(key => key + ':' + headers[key] + '\n').join('')
  const signed = names.join(';')
  const canonical = ['POST', '/', '', lines, signed, headers['x-acs-content-sha256']].join('\n')
  const signature = hmac(secret, 'ACS3-HMAC-SHA256\n' + sha256(canonical), 'hex')
  const auth = 'ACS3-HMAC-SHA256 Credential=' + id + ',SignedHeaders=' + signed + ',Signature=' + signature
  return [url, { headers, body, auth }]
}

function xfRequest([id, secret, apiKey], { source, target, text }, ensure) {
  ensure(source !== 'auto', '讯飞翻译需要手动指定原文语言')
  const url = new URL('https://itrans.xfyun.cn/v2/its')
  const body = JSON.stringify({
    common: { app_id: id }, business: { from: source, to: target },
    data: { text: Buffer.from(text).toString('base64') }
  })
  const date = new Date().toUTCString()
  const digest = 'SHA-256=' + sha256(body, 'base64')
  const signed = 'host: ' + url.host + '\ndate: ' + date + '\nPOST ' + url.pathname + ' HTTP/1.1\ndigest: ' + digest
  const auth = 'api_key="' + apiKey + '", algorithm="hmac-sha256", headers="host date request-line digest", signature="' +
    hmac(secret, signed, 'base64') + '"'
  return [url, { headers: { 'Content-Type': 'application/json', Date: date, Digest: digest }, auth, body }]
}

async function keyedSegment(config, text, { ensure, jsonRequest, nonempty, endpointFor }) {
  const { provider, key, endpoint, region, domain } = config
  ensure(typeof key === 'string' && key.trim(), '请先配置翻译服务密钥')
  const parts = key.split('#').map(value => value.trim())
  const [id, secret, extra, project] = parts
  const invalid = '请检查翻译服务的密钥格式'
  ensure(id && !/[\r\n\0]/.test(key), invalid)
  if (provider === 'deepl' || provider === 'deeplpro') {
    ensure(parts.length <= 2, invalid)
    const payload = { text: [text], target_lang: config.target }
    if (config.source !== 'auto') payload.source_lang = config.source
    if (secret) payload.glossary_id = secret
    const result = await jsonRequest(endpointFor(provider, endpoint), { auth: 'DeepL-Auth-Key ' + id, payload })
    return nonempty(result?.translations?.[0]?.text)
  }
  const source = language(config.source, provider), target = language(config.target, provider)
  const task = { text, source, target }
  if (provider === 'microsoft') {
    ensure(parts.length <= 2, invalid)
    const url = new URL('https://api.cognitive.microsofttranslator.com/translate')
    url.search = new URLSearchParams({ 'api-version': '3.0', to: target })
    if (source !== 'auto') url.searchParams.set('from', source)
    const headers = { 'Ocp-Apim-Subscription-Key': id }
    const location = (region || secret || '').replace(/ /g, '').toLowerCase()
    ensure(/^[a-z0-9-]*$/.test(location), '请检查微软翻译服务区域')
    if (location && location !== 'global') headers['Ocp-Apim-Subscription-Region'] = location
    const result = await jsonRequest(url, { headers, payload: [{ Text: text }] })
    return nonempty(result?.[0]?.translations?.[0]?.text)
  }
  if (provider === 'niutranspro') {
    ensure(parts.length <= 3, invalid)
    const params = { from: source, to: target, apikey: id, src_text: text }
    if (secret) params.dictNo = secret
    if (extra) params.memoryNo = extra
    const result = await jsonRequest(endpointFor(provider, endpoint), form(params))
    ensure(!result?.error_code, '小牛翻译请求失败，请检查密钥、额度和语言组合')
    return nonempty(result?.tgt_text)
  }
  if (provider === 'caiyun') {
    ensure(parts.length === 1, invalid)
    const chinese = lang => lang === 'zh' || lang === 'zh-Hant'
    ensure((chinese(target) || ['en', 'ja', 'ko'].includes(target)) &&
      (source === 'auto' || chinese(source) || chinese(target)), '彩云小译不支持该语言组合')
    const url = new URL('https://api.interpreter.caiyunai.com/v1/translator')
    const payload = { source: [text], trans_type: source + '2' + target, detect: source === 'auto', request_id: randomUUID() }
    const result = await jsonRequest(url, { headers: { 'X-Authorization': 'token ' + id }, payload })
    return nonempty(Array.isArray(result?.target) ? result.target[0] : result?.target)
  }
  ensure(secret && parts.length <= (provider === 'tencent' ? 4 : 3), invalid)
  const failed = '翻译请求失败，请检查服务权限、密钥、额度和语言组合'
  if (provider === 'youdaozhiyun') {
    const url = new URL('https://openapi.youdao.com/api')
    const salt = randomUUID(), curtime = String(Math.floor(Date.now() / 1000))
    const query = text.length <= 20 ? text : text.slice(0, 10) + text.length + text.slice(-10)
    const sign = sha256(id + query + salt + curtime + secret)
    const fields = { q: text, from: source, to: target, appKey: id, salt, curtime, signType: 'v3', sign }
    if (extra) fields.vocabId = extra
    if (domain) fields.domain = domain
    const result = await jsonRequest(url, form(fields))
    ensure(String(result?.errorCode) === '0' && Array.isArray(result.translation), failed)
    return nonempty(result.translation.map(nonempty).join('\n'))
  }
  if (provider === 'baidu' || provider === 'baidufield') {
    const field = provider === 'baidufield'
    const url = new URL('https://fanyi-api.baidu.com/api/trans/vip/' + (field ? 'fieldtranslate' : 'translate'))
    const salt = String(randomInt(100000, 1000000000))
    const fields = { q: text, from: source, to: target, appid: id, salt }
    if (field) {
      ensure(source !== 'auto', '百度领域翻译需要手动指定原文语言')
      fields.domain = domain || extra
      ensure(fields.domain && /^[a-z0-9_-]+$/i.test(fields.domain), '请填写百度领域翻译的领域代码')
    } else if (extra) {
      ensure(/^[01]$/.test(extra), invalid)
      fields.action = extra
    }
    // This digest format is required by Baidu's text translation API.
    fields.sign = createHash('md5').update(id + text + salt + (fields.domain || '') + secret).digest('hex')
    const result = await jsonRequest(url, form(fields))
    ensure(!result?.error_code && Array.isArray(result?.trans_result), failed)
    return nonempty(result.trans_result.map(item => nonempty(item?.dst)).join('\n'))
  }
  if (provider === 'tencent') {
    const credentials = [id, secret, region || extra || 'ap-guangzhou', project]
    const result = await jsonRequest(...tencentRequest(credentials, task, ensure))
    ensure(!result?.Response?.Error, failed)
    return nonempty(result?.Response?.TargetText)
  }
  if (provider === 'aliyun') {
    ensure(parts.length === 2, invalid)
    const result = await jsonRequest(...aliyunRequest(parts, task))
    ensure(String(result?.Code) === '200', failed)
    return nonempty(result?.Data?.Translated)
  }
  ensure(provider === 'xftrans' && extra, invalid)
  const result = await jsonRequest(...xfRequest(parts, task, ensure))
  ensure(!Number(result?.code), failed)
  return nonempty(result?.data?.result?.trans_result?.dst)
}

module.exports = { keyedBytes, keyedSegment }
