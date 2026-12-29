import { $, call, icon, modal, errorText, notify } from './common.js'

export async function mirrorDialog() {
  let saved = await call('mirrorStatus')
  let folder = saved.folder || ''
  let busy = false
  const form = modal('保存文库副本', `
    <div class="between">
      <h3>${icon('folder-output')} 副本保存位置</h3>
      <span class="hint" id="mirrorTime"></span>
    </div>
    <p class="hint selectable" id="mirrorHistory" role="status"></p>
    <div>
      <div class="flex">
        <input id="mirrorFolder" aria-label="保存副本的文件夹" readonly placeholder="尚未选择文件夹">
        <button id="mirrorPick" class="outline" type="button">${icon('folder-open')}选择文件夹</button>
      </div>
      <p class="hint selectable" id="mirrorDestination" style="margin-top:6px"></p>
    </div>
    <div class="information">
      <h3>按分类浏览文献</h3>
      <p>每篇文献都有单独的文件夹，里面会保存原始 PDF（如有）。文献信息文件中还会保存标签、笔记、批注和阅读进度。</p>
      <p>文献归入多个分类时，每个分类各存一份。修改副本不会影响文库。更新时会保留你改过的副本、旧分类和移入回收站前的副本。</p>
      <p>副本没有加密，请选择只有你能访问的文件夹。需要双向更新时，请使用“云同步”。</p>
    </div>
    <label class="check">
      <input type="checkbox" id="mirrorAuto">自动更新副本
      <span class="hint">Citeora 运行时每 15 分钟更新一次</span>
    </label>
    <p class="hint" id="mirrorMessage" aria-live="polite"></p>`,
    null, null, {
      wide: true, cancel: '关闭',
      extra: '<button type="button" id="mirrorSave" class="outline">保存设置</button>' +
        '<button type="button" id="mirrorRun" class="primary">立即更新副本</button>'
    })
  const el = name => form.querySelector('#' + name)
  const active = () => form.isConnected && $('modal').open
  const auto = el('mirrorAuto')
  auto.checked = !!saved.auto
  const changed = () => folder !== (saved.folder || '') || auto.checked !== !!saved.auto
  const show = text => { el('mirrorMessage').textContent = text }
  function draw() {
    const dirty = changed()
    el('mirrorFolder').value = folder
    el('mirrorTime').textContent = saved.lastSync
      ? '上次更新副本 ' + new Date(saved.lastSync).toLocaleString('zh-CN', {hour12: false}) : '尚未保存副本'
    el('mirrorHistory').textContent = saved.lastMessage || ''
    el('mirrorHistory').hidden = !saved.lastMessage
    el('mirrorDestination').textContent = folder
      ? '输出位置  ' + folder.replace(/[\\/]+$/, '') + '\\Citeora-Export'
      : '副本会保存在所选文件夹下的 Citeora-Export 文件夹中。'
    auto.disabled = busy || !folder
    el('mirrorPick').disabled = busy
    el('mirrorSave').disabled = busy || !dirty || !folder
    el('mirrorRun').disabled = busy || !folder
    el('mirrorRun').textContent = dirty ? '保存并立即更新副本' : '立即更新副本'
  }
  function edited() {
    el('formError').textContent = ''
    show(changed() ? '设置尚未保存。点击“保存设置”不会立即复制文献。' : '')
    draw()
  }
  async function act(action) {
    if (busy || !active()) return
    el('formError').textContent = ''
    busy = true
    draw()
    try {
      if (action === 'pick') {
        const picked = await call('mirrorPick')
        if (picked && picked !== folder) {
          folder = picked
          auto.checked = false
          edited()
        }
        return
      }
      let message = ''
      if (changed()) {
        message = await call('mirrorSave', { folder, auto: auto.checked })
        saved = await call('mirrorStatus')
      }
      if (action === 'run') {
        show('正在检查并更新副本…')
        message = await call('mirrorRun')
        saved = await call('mirrorStatus')
      }
      if (active()) show(message === saved.lastMessage ? '' : message || '设置已保存')
      else if (message) notify(message)
    } catch (err) {
      if (!active()) return notify(errorText(err), 6000)
      show('')
      el('formError').textContent = errorText(err)
    } finally {
      busy = false
      if (active()) draw()
    }
  }
  auto.onchange = edited
  el('mirrorPick').onclick = () => act('pick')
  el('mirrorSave').onclick = () => act('save')
  el('mirrorRun').onclick = () => act('run')
  draw()
}
