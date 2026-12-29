'use strict'
// Exercise real top-level navigation in an isolated Electron profile. All
// pages and RSS items are local, and no desktop browser is actually launched.
const {_electron}=require('playwright-core')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const http=require('node:http')
const path=require('node:path')
const {setTimeout:delay}=require('node:timers/promises')
const root=path.resolve('.scratch','web-links-'+Date.now())
const profile=path.join(root,'profile')
fs.mkdirSync(root,{recursive:true})
let app,p,origin,recovered=false
const errors=[],requests=[]
const warning='Unusual Traffic Detected (Error 418)'
const server=http.createServer((req,res)=>{
  requests.push(req.url)
  res.setHeader('Cache-Control','no-store')
  if(req.url==='/rss'){
    res.setHeader('Content-Type','application/rss+xml')
    return res.end('<rss version="2.0"><channel><title>Test journal</title><item><title>Feed article</title><link>'+origin+'/limited?article=1</link></item></channel></rss>')
  }
  res.setHeader('Content-Type','text/html; charset=utf-8')
  if(req.url==='/empty'){res.writeHead(418);return res.end()}
  if(req.url==='/plain')return res.end(warning+'<br>Try again later.')
  if(req.url==='/jump'){
    res.writeHead(302,{Location:'/limited?challenge=2'})
    return res.end()
  }
  if(req.url==='/frame'||(req.url.startsWith('/limited')&&!recovered)){
    res.writeHead(418)
    return res.end('<title>Unavailable</title><h1>Access limited</h1>')
  }
  if(req.url==='/title')return res.end('<title>'+warning+'</title><p>Please try again later.</p>')
  if(req.url==='/body')return res.end('<title>Publisher</title><h1>'+warning+'</h1><p>Please try again later.</p>')
  if(req.url==='/normal')return res.end('<h1>Article</h1><p>A paper discussing '+warning+'</p>'+
    '<iframe src="/frame"></iframe><script>window.onload=()=>document.title="Article loaded"</script>')
  if(req.url.startsWith('/limited'))return res.end('<title>Restored</title>')
  res.writeHead(404)
  res.end()
})
const click=selector=>p.locator(selector).first().click()
const submit=()=>click('#modal button[type=submit]')
const outside=()=>app.evaluate(()=>globalThis.__links.splice(0))
const original='#details [data-do=open]'
async function external(selector,expected){
  await click(selector)
  for(let n=0;n<100;n++){
    const links=await outside()
    if(links.length)return assert.deepEqual(links,[origin+expected])
    await delay(20)
  }
  assert.fail('No handoff to desktop browser for '+expected)
}
async function address(route){
  await p.fill('#address',origin+route)
  await p.press('#address','Enter')
}
async function page(route,title){
  await p.waitForFunction(({url,title})=>document.querySelector('#address').value===url&&
    (!title||document.querySelector('[data-tab=web]')?.title===title),{url:origin+route,title})
  await p.locator('#webBlocked').waitFor({state:title?'hidden':'visible'})
  // A visible native view would cover the controls even when the DOM looks correct.
  const visible=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children[0].getVisible())
  assert.equal(visible,!!title,'Native page visibility for '+route)
  assert.equal(await p.locator('[data-do=web-import]').isDisabled(),!title)
  assert.equal(await p.locator('[data-do=web-translate]').isDisabled(),!title)
  assert.deepEqual(await outside(),[],'No automatic external navigation')
}
async function run(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  origin='http://127.0.0.1:'+server.address().port
  const exe=process.argv[2]
  app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),
    args:[...(exe?[]:['.']),'--user-data-dir='+profile,'--disable-gpu'],timeout:18000})
  p=await app.firstWindow()
  p.setDefaultTimeout(6500)
  p.on('pageerror',e=>errors.push(e.message))
  await p.locator('[data-nav=all]').waitFor()
  assert.equal(await p.evaluate(async()=>(await window.citeora.call('info')).root),path.join(profile,'Library'))
  await app.evaluate(({session,shell},origin)=>{
    globalThis.__links=[]
    shell.openExternal=async url=>{globalThis.__links.push(url)}
    for(const s of [session.defaultSession,session.fromPartition('persist:research-browser')])
      s.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(req,cb)=>cb({cancel:new URL(req.url).origin!==origin}))
  },origin)

  // Explicitly opt into Electron so this suite also runs without WebView2.
  await click('footer [data-do=settings]')
  await click('[data-section="1"]')
  await p.selectOption('[name=linkTarget]','internal')
  await p.waitForFunction(async()=>(await window.citeora.call('preferences')).linkTarget==='internal')
  await p.keyboard.press('Escape')
  await click('[data-do=feed-new]')
  await p.fill('#modal [name=url]',origin+'/rss')
  await submit()
  await click('[data-article="0"]')
  await click(original)
  await page('/limited?article=1')
  await p.screenshot({path:path.join(root,'blocked-zh.png'),scale:'css'})
  await external('#webBlocked [data-do=outside]','/limited?article=1')
  assert.equal(requests.filter(r=>r.startsWith('/limited')).length,1)
  await click('[data-do=web-original]')
  await page('/limited?article=1','Unavailable')
  await address('/jump')
  await page('/jump')
  await external('#webBlocked [data-do=outside]','/jump')
  await click('[data-do=link-settings]')
  await p.locator('#modal [name=linkTarget]').waitFor()
  assert.equal(await p.inputValue('[name=linkTarget]'),'internal')
  await p.keyboard.press('Escape')
  await click('[data-tab=web]')
  await page('/jump')
  recovered=true
  await click('[data-do=web-reload]')
  await page('/limited?challenge=2','Restored')
  await address('/normal')
  await page('/normal','Article loaded')
  assert.ok(requests.includes('/frame'))
  await address('/empty')
  await page('/empty')
  await address('/plain')
  await page('/plain')
  await address('/normal')
  await page('/normal','Article loaded')
  await address('/title')
  await page('/title')
  await click('[data-do=web-back]')
  await page('/normal','Article loaded')
  await click('[data-do=web-forward]')
  await page('/title')
  console.log('PASS RSS, HTTP 418, explicit external open, reload, article and iframe, history')

  // Keep the web tab around. Opening an item must not reuse its old URL.
  await click('[data-tab=library]')
  await click('[data-nav=all]')
  await p.keyboard.press('Control+n')
  await p.fill('#modal [name=title]','Library paper')
  await p.fill('#modal [name=link]',origin+'/body')
  await submit()
  await click(original)
  await page('/body')
  await external('#webBlocked [data-do=outside]','/body')
  await click('[data-tab=web] [data-do=close-tab]')
  await click('[data-do=web-new]')
  await p.fill('#modal [name=label]','Publisher')
  await p.fill('#modal [name=url]',origin+'/title')
  await submit()

  await click('footer [data-do=settings]')
  await click('[data-section="1"]')
  await p.selectOption('[name=linkTarget]','external')
  await p.waitForFunction(async()=>(await window.citeora.call('preferences')).linkTarget==='external')
  await click('[data-section="0"]')
  await p.selectOption('[name=language]','en')
  await p.waitForFunction(()=>document.documentElement.lang==='en')
  await p.keyboard.press('Escape')
  await p.reload()
  await click('[data-nav=all]')
  const start=requests.length
  await click('.row[data-id]')
  await external(original,'/body')
  await external('[data-nav="w:0"]','/title')
  await click('[data-nav^="f:"]')
  await click('[data-article="0"]')
  await external(original,'/limited?article=1')
  assert.equal(await p.locator('[data-tab=web]').count(),0)
  assert.deepEqual(requests.slice(start).filter(r=>r!=='/rss'&&r!=='/favicon.ico'),[])

  await click('[data-do=add-menu]')
  await click('#menu [title="Browse the web"]')
  await p.fill('#modal [name=url]',origin+'/title')
  await submit()
  await page('/title')
  assert.doesNotMatch(await p.locator('#webBlocked').innerText(),/[\u3400-\u9fff]/)
  await p.screenshot({path:path.join(root,'blocked-en.png'),scale:'css'})
  assert.deepEqual(errors,[])
  console.log('PASS detail link, body-only warning, saved system-browser option, manual browser, English')
}
run().catch(async err=>{
  console.error(err,errors)
  process.exitCode=1
  if(p&&!p.isClosed())await p.screenshot({path:path.join(root,'error.png')}).catch(()=>{})
}).finally(async()=>{
  if(app)await app.close().catch(()=>{})
  server.close()
  server.closeAllConnections()
})
