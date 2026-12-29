import {loadPdfBytes} from './pdf-bytes.js'
import {$,esc,icon,btn,call,notify,icons,report} from './common.js'
import {mountReader} from './reader.js'

const readers=new Map()
let active='library',url='',pageTitle='',onReturn
// Tabs retain labels, not PDF bytes, workers, or page canvases. Keep just
// the last reader warm for a short trip to the library, then evict it too.
let resident, idleTimer, navigation=0, releasing=Promise.resolve(), readQueue=Promise.resolve()
const idleDelay=20000
window.citeora.onClosing(releaseReaders)
export const currentTab=()=>active
export function releaseReaders(){
  clearTimeout(idleTimer)
  if(!resident)return releasing
  const old=resident
  resident=null
  // Flush the current editor while its frame is still connected. A new
  // session must not load an obsolete snapshot or inherit readerClosed.
  const finished=(async()=>{
    try{await old.mount?.dispose()}finally{
      old.host.remove()
      await old.release()
    }
  })()
  // The triggering action receives the failure. An isolated close error
  // must not prevent this window from opening any future PDF.
  releasing=finished.catch(()=>{})
  return finished
}
function queuePdf(session){
  // A previous read cannot be interrupted once dispatched to Electron. Do
  // not launch a second large transfer or start a now-obsolete request.
  const reading=readQueue.then(()=>loadPdfBytes(session.id,true,()=>resident===session))
  readQueue=reading.then(()=>{},()=>{})
  return reading
}
function readerItem(items,id){
  if(id>0)return items.find(it=>it.id===id&&!it.deletedAt&&it.hasPrimaryAttachment)
  for(const it of items){
    if(it.deletedAt)continue
    const attachment=it.extraPdfs?.find(pdf=>pdf.id===id)
    if(attachment)return attachment
  }
}
export function alignTabs(items){
  for(const [id,rec] of readers){
    const item=readerItem(items,id)
    if(item)rec.title=item.title
    else {
      readers.delete(id)
      if(resident?.id===id)releaseReaders().catch(report)
    }
  }
  paintTabs()
}
export function initTabs(items,refresh) {
  onReturn=refresh
  let saved=[]
  try {saved=JSON.parse(localStorage.getItem('openTabs')||'[]')} catch {}
  for(const id of Array.isArray(saved)?saved:[]) {
    const item=readerItem(items,id)
    if(item)readers.set(id,{title:item.title})
  }
  paintTabs()
}
function paintTabs(){
  const tab=(id,title,symbol)=>`<div class="tab ${id===active?'active':''}" data-tab="${id}" title="${esc(title)}">${icon(symbol)}<span class="truncate grow">${esc(title)}</span>${id==='library'?'':btn('close-tab','x','关闭标签','icon',id)}</div>`
  $('tabs').innerHTML=tab('library','文献库','library-big')+[...readers].map(([id,{title}])=>tab(id,title,'file-text')).join('')+(url?tab('web',pageTitle||'网页','globe'):'')
  localStorage.setItem('openTabs',JSON.stringify([...readers.keys()]))
  icons()
}
export async function activate(id,address,engine){
  if(!['library','web'].includes(id)){
    id=Number(id)
    if(!readers.has(id))return
  }
  const ticket=++navigation
  if(active==='web' && id!=='web')await call('browser','hide')
  if(ticket!==navigation)return
  active=id
  $('toast').hidden=true
  $('library').hidden=id!=='library'
  $('readers').hidden=typeof id!=='number'
  $('web').hidden=id!=='web'
  $('menu').hidden=true
  clearTimeout(idleTimer)
  paintTabs()
  if(typeof id!=='number'){
    if(resident)idleTimer=setTimeout(()=>releaseReaders().catch(report),idleDelay)
    if(id==='library')return onReturn?.()
    return address?call('browser','open',address,engine):call('browser','show')
  }
  if(resident?.id===id){
    resident.host.querySelector('iframe')?.contentWindow?.dispatchEvent(new Event('resize'))
    return
  }
  await releaseReaders()
  if(ticket!==navigation||!readers.has(id))return
  const host=document.createElement('div')
  host.className='readerHost'
  $('readers').append(host)
  const opening=call('reader',id)
  let closed
  const release=()=>closed??=opening.catch(()=>{}).then(()=>call('readerClosed',id))
  const session=resident={id,host,release}
  try{
    const [saved,prefs]=await Promise.all([opening,call('preferences')])
    if(session!==resident)return
    const reader={...saved}
    for(const [key,setting] of [['theme','readerTheme'],['fitMode','readerZoom'],['viewMode','readerLayout']]){
      if(prefs[setting]&&prefs[setting]!=='last')reader[key]=prefs[setting]
    }
    session.mount=mountReader(host,{title:readers.get(id).title,reader},{
      load:()=>queuePdf(session),
      save:reader=>call('saveReader',id,reader),
      close:()=>closeTab(id).catch(report),
      unavailable:release,
      openUrl:address=>openWeb(address).catch(report),notify
    })
    await session.mount.ready
  }catch(error){
    if(session!==resident)return
    await releaseReaders()
    throw error
  }
}
export function openReader(item) {
  readers.set(item.id,{title:item.title})
  return activate(item.id)
}
export async function closeTab(id) {
  if(id==='web'){
    await call('browser','close')
    url='';pageTitle=''
  } else {
    id=Number(id)
    if(!readers.delete(id))return
    if(resident?.id===id)await releaseReaders()
    if(readers.has(id))return
  }
  if(active===id)await activate('library')
  else paintTabs()
}
export async function openWeb(address,engine){
  const target=new URL(address)
  if(!['http:','https:'].includes(target.protocol)||target.username||target.password) throw Error('此链接无法打开')
  url=target.href
  pageTitle=target.hostname
  $('address').value=url
  showBlocked()
  $('webLoading').hidden=false
  await activate('web',target.href,engine)
}
export const pageUrl=()=>url
function showBlocked({blocked=false,failed=false,network=false}={}){
  blocked=blocked||failed||network
  $('webBlocked').hidden=!blocked
  $('webProblem').hidden=failed||network
  $('webUnavailable').hidden=!failed
  $('webNetwork').hidden=!network
  $('webRetry').hidden=!(failed||network)
  $('webOriginal').hidden=failed||network
  $('webUseEdge').hidden=$('web').dataset.engine==='webview2'
  $('webUseDefault').hidden=!$('webUseEdge').hidden
  $('webHost').textContent=blocked?new URL(url).host:''
  for(const action of ['web-translate','web-import']){
    document.querySelector('[data-do="'+action+'"]').disabled=blocked
  }
}
window.citeora.onPage(state=>{
  if(!url)return
  if(state.url && /^https?:/i.test(state.url))url=state.url
  const host=new URL(url).hostname
  pageTitle=state.blocked||state.failed?host:state.title||host
  $('web').dataset.engine=state.engine||'internal'
  $('webEngine').hidden=state.engine!=='webview2'
  $('webEngine').title=state.version?'WebView2 '+state.version:'WebView2'
  $('webLoading').hidden=!state.loading||state.blocked
  showBlocked(state)
  if(document.activeElement!==$('address'))$('address').value=url
  document.querySelector('[data-do="web-back"]').disabled=!state.back
  document.querySelector('[data-do="web-forward"]').disabled=!state.forward
  $('address').title=state.message||''
  paintTabs()
})
$('address').onkeydown=e=>{
  if(e.key==='Enter'){
    const input=e.target.value.trim()
    e.target.blur()
    openWeb(/^https?:\/\//i.test(input)?input:'https://'+input,$('web').dataset.engine).catch(report)
  }
}
