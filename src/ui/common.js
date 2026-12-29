import { displayResult, reportText } from './messages.js'

export const $ = id=>document.getElementById(id)
export const esc=value=>String(value??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]))
export const call=async (name,...args)=>{
  if(name==='state'||name==='feedDetail')return JSON.parse(new TextDecoder().decode(await window.citeora.readListBytes(name,...args)))
  return displayResult(name,await window.citeora.call(name,...args))
}
export const icon=(name,cls='')=>`<i data-lucide="${name}" class="${cls}"></i>`
export const btn=(action,name,title,cls='icon',arg='',text='')=>`<button type="button" data-do="${action}" data-arg="${esc(arg)}" title="${esc(title)}" class="${cls}">${name?icon(name):''}${esc(text)}</button>`
export const icons=()=>window.lucide.createIcons()
export const date=ms=>ms?new Date(ms).toLocaleDateString('zh-CN'):''
export const statusNames=['未读','在读','已读']
export const itemTypes={journalArticle:'期刊论文',conferencePaper:'会议论文',preprint:'预印本',book:'图书',bookChapter:'图书章节',thesis:'博士论文',mastersthesis:'硕士论文',unclassifiedThesis:'学位论文',report:'报告',webpage:'网页',patent:'专利',standard:'标准',dataset:'数据集',software:'软件',online:'在线资源',misc:'其他文献'}
export const errorText=reportText
let timer, menuActions=[]
export function notify(text,ms=3400) {
  clearTimeout(timer)
  const toast=$('toast')
  toast.textContent=text
  toast.hidden=false
  timer=setTimeout(()=>toast.hidden=true,ms)
}
export function report(err) {
  const msg=errorText(err)
  if($('modal').open) $('formError').textContent=msg
  else notify(msg,5500)
}
export function menu(anchor,rows) {
  const node=$('menu')
  menuActions=rows
  node.innerHTML=rows.map((r,i)=>!r?'<hr>':btn('option',r[1],r[0],r[3]||'',i,r[0])).join('')
  icons()
  node.hidden=false
  const pos=anchor.getBoundingClientRect?.()||anchor
  node.style.left=Math.max(6,Math.min(pos.left,innerWidth-node.offsetWidth-10))+'px'
  node.style.top=Math.max(6,Math.min(pos.bottom+4,innerHeight-node.offsetHeight-10))+'px'
}
export function choose(i){return menuActions[i]?.[2]?.()}
export const options=(items,value)=>Object.entries(items).map(([v,label])=>`<option value="${esc(v)}" ${String(v)===String(value)?'selected':''}>${esc(label)}</option>`).join('')
export const input=(key,title,value='',extra='',full=false)=>`<label class="${full?'full':''}">${title}<input name="${key}" value="${esc(value)}" ${extra}></label>`
export const textarea=(key,title,value='',rows=3)=>`<label class="full">${title}<textarea name="${key}" rows="${rows}">${esc(value)}</textarea></label>`
export const select=(key,title,choices,value)=>`<label>${title}<select name="${key}">${options(choices,value)}</select></label>`

let dialogSerial=0
export function modal(title,body,accept,submit,{wide=false,danger=false,extra='',cancel='取消'}={}) {
  const d=$('modal'),serial=++dialogSerial
  d.className=wide?'wide':''
  d.innerHTML=`<form><div class="dialogTitle between"><h2>${esc(title)}</h2>${btn('cancel','x','关闭')}</div>
    <div class="dialogBody">${body}<span id="formError" class="error"></span></div>
    <footer>${extra}<div class="grow"></div><button type="button" class="outline" data-do="cancel">${cancel}</button>
    ${accept?`<button type="submit" class="primary ${danger?'danger':''}">${accept}</button>`:''}</footer></form>`
  icons()
  if(!d.open)d.showModal()
  const form=d.querySelector('form')
  const focus=form.querySelector('[autofocus],input:not([type=checkbox]),textarea:not([readonly])')
  focus?.focus()
  form.onsubmit=async e=>{
    e.preventDefault()
    if(!submit)return
    const b=form.querySelector('button[type=submit]')
    if(b.disabled)return
    b.disabled=true
    b.textContent='处理中…'
    $('formError').textContent=''
    try{
      const result=await submit(new FormData(form),form)
      if(dialogSerial===serial && result!==false)d.close()
    }catch(err){if(serial===dialogSerial)report(err)}
    finally{b.disabled=false;b.textContent=accept}
  }
  return form
}
export const confirmAction=(title,message,accept,action)=>modal(title,`<p>${esc(message)}</p>`,accept,action,{danger:true})
export function detailsBox(title,description){
  modal(title,`<p class="selectable">${esc(description)}</p>`,null,null,{cancel:'知道了'})
}

export function tree(list,parentId=0,depth=0) {
  return list.filter(c=>c.parentId===parentId).flatMap(c=>[{...c,depth},...tree(list,c.id,depth+1)])
}
