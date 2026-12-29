'use strict'
// All feeds use loopback. Constructing a native notification may register a
// Windows shortcut even without show(), so replace the constructor as well.
const {_electron}=require('playwright-core')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const http=require('node:http')
const root=path.resolve('.scratch','feed-alerts-'+Date.now())
const profile=path.join(root,'profile')
fs.mkdirSync(root,{recursive:true})
const counts={a:1,b:1},errors=[]
let startupGate,slowGate
const server=http.createServer(async(req,res)=>{
  const name=req.url.slice(1)
  if(!Object.hasOwn(counts,name)){res.writeHead(404);return res.end()}
  if(startupGate)await startupGate
  if(name==='a'&&slowGate)await slowGate
  const articles=Array.from({length:counts[name]},(_,i)=>{
    const number=counts[name]-i
    return '<item><title>Paper '+name+number+'</title><guid>'+name+number+'</guid><description>Details</description></item>'
  })
  res.writeHead(200,{'Content-Type':'application/rss+xml'})
  res.end('<?xml version="1.0"?><rss version="2.0"><channel><title>Journal '+name+'</title>'+articles.join('')+'</channel></rss>')
})
let app,p
const click=selector=>p.locator(selector).first().click()
const call=(name,...args)=>p.evaluate(({name,args})=>window.citeora.call(name,...args),{name,args})
const alerts=()=>app.evaluate(()=>globalThis.__testAlerts.map(n=>({title:n.title,body:n.body})))
async function launch(){
  const exe=process.argv[2]
  app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),
    args:[...(exe?[]:['.']),'--disable-gpu','--user-data-dir='+profile],timeout:18000})
  p=await app.firstWindow()
  p.setDefaultTimeout(7000)
  p.on('pageerror',e=>errors.push(e.message))
  await p.locator('[data-nav=all]').waitFor()
  assert.equal((await call('info')).root,path.join(profile,'Library'))
  const mocked=await app.evaluate(({app})=>{
    globalThis.__testAlerts=[]
    const {createRequire}=process.getBuiltinModule('node:module')
    const path=process.getBuiltinModule('node:path')
    const load=createRequire(path.join(app.getAppPath(),'src','main.cjs'))
    const {desktopNotifications}=load('./core/feed-alerts.cjs')
    const {EventEmitter}=process.getBuiltinModule('node:events')
    class TestNotification extends EventEmitter{
      constructor(options){super();Object.assign(this,options)}
      static isSupported(){return true}
      show(){globalThis.__testAlerts.push(this)}
      close(){this.emit('close')}
    }
    Object.defineProperty(desktopNotifications,'Notification',{value:TestNotification})
    return desktopNotifications.Notification===TestNotification
  })
  assert.ok(mocked)
}
async function run(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const url='http://127.0.0.1:'+server.address().port+'/'
  await launch()
  await p.addInitScript(()=>{
    const original=window.setInterval
    window.setInterval=(fn,delay,...args)=>{
      if(delay===3600000){window.__refreshAll=fn;return 0}
      return original(fn,delay,...args)
    }
  })
  await p.reload()
  await p.waitForFunction(()=>typeof window.__refreshAll==='function')
  for(const name of ['a','b']){
    await click('[data-do=feed-new]')
    await p.fill('#modal [name=url]',url+name)
    await click('#modal button[type=submit]')
    await p.locator('#listbar h1',{hasText:'Journal '+name}).waitFor()
    await p.locator('#modal').waitFor({state:'hidden'})
  }
  assert.deepEqual(await alerts(),[])
  assert.equal((await call('state',0)).feeds.every(f=>!f.articles.length&&f.unreadCount===1),true)
  const first='[data-nav="f:1"]'
  await click(first)
  await click('[data-article="0"]')
  await p.locator('#details h2',{hasText:'Paper a1'}).waitFor()
  counts.a=2
  await click('#listbar [data-do=refresh]')
  await p.locator('#feedNoticeOpen',{hasText:'新增 1 篇文章'}).waitFor()
  await p.locator('[data-article="1"].selected').waitFor()
  assert.match((await alerts())[0].body,/新增 1 篇/)
  await click('#feedNoticeOpen')
  await p.locator('#details h2',{hasText:'Paper a2'}).waitFor()
  await p.evaluate(()=>window.__refreshAll())
  assert.equal((await alerts()).length,1)
  await click('[data-nav=all]')
  // Close to the real tray. The existing timer must still fetch new articles
  // and a click on a simulated Windows alert must restore that same window.
  const main=await app.browserWindow(p)
  await main.evaluate(w=>w.close())
  assert.equal(await main.evaluate(w=>w.isVisible()),false)
  counts.a++; counts.b++
  await p.evaluate(()=>window.__refreshAll())
  await p.locator('#feedNoticeOpen',{hasText:'新增 2 篇文章'}).waitFor({state:'attached'})
  assert.equal((await alerts()).length,2)
  assert.equal(await main.evaluate(w=>w.isVisible()),false)
  await app.evaluate(()=>{globalThis.__testAlerts[1].emit('click')})
  assert.equal(await main.evaluate(w=>w.isVisible()),true)
  await click('[data-feed-choice="2"]')
  await p.locator('#details h2',{hasText:'Paper b2'}).waitFor()
  assert.equal((await call('feedDetail',2)).articles[0].read,true)
  // An earlier notification must still open a2 after a3 has arrived.
  await app.evaluate(()=>{globalThis.__testAlerts[0].emit('click')})
  await p.locator('#details h2',{hasText:'Paper a2'}).waitFor()
  assert.equal((await call('feedDetail',1)).articles[0].read,false)
  // Boot the renderer with an existing feed and the hourly timer intercepted.
  counts.a++
  await p.reload()
  await p.locator('#feedNoticeOpen',{hasText:'新增 1 篇文章'}).waitFor()
  assert.equal((await alerts()).length,3)
  await app.evaluate(()=>{globalThis.__testAlerts[2].emit('click')})
  await p.locator('#details h2',{hasText:'Paper a4'}).waitFor()
  assert.equal((await call('feedDetail',1)).articles[0].read,true)
  const previous=(await call('state',0)).feeds.map(f=>f.updatedAt)
  await p.reload()
  await p.waitForFunction(async previous=>{
    const {feeds}=await window.citeora.call('state',0)
    return feeds.length===2&&feeds.every((f,i)=>f.updatedAt>previous[i])
  },previous)
  assert.equal((await alerts()).length,3)
  assert.equal(await p.locator('#feedNotice').isVisible(),false)
  await click('footer [data-do=settings]')
  await click('[data-section="1"]')
  const selector='[name=feedAlertMode]'
  assert.equal(await p.inputValue(selector),'system')
  await p.selectOption(selector,'app')
  await p.waitForFunction(async()=>await window.citeora.call('feedAlertMode')==='app')
  await click('[data-section="0"]')
  await p.selectOption('[name=language]','en')
  await p.waitForFunction(()=>document.documentElement.lang==='en')
  await p.keyboard.press('Escape')
  counts.a++
  await p.evaluate(()=>window.__refreshAll())
  await p.locator('#feedNoticeOpen',{hasText:'1 new article'}).waitFor()
  assert.equal((await alerts()).length,3)
  await call('setFeedAlertMode','off')
  await p.locator('#feedNotice').waitFor({state:'hidden'})
  counts.b++
  await p.evaluate(()=>window.__refreshAll())
  assert.equal((await alerts()).length,3)
  assert.equal(await p.locator('#feedNotice').isVisible(),false)

  // Restart the whole process using the same isolated profile. Hold the local
  // RSS replies until the mock is installed, even if the mute setting regresses.
  const second='[data-nav="f:2"]'
  await click(second)
  await p.locator('[data-article="0"]',{hasText:'Paper b3'}).waitFor()
  const badge=second+'.active .count'
  assert.equal(await p.locator(badge).textContent(),'2')
  await app.close()
  app=null
  counts.b++
  let resume
  startupGate=new Promise(resolve=>{resume=resolve})
  let releaseSlow
  slowGate=new Promise(resolve=>{releaseSlow=resolve})
  await launch()
  assert.equal(await call('feedAlertMode'),'off')
  assert.equal(await p.locator(badge).textContent(),'2')
  resume()
  await p.locator('[data-article="0"]',{hasText:'Paper b4'}).waitFor()
  assert.equal(await p.locator(badge).textContent(),'3')
  releaseSlow()
  const old=(await call('feedDetail',2)).updatedAt
  await call('updatePrefs',{feedRefreshMinutes:0})
  counts.b++
  await p.reload()
  await p.locator('[data-article="0"]',{hasText:'Paper b4'}).waitFor()
  await p.evaluate(()=>window.dispatchEvent(new Event('online')))
  await p.locator('[data-article="0"]',{hasText:'Paper b5'}).waitFor({timeout:500}).then(
    ()=>assert.fail('Manual-only mode unexpectedly refreshed the feed'),
    err=>assert.equal(err.name,'TimeoutError'))
  assert.equal((await call('feedDetail',2)).updatedAt,old)
  await click('#listbar [data-do=refresh]')
  await p.locator('[data-article="0"]',{hasText:'Paper b5'}).waitFor()
  assert.deepEqual(await alerts(),[])
  assert.equal(await p.locator('#feedNotice').isVisible(),false)
  assert.deepEqual(errors,[])
  console.log('PASS startup, manual and hourly updates, muted restart, grouped alerts, click navigation, lazy article lists, read state and language settings. Windows notifications were mocked.')
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  if(app)await app.close()
  server.closeAllConnections()
  server.close()
})
