import { $, call, esc, icon, icons, modal, notify, errorText } from './common.js'
import { aiContext } from './ai-context.js'

const DEFAULT_API = 'https://api.openai.com/v1'
const english = () => document.documentElement.lang === 'en'
const englishTasks = {
  brief: 'Summarize each paper’s question, methods and principal findings in English in at most 75 words. Indicate any information missing from the supplied material.',
  summary: 'In English, summarize the background, research questions, methods, data, findings, contributions and limitations. Cite the source numbers and include page numbers where available.',
  ask: '',
  compare: 'Compare methods, evidence, findings and limitations across the supplied papers. Write a thematic review in English, identify agreements, differences and research gaps, and cite sources by number.',
  map: 'Create a mind map in English covering the research questions, methods, evidence, findings and limitations. Include source numbers.'
}
const tasks = {
  brief: ['摘要提炼', 'align-left', '用中文提炼每篇文献的核心问题、研究方法和主要发现，每篇不超过 150 字。仅依据所给材料，信息缺失时明确指出。'],
  summary: ['文献总结', 'file-text', '请用中文总结研究背景、核心问题、方法与数据、主要结果、贡献和局限。按主题分段，标出相关文献编号，有明确页码时附上页码。'],
  ask: ['文献问答', 'message-circle-question', ''],
  compare: ['对比综述', 'columns-2', '围绕共同的研究问题，按主题比较各篇文献的方法、证据、结论与局限，归纳共识、分歧和可继续研究的问题。用中文作答并标注文献编号。'],
  map: ['思维导图', 'network', '请用中文生成思维导图，概括研究问题、方法、证据、主要发现与局限，并标明文献编号。']
}

// Display previous built-in prompts in their shorter form without rewriting saved history.
const oldMapPrompts = new Map([
  ['请用中文绘制思维导图。只输出 Markdown 无序列表，第一行是唯一的中心主题，下一级每行缩进两个空格，每个节点以短横线和空格开始。分支应覆盖研究问题、方法、证据、主要发现与局限，节点保持简短，保留文献编号。不使用代码块。', tasks.map[2]],
  ['Create an English mind map using a nested Markdown bullet list only. Begin with one root topic. Indent two spaces per level, using a dash and space for each node. Cover questions, methods, evidence, findings and limitations with brief labels and source numbers. Do not use code fences.', englishTasks.map]
])

function settingsBody() {
  return `<div class="aiSettings">
    <div class="information"><h3>OpenAI 兼容服务</h3>
      <p>请填写服务商提供的地址和模型名称。在线服务请使用 HTTPS 地址。使用本机模型时，请填写本机服务地址。</p>
    </div>
    <label>服务地址<input name="endpoint" type="url" autocomplete="off" spellcheck="false" placeholder="${DEFAULT_API}"></label>
    <label>模型名称<input name="model" autocomplete="off" spellcheck="false" maxlength="256" placeholder="服务商提供的模型名称"></label>
    <label>API 密钥<input type="password" name="key" autocomplete="new-password" spellcheck="false"></label>
    <label class="check" data-ai-forget><input type="checkbox" name="forgetKey">清除已保存的密钥</label>
    <div class="hint" data-ai-keyhint></div>
    <div class="hint">请先确认服务地址可信。设置只保存在这台电脑上，保存时不会发送文献或向 AI 提问。</div>
  </div>`
}

function bindSettings(root, saved) {
  const get = name => root.querySelector('[name="' + name + '"]')
  const endpoint = get('endpoint'), model = get('model'), key = get('key'), forget = get('forgetKey')
  endpoint.value = saved.endpoint || DEFAULT_API
  model.value = saved.model || ''
  key.value = ''
  forget.checked = false
  function update() {
    const same = saved.hasKey && (endpoint.value.trim() || DEFAULT_API) === saved.endpoint
    root.querySelector('[data-ai-forget]').hidden = !same
    if (!same) forget.checked = false
    if (forget.checked) key.value = ''
    key.disabled = forget.checked
    key.placeholder = same ? '留空即可继续使用原密钥' : '服务不要求密钥时可留空'
    root.querySelector('[data-ai-keyhint]').textContent = !same && saved.hasKey
      ? '保存新地址后，这台电脑上的旧密钥会被清除。如果新服务需要密钥，请重新填写。'
      : '密钥由 Windows 在本机加密保存，不随文献同步。'
  }
  endpoint.oninput = forget.onchange = update
  update()
  return async () => {
    const config = { endpoint: endpoint.value.trim() || DEFAULT_API, model: model.value.trim(),
      key: key.value.trim(), forgetKey: forget.checked }
    await call('aiSave', config)
    key.value = ''
  }
}

export async function aiSettings() {
  const saved = await call('aiStatus')
  const form = modal('AI 助手设置', settingsBody(), '保存', async () => {
    await save()
    notify('AI 助手设置已保存')
  })
  const save = bindSettings(form, saved)
  $('modal').addEventListener('close', () => { form.querySelector('[name="key"]').value = '' }, { once: true })
}

function renderTree(root, text) {
  // Model responses and imported history are untrusted text. Only create native
  // details, summary and span nodes, without parsing HTML, links or scriptable Markdown.
  const entries = [], stack = []
  let heading = -1
  for (const line of text.split('\n')) {
    if (!line.trim() || /^\s*```/.test(line)) continue
    const h = line.match(/^\s*(#{1,6})\s+(.+)/)
    const indent = line.match(/^\s*/)[0].replaceAll('\t', '  ').length
    if (h) heading = h[1].length - 1
    const level = h ? heading : Math.min(8, heading + 1 + Math.floor(indent / 2))
    const label = (h ? h[2] : line.trim().replace(/^(?:[-+*•]|\d+[.)、])\s*/, '')).replaceAll('**', '').trim()
    if (!label) continue
    const item = { label, level, children: [] }
    while (stack.length && stack.at(-1).level >= level) stack.pop()
    const parent = stack.at(-1)
    if (parent) parent.children.push(item)
    stack.push(item)
    entries.push(item)
    if (entries.length === 800) break
  }
  function branch(item) {
    const composite = !!item.children.length
    const node = document.createElement(composite ? 'details' : 'div')
    const label = document.createElement(composite ? 'summary' : 'span')
    label.textContent = item.label
    node.className = 'aiBranch'
    node.append(label)
    if (composite) {
      node.open = item.level < 3
      const children = document.createElement('div')
      children.className = 'aiChildren'
      children.append(...item.children.map(branch))
      node.append(children)
    }
    return node
  }
  root.replaceChildren()
  if (!entries.length) { root.textContent = text; return }
  // Render only the top-level items, including outlines that vary in indentation.
  const nested = new Set(entries.flatMap(node => node.children))
  root.append(...entries.filter(entry => !nested.has(entry)).map(branch))
  if (entries.length === 800) {
    const message = document.createElement('p')
    message.textContent = '导图最多显示 800 个节点。点击“查看文字答复”可阅读完整答复。'
    root.append(message)
  }
}

function histories(items) {
  const result = []
  const known = new Map()
  for (const item of items) {
    for (const entry of item.aiHistory || []) {
      if (typeof entry?.prompt !== 'string' || typeof entry?.answer !== 'string') continue
      const stamp = Number(entry.time) || 0
      const key = entry.prompt + '\0' + entry.answer
      const seen = known.get(key)
      // A multi-paper request is recorded separately on each selected item.
      if (seen && seen.id !== item.id && Math.abs(seen.stamp - stamp) < 1000) continue
      known.set(key, { id: item.id, stamp })
      result.push({ ...entry, prompt: oldMapPrompts.get(entry.prompt) || entry.prompt, time: stamp })
    }
  }
  return result.sort((a,b) => b.time - a.time)
}

function assistantBody(items) {
  const hasPdf = items.some(item => item.hasPrimaryAttachment)
  const heading = items.length > 1 ? (english() ? items.length + ' papers selected' : '已选 ' + items.length + ' 篇文献') : items[0].title
  return `<div id="aiWorkspace">
    <div class="flex aiSource">
      ${icon('library')}<h3 class="truncate grow" title="${esc(heading)}">${esc(heading)}</h3>
      <select id="aiScope" aria-label="发送材料"><option value="abstract">书目信息与摘要</option>
        <option value="full" ${hasPdf ? '' : 'disabled'}>PDF 正文</option>
      </select>
      <select id="aiHistory" aria-label="提问历史"></select>
      <button type="button" id="aiConfigure" class="icon" title="AI 助手设置" aria-label="AI 助手设置">${icon('settings')}</button>
    </div>
    <div class="aiTasks flex" aria-label="选择任务">
      ${Object.entries(tasks).map(([key, [label, symbol]]) => {
        const disabled = key === 'compare' && items.length < 2
        return `<button type="button" data-ai-task="${key}" ${disabled ? 'disabled title="请先选中两篇或更多文献"' : ''}>${icon(symbol)}${label}</button>`
      }).join('')}
    </div>
    <div class="aiQuestion">
      <textarea id="aiPrompt" rows="3" maxlength="4000" aria-label="问题或要求" placeholder="输入关于所选文献的问题，例如作者如何验证主要结论？"></textarea>
      <div class="flex aiPreviewBar">
        <button type="button" class="link" id="aiPreview">${icon('file-search')}预览材料</button>
        <span class="hint grow" id="aiContextState" role="status"></span>
      </div>
    </div>
    <section class="aiAnswer">
      <div class="flex aiAnswerBar">
        <h3 id="aiResultTitle">答复</h3>
        <span class="hint truncate grow" id="aiResultInfo"></span>
        <button type="button" class="link" id="aiExpand" hidden>展开全部</button>
        <button type="button" class="link" id="aiSwitch" hidden>查看文字答复</button>
        <button type="button" class="link" id="aiCopy" disabled>${icon('copy')}复制结果</button>
      </div>
      <div class="selectable" id="aiOutput" tabindex="0" aria-live="polite"></div>
    </section>
    <div class="hint aiDisclosure" id="aiDisclosure"></div>
  </div>
  <div id="aiInline" hidden>${settingsBody()}</div>`
}

export async function assistantDialog(items, refresh) {
  if (!Array.isArray(items)) items = [items]
  items = items.filter(it => it?.id)
  if (!items.length) { notify('请先选择文献'); return }
  let saved = await call('aiStatus')
  const form = modal('AI 文献助手', assistantBody(items), null, null, { wide: true, cancel: '关闭' })
  form.classList.add('aiForm')
  const by = id => form.querySelector('#ai' + id)
  const active = () => form.isConnected && $('modal').open
  const footer = form.querySelector('footer')
  footer.insertAdjacentHTML('beforeend', `<button type="button" id="aiBack" hidden>返回</button>
    <button type="button" id="aiStore" class="primary" hidden>保存设置</button>
    <button type="button" id="aiSend" class="primary">${icon('send')}发送</button>`)
  const model = document.createElement('span')
  model.className = 'aiModel hint truncate'
  footer.prepend(model)
  icons()

  const output = by('Output'), prompt = by('Prompt'), send = by('Send'), scope = by('Scope')
  const history = by('History'), preview = by('Preview'), warning = form.querySelector('#formError')
  const tasksBar = [...form.querySelectorAll('[data-ai-task]')]
  const entries = histories(items)
  let selected = '', result = null, material, busy = false, serial = 0, tree = false, inspecting = false
  let save, needsConfiguration = false
  const availability = () => {
    let host = ''
    try { host = new URL(saved.endpoint || DEFAULT_API).hostname } catch { /* Settings will report invalid addresses. */ }
    needsConfiguration = !saved.model || !host || (host === 'api.openai.com' && !saved.hasKey)
    model.textContent = needsConfiguration ? '请先完成 AI 助手设置' : saved.model + ' · ' + host
    model.title = model.textContent
    by('Disclosure').textContent = '仅点击发送后，问题与预览材料才会发往 ' + (host || '已设置的服务') +
      '，可能产生费用。答复保存在所选文献的历史中，请核对原文。'
    for (const button of tasksBar) button.disabled = busy || (button.dataset.aiTask === 'compare' && items.length < 2)
    scope.disabled = prompt.disabled = by('Configure').disabled = busy
    history.disabled = busy || !entries.length
    preview.disabled = busy || !material
    send.disabled = busy || (!needsConfiguration && (!material || !prompt.value.trim()))
    send.textContent = busy ? '生成中…' : needsConfiguration ? (english() ? 'Set up AI' : '设置 AI 助手') : '发送'
    send.title = needsConfiguration ? '保存 AI 助手设置后，再点击“发送”' : (english() ? 'Send your question and selected materials' : '发送问题与所选材料')
  }
  function reloadHistory() {
    history.replaceChildren(new Option('历史记录（' + entries.length + '）', ''))
    entries.forEach((entry, index) => {
      const time = entry.time ? new Date(entry.time).toLocaleString(english() ? 'en' : 'zh-CN', { hour12: false }) + ' · ' : ''
      history.add(new Option(time + entry.prompt.slice(0, 50), String(index)))
    })
  }
  function draw() {
    by('ResultTitle').textContent = inspecting ? '将发送的材料' : result ? 'AI 答复' : '答复'
    by('ResultInfo').textContent = inspecting ? '材料限 60,000 个字符，按篇数平分' : result?.model || ''
    by('Copy').disabled = !result || inspecting
    by('Switch').hidden = inspecting || !result
    by('Switch').textContent = tree ? '查看文字答复' : '查看导图'
    preview.textContent = inspecting ? '返回答复' : '预览材料'
    output.classList.toggle('aiWaiting', !result && !inspecting)
    output.classList.toggle('aiTree', !!result && tree && !inspecting)
    if (inspecting) output.textContent = material?.text || ''
    else if (!result) output.textContent = busy ? '正在等待模型答复…' : '在上方输入或修改问题。发送前，点击“预览材料”查看 AI 会收到哪些内容。'
    else if (tree) renderTree(output, result.answer)
    else output.textContent = result.answer
    output.scrollTop = 0
    updateExpand()
  }
  function updateExpand() {
    by('Expand').hidden = !output.querySelector('details')
    by('Expand').textContent = output.querySelector('details:not([open])') ? '展开全部' : '收起全部'
  }
  output.addEventListener('toggle', updateExpand, true)
  async function prepare() {
    const id = ++serial
    const current = () => active() && id === serial
    material = null
    inspecting = false
    const state = by('ContextState')
    state.classList.remove('aiNotice')
    state.textContent = '正在本机整理文献…'
    availability()
    draw()
    try {
      const value = await aiContext(items, scope.value, current, msg => { if (current()) state.textContent = msg })
      if (!current() || !value) return
      material = value
      state.textContent = [value.count + (english() ? ' characters' : ' 字'), value.note].filter(Boolean).join(' · ')
      state.classList.toggle('aiNotice', value.warning)
    } catch (error) { if (current()) state.textContent = errorText(error) }
    if (current()) availability()
  }
  function choose(key, value = english() ? englishTasks[key] : tasks[key][2]) {
    selected = key
    prompt.value = value
    for (const item of tasksBar) item.setAttribute('aria-pressed', item.dataset.aiTask === selected)
    availability()
  }

  function settings(on) {
    warning.textContent = ''
    by('Workspace').hidden = on
    by('Inline').hidden = !on
    send.hidden = model.hidden = on
    by('Back').hidden = by('Store').hidden = !on
    form.querySelector('h2').textContent = on ? 'AI 助手设置' : 'AI 文献助手'
    if (on) save = bindSettings(by('Inline'), saved)
    else by('Inline').querySelector('[name="key"]').value = ''
  }
  by('Configure').onclick = () => settings(true)
  by('Back').onclick = () => settings(false)
  by('Store').onclick = async () => {
    const button = by('Store')
    by('Back').disabled = button.disabled = true
    try {
      await save()
      saved = await call('aiStatus')
      if (!active()) return
      settings(false)
      availability()
    } catch (error) { warning.textContent = errorText(error) }
    finally { by('Back').disabled = button.disabled = false }
  }
  for (const button of tasksBar) button.onclick = () => {
    choose(button.dataset.aiTask)
    prompt.focus()
  }
  history.onchange = () => {
    if (!history.value) return
    result = entries[Number(history.value)]
    const key = Object.keys(tasks).find(k => tasks[k][2] === result.prompt || englishTasks[k] === result.prompt) || 'ask'
    choose(key, result.prompt)
    tree = key === 'map'
    inspecting = false
    draw()
  }
  prompt.oninput = availability
  scope.onchange = prepare
  preview.onclick = () => { inspecting = !inspecting; draw() }
  by('Switch').onclick = () => { tree = !tree; draw() }
  by('Expand').onclick = () => {
    const details = [...output.querySelectorAll('details')]
    const open = details.some(node => !node.open)
    for (const node of details) node.open = open
    by('Expand').textContent = open ? '收起全部' : '展开全部'
  }
  by('Copy').onclick = async () => {
    try {
      await call('copy', result.answer)
      by('Copy').textContent = '已复制'
      setTimeout(() => { by('Copy').textContent = '复制结果' }, 1500)
    } catch (error) { warning.textContent = errorText(error) }
  }
  send.onclick = async () => {
    if (busy) return
    if (needsConfiguration) return settings(true)
    if (!material || !prompt.value.trim()) return
    const question = prompt.value.trim()
    const previous = result
    result = null
    busy = true
    inspecting = false
    warning.textContent = ''
    availability()
    draw()
    try {
      const answer = await call('aiAsk', { prompt: question, mindMap: selected === 'map', context: material.text, ids: items.map(item => item.id) })
      result = { prompt: question, answer, time: Date.now(), model: saved.model }
      entries.unshift(result)
      tree = selected === 'map'
      reloadHistory()
      try { await refresh?.() } catch { warning.textContent = '答复已保存。请重新打开文献，在“历史记录”中查看。' }
    } catch (error) {
      result = previous
      if (active()) warning.textContent = errorText(error)
      else notify(errorText(error))
    } finally {
      busy = false
      if (active()) { availability(); draw() }
    }
  }
  $('modal').addEventListener('close', () => {
    serial++
    by('Inline').querySelector('[name="key"]').value = ''
  }, { once: true })
  reloadHistory()
  choose(items.length > 1 ? 'compare' : 'summary')
  await prepare()
}
