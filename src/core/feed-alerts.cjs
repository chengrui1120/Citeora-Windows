'use strict'

const {pullFeed,articleKey}=require('./files.cjs')
const {preferences}=require('./preferences.cjs')
const modes=new Set(['system','app','off'])

// Resolve the native API only when system alerts are enabled. Tests can use
// an isolated notification provider without registering a Windows shortcut.
const desktopNotifications={
  get app(){return require('electron').app},
  get Notification(){return require('electron').Notification}
}

function feedActions(lib,win,context={},electron=desktopNotifications){
  const running=new Map(),native=new Set()
  let batch=null,active=0
  const alive=()=>!win.isDestroyed()&&!win.webContents.isDestroyed()
  function feedAlertMode(){
    const value=lib.db.prepare("SELECT data FROM local_services WHERE name='feedAlertMode'").get()
    const mode=value?JSON.parse(value.data):null
    return modes.has(mode)?mode:'system'
  }
  function closeAlerts(){
    for(const notice of native){
      try{notice.close()}catch{}
    }
    native.clear()
  }
  win.once('closed',closeAlerts)
  function send(rows,open=false){
    if(alive())win.webContents.send('feed-news',{rows,open})
  }
  function announce(updates){
    const mode=feedAlertMode()
    if(mode==='off'||!alive())return
    const rows=[]
    for(const u of updates){
      if(!u.added||!lib.db.prepare('SELECT 1 FROM feeds WHERE id=?').get(u.id))continue
      rows.push({id:u.id,added:u.added,first:u.first})
    }
    if(!rows.length)return
    // In-app delivery remains independent of Windows notification settings.
    send(rows)
    if(mode!=='system')return
    try{
      const {Notification,app}=electron
      if(!Notification.isSupported())return
      const language=preferences(lib).language
      const en=language==='en'||(language==='system'&&/^en(?:-|$)/i.test(app.getLocale()))
      const count=rows.reduce((n,r)=>n+r.added,0)
      const articles=en?(count===1?'1 new article':count+' new articles'):'新增 '+count+' 篇文章'
      const feeds=en?(rows.length===1?'1 feed':rows.length+' feeds'):rows.length+' 个订阅源'
      // Avoid displaying private article titles, URLs or account details on a lock screen.
      const notice=new Notification({title:en?'Citeora · Feed updates':'Citeora · 订阅更新',
        body:en?articles+' from '+feeds:feeds+'，'+articles})
      if(native.size>=4){
        const oldest=native.values().next().value
        native.delete(oldest)
        oldest.close()
      }
      const forget=()=>native.delete(notice)
      native.add(notice)
      notice.once('failed',forget)
      notice.once('close',forget)
      notice.once('click',()=>{
        forget()
        if(!alive())return
        if(win.isMinimized())win.restore()
        win.show()
        win.focus()
        send(rows,true)
      })
      try{notice.show()}catch{forget()}
    }catch{/* The in-app update is still available if native delivery fails. */}
  }
  async function tracked(action){
    context.refreshingFeeds=true
    active++
    try{return await action()}
    finally{context.refreshingFeeds=--active>0}
  }
  function refreshOne(id){
    if(running.has(id))return running.get(id)
    const task=tracked(async()=>{
      const feed=lib.db.prepare('SELECT id,url FROM feeds WHERE id=?').get(id)
      if(!feed)throw Error('订阅已不存在')
      return pullFeed(lib,feed,true)
    }).finally(()=>running.delete(id))
    running.set(id,task)
    return task
  }
  async function refreshAll(preferredId){
    const updates=[],waiting=[]
    let timer
    const flush=()=>{
      clearTimeout(timer)
      timer=null
      if(waiting.length&&alive())announce(waiting.splice(0))
    }
    try{
      const ids=lib.db.prepare('SELECT id FROM feeds ORDER BY (id=?) DESC,id').all(preferredId)
      // The reader's current feed goes first. Limit the number of XML bodies
      // in memory while allowing a responsive feed to pass a stalled one.
      const queue=ids.values()
      async function worker(){
        for(const {id} of queue){
          if(!alive()||context.importing)break
          // The manual refresh owns any alert for a request already in progress.
          if(running.has(id))continue
          try{
            const update=await refreshOne(id)
            updates.push(update)
            if(ids.length>1&&alive())context.feedProgress?.(update)
            if(update.added){
              waiting.push(update)
              // Slow or unavailable feeds shouldn't delay all other alerts.
              if(!timer)timer=setTimeout(flush,12000)
            }
          }catch{/* Preserve cached articles and continue refreshing other feeds. */}
        }
      }
      await Promise.all([worker(),worker()])
    }finally{flush()}
    return updates
  }
  return {
    feedAlertMode,
    setFeedAlertMode:mode=>{
      if(!modes.has(mode))throw Error('请选择订阅提醒方式')
      lib.db.prepare("INSERT OR REPLACE INTO local_services(name,data) VALUES('feedAlertMode',?)").run(JSON.stringify(mode))
      if(mode!=='system')closeAlerts()
      if(mode==='off')send([])
    },
    feed:data=>tracked(()=>pullFeed(lib,data)),
    markFeed:(id,index,key)=>{
      const feed=lib.feed(id)
      feed.articles.forEach((a,i)=>{
        if(index===-1||(key?articleKey(a)===articleKey({guid:key}):i===index))a.read=true
      })
      lib.setFeed(feed)
    },
    refreshFeeds:async (id=0,preferredId=0)=>{
      if(!id){
        if(!batch)batch=refreshAll(preferredId).finally(()=>{batch=null})
        return batch
      }
      const owner=!running.has(id)
      const result=await refreshOne(id)
      if(owner&&result.added&&alive())announce([result])
      return [result]
    }
  }
}

module.exports={feedActions,desktopNotifications}
