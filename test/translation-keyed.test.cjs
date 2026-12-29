'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash, createHmac } = require('node:crypto')
const { translate, supportsProvider } = require('../src/core/translation.cjs')

const demo = { text: 'Example & sample / 你好 + world?', source: 'en', target: 'zh-TW' }
const apiKey = 'demo-key'
const secret = 'demo-only-secret'
const account = 'demo-id#' + secret
const digest = (body, algorithm = 'sha256', type = 'hex') => createHash(algorithm).update(body).digest(type)
const sign = (key, message, type) => createHmac('sha256', key).update(message).digest(type)

// Collect requests outside the stub. Assertions in the transport would be
// masked by the adapter's network error sanitization.
function capture(t, ...results) {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    const { headers, body } = options
    const url = new URL(address)
    const fields = headers['Content-Type']?.startsWith('application/json')
      ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body))
    requests.push({ url, options, body, fields, headers, auth: headers.Authorization })
    return Response.json(results.shift())
  })
  return requests
}

test('all translation adapters require an exact registered provider ID', () => {
  for (const id of ['google','bing','mymemory','youdao','huoshanweb','googleapi','microsoft','deepl','deeplpro',
    'niutranspro','caiyun','youdaozhiyun','baidu','baidufield','tencent','aliyun','xftrans',
    'deeplx','deeplcustom','libre','mtranserver','openai']) assert.equal(supportsProvider(id), true, id)
  for (const id of ['__proto__','constructor','toString','',null,undefined,['deepl']]) assert.equal(supportsProvider(id), false)
})

test('DeepL Pro, Microsoft and Caiyun have distinct auth, language mapping and automatic detection', async t => {
  const requests = capture(t, { translations: [{text:'譯文'}] },
    [{translations:[{text:'譯文'}]}], [{translations:[{text:'譯文'}]}], {target:['譯文']})
  const options = { ...demo, source: 'auto' }
  assert.equal(await translate({ ...options, provider:'deeplpro', key:apiKey + '#glossary' }), '譯文')
  assert.equal(requests[0].url.href, 'https://api.deepl.com/v2/translate')
  assert.deepEqual(requests[0].fields, {text:[demo.text], target_lang:'ZH-HANT', glossary_id:'glossary'})
  assert.equal(requests[0].auth, 'DeepL-Auth-Key ' + apiKey)
  await translate({ ...options, provider:'microsoft', key:apiKey, region:'East Asia' })
  const ms = requests[1]
  assert.equal(ms.url.origin, 'https://api.cognitive.microsofttranslator.com')
  assert.equal(ms.url.searchParams.get('from'), null)
  assert.equal(ms.url.searchParams.get('to'), 'zh-Hant')
  assert.equal(ms.headers['Ocp-Apim-Subscription-Key'], apiKey)
  assert.equal(ms.headers['Ocp-Apim-Subscription-Region'], 'eastasia')
  assert.deepEqual(ms.fields, [{Text:demo.text}])
  await translate({ ...demo, provider:'microsoft', source:'zh-CN', key:apiKey + '#global' })
  assert.equal(requests[2].headers['Ocp-Apim-Subscription-Region'], undefined)
  assert.equal(requests[2].url.searchParams.get('from'), 'zh-Hans')
  await translate({ ...options, provider:'caiyun', key:apiKey })
  assert.equal(requests[3].url.origin, 'https://api.interpreter.caiyunai.com')
  assert.equal(requests[3].fields.trans_type, 'auto2zh-Hant')
  assert.equal(requests[3].fields.detect, true)
  assert.equal(requests[3].headers['X-Authorization'], 'token ' + apiKey)
  for (const { url, options } of requests) {
    assert.ok(!url.href.includes(apiKey))
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.method, 'POST')
  }
})

test('NiuTrans passes dictionary, translation memory and text in the POST body only', async t => {
  const requests = capture(t, { tgt_text:'例子' }, {tgt_text:'例子'})
  const args = { ...demo, provider:'niutranspro', target:'zh-CN', source:'auto' }
  assert.equal(await translate({ ...args, key:apiKey+'#dict#memory' }), '例子')
  assert.equal(requests[0].url.href, 'https://api.niutrans.com/NiuTransServer/translation')
  assert.deepEqual(requests[0].fields, { apikey:apiKey, src_text:demo.text, from:'auto', to:'zh', dictNo:'dict', memoryNo:'memory' })
  await translate({ ...args, key:apiKey+'##saved', endpoint:'http://localhost:8100/custom', target:'zh-TW' })
  assert.equal(requests[1].url.pathname, '/custom')
  assert.equal(requests[1].fields.to, 'cht')
  assert.equal(requests[1].fields.dictNo, undefined)
  assert.equal(requests[1].fields.memoryNo, 'saved')
})

test('Youdao v3 signature, optional vocabulary and domain use the original text', async t => {
  const requests = capture(t, {errorCode:'0', translation:['第一段','第二段']})
  const translated = await translate({...demo, provider:'youdaozhiyun', key:account+'#custom', domain:'medical'})
  assert.equal(translated, '第一段\n第二段')
  const { fields, url, body } = requests[0]
  assert.equal(url.href, 'https://openapi.youdao.com/api')
  assert.equal(fields.q, demo.text)
  assert.equal(fields.to, 'zh-CHT')
  assert.equal(fields.vocabId, 'custom')
  assert.equal(fields.domain, 'medical')
  assert.equal(fields.signType, 'v3')
  const input = demo.text.slice(0,10) + demo.text.length + demo.text.slice(-10)
  assert.equal(fields.sign, digest('demo-id' + input + fields.salt + fields.curtime + secret))
  assert.ok(!body.includes(secret))
})

test('Baidu standard and domain API signatures include different parameters, with line breaks retained', async t => {
  const reply = {trans_result:[{dst:'A'},{dst:'B'}]}
  const requests = capture(t, reply, reply)
  const args = { ...demo, key:account, source:'ja' }
  assert.equal(await translate({...args,provider:'baidu'}), 'A\nB')
  await translate({...args,provider:'baidufield',domain:'it'})
  for (const [i, {fields,body,url}] of requests.entries()) {
    assert.equal(url.href, 'https://fanyi-api.baidu.com/api/trans/vip/' + (i ? 'fieldtranslate' : 'translate'))
    assert.equal(fields.from, 'jp')
    assert.equal(fields.to, 'cht')
    assert.equal(fields.q, demo.text)
    assert.equal(fields.domain, i ? 'it' : undefined)
    assert.equal(fields.sign, digest('demo-id'+demo.text+fields.salt+(i ? 'it' : '')+secret, 'md5'))
    assert.ok(!body.includes(secret))
  }
})

test('Tencent TC3 signs the transmitted JSON and applies the selected region and project', async t => {
  const requests = capture(t, {Response:{TargetText:'譯文'}})
  const args = { ...demo, provider:'tencent', key:account+'##12', region:'ap-shanghai', endpoint:'https://invalid.example/' }
  assert.equal(await translate(args), '譯文')
  const {url,body,fields,headers,auth} = requests[0]
  assert.equal(url.href, 'https://tmt.tencentcloudapi.com/')
  assert.equal(headers['X-TC-Action'], 'TextTranslate')
  assert.equal(headers['X-TC-Region'], 'ap-shanghai')
  assert.deepEqual(fields, {SourceText:demo.text, Source:'en', Target:'zh-TW', ProjectId:12})
  const time = headers['X-TC-Timestamp']
  const date = new Date(Number(time)*1000).toISOString().slice(0,10)
  const scope = date+'/tmt/tc3_request'
  const canonical = 'POST\n/\n\ncontent-type:'+headers['Content-Type']+'\nhost:tmt.tencentcloudapi.com\n\ncontent-type;host\n'+digest(body)
  const key = sign(sign(sign('TC3'+secret,date),'tmt'),'tc3_request')
  const signature = sign(key, 'TC3-HMAC-SHA256\n'+time+'\n'+scope+'\n'+digest(canonical), 'hex')
  assert.equal(auth, 'TC3-HMAC-SHA256 Credential=demo-id/'+scope+', SignedHeaders=content-type;host, Signature='+signature)
})

test('Alibaba Cloud ACS3 signs request headers and form for general translation', async t => {
  const requests = capture(t, {Code:200,Data:{Translated:'譯文'}})
  assert.equal(await translate({...demo, provider:'aliyun', key:account}), '譯文')
  const { url, body, fields, headers, auth } = requests[0]
  assert.equal(url.href, 'https://mt.aliyuncs.com/')
  assert.equal(fields.SourceText, demo.text)
  assert.equal(fields.SourceLanguage, 'en')
  assert.equal(fields.TargetLanguage, 'zh-tw')
  assert.equal(headers['x-acs-content-sha256'], digest(body))
  assert.equal(headers['x-acs-action'], 'TranslateGeneral')
  const names = 'content-type;host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-signature-nonce;x-acs-version'
  const lines = names.split(';').map(name => name+':'+headers[name]).join('\n')
  const canonical = 'POST\n/\n\n'+lines+'\n\n'+names+'\n'+digest(body)
  const signature = sign(secret,'ACS3-HMAC-SHA256\n'+digest(canonical),'hex')
  assert.equal(auth,'ACS3-HMAC-SHA256 Credential=demo-id,SignedHeaders='+names+',Signature='+signature)
})

test('iFlytek signs the original JSON, preserving Unicode and bounding base64 segments', async t => {
  const packets = []
  t.mock.method(globalThis, 'fetch', async (url,{body,headers}) => {
    const data = JSON.parse(body)
    packets.push({url,data,body,headers})
    const dst = Buffer.from(data.data.text,'base64').toString('utf8')
    return Response.json({code:0,data:{result:{trans_result:{dst}}}})
  })
  const text = '📐 中文 \n Test '.repeat(500)
  assert.equal(await translate({...demo, text, provider:'xftrans', key:account+'#'+apiKey, target:'zh-CN'}),text)
  assert.ok(packets.length>1)
  for (const {url,data,body,headers} of packets) {
    assert.equal(url,'https://itrans.xfyun.cn/v2/its')
    assert.ok(data.data.text.length <= 4096)
    assert.deepEqual(data.business,{from:'en',to:'cn'})
    assert.equal(headers.Digest,'SHA-256='+digest(body,'sha256','base64'))
    const input = 'host: itrans.xfyun.cn\ndate: '+headers.Date+'\nPOST /v2/its HTTP/1.1\ndigest: '+headers.Digest
    assert.ok(headers.Authorization.endsWith('signature="'+sign(secret,input,'base64')+'"'))
  }
})

test('incomplete credentials, unsupported settings and insecure endpoint changes never send a request', async t => {
  const requests = capture(t)
  for (const provider of ['deeplpro','niutranspro','microsoft','caiyun','baidu','baidufield','youdaozhiyun','tencent','aliyun','xftrans']) {
    await assert.rejects(translate({...demo,provider,key:''}), /密钥/)
  }
  for (const provider of ['baidu','baidufield','youdaozhiyun','tencent','aliyun','xftrans']) {
    await assert.rejects(translate({...demo,provider,key:'invalid'}), /密钥/)
  }
  await assert.rejects(translate({...demo,provider:'xftrans',key:account}), /密钥/)
  await assert.rejects(translate({...demo,provider:'baidufield',key:account}), /领域/)
  await assert.rejects(translate({...demo,provider:'tencent',key:account+'##bad'}), /项目/)
  await assert.rejects(translate({...demo,provider:'caiyun',key:apiKey,target:'de'}), /语言/)
  await assert.rejects(translate({...demo,provider:'niutranspro',key:apiKey,endpoint:'http://remote.example/'}), /HTTPS/)
  await assert.rejects(translate({...demo,provider:'deeplpro',key:apiKey,endpoint:'https://example.com/?secret'}), /服务地址/)
  assert.equal(requests.length,0)
})

test('invalid provider responses cannot expose service error messages or credentials', async t => {
  const sensitive = secret + demo.text
  capture(t, {Response:{Error:{Message:sensitive}}}, {error_code:401,error_msg:sensitive},
    {errorCode:'101', message:sensitive}, {Code:400,Message:sensitive}, {target:{message:sensitive}})
  for (const provider of ['tencent','baidu','youdaozhiyun','aliyun','caiyun']) {
    await assert.rejects(translate({...demo,provider,key:provider==='caiyun'?apiKey:account}), error => {
      assert.ok(!error.message.includes(secret))
      assert.ok(!error.message.includes(demo.text))
      assert.match(error.message,/翻译|有效结果/)
      return true
    })
  }
})
