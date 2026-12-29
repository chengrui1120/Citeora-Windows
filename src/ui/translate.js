import { $, call, modal, icon, select, esc, report, notify } from './common.js'

const providers = {
  google: 'Google 翻译', mymemory: 'MyMemory', deepl: 'DeepL',
  openai: 'OpenAI 兼容服务', libre: 'LibreTranslate'
}
const defaults = {
  deepl: 'https://api-free.deepl.com/v2/translate',
  openai: 'https://api.openai.com/v1',
  libre: 'https://libretranslate.com/translate'
}
export const languages = {
  'zh-CN': '简体中文', 'zh-TW': '繁体中文', en: '英语', ja: '日语', ko: '韩语',
  de: '德语', fr: '法语', es: '西班牙语', it: '意大利语', ru: '俄语', pt: '葡萄牙语', nl: '荷兰语'
}
const limit = 20000
const lengthOf = text => Array.from(text).length
const nameOf = status => {
  const name = providers[status.provider]
  if (status.endpoint && defaults[status.provider]) {
    try { return name + ' · ' + new URL(status.endpoint).host } catch { return name }
  }
  return name
}

function languageFields(status, settings = false) {
  return `<div class="trLanguages">
    ${select('source', '原文语言', {auto:'自动检测', ...languages}, status.source || 'auto')}
    ${settings ? '' : '<button type="button" class="icon" id="trSwap" title="交换语言" aria-label="交换语言">' + icon('arrow-left-right') + '</button>'}
    ${select('target', settings ? '默认目标语言' : '目标语言', languages, status.target || 'zh-CN')}
  </div>
  <div id="trMemory" class="hint" hidden>MyMemory 不会自动识别语言。翻译前请核对“原文语言”。</div>`
}

function updateLanguages(form, provider) {
  const {source, target} = form.elements
  const manual = provider === 'mymemory'
  source.querySelector('option[value="auto"]').disabled = manual
  if (manual && source.value === 'auto') source.value = target.value === 'en' ? 'zh-CN' : 'en'
  form.querySelector('#trMemory').hidden = !manual
  const swap = form.querySelector('#trSwap')
  if (swap) swap.disabled = source.value === 'auto'
}

function validateLanguages(source, target, provider) {
  if (provider === 'mymemory' && source === 'auto') throw Error('请为 MyMemory 选择原文语言。')
  if (source === target) throw Error('请选择与原文不同的目标语言。')
}

export async function translationSettings(returnToText) {
  const status = await call('translationStatus')
  const back = typeof returnToText === 'function' ? returnToText : null
  const form = modal('翻译设置', `
    ${select('provider', '翻译服务', providers, status.provider)}
    <div class="hint" id="trServiceInfo"></div>
    <label id="trEndpoint">服务地址
      <input name="endpoint" type="url" autocomplete="off" spellcheck="false" placeholder="https://">
    </label>
    <label id="trModel">模型名称
      <input name="model" autocomplete="off" spellcheck="false" placeholder="服务商提供的模型名称">
    </label>
    <label id="trKey">API 密钥
      <input name="key" autocomplete="off" type="password" spellcheck="false">
    </label>
    <label class="check" id="trForget"><input name="forgetKey" type="checkbox">清除本机已保存的密钥</label>
    ${languageFields(status, true)}
    <div class="information"><h3>隐私与费用</h3>
      <p>保存设置不会发送原文。点击“翻译”后，所选服务会收到原文。请先确认可以将内容发给该服务，并查看收费标准和使用限制。</p>
      <p>密钥仅在这台电脑上加密保存。更换服务或地址后，如需密钥，请重新填写。</p>
    </div>`, '保存设置', async data => {
    const provider = data.get('provider')
    const source = data.get('source'), target = data.get('target')
    validateLanguages(source, target, provider)
    const endpoint = defaults[provider] ? data.get('endpoint').trim() : ''
    const model = provider === 'openai' ? data.get('model').trim() : ''
    const forgetKey = fields.forgetKey.checked
    const key = defaults[provider] && !forgetKey ? fields.key.value.trim() : ''
    const retain = !forgetKey && sameService()
    if (defaults[provider] && !endpoint) throw Error('请填写服务地址。')
    if (provider === 'openai' && !model) throw Error('请填写模型名称。')
    if ((provider === 'deepl' || (provider === 'openai' && new URL(endpoint).hostname === 'api.openai.com')) &&
      !key && !retain && !forgetKey) throw Error('请填写该服务的 API 密钥。')
    await call('translationSave', {provider, target, source, endpoint, model, key, forgetKey})
    fields.key.value = ''
    if (!form.isConnected || !$('modal').open) return false
    if (back) {
      watcher.disconnect()
      await back()
      return false
    }
    notify('已保存翻译设置')
  })
  form.classList.add('trForm')
  const fields = form.elements
  const sameService = () => status.hasKey && fields.provider.value === status.provider &&
    fields.endpoint.value.trim() === (status.endpoint || defaults[status.provider])
  const updateKey = () => {
    if (!sameService()) fields.forgetKey.checked = false
    $('trForget').hidden = !sameService()
    fields.key.value = ''
    fields.key.disabled = fields.forgetKey.checked
    fields.key.placeholder = sameService() ? '留空即可继续使用原密钥' :
      fields.provider.value === 'deepl' ? '请输入 DeepL 密钥' : '服务不要求密钥时可留空'
  }
  function updateProvider() {
    const provider = fields.provider.value
    const existing = provider === status.provider
    const endpoint = defaults[provider] || ''
    $('trServiceInfo').textContent = {
      google:'无需 API 密钥。网络不通或超出用量限制时，翻译可能失败。',
      mymemory:'无需 API 密钥。请手动选择原文语言。',
      deepl:'默认地址适用于 DeepL API Free。如使用其他套餐，请填写对应的完整翻译地址。',
      openai:'请填写 API 地址和模型名称。OpenAI 的地址是 https://api.openai.com/v1。使用本机模型时，请填写本机服务地址。',
      libre:'请填写完整的翻译地址。如果服务不要求 API 密钥，密钥栏可留空。'
    }[provider]
    $('trEndpoint').hidden = $('trKey').hidden = !endpoint
    $('trModel').hidden = provider !== 'openai'
    fields.endpoint.value = existing && status.endpoint && endpoint ? status.endpoint : endpoint
    fields.model.value = existing && status.model ? status.model : ''
    updateKey()
    updateLanguages(form, provider)
  }
  fields.provider.onchange = updateProvider
  fields.endpoint.oninput = updateKey
  fields.forgetKey.onchange = updateKey
  updateProvider()
  const dialog = $('modal')
  const closed = () => {
    if (form.isConnected && dialog.open) return
    watcher.disconnect()
    fields.key.value = ''
    if (form.isConnected && back) back().catch(report)
  }
  const watcher = new MutationObserver(closed)
  watcher.observe(dialog, { attributes: true, attributeFilter: ['open'], childList: true })
}

export async function translateDialog(text = '', context = '') {
  const status = await call('translationStatus')
  const form = modal('翻译', `
    <div class="between">
      <div class="flex grow">${icon('languages')}<b class="truncate">${esc(nameOf(status))}</b></div>
      <button type="button" id="trSettings" class="link">${icon('settings')}切换服务与设置</button>
    </div>
    ${languageFields(status)}
    <div>
      <div class="between trLabel">
        <label for="trText" class="truncate">${esc(context ? '原文 · ' + context : '原文')}</label>
        <div class="flex"><span class="hint" id="trCount"></span>
        <button type="button" class="link" id="trClear">清空</button></div>
      </div>
      <textarea id="trText" name="text" rows="5" spellcheck="false" placeholder="输入或粘贴需要翻译的文字" autofocus></textarea>
    </div>
    <div>
      <div class="between trLabel">
        <label for="trResult">译文</label>
        <button type="button" class="link" id="trCopy" disabled>${icon('copy')}复制译文</button>
      </div>
      <textarea id="trResult" rows="5" readonly placeholder="译文将显示在这里"></textarea>
    </div>
    <div class="hint">点击“翻译”才会把原文发送给 ${esc(nameOf(status))}。请勿提交不宜外传的内容。</div>`, '翻译', async () => {
      const original = sourceText.value.trim()
      if (!original) throw Error('请输入原文。')
      if (lengthOf(original) > limit) throw Error('单次最多翻译 20,000 个字符，请分段翻译。')
      validateLanguages(source.value, target.value, status.provider)
      const request = {text:original, source:source.value, target:target.value}
      output.value = ''
      output.placeholder = '正在翻译…'
      busy(true)
      try {
        const result = await call('translate', request)
        if (!result) throw Error('没有收到译文，请稍后重试或切换翻译服务。')
        output.value = result
        output.scrollTop = 0
      } finally {
        output.placeholder = '译文将显示在这里'
        busy(false)
      }
      return false
    }, {wide:true, cancel:'关闭'})
  form.classList.add('trForm')
  const {source,target} = form.elements
  const sourceText = $('trText'), output = $('trResult'), copy = $('trCopy'), swap = $('trSwap')
  const settings = $('trSettings'), clear = $('trClear'), count = $('trCount')
  sourceText.value = text || ''
  function busy(on) {
    for (const el of [source, target, sourceText, settings, clear]) el.disabled = on
    swap.disabled = on || source.value === 'auto'
    copy.disabled = on || !output.value
  }
  const reset = () => {
    output.value = ''
    const n = lengthOf(sourceText.value)
    count.textContent = n.toLocaleString('en-US') + ' / 20,000'
    count.classList.toggle('error', n > limit)
    $('formError').textContent = ''
    busy(false)
  }
  source.onchange = target.onchange = sourceText.oninput = reset
  swap.onclick = () => {
    const previous = source.value
    source.value = target.value
    target.value = previous
    if (output.value) sourceText.value = output.value
    reset()
  }
  clear.onclick = () => { sourceText.value = ''; reset(); sourceText.focus() }
  copy.onclick = async () => {
    try {
      await call('copy', output.value)
      copy.textContent = '已复制'
      setTimeout(() => { copy.textContent = '复制译文' }, 1500)
    } catch (error) { report(error) }
  }
  settings.onclick = () => translationSettings(() => translateDialog(sourceText.value, context)).catch(report)
  updateLanguages(form, status.provider)
  reset()
}
