'use strict'

// IEEE RSS still supplies HTTP document links. Use the HTTPS version
// for navigation without rewriting the user's saved record or feed.
function webUrl(input){
  const url=new URL(input)
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw Error('请使用有效的 HTTP 或 HTTPS 网址')
  if(url.protocol==='http:'&&url.host==='ieeexplore.ieee.org'&&/^\/(?:abstract\/)?document\/\d+(?:\/|$)/.test(url.pathname)){
    url.protocol='https:'
  }
  return url.href
}

// Some publishers serve their 418 notice with an HTTP 200 status. Inspect
// just the title or leading heading locally, never search the article for 418.
const notice=/^(?:#\s*)?Unusual\s+Traffic\s+Detected\s*\(\s*Error\s+418\s*\)\s*$/i
const headingCheck=String.raw`(() => {
  const heading = document.querySelector('h1')
  let first = heading || document.body?.firstChild
  while(first && (first.nodeType===8 || (first.nodeType===3 && !first.data.trim()) ||
      first.matches?.('script,style,link,meta,noscript,[hidden]'))) first=first.nextSibling
  const text = first?.nodeType===3 ? first.data : first?.innerText
  const line = text?.trim().split(/\r?\n/, 1)[0] || ''
  return ${notice}.test(line)
})()`

function watchAccess(page,notify){
  const state={blocked:false,requested:'',pending:false}
  let generation=0,dismissed=false
  function block(){
    if(dismissed||state.blocked||state.pending)return
    state.blocked=true
    notify()
  }
  page.on('did-start-navigation',event=>{
    if(!event.isMainFrame||event.isSameDocument)return
    generation++
    state.pending=true
    state.requested=event.url
    state.blocked=false
    notify()
  })
  page.on('did-navigate',(_event,url,status)=>{
    // did-navigate only reports committed top-level documents.
    generation++
    dismissed=false
    if(!state.pending)state.requested=url
    state.pending=false
    state.blocked=status===418
    notify()
  })
  page.on('did-fail-load',(_event,code,_desc,_url,main)=>{
    if(main&&code!==-3)state.pending=false
  })
  page.on('page-title-updated',(_event,title)=>{
    if(notice.test(title))block()
    else notify()
  })
  page.on('dom-ready',async()=>{
    if(state.blocked||state.pending||dismissed)return
    if(notice.test(page.getTitle()))return block()
    const current=generation
    // Only a boolean leaves the isolated world. Ignore a late result after
    // changing articles, closing the tab or revealing the original message.
    try{
      const matched=await page.executeJavaScriptInIsolatedWorld(1001,[{code:headingCheck}])
      if(matched===true&&generation===current&&!page.isDestroyed())block()
    }catch{} // A redirect can dispose of the document before evaluation.
  })
  state.reveal=()=>{
    dismissed=true
    state.blocked=false
    notify()
  }
  return state
}

module.exports={watchAccess,webUrl}
