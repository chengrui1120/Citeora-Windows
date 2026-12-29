'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {EventEmitter}=require('node:events')
const {Library}=require('../src/core/library.cjs')
const {feedActions}=require('../src/core/feed-alerts.cjs')
const bib=require('../src/core/bibliography.cjs')
const {savePrefs,preferences}=require('../src/core/preferences.cjs')

const paper=(guid,date=1)=>({guid,title:'Private article '+guid,date})
const rss='https://example.invalid/news'
function setup(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'citeora-rss-'))
  const lib=new Library(root),events=[],toasts=[],context={}
  const win=Object.assign(new EventEmitter(),{
    isDestroyed:()=>false,isMinimized:()=>true,restore(){this.restored=true},show(){},focus(){this.focused=true},
    webContents:{isDestroyed:()=>false,send:(event,data)=>events.push({event,...data})}
  })
  class Notification extends EventEmitter {
    static isSupported(){return true}
    constructor(config){super();this.config=config}
    show(){toasts.push(this)}
    close(){this.emit('close')}
  }
  const feedActionsForProfile=()=>feedActions(lib,win,context,{Notification,app:{getLocale:()=> 'zh-CN'}})
  const sources=new Map()
  const fetch=t.mock.method(bib,'readFeed',async url=>{
    const articles=sources.get(url)
    if(!articles)throw Error('Offline')
    return {title:'Journal',articles}
  })
  t.after(()=>{win.emit('closed');lib.close();fs.rmSync(root,{recursive:true,force:true})})
  return {events,toasts,api:feedActionsForProfile(),sources,fetch,lib,win,context,Notification,feedActionsForProfile}
}

test('Manual alerts follow new content only, preserve article identity and do not expose titles on Windows',async t=>{
  const {events,toasts,api,sources,lib,win}=setup(t)
  sources.set(rss,[paper('1')])
  const id=await api.feed({url:rss})
  sources.set(rss,[{...paper('1'),title:'edited article'}])
  await api.refreshFeeds(id)
  assert.equal(events.length,0)
  sources.set(rss,[paper('2',2),paper('2',2),paper('1')])
  const [change]=await api.refreshFeeds(id)
  assert.equal(change.added,1)
  assert.equal(change.unreadCount,2)
  assert.equal(toasts.length,1)
  assert.match(toasts[0].config.body,/新增 1 篇/)
  assert.doesNotMatch(JSON.stringify(toasts[0].config),/Private|Journal|example/)
  assert.deepEqual(events[0].rows,[{id,added:1,first:'2'}])
  toasts[0].emit('click')
  assert.ok(win.restored&&win.focused&&events[1].open)
  api.markFeed(id,0,'1')
  assert.deepEqual(lib.feed(id).articles.map(a=>a.read),[false,true])
  await api.refreshFeeds(id)
  assert.equal(events.length,2)
  assert.equal(toasts.length,1)
  sources.delete(rss)
  await assert.rejects(api.refreshFeeds(id),/Offline/)
  assert.equal(toasts.length,1)
  assert.equal(lib.feed(id).articles.length,2)
})

test('Automatic refresh groups new articles, skips unreachable feeds and respects per-device notification settings',async t=>{
  const {api,events,toasts,sources,lib,feedActionsForProfile,Notification}=setup(t)
  const urls=[rss,rss+'/b',rss+'/c']
  for(const url of urls){sources.set(url,[]);await api.feed({url});sources.set(url,[paper('a'),paper('b')])}
  sources.delete(urls[1])
  savePrefs(lib,{language:'en'})
  assert.equal((await api.refreshFeeds()).length,2)
  assert.equal(toasts.length,1)
  assert.match(toasts[0].config.body,/4 new articles from 2 feeds/)
  assert.equal(events[0].rows.length,2)
  Notification.isSupported=()=>false
  sources.set(rss,[paper('c')])
  await api.refreshFeeds()
  assert.equal(events.length,2)
  assert.equal(toasts.length,1)
  Notification.isSupported=()=>true
  api.setFeedAlertMode('app')
  assert.equal(feedActionsForProfile().feedAlertMode(),'app')
  assert.equal(preferences(lib).feedAlertMode,undefined)
  sources.set(rss,[paper('d')])
  await api.refreshFeeds()
  assert.equal(events.length,3)
  assert.equal(toasts.length,1)
  api.setFeedAlertMode('off')
  assert.deepEqual(events.pop().rows,[])
  sources.set(rss,[paper('e')])
  await api.refreshFeeds()
  api.setFeedAlertMode('system')
  await api.refreshFeeds()
  assert.equal(events.length,3)
  assert.equal(toasts.length,1)
  assert.throws(()=>api.setFeedAlertMode('bad'),/方式/)
})

test('No false alert for archived subscriptions without cached articles, changed URLs or cache rotation',async t=>{
  const {api,events,sources,lib}=setup(t)
  const id=lib.setFeed({url:rss,title:'An imported feed',updatedAt:5})
  const full=Array.from({length:500},(_,i)=>paper('a'+i,0))
  sources.set(rss,full)
  await api.refreshFeeds(id)
  assert.equal(events.length,0)
  sources.set(rss,[paper('new',0),...full])
  await api.refreshFeeds(id)
  assert.equal(events[0].rows[0].added,1)
  assert.equal(lib.feed(id).articles.length,500)
  sources.set(rss,full)
  await api.refreshFeeds(id)
  assert.equal(events.length,1)
  sources.set(rss+'/other',[paper('unrelated')])
  await api.feed({id,url:rss+'/other'})
  await api.refreshFeeds(id)
  assert.equal(events.length,1)
  lib.removeFeed(id)
  assert.equal(lib.db.prepare('SELECT COUNT(*) AS n FROM feed_history').get().n,0)
})

test('Concurrent refresh calls share one request and stale responses cannot overwrite changed subscriptions',async t=>{
  const {api,toasts,sources,fetch,lib,context}=setup(t)
  sources.set(rss,[])
  const id=await api.feed({url:rss})
  let done
  fetch.mock.mockImplementation(()=>new Promise(resolve=>{done=resolve}))
  const pulls=[api.refreshFeeds(id),api.refreshFeeds(id),api.refreshFeeds()]
  assert.equal(context.refreshingFeeds,true)
  done({articles:[paper('new')]})
  await Promise.all(pulls)
  assert.equal(context.refreshingFeeds,false)
  assert.equal(fetch.mock.callCount(),2)
  assert.equal(toasts.length,1)
  const pending=api.refreshFeeds(id)
  lib.setFeed({id,title:'Changed',url:rss+'/different',articles:[paper('other')]})
  done({articles:[paper('late')]})
  await assert.rejects(pending,/地址/)
  assert.equal(toasts.length,1)
  assert.equal(lib.feed(id).articles[0].guid,'other')
})

test('Large article bodies stay bounded across refreshes without losing older read flags or notifying twice',async t=>{
  const {lib,api,sources,events}=setup(t)
  const summary='文'.repeat(38000)
  sources.set(rss,[{...paper('old',1),summary:'short'}])
  const id=await api.feed({url:rss})
  api.markFeed(id,0,'old')
  for(let i=0;i<5;i++){
    sources.set(rss,Array.from({length:90},(_,j)=>({...paper(String(i*90+j),10+i*90+j),summary})))
    await api.refreshFeeds(id)
    const rows=lib.feed(id).articles
    assert.ok(Buffer.byteLength(JSON.stringify(rows))<=8*1024*1024)
    assert.equal(rows.length,1+90*(i+1))
    assert.ok(rows[0].summary.endsWith('…'))
    assert.equal(rows.at(-1).read,true)
  }
  await api.refreshFeeds(id)
  assert.equal(events.length,5)
})

test('Rejects an excessive number of XML nodes before constructing a feed DOM',async t=>{
  const text='<rss><channel>'+'<a/>'.repeat(120001)+'</channel></rss>'
  t.mock.method(globalThis,'fetch',async()=>new Response(text))
  await assert.rejects(bib.readFeed(rss),/订阅内容过多/)
})
