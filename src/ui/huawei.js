import {$,call,esc,icon,modal,errorText,notify} from './common.js'

const body=`<div class="cloudPanel">
  <div class="cloudState flex">
    ${icon('cloud-download')}
    <div class="grow">
      <h3 id="hwState">尚未登录</h3>
      <div class="hint" id="hwScope"></div>
    </div>
    <button type="button" class="outline" id="hwLogout" hidden>退出登录</button>
  </div>
  <fieldset id="hwConfig">
    <label>查找位置
      <select id="hwContainer" autofocus>
        <option value="applicationData">应用数据</option>
        <option value="drive">华为云盘</option>
      </select>
    </label>
    <details class="hint" id="hwAdvanced">
      <summary>高级设置</summary>
      <div class="information cloudPreview">
        <div class="grid">
          <label>客户端 ID（Client ID）
            <input id="hwId" spellcheck="false" autocomplete="off" placeholder="请向应用提供方索取">
          </label>
          <label>已登记的回调地址
            <input id="hwUri" autocomplete="off" spellcheck="false" placeholder="https://…">
          </label>
        </div>
        <p>请使用 Citeora 在华为登记的连接信息。不要在这里填写华为账号密码或应用密钥。</p>
        <div class="flex">
          <button type="button" id="hwSave" class="outline">保存连接信息</button>
          <button type="button" id="hwDocs" class="link">查看华为授权说明</button>
        </div>
      </div>
    </details>
    <div class="information cloudPreview">
      <h3 id="hwKind"></h3>
      <p id="hwLimit"></p>
      <p>仅支持中国大陆服务区。退出登录、关闭应用或授权到期后，需要重新登录。</p>
    </div>
    <div class="flex">
      <button type="button" id="hwLogin" class="primary">登录华为账号</button>
      <span id="hwAlternative" class="hint">没有连接信息？可在设置中选择“从鸿蒙文库文件夹导入”。</span>
    </div>
  </fieldset>
  <button type="button" id="hwCancel" class="outline" hidden>取消登录</button>
  <fieldset id="hwFiles" hidden>
    <div class="flex">
      <select aria-label="选择文库文件" id="hwFile" class="grow"></select>
      <button type="button" class="outline" id="hwReload">查找文库</button>
      <button type="button" class="primary" id="hwPreview">下载并预览</button>
    </div>
    <div class="hint">查找时只读取文件列表，显示其中的 .citeora 文库和备份。选择预览后才会下载文件。</div>
    <div class="information cloudPreview" id="hwDetails" hidden>
      <h3 id="hwSummary"></h3>
      <p id="hwSample" translate="no" class="selectable"></p>
      <p id="hwPolicy"></p>
      <p>导入时会合并重复文献，保留本机修改。云端已删除的文献仍会保留在本机。</p>
      <p id="hwAuto" hidden>你已开启自动同步。导入的资料也会同步到其他设备。</p>
      <button type="button" class="primary" id="hwPull">导入到本机</button>
    </div>
  </fieldset>
  <div id="hwMessage" class="hint selectable" role="status"></div>
</div>`

const english=()=>document.documentElement.lang==='en'
function summary(info){
  const {items,collections,pdfs,linked}=info
  if(english())return `${linked?'HarmonyOS library':'Backup'} · ${items} item${items===1?'':'s'} · ${collections} collection${collections===1?'':'s'} · ${pdfs} PDF${pdfs===1?'':'s'}`
  return `${linked?'鸿蒙版文库':'文库备份'} · ${items} 篇文献 · ${collections} 个分类 · ${pdfs} 个 PDF`
}

function accountError(reason){
  if(/回调|Client ID|PKCE|开发者/.test(reason))return '无法完成登录。请核对连接信息，或联系应用提供方检查云盘权限。'
  if(/授权码|服务返回格式|重定向|HTTP|分页信息/.test(reason))return '华为服务暂时无法完成请求，请检查网络后重试。'
  if(/文件标识|父目录标识|library\.citeora/.test(reason))return '找不到所选文库，请重新查找并选择文件。'
  if(/原版文库索引/.test(reason))return '文库文件过大，请改用本机备份导入。'
  return reason
}

export async function huaweiDialog(refresh){
  let state=await call('huaweiStatus')
  const form=modal('从华为云空间导入',body,null,null,{wide:true,cancel:'关闭'})
  form.classList.add('cloudForm','huaweiForm')
  const dialog=$('modal')
  const el=id=>form.querySelector('#'+id)
  const active=()=>form.isConnected&&dialog.open
  let working='',preview='',expires
  el('hwId').value=state.clientId
  el('hwUri').value=state.redirectUri
  el('hwContainer').value=state.container
  const config=()=>({clientId:el('hwId').value.trim(),redirectUri:el('hwUri').value.trim(),container:el('hwContainer').value})
  const message=(value='',error=false)=>{
    if(!active())return value&&notify(value,7000)
    el('hwMessage').textContent=value
    el('hwMessage').classList.toggle('error',error)
  }
  function discard(){
    preview=''
    el('hwDetails').hidden=true
    el('hwSample').textContent=''
    el('hwSummary').textContent=''
  }
  function resetFiles(){
    discard()
    el('hwFile').innerHTML='<option value="">请选择文库文件</option>'
  }
  function draw(){
    const {connected}=state
    const {clientId,redirectUri,container}=config()
    const ready=!!clientId&&!!redirectUri
    const app=container==='applicationData'
    el('hwKind').textContent=app?'应用数据权限':'云盘文件权限'
    el('hwLimit').textContent=app
      ?'华为授权允许 Citeora 读写自己的应用数据。这里仅查找和下载文库。鸿蒙版的专用文件夹可能不会显示。'
      :'授权后，Citeora 可以读取华为云盘中的所有文件，不能更改或删除文件。'
    el('hwState').textContent=connected?'华为账号已登录':working==='login'?'正在等待华为授权…':'尚未登录'
    if(connected){
      const time=new Date(state.expiresAt).toLocaleTimeString(document.documentElement.lang,{hour12:false})
      el('hwScope').textContent=english()
        ?(app?'App data':'HUAWEI Drive')+' · Access expires at '+time
        :(app?'应用数据':'华为云盘')+' · 授权有效至 '+time
    }else{
      el('hwScope').textContent=ready?'请只在华为官方页面输入账号和密码。':'首次登录前，请在“高级设置”中填写连接信息。'
    }
    el('hwLogin').textContent=ready?'登录华为账号':'设置连接'
    el('hwAlternative').hidden=ready
    el('hwConfig').hidden=connected
    el('hwConfig').disabled=!!working
    el('hwLogout').hidden=!connected
    el('hwCancel').hidden=working!=='login'
    el('hwLogout').disabled=!!working
    el('hwFiles').hidden=!connected
    el('hwFiles').disabled=!!working
    el('hwPreview').disabled=!el('hwFile').value
    el('hwAuto').hidden=!state.auto
    clearTimeout(expires)
    if(connected&&!working)expires=setTimeout(async()=>{
      if(!active()||working)return
      state=await call('huaweiStatus')
      if(!state.connected){resetFiles();message('华为授权已过期，请重新登录。')}
      draw()
    },Math.max(100,state.expiresAt-Date.now()+100))
  }
  async function act(name){
    if(working||!active())return
    if(name==='save'||name==='login'){
      const {clientId,redirectUri}=config()
      if(!clientId||!redirectUri){
        el('hwAdvanced').open=true
        el(clientId?'hwUri':'hwId').focus()
        return message('请先填写完整的连接信息，再登录华为账号。',name==='save')
      }
    }
    working=name
    draw()
    message(({login:'请在华为官方页面登录并授权。',list:'正在查找文库…',inspect:'正在下载并检查文库文件…',pull:'正在导入文献和附件，请勿关闭 Citeora。'})[name]||'')
    try{
      if(name==='save'){
        state=await call('huaweiSave',config())
        el('hwAdvanced').open=false
        message('连接信息已保存在这台电脑上。')
      }else if(name==='login'){
        state=await call('huaweiLogin',config())
        resetFiles()
        el('hwAdvanced').open=false
        message('授权成功。点击“查找文库”选择要导入的文件。')
      }else if(name==='logout'){
        state=await call('huaweiLogout')
        resetFiles()
        message('已清除本次授权。本机文库和连接信息已保留。')
      }else if(name==='list'){
        resetFiles()
        const files=await call('huaweiList')
        el('hwFile').innerHTML=files.map((f,i)=>{
          const time=f.editedTime?' · '+new Date(f.editedTime).toLocaleString(document.documentElement.lang,{hour12:false}):''
          const size=f.size!==null?' · '+Math.ceil(f.size/1024)+' KiB':''
          return `<option value="${esc(f.key)}" translate="no">${esc((i+1)+'. '+f.fileName+time+size)}</option>`
        }).join('')||'<option value="">未找到文库</option>'
        if(files.length)message(english()?`Found ${files.length} file${files.length===1?'':'s'}. Select a file to preview.`:`找到 ${files.length} 个文件，请选择要预览的文库。`)
        else message(state.container==='applicationData'
          ?'没有找到可访问的文库。请确认登录的账号与鸿蒙版一致，或退出后改选“华为云盘”。'
          :'未找到 .citeora 文件。请检查登录账号和备份位置。')
      }else if(name==='inspect'){
        discard()
        const info=await call('huaweiInspect',el('hwFile').value)
        if(!active()){await call('huaweiDiscard');return}
        preview=info.ticket
        el('hwSummary').textContent=summary(info)
        el('hwSample').textContent=info.sample.join('\n')
        el('hwPolicy').textContent=info.linked
          ?'导入时会尝试下载每篇文献的主 PDF。附件缺失时，仍会导入文献信息。'
          :'只导入备份中包含的文献和附件。'
        el('hwDetails').hidden=false
        message('预览有效期为 5 分钟。本机文库尚未更改。')
      }else if(name==='pull'){
        const ticket=preview
        discard()
        const result=await call('huaweiPull',ticket)
        await refresh()
        message(result)
      }
    }catch(e){
      state=await call('huaweiStatus').catch(()=>state)
      if(!state.connected)resetFiles()
      const reason=errorText(e)
      if(/回调|Client ID|PKCE|开发者/.test(reason))el('hwAdvanced').open=true
      message(accountError(reason),true)
    }finally{
      working=''
      if(active())draw()
    }
  }
  for(const [id,op] of Object.entries({hwSave:'save',hwLogin:'login',hwLogout:'logout',hwReload:'list',hwPreview:'inspect',hwPull:'pull'}))
    el(id).onclick=()=>act(op)
  el('hwCancel').onclick=()=>call('huaweiCancel')
  el('hwFile').onchange=()=>{discard();call('huaweiDiscard');message();draw()}
  el('hwContainer').onchange=()=>{message();draw()}
  el('hwId').oninput=el('hwUri').oninput=()=>{message();draw()}
  el('hwDocs').onclick=()=>call('external','https://developer.huawei.com/consumer/cn/doc/HMScore-Guides/open-platform-oauth-0000001053629189/')
  dialog.addEventListener('close',()=>{
    clearTimeout(expires)
    if(working==='login')call('huaweiCancel')
    if(preview)call('huaweiDiscard')
  },{once:true})
  resetFiles()
  draw()
}
