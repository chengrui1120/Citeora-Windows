import {$,esc,icon,btn,call,modal,select,detailsBox,report,icons} from './common.js'
import {languages} from './translate.js'
import {styles} from './dialogs.js'
import {repositoryLink} from './guide.js'
const sections=[
  ['sun','外观与显示'],['folder-open','文献与存储'],['book-open','阅读与批注'],
  ['languages','翻译服务'],['sparkles','AI 助手'],['cloud','云同步'],['arrow-left-right','导入与导出'],['circle-help','帮助与关于']
]
const groups={
  'library,folders,tags,feeds,sites':'文库、分类、标签、订阅、网站',
  'library,tags,folders,feeds,sites':'文库、标签、分类、订阅、网站',
  'library,feeds,sites,folders,tags':'文库、订阅、网站、分类、标签',
  'folders,library,tags,sites,feeds':'分类、文库、标签、网站、订阅',
  'library,sites,feeds,folders,tags':'文库、网站、订阅、分类、标签'
}
export async function settings({save,action,doImport},index=0){
  const [info,p,cloud,tr,ai,mirror,feedMode]=await Promise.all(['info','preferences','cloudStatus','translationStatus','aiStatus','mirrorStatus','feedAlertMode'].map(k=>call(k)))
  const choose=(key,label,items,def)=>select(key,label,items,p[key]||def)
  const row=(name,ico,label,desc)=>`<button type="button" class="settingsRow" data-settings-action="${name}">${icon(ico)}<span class="grow"><b>${label}</b><small>${esc(desc)}</small></span>${icon('chevron-right')}</button>`
  const pages=[
    choose('theme','主题模式',{system:'跟随系统',light:'浅色',dark:'深色'},'system')+
    choose('accent','主题色',{blue:'蓝色',teal:'青绿',purple:'紫色',orange:'橙色',rose:'玫红',slate:'石板灰'},'blue')+
    choose('language','界面语言',{zh:'简体中文',en:'English',system:'跟随系统'},'zh')+
    choose('density','列表间距',{comfortable:'舒适',compact:'紧凑'},'comfortable')+
    choose('sidebarOrder','侧栏分组顺序',groups,Object.keys(groups)[0]),
    `<div class="information"><h3>本地文献库</h3><p class="selectable" translate="no">${esc(info.root)}</p><p>导入的 PDF 在此保留独立副本。卸载后文库仍保存在本机。</p></div>`+
    row('storage','folder-open','打开文库文件夹','查看本机保存的文献和附件')+
    row('mirror','folders','保存文库副本',mirror.folder||'按分类保存 PDF 和文献信息，方便在文件夹中查看')+
    row('web-new','globe','添加常用网站','将学术网站加入左侧栏')+
    row('feed-new','rss','添加 RSS 订阅','订阅 RSS 或 Atom 频道')+
    select('feedAlertMode','订阅更新提醒',{system:'Windows 通知和应用内提醒',app:'仅应用内提醒',off:'关闭提醒'},feedMode)+
    '<p class="hint">运行时每小时检查一次。手动刷新也会提醒。首次添加订阅时不提醒。</p>',
    choose('readerTheme','阅读背景',{last:'记住每篇文献的背景',original:'原色',paper:'纸色',mint:'浅绿',night:'夜间'},'last')+
    choose('readerZoom','页面缩放',{last:'上次缩放比例',width:'适合宽度',page:'整页显示'},'last')+
    choose('readerLayout','页面布局',{last:'上次使用的布局',continuous:'连续滚动',spread:'双页'},'last')+
    '<div class="information"><h3>阅读与批注</h3><p>下次打开 PDF 时生效。页码与批注自动保存在文献库中，原始 PDF 保持不变。</p><p>选择文字可翻译、高亮、加下划线或删除线。Ctrl+F 查找，Ctrl+Z 撤销。</p></div>',
    row('translation-settings','languages','翻译设置',({google:'Google 翻译',mymemory:'MyMemory',openai:'OpenAI',deepl:'DeepL',libre:'LibreTranslate'})[tr.provider]+' · '+(languages[tr.source]||'自动检测')+' → '+(languages[tr.target]||'简体中文'))+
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
  form.onchange=async e=>{
    const el=e.target
    if(el.tagName!=='SELECT')return
    try{
      if(el.name==='feedAlertMode')await call('setFeedAlertMode',el.value)
      else await save({[el.name]:el.value})
      if($('settingsState'))$('settingsState').textContent='已保存'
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
