'use strict'
// The desktop browser is mocked. Only the isolated WebView2 host should load
// the local publisher pages, without overriding the browser's user agent.
const {_electron}=require('playwright-core')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const http=require('node:http')
const execFile=require('node:util').promisify(require('node:child_process').execFile)
const root=path.resolve('.scratch','webview2-'+Date.now())
const profile=path.join(root,'profile')
fs.mkdirSync(root,{recursive:true})
const requests=[],errors=[]
let app,p,win,origin,hwnd,reloading=false
const server=http.createServer((req,res)=>{
  res.setHeader('Cache-Control','no-store')
  if(req.url==='/rss'){
    res.setHeader('Content-Type','application/rss+xml')
    return res.end('<rss version="2.0"><channel><title>Local journal</title><item><title>Feed sample</title><link>'+origin+'/feed</link></item></channel></rss>')
  }
  if(req.url==='/favicon.ico'){res.writeHead(204);return res.end()}
  requests.push({route:req.url,ua:req.headers['user-agent']})
  res.setHeader('Content-Type','text/html; charset=utf-8')
  if(req.url==='/limited'){
    res.writeHead(418)
    return res.end('<title>Access restricted</title><h1>Return later</h1>')
  }
  if(req.url==='/soft')return res.end('<title>Publisher</title><h1>Unusual Traffic Detected (Error 418)</h1>')
  if(req.url==='/plain')return res.end('<title>Publisher</title><body> \n <!-- publisher notice -->\n'+
    '<script>/* no visible heading */</script>  \n Unusual Traffic Detected (Error 418)<br>Try again later.</body>')
  const title={'/feed':'RSS article','/detail':'Library article','/site':'Journal site','/recovered':'Online again','/selected':reloading?'Reloaded':'Selection'}[req.url]
  if(!title){res.writeHead(404);return res.end()}
  res.end('<title>'+title+'</title><h1>Article text</h1><p>分式 <em>选中的文字</em> and summary.</p>'+
    (req.url==='/selected'?'<script>window.getSelection().selectAllChildren(document.querySelector("em"))</script>':''))
})

// A renderer screenshot cannot tell whether a native child covers the toolbar.
// Inspect direct WinForms children of the test window in physical pixels.
const geometry=String.raw`
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class EmbedInfo {
  struct Rect { public int x,y,right,bottom; }
  struct Point { public int x,y; }
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h,out Rect rect);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect rect);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h,ref Point pt);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder name,int length);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr h,IntPtr after,string name,string title);
  public static object Read(long id) {
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    var parent=new IntPtr(id);
    var origin=new Point();
    Rect area;
    if(!GetClientRect(parent,out area)||!ClientToScreen(parent,ref origin)) throw new Exception("Invalid test window");
    var children=new List<object>();
    var child=IntPtr.Zero;
    while((child=FindWindowEx(parent,child,null,null))!=IntPtr.Zero){
      var name=new StringBuilder(256);
      GetClassName(child,name,256);
      if(!name.ToString().StartsWith("WindowsForms")||!IsWindowVisible(child))continue;
      Rect r;
      if(GetWindowRect(child,out r))children.Add(new {left=r.x-origin.x,top=r.y-origin.y,right=r.right-origin.x,bottom=r.bottom-origin.y});
    }
    return new {width=area.right,height=area.bottom,dpi=GetDpiForWindow(parent),children};
  }
}
'@
[EmbedInfo]::Read(HANDLE_ID) | ConvertTo-Json -Compress -Depth 3
`
async function checkPanel(expected){
  const {stdout}=await execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',geometry.replace('HANDLE_ID',hwnd)],{windowsHide:true,timeout:12000})
  const {children,width,height,dpi}=JSON.parse(stdout)
  assert.equal(children.length,expected?1:0,'Visible embedded child windows: '+stdout)
  if(!expected)return
  const toolbar=await p.locator('#web').evaluate(el=>el.getBoundingClientRect().bottom)
  const rect=children[0]
  for(const [edge,value] of Object.entries({left:0,top:Math.round(toolbar*dpi/96),right:width,bottom:height}))
    assert.ok(Math.abs(rect[edge]-value)<=2,'Misaligned '+edge+', expected '+value+' in '+stdout)
  console.log('Embedded panel',width,height,dpi,rect)
  return rect
}
const click=selector=>p.locator(selector).first().click()
const submit=()=>click('#modal button[type=submit]')
const original='#details [data-do=open]'
const switchBrowser='#webBlocked [data-do=web-switch]'
const closeWeb=async()=>{
  await click('[data-tab=web] [data-do=close-tab]')
  await p.locator('[data-tab=web]').waitFor({state:'detached'})
  await p.locator('#library').waitFor()
}
async function address(route){
  await p.fill('#address',origin+route)
  await p.press('#address','Enter')
}
async function text(){
  // The host may announce a new title while a page is still loading.
  const value=await p.waitForFunction(()=>window.citeora.call('browser','text'),null,{polling:80})
  try{return await value.jsonValue()}finally{await value.dispose()}
}
async function page(route,title){
  await p.waitForFunction(({url,title})=>document.querySelector('#address').value===url&&
    document.querySelector('#web').dataset.engine==='webview2'&&
    (!title||document.querySelector('[data-tab=web]')?.title===title),{url:origin+route,title})
  await p.locator('#webBlocked').waitFor({state:title?'hidden':'visible'})
  if(!title)await p.locator('#webProblem').waitFor()
  assert.ok(requests.some(r=>r.route===route),'No local request for '+route)
}
async function checkNetworkError(){
  // Use a freshly closed loopback port, never a third-party endpoint.
  const offline=http.createServer()
  await new Promise(resolve=>offline.listen(0,'127.0.0.1',resolve))
  const target='http://127.0.0.1:'+offline.address().port+'/offline'
  await new Promise(resolve=>offline.close(resolve))
  await p.fill('#address',target)
  await p.press('#address','Enter')
  await p.locator('#webNetwork').waitFor()
  assert.equal(await p.locator('#webProblem').isVisible(),false)
  assert.equal(await p.locator('#webUnavailable').isVisible(),false)
  assert.doesNotMatch(await p.locator('#webNetwork').innerText(),/418/)
  await checkPanel(false)
  await address('/recovered')
  await page('/recovered','Online again')
  assert.equal(await p.locator('#webNetwork').isVisible(),false)
  assert.match(await text(),/Article text/)
  await checkPanel(true)
}
async function run(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  origin='http://127.0.0.1:'+server.address().port
  const exe=process.argv[2]
  app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),
    args:[...(exe?[]:['.']),'--user-data-dir='+profile,'--disable-gpu'],timeout:18000,
    env:{...process.env,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--disable-background-networking --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"'}})
  p=await app.firstWindow()
  p.setDefaultTimeout(21000)
  p.on('pageerror',e=>errors.push(e.message))
  await p.locator('[data-nav=all]').waitFor()
  assert.equal(await p.evaluate(async()=>(await window.citeora.call('info')).root),path.join(profile,'Library'))
  await app.evaluate(({session,shell},origin)=>{
    globalThis.__links=[]
    shell.openExternal=async url=>{globalThis.__links.push(url)}
    for(const s of [session.defaultSession,session.fromPartition('persist:research-browser')])
      s.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(req,cb)=>cb({cancel:new URL(req.url).origin!==origin}))
  },origin)
  win=await app.browserWindow(p)
  hwnd=await win.evaluate(w=>w.getNativeWindowHandle().readBigUInt64LE().toString())
  assert.match(hwnd,/^[1-9]\d*$/)
  await click('footer [data-do=settings]')
  await click('[data-section="1"]')
  assert.equal(await p.inputValue('[name=linkTarget]'),'webview2','WebView2 is the initial selection')
  const initialTarget=await p.evaluate(async()=>(await window.citeora.call('preferences')).linkTarget)
  assert.equal(initialTarget,'webview2')
  await p.keyboard.press('Escape')

  await click('[data-do=feed-new]')
  await p.fill('#modal [name=url]',origin+'/rss')
  await submit()
  await click('[data-article="0"]')
  await click(original)
  await page('/feed','RSS article')
  assert.match(requests[0].ua,/\bEdg\/\d+\./)
  const before=await checkPanel(true)
  assert.match(await text(),/Article text[\s\S]*选中的文字 and summary\./)
  await win.evaluate(w=>w.setContentSize(995,655))
  const after=await checkPanel(true)
  assert.notEqual(before.right,after.right)
  assert.notEqual(before.bottom,after.bottom)
  await click('[data-tab=library]')
  await p.locator('#library').waitFor()
  await checkPanel(false)
  await click('[data-tab=web]')
  await page('/feed','RSS article')
  await checkPanel(true)

  await address('/selected')
  await page('/selected','Selection')
  assert.equal(await text(),'选中的文字')
  await click('[data-do=web-back]')
  await page('/feed','RSS article')
  await click('[data-do=web-forward]')
  await page('/selected','Selection')
  reloading=true
  await click('[data-do=web-reload]')
  await page('/selected','Reloaded')
  await address('/limited')
  await page('/limited')
  await checkPanel(false)
  assert.equal(await p.evaluate(()=>window.citeora.call('browser','text')),'')
  assert.equal(requests.filter(r=>r.route==='/limited').length,1)
  await click('[data-do=web-original]')
  await p.locator('#webBlocked').waitFor({state:'hidden'})
  await checkPanel(true)
  await address('/feed')
  await page('/feed','RSS article')
  await address('/plain')
  await page('/plain')
  await checkNetworkError()
  await closeWeb()
  await checkPanel(false)
  console.log('PASS default WebView2, RSS, native embedding, resize and tabs, text, history, refresh, HTTP 418, plain notice and network recovery')

  await click('[data-nav=all]')
  await p.keyboard.press('Control+n')
  await p.fill('#modal [name=title]','Paper')
  await p.fill('#modal [name=link]',origin+'/detail')
  await submit()
  await click(original)
  await page('/detail','Library article')
  await checkPanel(true)
  await closeWeb()
  await click('[data-do=web-new]')
  await p.fill('#modal [name=label]','Journal')
  await p.fill('#modal [name=url]',origin+'/site')
  await submit()
  await click('[data-nav="w:0"]')
  await page('/site','Journal site')
  await checkPanel(true)
  await address('/soft')
  await page('/soft')
  await click('[data-do=web-original]')
  await p.locator('#webBlocked').waitFor({state:'hidden'})
  const start=requests.length
  await address('/limited')
  await page('/limited')
  for(const r of requests){
    assert.match(r.ua,/\bEdg\/\d+\./)
    assert.doesNotMatch(r.ua,/Electron\//)
  }
  // Switching a single page is explicit and must leave the saved preference alone.
  await click(switchBrowser)
  await p.waitForFunction(()=>document.querySelector('#web').dataset.engine==='internal')
  await p.locator('#web:visible #webBlocked').waitFor()
  await p.locator('#webUseEdge').waitFor()
  assert.equal(await p.inputValue('#address'),origin+'/limited')
  assert.deepEqual(await app.evaluate(()=>globalThis.__links),[])
  await checkPanel(false)
  await click(switchBrowser)
  await page('/limited')
  await p.locator('#webUseDefault').waitFor()
  const visits=requests.slice(start)
  assert.deepEqual(visits.map(r=>r.route),['/limited','/limited','/limited'])
  assert.match(visits[1].ua,/Electron\//)
  assert.match(visits[2].ua,/\bEdg\//)
  assert.equal(await p.evaluate(async()=>(await window.citeora.call('preferences')).linkTarget),initialTarget)
  await address('/detail')
  await page('/detail','Library article')
  assert.match(await text(),/Article text/)
  await checkPanel(true)
  await closeWeb()
  assert.deepEqual(await app.evaluate(()=>globalThis.__links),[])
  assert.deepEqual(errors,[])
  console.log('PASS reopen, detail and favorite links, in-app engine switching and natural WebView2 user agent',requests[0].ua.match(/Edg\/[\d.]+/)[0])
}
run().catch(async err=>{
  console.error(err,errors,requests.map(r=>r.route))
  process.exitCode=1
  if(p&&!p.isClosed())await p.screenshot({path:path.join(root,'error.png')}).catch(()=>{})
}).finally(async()=>{
  if(app)await app.close().catch(()=>{})
  server.close()
  server.closeAllConnections()
})
