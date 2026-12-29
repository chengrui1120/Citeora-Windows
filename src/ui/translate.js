import { $, call, modal, icon, select, options, esc, report, notify, errorText } from './common.js'
import { english } from './language.js'
import { hasMath, renderTranslation } from './translation-preview.js'

const en = () => document.documentElement.lang === 'en'
const label = (zh, english) => en() ? english : zh
const groups = [
  ['无需密钥', 'No key required', ['google','bing','mymemory','youdao','huoshanweb']],
  ['翻译平台', 'Translation APIs', ['googleapi','microsoft','deepl','deeplpro','niutranspro','caiyun',
    'youdaozhiyun','baidu','baidufield','tencent','aliyun','xftrans']],
  ['自建服务', 'Self-hosted', ['deeplx','deeplcustom','libre','mtranserver']],
  ['大语言模型', 'Language models', ['openai']]
]
const services = {
  google: {name:'Google 翻译'},
  bing: {name:'必应翻译'},
  mymemory: {name:'MyMemory', manual:true},
  youdao: {name:'有道翻译'},
  huoshanweb: {name:'火山翻译'},
  googleapi: {name:'Google Cloud Translation', key:'API Key'},
  microsoft: {name:'微软翻译', key:'API Key', region:'eastasia'},
  deepl: {name:'DeepL API Free', key:'API Key', endpoint:'https://api-free.deepl.com/v2/translate', extra:'glossary'},
  deeplpro: {name:'DeepL API Pro', key:'API Key', endpoint:'https://api.deepl.com/v2/translate', extra:'glossary'},
  niutranspro: {name:'小牛翻译', key:'API Key', endpoint:'https://api.niutrans.com/NiuTransServer/translation', extra:'dictionary'},
  caiyun: {name:'彩云小译', key:'Token'},
  youdaozhiyun: {name:'有道智云', account:'App ID', key:'App Secret', extra:'vocabulary'},
  baidu: {name:'百度通用翻译', account:'App ID', key:'API Key'},
  baidufield: {name:'百度领域翻译', account:'App ID', key:'API Key', manual:true},
  tencent: {name:'腾讯云机器翻译', account:'SecretId', key:'SecretKey', region:'ap-guangzhou', extra:'project'},
  aliyun: {name:'阿里云机器翻译', account:'AccessKeyId', key:'AccessKeySecret'},
  xftrans: {name:'讯飞机器翻译', account:'App ID', key:'API Key', secret:true, manual:true},
  deeplx: {name:'DeepLX', endpoint:'http://localhost:1188/translate', key:'Token', optional:true},
  deeplcustom: {name:'DeepL 自定义服务', endpoint:''},
  libre: {name:'LibreTranslate', endpoint:'https://libretranslate.com/translate', key:'API Key', optional:true},
  mtranserver: {name:'MTranServer', endpoint:'http://localhost:8989/translate', key:'Token', optional:true},
  openai: {name:'OpenAI 兼容服务', endpoint:'https://api.openai.com/v1', key:'API Key', optional:true}
}
export function providerName(id, useEnglish = en()) {
  const name = services[id]?.name || id
  return useEnglish ? english(name) : name
}
export const languages = {
  'zh-CN':'简体中文', 'zh-TW':'繁体中文', en:'英语', 'en-US':'英语（美国）', 'en-GB':'英语（英国）',
  ja:'日语', ko:'韩语', de:'德语', fr:'法语', ru:'俄语', es:'西班牙语', pt:'葡萄牙语',
  'pt-BR':'葡萄牙语（巴西）', it:'意大利语', ar:'阿拉伯语', hi:'印地语', th:'泰语', vi:'越南语',
  id:'印尼语', ms:'马来语', tr:'土耳其语', nl:'荷兰语', pl:'波兰语', sv:'瑞典语', da:'丹麦语',
  fi:'芬兰语', no:'挪威语', el:'希腊语', he:'希伯来语', uk:'乌克兰语', cs:'捷克语', hu:'匈牙利语', ro:'罗马尼亚语'
}
const limit = 20000
const lengthOf = text => Array.from(text).length
const profile = (status, id) => status.profiles?.[id] || (status.provider === id ? status : {})
const nameOf = (status, id) => {
  const host = profile(status, id).endpoint
  const name = providerName(id)
  if (host) {
    try { return name + ' · ' + new URL(host).host } catch { return name }
  }
  return name
}
function usable(status, id) {
  const service = services[id], saved = profile(status, id)
  if (!service || (service.key && !service.optional && !saved.hasKey)) return false
  if ('endpoint' in service && !saved.endpoint) return false
  if (id === 'openai') return !!saved.model && (saved.hasKey || new URL(saved.endpoint).hostname !== 'api.openai.com')
  return true
}
function providerOptions(status, current, quick = false) {
  const pinned = quick ? [status.provider,...(status.fallbacks || [])].filter(id => id === current || usable(status,id)) : []
  const group = (title, ids) => {
    const names = Object.fromEntries(ids.map(id => [id,providerName(id)]))
    return ids.length ? `<optgroup label="${esc(title)}">${options(names,current)}</optgroup>` : ''
  }
  return group(label('默认与备选','Default and alternatives'),pinned) +
    groups.map(([zh,english,ids]) => group(label(zh,english),ids.filter(id =>
      !quick || (!pinned.includes(id) && usable(status,id))))).join('')
}

function languageFields(status, settings = false) {
  return `<div class="trLanguages">
    ${select('source', '原文语言', {auto:'自动检测', ...languages}, status.source || 'auto')}
    ${settings ? '' : '<button type="button" class="icon" id="trSwap" title="交换语言" aria-label="交换语言">' + icon('arrow-left-right') + '</button>'}
    ${select('target', settings ? '默认目标语言' : '目标语言', languages, status.target || 'zh-CN')}
  </div>
  <div id="trMemory" class="hint" hidden></div>`
}
const supported = (provider, code, source = false) => {
  if (provider === 'xftrans') return code !== 'zh-TW'
  if (provider === 'caiyun') {
    const main = code.split('-')[0]
    return ['zh','en','ja','ko'].includes(main) || (source && ['de','es','fr','it','pt','ru','tr','vi'].includes(main))
  }
  return true
}
function bindLanguages(form) {
  const {source, target} = form.elements
  // Keep explicit choices when a service temporarily requires another language.
  let from = source.value, to = target.value
  source.addEventListener('change',()=>{ from = source.value })
  target.addEventListener('change',()=>{ to = target.value })
  return (provider, swapped = false) => {
    if (swapped) { from = source.value; to = target.value }
    const manual = services[provider].manual
    for (const field of [source,target]) {
      for (const option of field.options) option.disabled = option.value === 'auto' ? !!manual :
        !supported(provider, option.value, field === source)
    }
    source.value = from
    target.value = supported(provider,to) ? to : from.startsWith('zh') ? 'en' : 'zh-CN'
    if (source.selectedOptions[0]?.disabled) source.value = manual ? (target.value.startsWith('en') ? 'zh-CN' : 'en') : 'auto'
    const hint = form.querySelector('#trMemory')
    hint.hidden = !manual
    hint.textContent = manual ? '此服务需手动选择原文语言，请先核对。' : ''
  }
}
function validateLanguages(source, target, provider) {
  if (services[provider].manual && source === 'auto') throw Error('此服务需手动选择原文语言，请先核对。')
  if (source === target) throw Error('请选择与原文不同的目标语言。')
  if (provider === 'caiyun' && source !== 'auto' && ![source,target].some(v => v.startsWith('zh'))) {
    throw Error('彩云小译的原文或译文需设为中文。')
  }
}
function hintFor(id) {
  if (id === 'openai') return '请填写 API 地址和模型名称。使用本地模型时，填写本机服务地址。'
  if (id === 'baidufield') return '请填写已开通的领域代码。'
  if (id === 'microsoft') return '使用区域资源时，请填写与密钥对应的地区。'
  if (id === 'tencent') return '默认使用广州地区，项目编号默认为 0。'
  if (id === 'caiyun') return '支持中文与英语、日语、韩语互译，其他可选语言可译为中文。'
  if (id === 'deeplcustom') return '请填写兼容 DeepL 的完整翻译地址。'
  if (services[id].optional) return '请填写完整的翻译地址。如果服务不要求 API 密钥，密钥栏可留空。'
  if (services[id].key) return '请填写该服务提供的凭据。'
  return '无需 API 密钥。网络不通或超出用量限制时，翻译可能失败。'
}

// A profile never contains plaintext credentials. Fields are cleared when the
// destination changes and a multi-part credential is replaced as a single unit.
function credentialFields(service) {
  const field = (name, title) => `<label>${esc(title)}<input name="${name}" type="password" autocomplete="off" spellcheck="false"></label>`
  if (!service.key) return ''
  const extra = {project:'项目编号（可选）', vocabulary:'术语表编号（可选）', glossary:'术语表编号（可选）', dictionary:'词典编号（可选）'}
  return (service.account ? field('account',service.account) : '') +
    (service.secret ? field('secret','API Secret') : '') +
    field('key',service.key === 'API Key' ? 'API 密钥' : service.key) +
    (service.extra ? field('extra',extra[service.extra]) : '') +
    (service.extra === 'dictionary' ? field('memory','记忆库编号（可选）') : '')
}
function readCredential(fields, service) {
  if (!service.key || fields.forgetKey.checked) return ''
  const parts = [fields.account,fields.secret,fields.key].filter(Boolean).map(field=>field.value.trim())
  const extra = fields.extra?.value.trim() || '', memory = fields.memory?.value.trim() || ''
  if (!extra && !memory && parts.every(v=>!v)) return ''
  if (parts.some(v=>!v)) throw Error('请完整填写此服务的凭据。')
  if ((service.account || service.extra) && [...parts,extra,memory].some(v=>v.includes('#'))) {
    throw Error('请将各项凭据分别填入对应的输入框。')
  }
  if (extra || memory) {
    if (service.extra === 'project') parts.push('')
    parts.push(extra)
    if (memory) parts.push(memory)
  }
  return parts.join('#')
}

export async function translationSettings(returnToText, chosen) {
  const status = await call('translationStatus')
  const back = typeof returnToText === 'function' ? returnToText : null
  const current = chosen || status.provider
  const available = Object.keys(services).filter(id=>usable(status,id))
  const alternatives = {'':'不使用',...Object.fromEntries(available.map(id=>[id,providerName(id)]))}
  const form = modal('翻译设置', `
    <div class="trToolbar">
      <label class="grow">默认翻译服务<select name="provider">${providerOptions(status,current)}</select></label>
      <button type="button" id="trTest" class="outline">${icon('play')}测试翻译</button>
    </div>
    <div class="hint" id="trServiceInfo"></div>
    <div class="hint trProbeHint">测试仅发送 “Hello, world!” 到所选服务。</div>
    <div id="trTestResult" role="status" translate="no" hidden></div>
    <label id="trEndpoint" hidden>服务地址
      <input name="endpoint" type="url" autocomplete="off" spellcheck="false" placeholder="https://">
    </label>
    <label id="trModel" hidden>模型名称
      <input name="model" autocomplete="off" spellcheck="false" placeholder="服务商提供的模型名称">
    </label>
    <div class="grid" id="trKey" hidden></div>
    <label class="check" id="trForget" hidden><input name="forgetKey" type="checkbox">清除此服务在本机保存的密钥</label>
    <label id="trRegion" hidden>服务地区（可选）<input name="region" autocomplete="off" spellcheck="false"></label>
    <label id="trDomain" hidden><span></span><input name="domain" autocomplete="off" spellcheck="false"></label>
    <label id="trScript" hidden>中文语言格式<select name="script">${options({script:'区分简体和繁体', '':'旧版通用中文'},'script')}</select></label>
    ${languageFields(status, true)}
    <div class="grid trAlternatives">
      ${select('fallback1','备选服务 1',alternatives,status.fallbacks?.[0] || '')}
      ${select('fallback2','备选服务 2',alternatives,status.fallbacks?.[1] || '')}
    </div>
    <div class="hint">备选服务会排在翻译列表前面，需手动切换。</div>
    <section class="information trPdf">
      <label class="check"><input name="pdfAuto" type="checkbox">自动翻译 PDF 选中文字</label>
      <div class="hint" id="trAutoInfo"></div>
      <div id="trAutoOptions" class="grid" hidden>
        <label>选中后等待（毫秒）<input name="pdfDelay" type="number" min="300" max="3000" required value="${esc(status.pdfDelay ?? 800)}"></label>
        <label>最少字符数<input name="pdfMin" type="number" min="1" max="100" required value="${esc(status.pdfMin ?? 3)}"></label>
        <label class="check full"><input name="pdfWords" type="checkbox" ${status.pdfWords === false ? '' : 'checked'}>翻译单个单词</label>
        <div class="hint full">超过 3,000 个字符的选区请手动翻译。</div>
      </div>
    </section>
    <div class="hint">密钥按服务分别加密保存在本机。更改地址后需重新填写密钥。请核对服务费用，勿发送敏感内容。</div>`, '保存设置', async () => {
      const config = readConfig()
      const fallbacks = [...new Set([f.fallback1.value,f.fallback2.value].filter(id=>id && id!==config.provider))]
      await call('translationSave', {...config, fallbacks, pdfAuto:f.pdfAuto.checked,
        pdfDelay:Number(f.pdfDelay.value) || 800, pdfMin:Number(f.pdfMin.value) || 3, pdfWords:f.pdfWords.checked})
      clearSecrets()
      if (!active()) return false
      if (back) {
        watcher.disconnect()
        await back(true)
        return false
      }
      notify('已保存翻译设置')
    }, {wide:true})
  form.classList.add('trForm','trConfig')
  const f = form.elements, dialog = $('modal')
  const updateLanguages = bindLanguages(form)
  const active = () => form.isConnected && dialog.open
  const keys = $('trKey'), test = $('trTest'), result = $('trTestResult')
  const clearSecrets = () => { for (const el of keys.querySelectorAll('input')) el.value = '' }
  const hasSaved = () => {
    const id = f.provider.value, saved = profile(status,id)
    return saved.hasKey && f.endpoint.value.trim() === (saved.endpoint || services[id].endpoint || '')
  }
  function readConfig(testing = false) {
    const provider = f.provider.value, service = services[provider]
    const source = f.source.value, target = f.target.value
    if (!testing) validateLanguages(source,target,provider)
    const endpoint = f.endpoint.value.trim(), model = f.model.value.trim()
    const region = f.region.value.trim(), domain = provider === 'mtranserver' ? f.script.value : f.domain.value.trim()
    if ('endpoint' in service && !endpoint) throw Error('请填写服务地址。')
    if (endpoint) {
      let url
      try { url = new URL(endpoint) } catch { throw Error('请填写完整的服务地址。') }
      if (url.username || url.password || url.search || url.hash) throw Error('服务地址中请勿填写账号、密码或密钥。')
    }
    if (provider === 'openai' && !model) throw Error('请填写模型名称。')
    if (provider === 'baidufield' && !domain) throw Error('请填写已开通的领域代码。')
    const forgetKey = f.forgetKey.checked
    const key = readCredential(f,service)
    const required = service.key && (!service.optional || (provider === 'openai' && new URL(endpoint).hostname === 'api.openai.com'))
    if (required && !key && (forgetKey ? testing : !hasSaved())) throw Error('请填写该服务的 API 密钥。')
    return {provider, source, target, endpoint, model, region, domain, key, forgetKey}
  }
  function updateKeys() {
    const service = services[f.provider.value]
    const saved = hasSaved()
    if (!saved) f.forgetKey.checked = false
    $('trForget').hidden = !saved
    clearSecrets()
    for (const el of keys.querySelectorAll('input')) {
      el.disabled = f.forgetKey.checked
      el.placeholder = saved ? '留空即可继续使用原密钥' : (el===f.key && service.optional ? '服务不要求密钥时可留空' : '')
    }
  }
  function updateAuto() {
    f.pdfAuto.disabled = f.forgetKey.checked
    const enabled = f.pdfAuto.checked
    f.pdfDelay.disabled = f.pdfMin.disabled = !enabled
    $('trAutoOptions').hidden = !enabled
    const id = f.provider.value
    let target = providerName(id)
    if (f.endpoint.value.trim()) {
      try { target += ' · ' + new URL(f.endpoint.value.trim()).host } catch { /* Validate on submission. */ }
    }
    $('trAutoInfo').textContent = label('开启后，PDF 中选中的文字会自动发送给 ','When enabled, selected PDF text is automatically sent to ') + target + label('。','.')
  }
  function resetAuto() { f.pdfAuto.checked = false; updateAuto() }
  function updateFallbacks() {
    const choices = [f.fallback1,f.fallback2]
    for (const el of choices) {
      if (el.value === f.provider.value) el.value = ''
      for (const option of el.options) option.disabled = !!option.value && (option.value === f.provider.value ||
        choices.some(other=>other!==el && option.value===other.value))
    }
  }
  function updateProvider() {
    const id = f.provider.value, service = services[id], saved = profile(status,id)
    $('trServiceInfo').textContent = hintFor(id)
    $('trEndpoint').hidden = !('endpoint' in service)
    $('trModel').hidden = id !== 'openai'
    $('trRegion').hidden = !service.region
    $('trScript').hidden = id !== 'mtranserver'
    $('trDomain').hidden = !['baidufield','youdaozhiyun'].includes(id)
    $('trDomain').querySelector('span').textContent = id === 'baidufield' ? '领域代码' : '领域代码（可选）'
    f.endpoint.value = 'endpoint' in service ? saved.endpoint || service.endpoint : ''
    f.model.value = id === 'openai' ? saved.model || '' : ''
    f.region.value = service.region ? saved.region || '' : ''
    f.region.placeholder = service.region || ''
    f.domain.value = $('trDomain').hidden ? '' : saved.domain || ''
    f.script.value = saved.domain ?? 'script'
    clearSecrets()
    keys.innerHTML = credentialFields(service)
    keys.hidden = !service.key
    f.forgetKey.checked = false
    updateKeys()
    updateLanguages(id)
    updateFallbacks()
    resetAuto()
  }
  f.provider.onchange = updateProvider
  f.endpoint.oninput = f.forgetKey.onchange = () => { updateKeys(); resetAuto() }
  keys.oninput = f.model.oninput = f.region.oninput = resetAuto
  f.pdfAuto.onchange = updateAuto
  f.fallback1.onchange = f.fallback2.onchange = updateFallbacks
  updateProvider()
  f.pdfAuto.checked = current === status.provider && !!status.pdfAuto
  updateAuto()
  let revision = 0
  form.oninput = () => { revision++; result.hidden = true; $('formError').textContent = '' }
  test.onclick = async () => {
    const request = ++revision
    test.disabled = true
    result.hidden = false
    result.className = 'hint'
    result.textContent = label('正在测试…','Testing…')
    try {
      const translated = await call('translationTest',readConfig(true))
      if (active() && request === revision) result.textContent = translated
    } catch (error) {
      if (active() && request === revision) {
        result.className = 'error'
        const message = errorText(error)
        result.textContent = en() ? english(message) : message
      }
    } finally { test.disabled = false }
  }
  const watcher = new MutationObserver(() => {
    if (active()) return
    watcher.disconnect()
    clearSecrets()
    if (form.isConnected && back) back(false).catch(report)
  })
  watcher.observe(dialog, {attributes:true,attributeFilter:['open'],childList:true})
}

export async function translateDialog(text = '', context = '', previous = null) {
  const status = await call('translationStatus')
  const current = previous?.provider || status.provider
  const form = modal('翻译', `
    <div class="trToolbar">
      <label class="grow">本次翻译服务<select name="provider">${providerOptions(status,current,true)}</select></label>
      <button type="button" id="trSettings" class="link">${icon('settings')}翻译设置</button>
    </div>
    ${languageFields(previous || status)}
    <div>
      <div class="between trLabel">
        <label for="trText" id="trSourceLabel" class="truncate">${esc(context ? '原文 · ' + context : '原文')}</label>
        <div class="flex"><span class="hint" id="trCount"></span>
        <button type="button" class="link" id="trEdit" hidden>编辑原文</button>
        <button type="button" class="link" id="trClear">清空</button></div>
      </div>
      <div id="trSourcePreview" class="trPreview" translate="no" dir="auto" tabindex="0" role="region" aria-labelledby="trSourceLabel" hidden></div>
      <textarea id="trText" name="text" rows="5" spellcheck="false" placeholder="输入或粘贴需要翻译的文字" autofocus></textarea>
    </div>
    <div>
      <div class="between trLabel">
        <label for="trResult" id="trResultLabel">译文</label>
        <div class="flex">
          <button type="button" class="link" id="trShowLatex" hidden>LaTeX</button>
          <button type="button" class="link" id="trCopy" disabled>${icon('copy')}复制译文</button>
        </div>
      </div>
      <div id="trResultPreview" class="trPreview" translate="no" dir="auto" tabindex="0" role="region" aria-labelledby="trResultLabel" hidden></div>
      <textarea id="trResult" rows="5" readonly placeholder="译文将显示在这里"></textarea>
    </div>
    <div id="trDestination" class="hint"></div>`, '翻译', async () => {
      const original = sourceText.value.trim()
      if (!original) throw Error('请输入原文。')
      if (lengthOf(original) > limit) throw Error('单次最多翻译 20,000 个字符，请分段翻译。')
      validateLanguages(source.value, target.value, provider.value)
      if (!usable(status,provider.value)) throw Error('请先在翻译设置中配置此服务。')
      const request = {provider:provider.value, text:original, source:source.value, target:target.value}
      if (!edit.hidden && !sourceText.hidden) showSource(true)
      setOutput('')
      output.placeholder = '正在翻译…'
      busy(true)
      try {
        const result = await call('translate', request)
        if (!result) throw Error('没有收到译文，请稍后重试或切换翻译服务。')
        if (form.isConnected) setOutput(result)
      } finally {
        output.placeholder = '译文将显示在这里'
        busy(false)
      }
      return false
    }, {wide:true, cancel:'关闭'})
  form.classList.add('trForm')
  const {provider,source,target} = form.elements
  const updateLanguages = bindLanguages(form)
  const sourceText = $('trText'), output = $('trResult'), copy = $('trCopy'), swap = $('trSwap')
  const settings = $('trSettings'), clear = $('trClear'), count = $('trCount')
  const edit = $('trEdit'), latex = $('trShowLatex')
  const sourcePreview = $('trSourcePreview'), resultPreview = $('trResultPreview')
  sourceText.value = text || ''
  function updateDestination() {
    const name = nameOf(status,provider.value)
    $('trDestination').textContent = edit.hidden
      ? '点击“翻译”才会把原文发送给 ' + name + '。请勿提交不宜外传的内容。'
      : label('点击“翻译”后，' + name + ' 会收到正文和公式位置编号。已识别的公式保留在本机。',
        'Clicking Translate sends text and formula markers to ' + name + '. Recognized formulas stay on this device.')
  }
  function showSource(render) {
    const hide = !hasMath(sourceText.value)
    if (edit.hidden !== hide) {
      edit.hidden = hide
      updateDestination()
    }
    sourceText.hidden = render && !edit.hidden
    sourcePreview.hidden = !sourceText.hidden
    edit.textContent = sourceText.hidden ? '编辑原文' : '预览公式'
    if (sourceText.hidden) renderTranslation(sourcePreview, sourceText.value)
    else sourcePreview.replaceChildren()
  }
  function showResult(render) {
    output.hidden = render && !latex.hidden
    resultPreview.hidden = !output.hidden
    latex.textContent = output.hidden ? 'LaTeX' : '预览公式'
  }
  function setOutput(value) {
    output.value = value
    output.scrollTop = 0
    latex.hidden = !hasMath(value)
    if (latex.hidden) resultPreview.replaceChildren()
    else renderTranslation(resultPreview, value)
    showResult(true)
  }
  edit.onclick = () => {
    showSource(!sourceText.hidden)
    if (!sourceText.hidden) sourceText.focus()
  }
  latex.onclick = () => showResult(!output.hidden)
  function busy(on) {
    for (const el of [provider, source, target, sourceText, settings, clear, edit]) el.disabled = on
    swap.disabled = on || source.value === 'auto' || !supported(provider.value,source.value)
    copy.disabled = on || !output.value
  }
  const reset = () => {
    setOutput('')
    const n = lengthOf(sourceText.value)
    count.textContent = n.toLocaleString('en-US') + ' / 20,000'
    count.classList.toggle('error', n > limit)
    $('formError').textContent = ''
    busy(false)
  }
  source.onchange = target.onchange = reset
  sourceText.oninput = () => { showSource(false); reset() }
  swap.onclick = () => {
    const previous = source.value
    source.value = target.value
    target.value = previous
    if (output.value) { sourceText.value = output.value; showSource(true) }
    updateLanguages(provider.value,true)
    reset()
  }
  clear.onclick = () => { sourceText.value = ''; showSource(false); reset(); sourceText.focus() }
  copy.onclick = async () => {
    try {
      await call('copy', output.value)
      copy.textContent = '已复制'
      setTimeout(() => { copy.textContent = '复制译文' }, 1500)
    } catch (error) { report(error) }
  }
  settings.onclick = () => {
    const previous = {provider:provider.value,source:source.value,target:target.value,output:output.value}
    translationSettings(saved => translateDialog(sourceText.value,context,saved ? null : previous),provider.value).catch(report)
  }
  provider.onchange = () => {
    updateLanguages(provider.value)
    updateDestination()
    reset()
  }
  provider.onchange()
  showSource(true)
  if (previous?.output) { setOutput(previous.output); busy(false) }
}
