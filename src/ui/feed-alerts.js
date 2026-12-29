import {$,esc,icon,icons,modal,notify,report} from './common.js'

// Keep notifications separate from the normal status toast. They must not
// interrupt a note, replace a dialog, or navigate until the reader chooses.
export function watchFeedAlerts({openFeed,lookup,webActive}){
  const pending=new Map()
  const card=document.createElement('aside')
  card.id='feedNotice'
  card.hidden=true
  card.setAttribute('aria-live','polite')
  card.setAttribute('translate','no')
  document.body.append(card)
  let hideTimer,waitTimer,requested
  const en=()=>document.documentElement.lang==='en'
  const blocked=()=>!!document.querySelector('dialog[open]')
  const count=n=>en()?(n===1?'1 new article':n+' new articles'):'新增 '+n+' 篇文章'
  function hide(){
    clearTimeout(hideTimer)
    card.hidden=true
    pending.clear()
  }
  function choose(rows){
    const active=rows.filter(r=>lookup(r.id))
    if(!active.length)return notify(en()?'This feed was removed.':'订阅已不存在')
    if(active.length===1)return openFeed(active[0]).catch(report)
    const form=modal(en()?'Feed updates':'订阅更新',active.map(r=>
      '<button type="button" class="outline feedChoice" data-feed-choice="'+r.id+'">'+icon('rss')+
      '<span translate="no" class="grow truncate">'+esc(lookup(r.id).title)+'</span><small translate="no">'+count(r.added)+'</small></button>'
      ).join(''),null,null,{cancel:en()?'Close':'关闭'})
    form.querySelectorAll('[data-feed-choice]').forEach(button=>{
      button.onclick=()=>{
        $('modal').close()
        openFeed(active.find(r=>r.id===+button.dataset.feedChoice)).catch(report)
      }
    })
  }
  function present(){
    clearTimeout(waitTimer)
    if(!requested&&!pending.size)return
    if(blocked()||(requested?document.activeElement===$('note'):webActive())){
      waitTimer=setTimeout(present,1000)
      return
    }
    if(requested){
      const rows=requested
      requested=null
      rows.forEach(r=>pending.delete(r.id))
      card.hidden=true
      choose(rows)
      if(pending.size)waitTimer=setTimeout(present,1000)
      return
    }
    const rows=[...pending.values()]
    const total=rows.reduce((a,b)=>a+b.added,0)
    const label=rows.length===1?lookup(rows[0].id)?.title:(en()?rows.length+' feeds':rows.length+' 个订阅源')
    const close=en()?'Dismiss':'关闭'
    card.innerHTML='<button type="button" id="feedNoticeOpen">'+icon('rss')+
      '<span class="grow"><b>'+count(total)+'</b><small class="truncate">'+esc(label||'RSS')+'</small></span>'+
      '<span class="feedJump">'+(en()?'View':'查看')+'</span></button>'+
      '<button type="button" aria-label="'+close+'" id="feedNoticeClose" class="icon">'+icon('x')+'</button>'
    $('feedNoticeOpen').onclick=()=>{hide();choose(rows)}
    $('feedNoticeClose').onclick=hide
    card.hidden=false
    icons()
    clearTimeout(hideTimer)
    hideTimer=setTimeout(hide,16000)
  }
  window.citeora.onFeedNews?.(({rows,open})=>{
    if(!rows.length){requested=null;hide();return}
    if(open)requested=rows
    else for(const row of rows){
      const prior=pending.get(row.id)
      pending.set(row.id,{...row,added:row.added+(prior?.added||0)})
    }
    present()
  })
}
