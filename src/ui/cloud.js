import { $, call, icon, modal, errorText, notify } from './common.js'

import {folderDialog} from './harmony.js'
import {huaweiDialog} from './huawei.js'

const subdir = 'Citeora-Windows-v1'
const method = c => c.type === 'folder' ? (c.huawei ? '华为云盘文件夹' : '云盘文件夹') :
  (c.harmonySync ? 'WebDAV · 鸿蒙双向同步' : 'WebDAV · Windows')
const targetKey = c => c.type === 'folder'
  ? JSON.stringify(['folder', c.folder,!!c.huawei])
  : JSON.stringify(['webdav', c.server, c.user, c.remoteDir, !!c.harmonySync])

function destination(c, harmony = c.harmonySync) {
  if (c.type === 'folder') return c.folder ? c.folder.replace(/[\\/]+$/, '') + '\\' + subdir : ''
  try {
    const url = new URL(c.server)
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if ((!local && url.protocol !== 'https:') || url.username || url.password || url.hash || url.search || !/^https?:\/\//i.test(c.server)) return ''
    const root = [c.server.replace(/\/+$/, ''), c.remoteDir.replace(/^\/+|\/+$/g, '')].filter(Boolean).join('/') + '/'
    return harmony ? root : root + subdir
  } catch { return '' }
}

const body = `
  <div class="cloudPanel">
    <div class="cloudState flex">
      ${icon('cloud')}
      <div class="grow">
        <div class="between"><h3 id="cloudHeading"></h3><span class="hint" id="cloudTime"></span></div>
        <div id="cloudHistory" class="hint selectable"></div>
      </div>
      <button type="button" id="hwAccount" class="outline">从华为云空间导入</button>
    </div>
    <fieldset id="cloudFields">
      <div class="cloudMethods" role="group" aria-label="同步方式">
        <button type="button" id="davMode">${icon('server')}WebDAV</button>
        <button type="button" id="huaweiMode">${icon('cloud')}华为云盘文件夹</button>
        <button type="button" id="folderMode">${icon('folder-sync')}云盘文件夹</button>
      </div>
      <div class="grid" id="davFields">
        <div class="full cloudTargets" role="radiogroup" aria-label="同步目标">
          <span class="hint">同步目标</span>
          <label class="check"><input type="radio" name="cloudTarget" id="windowsSync" checked>仅 Windows 设备</label>
          <label class="check"><input type="radio" name="cloudTarget" id="harmonySync">与鸿蒙版双向同步</label>
        </div>
        <label class="full">WebDAV 服务器地址
          <input id="davServer" type="url" placeholder="https://dav.example.com/" autocomplete="off" spellcheck="false">
        </label>
        <label>账号<input id="davUser" autocomplete="off" spellcheck="false" placeholder="匿名访问可留空"></label>
        <label>密码或应用专用密码<input id="davPassword" type="password" autocomplete="off" spellcheck="false"></label>
        <label class="full">云端文件夹<input id="davDir" placeholder="文库在服务器上的文件夹" spellcheck="false"></label>
      </div>
      <div id="folderFields" hidden>
        <div class="flex">
          <input id="cloudFolder" readonly aria-label="已选择的云盘文件夹" placeholder="选择已由云盘客户端同步的文件夹">
          <button type="button" id="pickFolder" class="outline">${icon('folder-open')}选择文件夹</button>
        </div>
        <div class="hint" id="folderHint">选择已同步到这台电脑的云盘文件夹，例如 OneDrive。请保持云盘客户端运行。</div>
        <div id="hwHint" class="hint" hidden>在华为云空间中开启“同步文件夹”，再选择已同步到本机的文件夹。这里无法访问鸿蒙应用单独保存的云端数据。请在华为云空间中查看上传进度。<button type="button" class="link" id="hwGuide">华为官方操作指引</button></div>
      </div>
      <div class="between cloudProbeLine">
        <span class="hint" id="cloudPrivate"></span>
        <button type="button" id="readHarmony" class="outline" hidden>从鸿蒙文库文件夹导入</button>
        <button type="button" id="probeCloud" class="outline">测试连接</button>
      </div>
      <div class="cloudSchedule">
        <label class="check"><input id="cloudAuto" type="checkbox"><b id="autoLabel"></b></label>
        <span class="hint" id="autoTiming"></span>
        <div class="hint" id="saveHint"></div>
      </div>
      <div class="cloudPreview information">
        <div id="windowsDetails">
          <h3>在 Windows 设备间同步</h3>
          <p>同步文献、分类、标签、PDF、阅读进度、批注、笔记、AI 对话记录、订阅、常用网站和常用设置。若两台设备同时修改一篇文献，会保留两个版本。账号、密钥和本机路径不会上传。</p>
        </div>
        <div id="harmonyDetails" hidden>
          <h3>与鸿蒙版双向同步</h3>
          <p>先备份两端文库。在鸿蒙版开启 WebDAV 自动同步，并将文库和 PDF 同步到上方同一文件夹。</p>
          <p>双向同步文献、主 PDF、分类、标签、笔记、批注和阅读进度。账号和密钥不会随文库上传。</p>
          <p>服务器需支持条件写入，防止覆盖新版本。冲突内容会保留，永久删除不会同步到另一端。</p>
        </div>
        <p>Citeora 不会加密上传的资料，也不会自动清理历史版本。请使用私人文件夹，并留意剩余空间。</p>
        <p class="selectable" id="cloudDestination"></p>
      </div>
      <div id="legacyPanel">
        <div class="between"><h3>鸿蒙文库单次操作</h3><div class="flex">
          <button type="button" id="pullLegacy" class="outline">导入鸿蒙文库</button>
          <button type="button" id="syncReading" class="outline">预览批注和进度</button>
        </div></div>
        <p class="hint">导入只更新本机。两端都有同一份 PDF 时，也可单独核对并同步阅读记录。</p>
      </div>
    </fieldset>
  </div>`

const footer = `
  <div class="cloudFeedback" aria-live="polite">
    <div id="cloudMessage" class="hint selectable"></div>
    <div id="cloudConfirm" hidden>
      <h3 id="cloudQuestion"></h3>
      <div id="cloudWarning" class="hint selectable"></div>
      <div class="actions">
        <button type="button" class="outline" id="cloudBack">返回</button>
        <button type="button" class="primary" id="cloudAccept"></button>
      </div>
    </div>
  </div>
  <button type="button" class="danger" id="forgetCloud">${icon('unplug')}断开连接</button>
  <button type="button" class="outline" id="saveCloud">保存设置</button>
  <button type="button" class="primary" id="runCloud">${icon('refresh-cw')}<span id="runLabel"></span></button>`

export async function cloudDialog(refresh) {
  let saved = await call('cloudStatus')
  const form = modal('云同步', body, null, null, {wide: true, cancel: '关闭', extra: footer})
  form.classList.add('cloudForm')
  const dialog = $('modal')
  const el = id => form.querySelector('#' + id)
  const active = () => form.isConnected && dialog.open
  let type, huawei=false, pending = '', running = '', timer, polling = false, authorized = false
  const config = () => ({
    type,huawei,harmonySync: type === 'webdav' && el('harmonySync').checked,
    server: type === 'webdav' ? el('davServer').value.trim() : '',
    user: type === 'webdav' ? el('davUser').value.trim() : '',
    remoteDir: type === 'webdav' ? el('davDir').value.trim() : '',
    password: type === 'webdav' ? el('davPassword').value : '',
    folder: type === 'folder' ? el('cloudFolder').value : '',
    auto: el('cloudAuto').checked
  })
  let readingTicket=''
  function discardReading(){
    if(readingTicket)call('compatReadersDiscard',readingTicket).catch(()=>{})
    readingTicket=''
  }
  const differentTarget = c => targetKey(c) !== targetKey(saved)
  const dirty = c => !saved.configured || differentTarget(c) || !!c.password || c.auto !== saved.auto
  const hasPassword = c => saved.type === 'webdav' && c.server === saved.server && c.user === saved.user && saved.hasPassword
  const show = (text = '', error = false) => {
    const message = el('cloudMessage')
    message.textContent = text
    message.classList.toggle('error', error)
  }
  function reset() {
    type = saved.type === 'folder' ? 'folder' : 'webdav'
    huawei=!!saved.huawei
    el('davUser').value = saved.user || ''
    el('davServer').value = saved.server || ''
    el('davDir').value = saved.configured && saved.type === 'webdav' ? saved.remoteDir : 'Citeora'
    el('davPassword').value = ''
    el('cloudFolder').value = saved.folder || ''
    el('harmonySync').checked = type === 'webdav' && !!saved.harmonySync
    el('windowsSync').checked = !el('harmonySync').checked
    el('cloudAuto').checked = saved.configured && saved.auto
    draw()
  }
  function draw() {
    const c = config(), dav = type === 'webdav', changed = dirty(c)
    const waiting = !!running || saved.busy, lock = waiting || !!pending
    const dest = destination(c)
    const mode = saved.configured ? method(saved) + ' · ' + (saved.auto ? '自动同步' : '手动同步') : '尚未设置同步方式'
    el('cloudHeading').textContent = saved.busy || running === 'run' ? '正在同步…' : mode
    el('cloudTime').textContent = saved.lastSync ? '上次同步 ' + new Date(saved.lastSync).toLocaleString('zh-CN', {hour12:false}) : '尚未同步'
    el('cloudHistory').textContent = saved.lastMessage || ''
    el('davMode').setAttribute('aria-pressed', String(dav))
    el('folderMode').setAttribute('aria-pressed', String(!dav && !huawei))
    el('huaweiMode').setAttribute('aria-pressed',String(huawei))
    el('folderHint').hidden=huawei
    el('hwHint').hidden=!huawei
    el('davFields').hidden = !dav
    el('legacyPanel').hidden = !dav
    el('windowsDetails').hidden = c.harmonySync
    el('harmonyDetails').hidden = !c.harmonySync
    el('runLabel').textContent = c.harmonySync ? '同步鸿蒙文库' : '同步 Windows 文库'
    el('autoLabel').textContent = c.harmonySync ? '自动同步鸿蒙文库' : 'Windows 自动同步'
    el('autoTiming').textContent = c.harmonySync ? '推荐开启。应用运行时每 3 分钟及本机修改后同步。' : '应用运行时每 10 分钟一次。'
    el('saveHint').textContent = c.harmonySync && c.auto
      ? '确认保存后将立即同步，上传本机资料并合并云端更改。'
      : '保存设置不会立即上传文献。同步时会上传本机资料，并合并云端的更改。'
    el('readHarmony').hidden = dav
    el('hwAccount').disabled = lock
    el('folderFields').hidden = dav
    el('davPassword').placeholder = hasPassword(c) ? '留空保留已保存的密码' : '请输入密码'
    el('cloudPrivate').textContent = dav ? '请使用 HTTPS 地址。密码在本机加密保存。测试连接不会上传资料。' : '检查文件夹时不会上传资料。'
    el('cloudDestination').textContent = dest ? '保存位置  ' + dest : ''
    el('cloudDestination').hidden = !dest
    el('cloudFields').disabled = lock
    el('cloudConfirm').hidden = !pending
    el('forgetCloud').hidden = !saved.configured
    el('forgetCloud').disabled = lock
    el('saveCloud').disabled = lock || !changed
    el('runCloud').disabled = lock || changed
    el('runCloud').title = changed ? '请先保存当前设置' : '同步到已保存的位置'
    el('probeCloud').textContent = dav ? '测试连接' : '检查文件夹'
    form.classList.toggle('cloudPending', !!pending)
    form.classList.toggle('cloudWorking', !!(saved.busy || running === 'run'))
  }

  function edited() {
    const c = config()
    show(!dirty(c) ? '' : saved.auto ? '尚未保存。现有自动同步仍按原设置运行。' :
      c.auto ? '请保存并确认启用自动同步。' : c.harmonySync ? '请先保存设置，再点击“同步鸿蒙文库”。' : '请先保存设置，再点击“同步 Windows 文库”。')
    draw()
  }
  async function switchType(next) {
    if (type === next && !huawei) return
    huawei=next==='huawei'
    type=huawei?'folder':next
    const suggested=huawei?await call('huaweiFolder'):''
    el('cloudFolder').value=saved.type==='folder'&&!!saved.huawei===huawei?saved.folder:suggested
    el('davPassword').value = ''
    el('cloudAuto').checked = false
    edited()
  }
  function confirm(key, title, text, accept) {
    pending = key
    show()
    el('cloudQuestion').textContent = title
    el('cloudWarning').textContent = text
    el('cloudAccept').textContent = accept
    el('cloudAccept').classList.toggle('danger', key === 'forget')
    draw()
    el('cloudBack').focus()
  }
  function validate(c) {
    if (c.type === 'folder') {
      if (!c.folder) throw Error('请选择云盘文件夹')
      return
    }
    if (!destination(c)) throw Error('请填写完整的 HTTPS 服务器地址。请单独填写账号和密码，去掉网址中问号或井号及其后的内容。')
    if (!c.user && c.password) throw Error('请填写 WebDAV 账号，匿名访问时账号与密码均留空。')
    if (c.user && !c.password && !hasPassword(c)) throw Error('请填写 WebDAV 密码。更换服务器或账号后需要重新输入。')
  }
  async function act(key, accepted = false) {
    if (!active() || running || saved.busy || (pending && key !== pending)) return
    pending = ''
    const c = config()
    try {
      if (key === 'run' && dirty(c)) throw Error('设置尚未保存，请先保存后再同步。')
      if (['probe','save','run','compat','readers'].includes(key)) validate(c)
      if (!accepted) {
        if (key === 'compat') return confirm(key, '从 WebDAV 导入鸿蒙文库？',
          '文献和关联的 PDF 将合并到本机。本次导入不会更改云端内容，也不会删除本机文献。请确认文库来源可信。'+(saved.auto?'\n你已开启自动同步。导入的资料也会同步到其他设备。':'')+'\n'+destination(c,true), '确认导入')
        if (key === 'forget') return confirm(key, '断开连接并清除本机同步设置？', '自动同步将停止。本机和云端的资料都会保留。', '断开连接')
        if (c.harmonySync && ((key === 'save' && c.auto) || (key === 'run' && !authorized)))
          return confirm(key, key === 'save' ? '保存并开启鸿蒙双向自动同步？' : '现在与鸿蒙版双向同步？',
            ['请确认已备份两端文库，并且下方文件夹是鸿蒙版使用的私人 WebDAV 文件夹。',
              '将上传和接收文献、主 PDF、分类、标签、笔记、批注及阅读进度。上传的资料未加密。',
              key === 'save' ? '保存后立即开始，以后每 3 分钟及本机修改后同步。请在鸿蒙版也开启自动同步。' :
                '请等待同步完成，再到鸿蒙版同步。',
              destination(c)].join('\n'), key === 'save' ? '保存并立即同步' : '开始双向同步')
        if (key === 'save' && c.auto && (!saved.auto || differentTarget(c)))
          return confirm(key, '开启 Windows 自动同步？', '应用运行时每 10 分钟同步一次。请确认你有权上传这些资料，并且只有可信的人能访问下方文件夹。\n' + destination(c), '保存并启用')
        if (key === 'run' && !authorized)
          return confirm(key, '同步 Windows 文库？', '将上传本机资料，并合并云端的更改。请确认你有权上传这些资料，并检查下方文件夹的共享权限。\n' + destination(c), '开始同步')
      }
      running = key
      show({readers:accepted?'正在核对并同步批注和阅读进度…':'正在预览更改，尚未同步…',compat:'正在导入鸿蒙文库和附件…',pick:'正在选择文件夹…',probe:'正在检查连接…',save:'正在保存设置…',forget:'正在断开连接…',run:'正在合并本机和云端的文献，请保持 Citeora 开启。'}[key])
      draw()
      let result
      if (key === 'pick') {
        const folder = await call('cloudPick')
        if (folder && active()) {
          el('cloudFolder').value = folder
          el('cloudAuto').checked = false
        }
        if (active()) edited()
        return
      }
      if(key==='readers'){
        if(!accepted){
          discardReading()
          const stat=await call('compatReadersPreview',c)
          readingTicket=stat.ticket
          if(!active())return discardReading()
          const issues=stat.issues.map(t=>{
            const split=t.lastIndexOf(' · ')
            return '跳过 · '+(split<0?t:t.slice(0,split+3)+errorText(t.slice(split+3)))
          })
          if(!stat.matched){
            discardReading()
            return show(['没有找到两端相同的 PDF。请先导入鸿蒙文库，并确认两端使用同一份 PDF。',...issues].join('\n'),true)
          }
          const target=destination(c,true)
          const lines=[target,'匹配 '+stat.matched+' 篇，上传 '+stat.upload+' 篇，接收 '+stat.receive+' 篇，本机缺少 '+stat.missing+' 篇，冲突或版本不明 '+stat.conflicts+' 篇。']
          if(stat.removeLocal||stat.removeRemote)lines.push('将根据上次同步结果移除本机 '+stat.removeLocal+' 条、云端 '+stat.removeRemote+' 条批注。')
          lines.push(...stat.examples,...issues)
          lines.push('只同步批注和阅读进度。缩放和主题保持不变。有冲突的文献会跳过。')
          if(stat.upload)lines.push('更新前会在云端备份整份文库的文献信息和阅读记录。备份未加密，也不会自动清理。请检查共享权限和剩余空间。本次不会上传本机 PDF。')
          else lines.push('本次只更新本机记录，云端文库保持不变。')
          return confirm('readers','确认同步鸿蒙版阅读记录？',lines.join('\n'),'确认同步阅读记录')
        }
        const ticket=readingTicket
        readingTicket=''
        result=await call('compatReadersCommit',ticket)
        await refresh()
      }
      if (key === 'compat') {
        result=await call('compatPull',c)
        await refresh()
      }
      if (key === 'probe') result = await call('cloudProbe', c)
      if (key === 'save') result = await call('cloudSave', c)
      if (key === 'forget') result = await call('cloudForget')
      if (key === 'run') {
        result = await call('cloudRun')
        authorized = true
        await refresh()
      }
      if (!active()) return notify(result)
      if (key !== 'probe') {
        saved = await call('cloudStatus')
        if (!active()) return
        if (key === 'save' || key === 'forget') {
          authorized = false
          reset()
        }
      }
      show(result)
    } catch (error) {
      const message = errorText(error)
      if (!active()) return notify(message)
      show(message, true)
      if (key === 'run') saved = await call('cloudStatus').catch(() => saved)
    } finally {
      running = ''
      if (active()) draw()
    }
  }

  el('readHarmony').onclick = () => {
    stop()
    folderDialog(refresh).catch(e=>show(errorText(e),true))
  }
  el('hwAccount').onclick = () => {
    stop()
    huaweiDialog(refresh).catch(e=>show(errorText(e),true))
  }
  el('syncReading').onclick = () => act('readers')
  el('pullLegacy').onclick = () => act('compat')
  el('davMode').onclick = () => switchType('webdav')
  el('folderMode').onclick = () => switchType('folder')
  el('huaweiMode').onclick = () => switchType('huawei')
  el('hwGuide').onclick=()=>call('external','https://consumer.huawei.com/cn/support/content/zh-cn15758603/')
  el('cloudFields').oninput = e => {
    if ([el('davUser'), el('davServer')].includes(e.target)) el('davPassword').value = ''
    if ([el('davUser'), el('davServer'), el('davDir'), el('windowsSync'), el('harmonySync')].includes(e.target)) el('cloudAuto').checked = false
    edited()
  }
  for (const [id,key] of Object.entries({pickFolder:'pick',probeCloud:'probe',saveCloud:'save',runCloud:'run',forgetCloud:'forget'}))
    el(id).onclick = () => act(key)
  el('cloudBack').onclick = () => { discardReading(); pending = ''; edited() }
  el('cloudAccept').onclick = () => act(pending, true)
  const stop = () => {
    discardReading()
    clearInterval(timer)
    el('davPassword').value = ''
    dialog.removeEventListener('close', closed)
  }
  const closed = () => { if (!active()) stop() }
  dialog.addEventListener('close', closed)
  // This is local status only. Opening the panel never tests the connection
  // or starts a sync, including when a previous setup is present.
  async function updateStatus(event) {
    if (!active()) return stop()
    if (running || polling || pending || (!event && !saved.auto && !saved.busy)) return
    polling = true
    try {
      const latest = await call('cloudStatus')
      if (!active() || running || pending) return
      const finished = latest.lastSync !== saved.lastSync || latest.lastMessage !== saved.lastMessage
      saved = latest
      draw()
      if (finished && saved.harmonySync && !dirty(config())) show(saved.lastMessage, saved.lastMessage?.startsWith('上次未完成'))
    } catch (error) {
      if (active()) show(errorText(error), true)
    } finally { polling = false }
  }
  form.addEventListener('syncstatus', updateStatus)
  timer = setInterval(updateStatus, 2500)
  reset()
  if (type === 'folder') el('pickFolder').focus()
}
