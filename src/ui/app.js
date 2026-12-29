import {sidebarSections} from './sidebar.js'
import {watchUpdates,renderUpdate} from './updates.js'
import {watchFeedAlerts} from './feed-alerts.js'
import {openGuide} from './guide.js'
import {$,esc,call,errorText,icon,btn,icons,modal,confirmAction,input,menu,choose,detailsBox,report,notify,tree,statusNames} from './common.js'
import {lookupHint} from './identify.js'
import {editor,smart,folderEditor,feedEditor,citation} from './dialogs.js'
import {settings} from './settings.js'
import {cloudDialog} from './cloud.js'
import {folderDialog} from './harmony.js'
import {huaweiDialog} from './huawei.js'
import {mirrorDialog} from './mirror.js'
import {translationSettings,translateDialog} from './translate.js'
import {setLanguage} from './language.js'
import {aiSettings,assistantDialog} from './assistant.js'
import {startGuide,emptyLibrary,emptyList,navRow,table,itemView,feedView,feedTable} from './views.js'
import {initTabs,currentTab,activate,openReader,closeTab,openWeb,pageUrl,releaseReaders,alignTabs} from './tabs.js'

let prefs={}
let data={items:[],feeds:[],collections:[]},nav=localStorage.getItem('nav')||'all',visible=[]
let selected=0,checked=new Set(),articleIndex=-1,filter=-1,limit=200
let sort=localStorage.getItem('sort')||'dateAdded',asc=localStorage.getItem('asc')==='true'
let folded=new Set(JSON.parse(localStorage.getItem('folded')||'[]'))
let theme=localStorage.getItem('theme')||'system'
const osTheme=matchMedia('(prefers-color-scheme:dark)')
const names={all:'全部文献',recent:'最近添加',stars:'星标文献',reading:'正在阅读',loose:'未分类',trash:'回收站'}
const active=()=>data.items.filter(i=>!i.deletedAt)
const category=()=>nav.startsWith('c:')?Number(nav.slice(2)):0
const tag=()=>nav.startsWith('t:')?nav.slice(2):''
const feed=()=>nav.startsWith('f:')?data.feeds.find(f=>f.id===+nav.slice(2)):null
const activeFeedId=()=>nav.startsWith('f:')?Number(nav.slice(2)):0
const articleKey=a=>String(a?.guid||a?.link||a?.title||'')
let navigationVersion=0
async function currentState(){
  // Never apply a stale response from a different open subscription.
  for(;;){
    const id=activeFeedId()
    const state=await call('state',id)
    if(id===activeFeedId())return state
  }
}
const folder=id=>data.collections.find(c=>c.id===+id)
const item=id=>data.items.find(i=>i.id===Number(id||selected))
const ids=()=>checked.size?[...checked]:selected?[selected]:[]
const searchText=()=>$('query').value.trim().toLowerCase()
const matches=(record,terms)=>terms.every(term=>record.includes(term))
const oneWeek=7*24*60*60*1000
function applyTheme(choice){
  theme=choice
  localStorage.setItem('theme',choice)
  const dark=choice==='dark'||(choice==='system'&&osTheme.matches)
  document.documentElement.dataset.theme=dark?'dark':'light'
  const palette={blue:['#175ee8','#87afff'],teal:['#047767','#55d8bf'],purple:['#7343c4','#bf9bff'],orange:['#af5110','#ffb272'],rose:['#b33662','#ff99ba'],slate:['#435778','#bdcce6']}
  const [color,light]=palette[prefs.accent]||palette.blue
  const style=document.documentElement.style
  style.setProperty('--accent',dark?light:color)
  style.setProperty('--blue',color)
  style.setProperty('--active','color-mix(in srgb,var(--accent) '+(dark?'20%':'11%')+',var(--panel))')
  call('theme',dark).catch(report)
}
async function loadPrefs(){
  prefs=await call('preferences')
  applyTheme(prefs.theme||'system')
  document.documentElement.dataset.density=prefs.density||'comfortable'
  setLanguage(prefs.language||'zh')
  renderUpdate()
}
async function savePrefs(patch){
  await call('updatePrefs',patch)
  await loadPrefs()
  if('feedRefreshMinutes' in patch)scheduleFeeds()
  render()
}
async function afterSync(){
  await loadPrefs()
  await refresh()
  alignTabs(data.items)
}
// HarmonyOS sync runs in the main process. A refresh can rebuild the note
// editor, so defer it until the user returns to an idle library view.
function watchCloudSync(){
  let update=false,notice='',timer
  const idle=()=>currentTab()==='library'&&!$('modal').open&&document.activeElement!==$('note')
  // Pause incoming changes during an item or collection edit, including
  // while the user moves between fields. The modal can be replaced in place.
  let editing=false
  function editState(){
    const next=document.activeElement===$('note')||($('modal').open&&!!$('modal').querySelector('[name=notes],[name=parent]'))
    if(next===editing)return
    editing=next
    call('editing',next).catch(report)
  }
  const editorObserver=new MutationObserver(editState)
  editorObserver.observe($('modal'),{childList:true,attributes:true,attributeFilter:['open']})
  editorObserver.observe($('details'),{childList:true})
  document.addEventListener('focusin',editState)
  document.addEventListener('focusout',()=>queueMicrotask(editState))
  async function flush(){
    if(!idle())return
    if(update){
      update=false
      const next=await currentState()
      if(!idle()){update=true;return}
      data=next
      render()
      alignTabs(data.items)
    }
    if(notice){notify(notice,6000);notice=''}
  }
  function schedule(){
    if(timer)return
    timer=setTimeout(async()=>{
      try{await flush()}catch(e){notify(errorText(e))}
      finally{timer=0;if(update||notice)schedule()}
    },idle()?100:1000)
  }
  window.citeora.onCloudSync?.(({message,changed,error})=>{
    const panel=$('modal').open&&$('cloudFields')?.form
    if(panel)panel.dispatchEvent(new Event('syncstatus'))
    update||=!!changed
    if(!panel&&message&&(error||changed||/冲突|跳过|暂缓|未完成|失败|正在阅读|尚未同步/.test(message)))notice=errorText(message)
    if(update||notice)schedule()
  })
}
function siteEditor(index=-1,url=''){
  const sites=[...(prefs.websites||[])]
  const current=sites[index]||{name:url?new URL(url).hostname:'',url}
  modal(index<0?'添加常用网站':'编辑网站',input('label','名称',current.name,'required maxlength="200"')+input('url','网址',current.url,'type="url" required placeholder="https://"'),'保存',async f=>{
    const name=f.get('label').trim()
    if(!name)throw Error('请填写网站名称')
    const value={name,url:f.get('url').trim()}
    if(index<0)sites.push(value)
    else sites[index]=value
    await savePrefs({websites:sites})
  })
}
function setPanel(name,hide){
  $(name).hidden=hide
  localStorage.setItem(name,hide?'hidden':'open')
}
function title(){
  return names[nav]||tag()||folder(category())?.name||feed()?.title||'全部文献'
}
function navigate(key){
  navigationVersion++
  for(const f of data.feeds)if(key!=='f:'+f.id&&f.articles.length)f.articles=[]
  nav=key
  localStorage.setItem('nav',nav)
  selected=0
  articleIndex=-1
  checked.clear()
  filter=-1
  limit=200
  $('query').value=''
  $('list').scrollTop=0
  render()
}
function sidebar(){
  const all=active(),feeds=data.feeds,folders=data.collections
  const counts={all:all.length,stars:all.filter(i=>i.isStarred).length,reading:all.filter(i=>i.readStatus===1).length,
    trash:data.items.length-all.length,recent:all.filter(i=>Date.now()-i.dateAdded<=oneWeek).length,loose:all.filter(i=>!i.collectionIds.length).length}
  const row=(key,ico)=>navRow(key,names[key],ico,counts[key],nav)
  const collection=(parent,d=0)=>folders.filter(c=>c.parentId===parent).map(c=>{
    const sub=folders.some(child=>child.parentId===c.id),show=!folded.has(c.id)
    const arrow=sub?btn('fold',show?'chevron-down':'chevron-right',show?'折叠':'展开','toggle',c.id):''
    return navRow('c:'+c.id,c.name,'folder',all.filter(i=>i.collectionIds.includes(c.id)).length,nav,btn('folder-menu','ellipsis','分类操作','mini',c.id),arrow,d)+
      (sub&&show?collection(c.id,d+1):'')
  }).join('')
  const byTag=new Map()
  for(const it of all)for(const t of it.tags)byTag.set(t,(byTag.get(t)||0)+1)
  let text=row('all','library-big')+row('recent','clock-3')+row('stars','star')+row('reading','book-open')+row('loose','inbox')+row('trash','trash-2')
  const parts={library:{body:text}}
  text=collection(0)
  if(!folders.length)text+=btn('folder-new','folder-plus','新建分类','sideadd','','新建分类')
  parts.folders={action:btn('folder-new','plus','新建分类'),body:text}
  text=[...byTag].sort((a,b)=>a[0].localeCompare(b[0],'zh')).map(([t,n])=>navRow('t:'+t,t,'tag',n,nav)).join('')
  parts.tags={body:text||'<p class="sidebarEmpty">暂无标签</p>'}
  text=feeds.map(f=>navRow('f:'+f.id,f.title,'rss',f.unreadCount??f.articles.filter(a=>!a.read).length,nav,btn('feed-menu','ellipsis','订阅操作','mini',f.id))).join('')
  if(!feeds.length)text+=btn('feed-new','rss','添加订阅源','sideadd','','添加订阅源')
  parts.feeds={action:btn('feed-new','plus','添加订阅源'),body:text}
  const sites=prefs.websites||[]
  text=sites.map((s,i)=>navRow('w:'+i,s.name,'globe','',nav,btn('web-menu','ellipsis','网站操作','mini',i))).join('')
  if(!sites.length)text+=btn('web-new','globe','添加常用网站','sideadd','','添加网站')
  parts.sites={action:btn('web-new','plus','添加常用网站'),body:text}
  $('navigation').innerHTML=sidebarSections(prefs,parts)
}
function libraryItems(){
  const terms=searchText().split(/\s+/)
  const result=data.items.filter(it=>{
    if(!!it.deletedAt!==(nav==='trash'))return false
    if(nav==='recent'&&Date.now()-it.dateAdded>oneWeek)return false
    if(nav==='stars'&&!it.isStarred)return false
    if(nav==='reading'&&it.readStatus!==1)return false
    if(nav==='loose'&&it.collectionIds.length)return false
    if(tag()&&!it.tags.includes(tag()))return false
    if(category()&&!it.collectionIds.includes(category()))return false
    if(filter>=0 && it.readStatus!==filter)return false
    return !terms[0]||matches([it.title,it.author,it.publication,it.year,it.summary,it.doi,it.keywords,it.notes,it.tags.join(' '),it.bibKey].join(' ').toLowerCase(),terms)
  })
  const order=asc?1:-1
  return result.sort((a,b)=>order*(typeof a[sort]==='number'?a[sort]-b[sort]:String(a[sort]).localeCompare(String(b[sort]),'zh'))||b.id-a.id)
}
function renderList(){
  visible=libraryItems()
  const available=new Set(visible.map(it=>it.id))
  checked=new Set([...checked].filter(id=>available.has(id)))
  if(!available.has(selected))selected=visible[0]?.id||0
  const count=visible.length
  const heading=`<h1 class="truncate">${esc(title())}</h1><span class="count">${count}</span><div class="grow"></div>`
  $('listbar').innerHTML=heading+btn('filter','list-filter','按阅读状态筛选','subtle '+(filter>=0?'on':''),'',statusNames[filter]||'筛选')+
   btn('sort-menu','arrow-down-up','排序','subtle','','排序')+btn('list-menu','ellipsis','更多操作')
  if(count)$('list').innerHTML=table(visible,selected,checked,sort,asc,limit)
  else if(searchText()||filter>=0)$('list').innerHTML=emptyList('没有匹配的文献','试试其他关键词或清除筛选条件。','search',btn('clear','','清除筛选','link','','清除筛选'))
  else if(nav==='all')$('list').innerHTML=emptyLibrary
  else {
    const prompts={trash:'移入回收站的文献可在此恢复或永久删除。',stars:'点击文献旁的星形图标将它加入星标。',recent:'这里显示过去 7 天添加的文献。',reading:'打开未读 PDF 后，文献会出现在这里。',loose:'没有归入分类的文献会出现在这里。'}
    $('list').innerHTML=emptyList(nav==='trash'?'回收站是空的':'暂无文献',prompts[nav]||'从全部文献拖动条目到左侧分类，或直接导入。','inbox',category()?btn('import','import','导入文件','outline','','导入文件'):'')
  }
  if($('all'))$('all').indeterminate=!!checked.size&&checked.size!==count
  $('status').innerHTML=`<span>${checked.size?'已选 '+checked.size+' 篇':'共 '+count+' 篇文献'}</span><span class="grow"></span>`+(checked.size?
    btn('uncheck','','取消选择','link','','取消选择')+btn('bulk','ellipsis','批量操作','link','','批量操作'):
    count?btn('export-view','download','导出列表引用','link','','导出列表'):'')
  drawDetails()
}
function drawDetails(){
  const it=item()
  const d=$('details')
  const same=d.dataset.item===String(selected)
  d.dataset.item=String(selected)
  if(checked.size>1) {
    d.innerHTML=`<h2>已选择 ${checked.size} 篇</h2><div class="guide">${bulkActions().map(([label,ico,act])=>btn(act,ico,label,'','',''+label)).join('')}</div>`
  }else if(it){
    d.innerHTML=itemView(it,data.collections)
    $('readStatus')?.addEventListener('change',e=>batch('status',Number(e.target.value),[it.id]).catch(report))
    const note=$('note')
    note.oninput=()=>{
      it.notes=note.value
      $('noteState').textContent='保存中…'
      call('edit',it.id,{notes:note.value}).then(()=>{if(note.isConnected)$('noteState').textContent='已保存'}).catch(report)
    }
  }else d.innerHTML=data.items.length?emptyList('未选择文献','选择一篇文献查看详情','file-text'):startGuide
  if(!same)d.scrollTop=0
}
function renderFeed(f){
  const query=searchText(),terms=query.split(/\s+/)
  const list=f.articles.map((a,index)=>({...a,index})).filter(a=>!query||matches([a.title,a.author,a.summary].join(' ').toLowerCase(),terms))
  const count=list.length
  $('listbar').innerHTML=`<h1 class="truncate">${esc(f.title)}</h1><span class="count">${count}</span><span class="grow"></span>`+btn('refresh','refresh-cw','刷新订阅')+btn('feed-menu','ellipsis','订阅操作','icon',f.id)
  $('list').innerHTML=count?feedTable(list,articleIndex):emptyList('没有文章','刷新订阅或更换检索内容','rss')
  $('status').textContent=f.articles.filter(a=>!a.read).length+' 篇未读'+(f.updatedAt?' · 更新于 '+new Date(f.updatedAt).toLocaleString('zh-CN'):'')
  const current=list.find(a=>a.index===articleIndex)
  $('details').innerHTML=current?feedView(current):emptyList('选择一篇文章','在这里查看摘要并导入文献。','rss')
}
function render(){
  if((category()&&!folder(category()))||(nav.startsWith('f:')&&!feed())||(tag()&&!active().some(it=>it.tags.includes(tag()))))nav='all'
  sidebar()
  if(feed())renderFeed(feed())
  else renderList()
  icons()
}
async function refresh(){
  data=await currentState()
  render()
}
function selectRow(id,toggle=false,range=false){
  if(range && selected){
    const positions=[id,selected].map(v=>visible.findIndex(i=>i.id===v))
    checked=new Set(visible.slice(Math.min(...positions),Math.max(...positions)+1).map(i=>i.id))
  } else if(toggle) {
    if(checked.has(id))checked.delete(id)
    else checked.add(id)
  } else checked.clear()
  selected=checked.size?[...checked].at(-1):id
  renderList()
  icons()
}
async function batch(action,value,targets=ids()){
  if(!targets.length)return
  if(['trash','purge'].includes(action)) for(const id of targets){
    for(const pdf of item(id)?.extraPdfs||[])await closeTab(pdf.id)
    await closeTab(id)
  }
  await call('batch',targets,action,value)
  if(['trash','restore','purge','uncollect'].includes(action)) checked.clear()
  await refresh()
}
function bulkActions(){
  if(nav==='trash')return [['恢复文献','undo-2','restore'],['永久删除','trash-2','purge']]
  return [['导出引用','quote','cite'],['AI 助手','sparkles','assistant'],['加入分类','folder-plus','collect'],['添加标签','tag','tag'],['标为已读','check-check','read'],['标为未读','circle','unread'],['添加星标','star','batch-star'],['取消星标','star-off','unstar'],...(category()?[['移出此分类','folder-minus','uncollect']]:[]),['移入回收站','trash-2','trash']]
}
let importing
window.citeora.onImportProgress?.(value=>{
  if(!value){importing?.close();importing?.remove();importing=null;return}
  if(!importing){
    importing=document.createElement('dialog')
    importing.id='importProgress'
    importing.oncancel=event=>event.preventDefault()
    const en=document.documentElement.lang==='en'
    importing.innerHTML='<div class="dialogBody"><div class="between"><h3>'+
       (value.exporting?(en?'Exporting library backup':'正在导出文库备份'):(en?'Importing library backup':'正在导入文库备份'))+'</h3><span role="status"></span></div>'+
      '<progress style="width:100%;accent-color:var(--accent)"></progress><p class="hint">'+
      (value.exporting?(en?'Checking and saving PDFs. Please keep Citeora open.':'正在校验并保存 PDF，请等待导出完成。'):
       (en?'Checking PDFs and restoring items. Please keep Citeora open.':'正在校验 PDF 并恢复文献，请等待导入完成。'))+'</p></div>'
    document.body.append(importing)
    importing.showModal()
  }
  if(value.total){
    const bar=importing.querySelector('progress')
    bar.max=value.total
    bar.value=value.done
    importing.querySelector('span').textContent=value.done+' / '+value.total
  }
})
async function finishImport(result){
  if(!result)return
  const key=!result.backup&&category()?'c:'+category():'all'
  data=await call('state',0)
  navigate(key)
  if(result.ids?.length)selectRow(result.ids[0])
  const message=`新增 ${result.added} 篇，合并 ${result.merged} 篇，导入 ${result.pdfs} 个 PDF`
  const problems=[...result.errors,...result.warnings].map(errorText)
  if(problems.length)detailsBox('导入结果',message+'\n\n'+problems.slice(0,12).join('\n')+(problems.length>12?'\n另有 '+(problems.length-12)+' 条提示':''))
  else notify(message)
}
async function doImport(kind='any'){
  const result=await call('import',category(),kind)
  if(result)await finishImport(result)
}
function edit(it={},importing=false) {
  const record={collectionIds:category()?[category()]:[],tags:tag()?[tag()]:[],...it}
  editor(record,data.collections,async (value,download)=>{
    if(importing) return finishImport(await call('webImport',value,0,download))
    const id=await call('edit',it.id||0,value)
    if(!it.id)navigate(category()?'c:'+category():'all')
    checked.clear()
    selected=id
    await refresh()
    notify('文献已保存')
  },{importing})
}
function addSmart(query=''){
  smart(query,result=>edit(result,true),()=>edit())
}
function editFolder(f={}){
  folderEditor(data.collections,f,async id=>{
    data=await call('state',0)
    navigate('c:'+id)
  })
}
function editFeed(f={}){
  feedEditor(f,async id=>{
    data=await call('state',id)
    navigate('f:'+id)
  })
}
function assignFeed(target,source){
  Object.assign(target,source,{articleCount:source.articles.length,
    unreadCount:source.articles.reduce((n,a)=>n+Number(!a.read),0)})
}
async function readArticle(index){
  const f=feed(),article=f?.articles[index]
  if(!article)return
  articleIndex=index
  article.read=true
  f.unreadCount=f.articles.filter(a=>!a.read).length
  await call('markFeed',f.id,index,articleKey(article))
  if(f!==feed())return
  render()
  $('details').scrollTop=0
  document.querySelector('.row.feed.selected')?.scrollIntoView({block:'nearest'})
}
async function openFeed({id,first}){
  if(currentTab()!=='library')await activate('library')
  const version=++navigationVersion
  const detail=await call('feedDetail',id)
  if(version!==navigationVersion||currentTab()!=='library')return
  const target=data.feeds.find(f=>f.id===id)
  if(!target)return
  assignFeed(target,detail)
  navigate('f:'+id)
  if(first)await readArticle(detail.articles.findIndex(a=>articleKey(a)===first))
}
async function reloadFeed(f){
  if(f)notify('正在更新订阅…')
  const updates=await call('refreshFeeds',f?.id||0,activeFeedId())
  for(const update of updates)await applyFeedUpdate(update)
  if(f)notify('订阅已更新')
}
async function applyFeedUpdate({id,updatedAt,articleCount,unreadCount}){
  const source=data.feeds.find(row=>row.id===id)
  if(!source||source.updatedAt>=updatedAt)return
  Object.assign(source,{updatedAt,articleCount,unreadCount})
  // Don't redraw the library or disturb edits while each feed finishes.
  const count=document.querySelector(`[data-nav="f:${id}"] .count`)
  if(count)count.textContent=unreadCount
  if(source!==feed())return
  const detail=await call('feedDetail',id)
  if(source!==feed()||detail.updatedAt<source.updatedAt)return
  const key=articleKey(source.articles[articleIndex])
  assignFeed(source,detail)
  articleIndex=key?detail.articles.findIndex(a=>articleKey(a)===key):-1
  renderFeed(source)
  icons()
}
function setSort(key,direction){
  asc=direction??(sort===key?!asc:['title','author'].includes(key))
  sort=key
  localStorage.setItem('sort',sort)
  localStorage.setItem('asc',String(asc))
  render()
}

function folderMenu(anchor,id){
  const c=folder(id)
  menu(anchor,[['新建子分类','folder-plus',()=>editFolder({parentId:c.id})],['编辑或移动','pen-line',()=>editFolder(c)],null,
    ['删除分类','trash-2',()=>confirmAction('删除分类','删除“'+c.name+'”后，子分类将上移一级，文献仍保留在文库中。','删除分类',async ()=>{
      await call('folder',{id:c.id,remove:true})
      await refresh()
    }),'danger']])
}
function feedMenu(anchor,id){
  const f=data.feeds.find(x=>x.id===+id)
  menu(anchor,[['刷新订阅','refresh-cw',()=>reloadFeed(f)],['全部标为已读','check-check',async()=>{await call('markFeed',f.id,-1);await refresh()}],
    ['编辑订阅','pen-line',()=>editFeed(f)],['取消订阅','trash-2',()=>confirmAction('取消订阅','取消后，本机将移除这个订阅和已下载的文章。已加入文库的文章会保留。','取消订阅',async()=>{await call('removeFeed',f.id);await refresh()}),'danger']])
}
function itemMenu(anchor){
  const it=item()
  const commands=bulkActions().map(([label,ico,act])=>[label,ico,()=>action(act,'',anchor),['purge','trash'].includes(act)?'danger':''])
  if(!checked.size && it && nav!=='trash'){
    commands.unshift(['编辑文献','pen-line',()=>edit(it)],it.hasPrimaryAttachment?['阅读 PDF','book-open',()=>openReader(it)]:['添加 PDF','paperclip',()=>action('attach')],null)
  }
  menu(anchor,commands)
}
function openLibraryLink(address){
  return prefs.linkTarget==='external'?call('external',address):openWeb(address)
}
async function action(name,arg,anchor){
  const it=item(),f=feed()
  switch(name){
    case 'cancel': $('modal').close();break
    case 'option':return choose(+arg)
    case 'left':setPanel('sidebar',!$('sidebar').hidden);break
    case 'right':setPanel('details',!$('details').hidden);break
    case 'theme':return savePrefs({theme:document.documentElement.dataset.theme==='dark'?'light':'dark'})
    case 'settings':return settings({save:savePrefs,action,doImport})
    case 'show-update':return settings({save:savePrefs,action,doImport},7)
    case 'guide':return openGuide()
    case 'cloud':await releaseReaders();return cloudDialog(afterSync)
    case 'harmony-source':await releaseReaders();return folderDialog(afterSync)
    case 'huawei-account':await releaseReaders();return huaweiDialog(afterSync)
    case 'mirror':return mirrorDialog()
    case 'translation-settings':return translationSettings()
    case 'translate-input':return translateDialog()
    case 'translate-item':return translateDialog([it.title,it.summary].filter(Boolean).join('\n\n'),'标题与摘要')
    case 'translate-feed':{
      const article=f.articles[articleIndex]
      return translateDialog([article.title,article.summary].filter(Boolean).join('\n\n'),'订阅')
    }
    case 'assistant':return assistantDialog(ids().map(id=>item(id)).filter(Boolean),refresh)
    case 'ai-settings':return aiSettings()
    case 'web-new':return siteEditor()
    case 'web-save':{
      const url=pageUrl()
      await activate('library')
      return siteEditor(-1,url)
    }
    case 'web-translate':{
      const text=await call('browser','text')
      await activate('library')
      return translateDialog(text||'','网页选区或正文')
    }
    case 'web-menu':return menu(anchor,[['编辑网站','pen-line',()=>siteEditor(+arg)],['移除网站','trash-2',()=>confirmAction('移除网站','将从常用网站中移除此条目。','移除',()=>savePrefs({websites:prefs.websites.filter((_,i)=>i!==+arg)})),'danger']])
    case 'licenses':case 'about':case 'storage':return call(name)
    case 'close-tab':return closeTab(arg)
    case 'open':return openLibraryLink(arg)
    case 'web-original':return call('browser','original')
    case 'web-switch':return openWeb(pageUrl(),$('web').dataset.engine==='webview2'?'internal':'webview2')
    case 'link-settings':
      await activate('library')
      await settings({save:savePrefs,action,doImport},1)
      $('modal').querySelector('[name=linkTarget]')?.focus()
      break
    case 'web-import':{
      const url=pageUrl()
      await activate('library')
      addSmart(url)
      break
    }
    case 'outside':return call('external',pageUrl())
    case 'web-forward':case 'web-reload':case 'web-back':return call('browser',name.slice(4))
    case 'import':return doImport()
    case 'backup-import':return doImport('backup')
    case 'refs':return doImport('refs')
    case 'manual':edit();break
    case 'smart':addSmart();break
    case 'identify':{
      anchor.disabled=true
      const hint=await lookupHint(it)
      anchor.disabled=false
      if(!anchor.isConnected||currentTab()!=='library'||$('modal').open)break
      smart(hint,result=>{
        const updated={...it}
        for(const [key,value] of Object.entries(result)){
          if(value && !['tags','notes','pdfUrl','bibKey'].includes(key)) updated[key]=value
        }
        edit(updated)
      },()=>edit(it))
      break
    }
    case 'add-menu':
      menu(anchor,[
        ['智能导入','scan-search',()=>addSmart()],['手动录入','pen-line',()=>edit()],['导入 PDF','file-text',()=>doImport('pdf')],
        ['导入文献文件','files',()=>doImport('refs')],['导入文库备份','archive-restore',()=>doImport('backup')],null,
        ['浏览网页','globe',()=>modal('打开网页',input('url','网址','','placeholder="https://" required'),'访问',form=>{
          let address=form.get('url').trim()
          if(!/^https?:\/\//i.test(address))address='https://'+address
          return openWeb(address)
        })]
      ]);break
    case 'clear':navigate(nav);break
    case 'folder-new':editFolder();break
    case 'folder-menu':folderMenu(anchor,arg);break
    case 'fold':
      if(folded.has(+arg))folded.delete(+arg)
      else folded.add(+arg)
      localStorage.setItem('folded',JSON.stringify([...folded]))
      sidebar();icons();break
    case 'feed-new':editFeed();break
    case 'feed-menu':feedMenu(anchor,arg);break
    case 'refresh':return reloadFeed(f)
    case 'feed-save':{
      const a=f.articles[articleIndex]
      edit({title:a.title,author:a.author,link:a.link,summary:a.summary,year:a.date?new Date(a.date).getFullYear():0,publication:f.title},true)
      break
    }
    case 'category':navigate('c:'+arg);break
    case 'tag-view':navigate('t:'+arg);break
    case 'filter':
      menu(anchor,['全部状态',...statusNames].map((label,i)=>[label,filter===i-1?'check':'circle',()=>{filter=i-1;checked.clear();render()}]));break
    case 'sort':setSort(arg);break
    case 'sort-menu':
      menu(anchor,[...Object.entries({dateAdded:'添加时间',dateModified:'修改时间',title:'文献标题',author:'作者',year:'出版年份'}).map(([key,label])=>[label,key===sort?'check':'circle',()=>setSort(key)]),
        null,['升序',asc?'check':'arrow-up',()=>setSort(sort,true)],['降序',asc?'arrow-down':'check',()=>setSort(sort,false)]]);break
    case 'list-menu':{
      const rows=[['选择全部','list-checks',()=>{checked=new Set(visible.map(i=>i.id));render()}],['导出列表引用','quote',()=>action('export-view')]]
      if(nav==='trash'&&visible.length)rows.push(['永久删除当前列表','trash-2',()=>action('purge-list'),'danger'])
      rows.push(null,['设置与备份','settings',()=>action('settings')])
      menu(anchor,rows);break
    }
    case 'item-menu':case 'bulk':itemMenu(anchor);break
    case 'uncheck':checked.clear();render();break
    case 'more':limit+=200;render();break
    case 'star':return batch('star',!item(arg).isStarred,[+arg])
    case 'batch-star':case 'unstar':return batch('star',name==='batch-star')
    case 'read':case 'unread':return batch('status',name==='read'?2:0)
    case 'edit':if(it)edit(it);break
    case 'attach':
      if(it && await call('attach',it.id)){await refresh();notify('PDF 已添加')}
      break
    case 'pdf':{
      const pdf=Number(arg)<0?it?.extraPdfs?.find(file=>file.id===Number(arg)):item(arg)
      if(pdf)return openReader(pdf)
      break
    }
    case 'export-pdf':if(await call('exportPdf',Number(arg)||it.id))notify('已另存原始 PDF');break
    case 'cite':case 'export-view':{
      const target=name==='cite'?ids():visible.map(i=>i.id)
      if(!target.length)return notify('请先选择文献')
      return citation(target)
    }
    case 'collect':{
      const rows=tree(data.collections).map(c=>['　'.repeat(c.depth)+c.name,'folder',async()=>{await batch('collect',c.id);notify('已加入“'+c.name+'”')}])
      rows.push(['新建并加入分类','folder-plus',()=>folderEditor(data.collections,{},id=>batch('collect',id))])
      menu(anchor,rows)
      break
    }
    case 'tag':modal('添加标签',input('label','标签名称','','required maxlength="128"'),'添加',form=>batch('tag',form.get('label')));break
    case 'uncollect':return batch('uncollect',category())
    case 'trash':await batch('trash');notify('已移入回收站');break
    case 'restore':await batch('restore');notify('已恢复到文献库');break
    case 'purge':case 'purge-list':{
      const targets=name==='purge'?ids():visible.map(it=>it.id)
      confirmAction('永久删除','永久删除这 '+targets.length+' 篇文献及其本地附件？此操作无法撤销，不会删除导入前的源文件。','永久删除',()=>batch('purge',null,targets))
      break
    }
  }
}
document.addEventListener('click',async e=>{
  const el=e.target
  const button=el.closest('[data-do]')
  const tab=el.closest('[data-tab]')
  const navEl=el.closest('[data-nav]')
  const row=el.closest('.row')
  $('menu').hidden=true
  try{
    const repository=el.closest('a.repositoryLink')
    if(repository){
      e.preventDefault()
      return await call('external',repository.href)
    }
    if(button)return await action(button.dataset.do,button.dataset.arg,button)
    if(tab)return await activate(tab.dataset.tab)
    if(navEl?.dataset.nav.startsWith('w:'))return await openLibraryLink(prefs.websites[Number(navEl.dataset.nav.slice(2))].url)
    if(navEl?.dataset.nav.startsWith('f:'))return await openFeed({id:Number(navEl.dataset.nav.slice(2))})
    if(navEl)return navigate(navEl.dataset.nav)
    if(el.id==='all'){
      checked=el.checked?new Set(visible.map(i=>i.id)):new Set()
      if(checked.size===1)selected=[...checked][0]
      return render()
    }
    if(row?.dataset.id) {
      if(e.detail>1){const it=item(row.dataset.id);if(it.hasPrimaryAttachment)return await openReader(it);if(!it.deletedAt)edit(it);return}
      selectRow(+row.dataset.id,el.hasAttribute('data-check')||e.ctrlKey,e.shiftKey)
    }
    if(row?.dataset.article)await readArticle(Number(row.dataset.article))
  }catch(err){report(err)}
})
document.addEventListener('contextmenu',e=>{
  const row=e.target.closest('.row[data-id]'),key=e.target.closest('[data-nav]')?.dataset.nav
  const anchor={left:e.clientX,bottom:e.clientY}
  if(row){
    if(!checked.has(+row.dataset.id))selectRow(+row.dataset.id)
    itemMenu(anchor)
  }else if(key?.startsWith('c:'))folderMenu(anchor,key.slice(2))
  else if(key?.startsWith('f:'))feedMenu(anchor,key.slice(2))
})
$('query').oninput=()=>{selected=0;checked.clear();limit=200;render();$('list').scrollTop=0}
$('list').addEventListener('scroll',()=>{
  const el=$('list')
  if(!feed() && visible.length>limit && el.scrollTop+el.clientHeight>=el.scrollHeight-80){limit+=200;renderList();icons()}
})
document.addEventListener('keydown',e=>{
  if($('modal').open)return
  if(e.key==='Escape')$('menu').hidden=true
  if(currentTab()!=='library'){
    if(e.ctrlKey&&e.key.toLowerCase()==='w'){e.preventDefault();closeTab(currentTab()).catch(report)}
    return
  }
  const editing=e.target.closest('textarea,input,select')
  if(e.ctrlKey){
    const key=e.key.toLowerCase()
    if(key==='k'||key==='f') {e.preventDefault();$('query').select();return}
    if(['n','o','e'].includes(key)){
      e.preventDefault()
      action(({n:'manual',o:'import',e:'cite'})[key]).catch(report)
      return
    }
    if(key==='a'&&!editing&&!feed()){e.preventDefault();checked=new Set(visible.map(it=>it.id));render()}
  }
  if(editing||feed()||!selected)return
  if(e.key==='Delete'&&nav!=='trash')action('trash').catch(report)
  if(e.key==='Enter'&&!e.target.closest('button')&&item()?.hasPrimaryAttachment)openReader(item()).catch(report)
  if(['ArrowUp','ArrowDown'].includes(e.key)){
    e.preventDefault()
    const next=visible[visible.findIndex(x=>x.id===selected)+(e.key==='ArrowDown'?1:-1)]
    if(next){selectRow(next.id);document.querySelector('.row.selected')?.scrollIntoView({block:'nearest'})}
  }
})
let drag=null
function clearDrop(){
  document.querySelectorAll('.drophere,.before').forEach(n=>n.classList.remove('drophere','before'))
  $('drag').hidden=true
}
document.addEventListener('dragstart',e=>{
  const row=e.target.closest('[data-id]'),key=e.target.closest('[data-nav]')?.dataset.nav
  if(row)drag={items:checked.has(+row.dataset.id)?[...checked]:[+row.dataset.id]}
  else if(key?.startsWith('c:'))drag={folder:+key.slice(2)}
  if(drag)e.dataTransfer.setData('text/plain','Citeora')
})
document.addEventListener('dragend',()=>{drag=null;clearDrop()})
document.addEventListener('dragover',e=>{
  if(currentTab()!=='library'||$('modal').open)return
  if(e.dataTransfer.types.includes('Files')){e.preventDefault();$('drag').hidden=false;return}
  if(!drag)return
  clearDrop()
  const node=e.target.closest('[data-nav]'),key=node?.dataset.nav
  if(key?.startsWith('c:') || (key==='all'&&drag.folder)){
    e.preventDefault()
    node.classList.add(drag.folder && key!=='all' && e.clientY-node.getBoundingClientRect().top<10?'before':'drophere')
  }
})
document.addEventListener('dragleave',e=>{if(!e.relatedTarget)clearDrop()})
document.addEventListener('drop',async e=>{
  e.preventDefault()
  const target=e.target.closest('[data-nav]'),key=target?.dataset.nav
  const before=target?.classList.contains('before')
  clearDrop()
  const source=drag
  drag=null
  if(currentTab()!=='library'||$('modal').open)return
  try{
    const id=key?.startsWith('c:')?Number(key.slice(2)):0
    if(e.dataTransfer.files.length)return await finishImport(await window.citeora.drop(Array.from(e.dataTransfer.files),id||category()))
    if(!source||(!id&&key!=='all'))return
    if(source.folder && source.folder!==id){
      await call('folder',{...folder(source.folder),parentId:before?folder(id).parentId:id,before:before?id:0})
      await refresh()
    }else if(source.items&&id){
      await batch('collect',id,source.items)
      notify('已加入“'+folder(id).name+'”')
    }
  }catch(err){report(err)}
})
let feedTimer,feedRefresh
function refreshSubscriptions(){
  if(!data.feeds.length||!prefs.feedRefreshMinutes)return
  // Keep cached articles available while requests are pending or offline.
  if(!feedRefresh)feedRefresh=reloadFeed().catch(()=>{}).finally(()=>{feedRefresh=null})
  return feedRefresh
}
function scheduleFeeds(){
  const wasOff=feedTimer===undefined
  clearInterval(feedTimer)
  feedTimer=undefined
  if(!prefs.feedRefreshMinutes)return
  feedTimer=setInterval(refreshSubscriptions,prefs.feedRefreshMinutes*60000)
  if(wasOff)void refreshSubscriptions()
}
async function boot(){
  await loadPrefs()
  osTheme.addEventListener('change',()=>applyTheme(theme))
  for(const name of ['sidebar','details'])setPanel(name,localStorage.getItem(name)==='hidden')
  await refresh()
  initTabs(data.items,refresh)
  watchCloudSync()
  watchFeedAlerts({openFeed,lookup:id=>data.feeds.find(f=>f.id===id),webActive:()=>currentTab()==='web'})
  setInterval(async()=>{
    if(currentTab()!=='library'||$('modal').open||document.activeElement===$('note'))return
    const status=await call('cloudStatus')
    if(!status.auto||status.busy||status.harmonySync)return
    try{
      await releaseReaders()
      const text=await call('cloudRun')
      if(currentTab()==='library'&&!$('modal').open)await afterSync()
      if(text.includes('冲突'))notify(text)
    }catch(e){report(e)}
  },600000)
  setInterval(async()=>{
    const status=await call('mirrorStatus')
    if(status.auto&&!status.busy)await call('mirrorRun').catch(report)
  },900000)
  window.citeora.onFeedProgress(update=>applyFeedUpdate(update).catch(()=>{}))
  scheduleFeeds()
  watchUpdates()
  window.addEventListener('online',refreshSubscriptions)
}
window.addEventListener('unhandledrejection',e=>report(e.reason))
boot().catch(report)
