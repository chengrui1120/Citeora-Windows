import {$,esc,icon,btn,call,modal,select,detailsBox,report,icons} from './common.js'
import {languages,providerName} from './translate.js'
import {styles} from './dialogs.js'
import {repositoryLink} from './guide.js'
import {sidebarControls,bindSidebar} from './sidebar.js'
import {bindUpdates} from './updates.js'
const sections=[
  ['sun','外观与显示'],['folder-open','文献与存储'],['book-open','阅读与批注'],
  ['languages','翻译服务'],['sparkles','AI 助手'],['cloud','云同步'],['arrow-left-right','导入与导出'],['circle-help','帮助与关于']
]
const refreshChoices={0:'仅手动刷新',5:'每 5 分钟',15:'每 15 分钟',30:'每 30 分钟',60:'每小时',
  120:'每 2 小时',360:'每 6 小时',720:'每 12 小时',1440:'每 24 小时',custom:'自定义间隔'}
function feedControls(minutes){
  const custom=!Object.hasOwn(refreshChoices,minutes)
  return select('feedRefreshMinutes','订阅自动刷新',refreshChoices,custom?'custom':minutes)+
    `<label id="customRefresh" ${custom?'':'hidden'}>刷新间隔（1–1440 分钟）<input type="number" name="customRefreshMinutes" min="1" max="1440" step="1" required value="${minutes||''}"></label>`
}
function startupControls(p,status){
  const check=(name,title,value,enabled)=>`<label class="check"><input type="checkbox" name="${name}" ${value?'checked':''} ${enabled?'':'disabled'}>${title}</label>`
  return `<div class="startupOptions">
    <h3>启动与后台运行</h3>
    <div class="startupChoices">
      ${check('autoStart','开机自动启动',status.autoStart,status.canAutoStart)}
      ${check('startInTray','开机启动时仅显示托盘图标',p.startInTray,status.trayAvailable&&status.autoStart)}
    </div>
    ${status.canAutoStart?'':'<p class="hint">请在安装后的 Citeora 中设置开机自动启动。</p>'}
    ${check('closeToTray','关闭窗口后继续在后台运行',status.trayAvailable&&p.closeToTray,status.trayAvailable)}
    <p class="hint">${status.trayAvailable?'单击系统托盘图标可打开窗口。要完全退出，请右键单击图标并选择“退出 Citeora”。':'系统托盘不可用。关闭窗口时会退出 Citeora。'}</p>
  </div>`
}
export async function settings({save,action,doImport},index=0){
  const [info,p,cloud,tr,ai,mirror,feedMode,desktop]=await Promise.all(['info','preferences','cloudStatus','translationStatus','aiStatus','mirrorStatus','feedAlertMode','desktopStatus'].map(k=>call(k)))
  const choose=(key,label,items,def)=>select(key,label,items,p[key]||def)
  const row=(name,ico,label,desc)=>`<button type="button" class="settingsRow" data-settings-action="${name}">${icon(ico)}<span class="grow"><b>${label}</b><small>${esc(desc)}</small></span>${icon('chevron-right')}</button>`
  const pages=[
    '<div class="grid">'+choose('theme','主题模式',{system:'跟随系统',light:'浅色',dark:'深色'},'system')+
    choose('accent','主题色',{blue:'蓝色',teal:'青绿',purple:'紫色',orange:'橙色',rose:'玫红',slate:'石板灰'},'blue')+
    choose('language','界面语言',{zh:'简体中文',en:'English',system:'跟随系统'},'zh')+
    choose('density','列表间距',{comfortable:'舒适',compact:'紧凑'},'comfortable')+'</div>'+
    startupControls(p,desktop)+sidebarControls(p),
    `<div class="information"><h3>本地文献库</h3><p class="selectable" translate="no">${esc(info.root)}</p><p>导入的 PDF 在此保留独立副本。卸载后文库仍保存在本机。</p></div>`+
    row('storage','folder-open','打开文库文件夹','查看本机保存的文献和附件')+
    row('mirror','folders','保存文库副本',mirror.folder||'按分类保存 PDF 和文献信息，方便在文件夹中查看')+
    row('web-new','globe','添加常用网站','将学术网站加入左侧栏')+
    choose('linkTarget','链接打开方式',{webview2:'内置浏览器（WebView2）',internal:'Citeora 内置浏览器',external:'系统默认浏览器'},'webview2')+
    '<p class="hint">WebView2 使用 Windows 提供的内核，在 Citeora 内打开网页。两种内置浏览器的登录状态相互独立。</p>'+
    '<p class="hint">适用于订阅原文、文献详情中的链接和常用网站。仅在这台电脑上生效。</p>'+
    row('feed-new','rss','添加 RSS 订阅','订阅 RSS 或 Atom 频道')+
    '<div class="grid">'+feedControls(p.feedRefreshMinutes)+
    select('feedAlertMode','订阅更新提醒',{system:'Windows 通知和应用内提醒',app:'仅应用内提醒',off:'关闭提醒'},feedMode)+'</div>'+
    '<p class="hint">开启自动刷新后，启动时会检查全部订阅，之后按所选间隔刷新。关闭提醒不影响刷新。首次添加订阅时不提醒。</p>',
    choose('readerTheme','阅读背景',{last:'记住每篇文献的背景',original:'原色',paper:'纸色',mint:'浅绿',night:'夜间'},'last')+
    choose('readerZoom','页面缩放',{last:'上次缩放比例',width:'适合宽度',page:'整页显示'},'last')+
    choose('readerLayout','页面布局',{last:'上次使用的布局',continuous:'连续滚动',spread:'双页'},'last')+
    '<div class="information"><h3>阅读与批注</h3><p>下次打开 PDF 时生效。页码与批注自动保存在文献库中，原始 PDF 保持不变。</p><p>选择文字可翻译、高亮、加下划线或删除线。Ctrl+F 查找，Ctrl+Z 撤销。</p></div>',
    row('translation-settings','languages','翻译设置',providerName(tr.provider,false)+' · '+(languages[tr.source]||'自动检测')+' → '+(languages[tr.target]||'简体中文'))+
    row('translate-input','text','翻译文本','粘贴原文，核对后发送')+
    '<p class="hint">文献详情支持标题和摘要翻译。阅读 PDF 时可使用选区菜单，浏览网页时可使用工具栏中的翻译按钮。</p>',
    row('ai-settings','settings-2','AI 服务设置',ai.model||'选择模型，填写服务地址和密钥')+
    '<p class="hint">在文献详情或多选菜单中打开 AI 助手。只有点击发送后，服务商才会收到你的问题和所选材料。使用前请查看服务商的隐私条款和收费标准。</p>',
    row('cloud','cloud','云同步设置',cloud.configured?(cloud.type==='webdav'?(cloud.harmonySync?'WebDAV · 鸿蒙双向同步':'WebDAV · Windows'):cloud.huawei?'华为云盘文件夹':'云盘文件夹')+' · '+(cloud.lastMessage||'尚未同步'):'通过 WebDAV 与鸿蒙版双向同步文库，或在 Windows 设备间同步')+
    row('harmony-source','folder-down','从鸿蒙文库文件夹导入','导入文献、笔记和主 PDF，不含 PDF 批注和阅读进度')+
    row('huawei-account','user-round','从华为云空间导入','需要华为授权和应用连接信息，仅导入到本机')+
    '<div class="information"><h3>选择同步目标</h3><p>与鸿蒙版双向同步文献、主 PDF、分类、标签、笔记、批注和阅读进度。先备份两端文库，再在两端开启 WebDAV 自动同步。</p><p>仅 Windows 设备之间还可同步 AI 对话记录、订阅、常用网站和常用设置。</p><p>账号、密码、密钥、服务地址、自动同步选项和文件夹位置仅保存在本机。</p></div>',
    row('backup','archive','导出文库备份','保存文献、主 PDF、其他 PDF、笔记、批注和阅读进度，备份文件须小于 4 GiB')+
    row('backup-import','archive-restore','导入文库备份','合并文献、PDF 和笔记，优先保留已有记录')+
    row('refs','files','导入第三方文献','Zotero RDF、EndNote XML、BibTeX、RIS、CSL JSON')+
    choose('citeStyle','默认引用格式',styles,'bibtex')+
    choose('bibPattern','BibTeX 引用键规则',{auto:'自动生成',authorYear:'作者 + 年份',authorYearTitle:'作者 + 年份 + 标题首词',yearAuthor:'年份 + 作者',keyTitle:'标题首词 + 年份'},'auto')+
    '<p class="hint">已有的自定义引用键保持不变。同批导出时重名会自动添加序号。</p>',
    `<div class="flex"><img src="logo.png" alt="" width="50" style="border-radius:12px"><div class="grow"><h2>Citeora</h2><p class="hint">Windows ${esc(info.version)} · x64</p></div>${repositoryLink}</div>
     <div class="updatePanel">
       <div class="between"><label class="check"><input type="checkbox" name="autoCheckUpdates" ${p.autoCheckUpdates?'checked':''}>自动检查更新</label>
         <button class="outline" type="button" id="checkUpdates">${icon('refresh-cw')}检查更新</button></div>
       <p class="hint">启动时和运行期间每 6 小时检查一次 GitHub 正式版。安装前会请你确认。</p>
       <div class="flex"><span class="grow" id="updateStatus" role="status"></span>
         <button type="button" class="primary" id="downloadUpdate" hidden>下载更新</button>
         <button type="button" class="primary" id="installUpdate" hidden>退出并安装</button></div>
       <progress id="updateProgress" max="100" hidden></progress>
     </div>
     <div class="information"><h3>使用指南</h3><p>拖入文件即可导入。右键管理分类或文献，拖动文献到分类，按住 Ctrl 或 Shift 多选文献。单独导入 PDF 后，可在详情中点击“补全信息”。</p>
     <p>Ctrl+O 导入文件　Ctrl+K 搜索</p><p>Ctrl+N 新建文献　Ctrl+E 导出引用</p></div>`+
     row('guide','book-open','查看使用说明','了解如何管理文献、备份和同步')+
     row('about','scale','开源许可','GNU AGPL v3')+row('licenses','copyright','第三方声明','查看第三方软件许可')
  ]
  const form=modal('设置',`<div class="settingsLayout"><nav>${sections.map(([ico,label],i)=>`<button type="button" data-section="${i}">${icon(ico)}${label}</button>`).join('')}</nav>
    <main>${pages.map((html,i)=>`<section data-config="${i}" hidden><h2>${sections[i][1]}</h2>${html}</section>`).join('')}</main></div>`,null,null,{wide:true,cancel:'完成',extra:'<span class="hint" id="settingsState">修改后自动保存</span>'})
  $('modal').classList.add('preferences')
  function show(idx){
    form.querySelectorAll('[data-section]').forEach(el=>el.classList.toggle('active',+el.dataset.section===idx))
    form.querySelectorAll('[data-config]').forEach(el=>el.hidden=+el.dataset.config!==idx)
    form.querySelector('.settingsLayout main').scrollTop=0
  }
  show(index)
  bindUpdates(form)
  const saved=()=>{if(form.isConnected)$('settingsState').textContent='已保存'}
  bindSidebar(form,async patch=>{await save(patch);saved()})
  form.onchange=async e=>{
    const el=e.target
    try{
      if(el.name==='autoStart'){
        el.disabled=true
        try{
          const current=await call('setAutoStart',el.checked)
          Object.assign(desktop,current)
        }catch(error){
          Object.assign(desktop,await call('desktopStatus'))
          throw error
        }finally{
          el.checked=desktop.autoStart
          el.disabled=!desktop.canAutoStart
          form.elements.startInTray.disabled=!desktop.trayAvailable||!desktop.autoStart
        }
      }else if(el.name==='startInTray'||el.name==='closeToTray'){
        const checked=el.checked
        try{await save({[el.name]:checked});p[el.name]=checked}
        catch(error){el.checked=p[el.name];throw error}
      }else if(el.name==='feedRefreshMinutes'||el.name==='customRefreshMinutes'){
        const custom=form.elements.feedRefreshMinutes.value==='custom'
        $('customRefresh').hidden=!custom
        const input=form.elements.customRefreshMinutes
        if(custom&&el!==input){input.focus();input.select();return}
        if(custom&&!input.checkValidity()){
          input.value=p.feedRefreshMinutes||''
          if(Object.hasOwn(refreshChoices,p.feedRefreshMinutes)){
            form.elements.feedRefreshMinutes.value=p.feedRefreshMinutes
            $('customRefresh').hidden=true
          }
          throw Error('请输入 1 到 1440 之间的整数分钟数。')
        }
        const minutes=Number(el.value)
        await save({feedRefreshMinutes:minutes})
        p.feedRefreshMinutes=minutes
        input.value=minutes||''
      }else if(el.name==='autoCheckUpdates')await save({autoCheckUpdates:el.checked})
      else if(el.name==='feedAlertMode')await call('setFeedAlertMode',el.value)
      else if(el.tagName==='SELECT')await save({[el.name]:el.value})
      else return
      if(form.isConnected)$('formError').textContent=''
      saved()
    }catch(err){report(err)}
  }
  form.addEventListener('click',async e=>{
    const tab=e.target.closest('[data-section]')
    if(tab)return show(+tab.dataset.section)
    const button=e.target.closest('[data-settings-action]')
    if(!button)return
    const name=button.dataset.settingsAction
    try{
      if(name==='backup'){
        button.disabled=true
        const file=await call('backup')
        if(file)detailsBox('文献库已备份',file)
      }else if(['backup-import','refs'].includes(name)){
        $('modal').close()
        await doImport(name==='refs'?'refs':'backup')
      }else await action(name)
    }catch(err){report(err)}finally{button.disabled=false}
  })
}
