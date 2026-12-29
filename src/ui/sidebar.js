import {icon,report} from './common.js'

const groups={library:'文献库',folders:'我的分类',tags:'标签',feeds:'RSS 订阅',sites:'常用网站'}
const defaults=Object.keys(groups)
const order=p=>p.sidebarOrder?.split(',')||[...defaults]

export function sidebarSections(p,parts){
  return order(p).filter(key=>!p.sidebarHidden?.includes(key)).map(key=>
    `<section data-sidebar-group="${key}"><div class="group">${groups[key]}${parts[key].action||''}</div>${parts[key].body}</section>`
  ).join('')||'<button type="button" class="sideadd" data-do="settings">设置侧栏分组</button>'
}

export function sidebarControls(p){
  const rows=order(p).map(key=>`<div class="layoutRow" data-sidebar-key="${key}">
    <span class="layoutGrip" draggable="true" title="拖动排序">${icon('grip-vertical')}</span>
    <label class="check grow"><input type="checkbox" ${p.sidebarHidden?.includes(key)?'':'checked'}>${groups[key]}</label>
    <button type="button" class="icon" data-move="-1" title="上移" aria-label="上移">${icon('arrow-up')}</button>
    <button type="button" class="icon" data-move="1" title="下移" aria-label="下移">${icon('arrow-down')}</button>
  </div>`).join('')
  return `<div class="layoutEditor">
    <div class="between"><h3>侧栏分组</h3><button type="button" class="link" data-reset-sidebar>恢复默认</button></div>
    <p class="hint">勾选要显示的分组，拖动或用箭头调整顺序。</p>
    <div class="layoutRows">${rows}</div></div>`
}

export function bindSidebar(form,save){
  const container=form.querySelector('.layoutRows')
  const rows=()=>[...container.children]
  const key=row=>row.dataset.sidebarKey
  const check=row=>row.querySelector('input')
  function boundaries(){
    rows().forEach((row,i)=>{
      row.querySelector('[data-move="-1"]').disabled=i===0
      row.querySelector('[data-move="1"]').disabled=i===container.childElementCount-1
    })
  }
  function persist(){
    boundaries()
    const list=rows()
    save({sidebarOrder:list.map(key).join(','),sidebarHidden:list.filter(row=>!check(row).checked).map(key)}).catch(report)
  }
  boundaries()
  form.querySelector('[data-reset-sidebar]').onclick=()=>{
    const list=rows()
    for(const name of defaults){
      const row=list.find(r=>key(r)===name)
      check(row).checked=true
      container.append(row)
    }
    persist()
  }
  container.onchange=persist
  container.onclick=e=>{
    const button=e.target.closest('[data-move]')
    if(!button)return
    const row=button.closest('.layoutRow')
    if(button.dataset.move==='-1')row.previousElementSibling?.before(row)
    else row.nextElementSibling?.after(row)
    persist()
    if(button.disabled)check(row).focus()
    else button.focus()
  }
  let dragged
  function clear(){
    dragged=null
    rows().forEach(row=>row.classList.remove('dropAbove','dropBelow'))
  }
  function target(e){
    const row=e.target.closest('.layoutRow')
    if(!dragged||!row||row===dragged)return
    e.preventDefault()
    const box=row.getBoundingClientRect()
    return {row,above:e.clientY<box.top+box.height/2}
  }
  container.ondragstart=e=>{
    if(!e.target.closest('.layoutGrip'))return
    dragged=e.target.closest('.layoutRow')
    e.dataTransfer.effectAllowed='move'
    e.dataTransfer.setData('text/plain',key(dragged))
    e.dataTransfer.setDragImage(dragged,15,15)
  }
  container.ondragover=e=>{
    rows().forEach(row=>row.classList.remove('dropAbove','dropBelow'))
    const dest=target(e)
    if(dest)dest.row.classList.add(dest.above?'dropAbove':'dropBelow')
  }
  container.ondrop=e=>{
    const dest=target(e)
    if(dest){
      if(dest.above)dest.row.before(dragged)
      else dest.row.after(dragged)
      persist()
    }
    clear()
  }
  container.ondragend=clear
}
