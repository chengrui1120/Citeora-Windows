'use strict'
const {_electron}=require('playwright-core')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const {startCompatDav}=require('./fixtures/compat-dav.cjs')
const {encodeCatalog,decodeCatalog}=require('../src/core/compat-catalog.cjs')
const {encodePdf,zipPaths}=require('../src/core/compat-pdf.cjs')
const {pdfHash}=require('../src/core/library.cjs')
const {patchReaders}=require('../src/core/compat-reader-wire.cjs')
const root=path.resolve('.scratch','reader-flow-'+Date.now())
fs.mkdirSync(root,{recursive:true})
const index='/dav/Citeora/.citeora-sync/library.citeora'
const changes=[],issues=[]
let app,p,dav
const click=sel=>p.locator(sel).first().click()
const wait=(sel,hasText)=>p.locator(sel,{hasText}).first().waitFor()
const call=(...args)=>p.evaluate(a=>window.citeora.call(...a),args)
const shot=name=>p.screenshot({path:path.join(root,name+'.png'),scale:'css'})
async function launch(){
  const exe=process.argv[2]
  app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),args:[...(exe?[]:['.']),'--user-data-dir='+path.join(root,'profile'),'--disable-gpu'],timeout:20000})
  p=await app.firstWindow()
  p.setDefaultTimeout(8000)
  p.on('pageerror',e=>issues.push(e.message))
  await p.locator('[data-nav=all]').waitFor()
  assert.equal((await call('info')).root,path.join(root,'profile','Library'))
}
async function serve(){
  dav=await startCompatDav({intercept:({method,path:target})=>{if(method==='PUT')changes.push(target)}})
  const bytes=Buffer.from(await app.evaluate(async({BrowserWindow})=>{
    const w=new BrowserWindow({show:false})
    try{
      await w.loadURL('data:text/html,'+encodeURIComponent('<h1>Citeora Windows</h1>Reader sync test<div style="break-before:page"><h1>Second page</h1></div>'))
      return (await w.webContents.printToPDF({})).toString('base64')
    }finally{w.destroy()}
  }),'base64')
  const storage=require('../src/core/compat-storage.cjs').createCompatStorage({...dav,remoteDir:'Citeora'})
  await storage.init()
  const reader={currentPage:1,totalPages:2,lastReadTime:100,annotations:[]}
  const data=encodeCatalog({items:[{id:4,title:'阅读策略与知识迁移研究',doi:'10.1000/reader-sync',notes:'关注阅读策略在不同情境中的应用。',reader,hash:pdfHash(bytes)}]})
  const item=decodeCatalog(data).items[0]
  dav.files.set(index,data)
  dav.files.set('/dav/Citeora/'+zipPaths(item)[0],encodePdf(item,bytes))
}
const remote=()=>decodeCatalog(dav.files.get(index)).items[0].reader
const modalClose=async()=>{await p.keyboard.press('Escape');await p.locator('#modal').waitFor({state:'hidden'})}
async function cloud(){
  await click('footer [data-do=cloud]')
  await p.fill('#davServer',dav.server)
  await p.fill('#davUser',dav.user)
  await p.fill('#davPassword',dav.password)
}
async function run(){
  console.log('Reader bridge mock',root)
  await launch()
  await serve()
  await cloud()
  await click('#pullLegacy')
  await click('#cloudAccept')
  await wait('#cloudMessage','下载 1 个 PDF')
  await modalClose()
  await click('.row')
  await click('#details [data-do=pdf]')
  await wait('.cr-total','2')
  await click('[data-command=next]')
  await p.waitForFunction(()=>document.querySelector('.cr-page').value==='2')
  await click('[data-command=note]')
  const frame=p.frameLocator('#readers iframe')
  await frame.locator('.annotation-layer[data-page="2"]').click({position:{x:210,y:152}})
  await frame.locator('#note-editor-text').fill('来自 Windows 的批注')
  await frame.locator('#note-editor-close').click()
  await click('[data-command=close]')
  await p.locator('#library:visible').waitFor()
  const saved=await call('reader',1)
  assert.equal(saved.currentPage,2)
  assert.equal(saved.annotations.length,1)
  assert.equal(saved.annotations[0].text,'来自 Windows 的批注')
  await cloud()
  await shot('cloud')
  await click('#syncReading')
  await wait('#cloudWarning','上传 1 篇')
  const preview=await p.innerText('#cloudWarning')
  assert.match(preview,/备份未加密.*不会上传本机 PDF/)
  assert.doesNotMatch(preview,/索引|回滚|快照|\.citeora-sync/)
  await shot('reader-sync')
  await click('#cloudBack')
  assert.equal(changes.length,0)
  await click('#syncReading')
  await wait('#cloudQuestion','确认同步鸿蒙版阅读记录')
  await click('#cloudAccept')
  await wait('#cloudMessage','上传 1 篇阅读记录')
  assert.equal(changes.filter(name=>name===index).length,1)
  assert.match(await p.innerText('#cloudMessage'),/已在云端备份.*鸿蒙版再同步一次/)
  assert.equal(remote().currentPage,2)
  assert.deepEqual(remote().annotations,saved.annotations)
  const second={id:'mock-harmony-2',page:1,type:'note',x:.27,y:.4,color:'#ffd400',text:'来自鸿蒙端的批注'}
  const more={...remote(),currentPage:1,lastReadTime:Date.now()+1000,annotations:[...remote().annotations,second]}
  dav.files.set(index,patchReaders(dav.files.get(index),new Map([[0,more]])))
  await click('#syncReading')
  await wait('#cloudWarning','接收 1 篇')
  await click('#cloudAccept')
  await wait('#cloudMessage','接收 1 篇')
  assert.match(await p.innerText('#cloudMessage'),/云端文库保持不变/)
  assert.equal((await call('reader',1)).currentPage,1)
  assert.equal((await call('reader',1)).annotations.length,2)
  assert.equal(changes.filter(name=>name===index).length,1)
  await modalClose()
  await app.close()
  await launch()
  const snapshot=await call('state')
  assert.equal(snapshot.items.length,1)
  assert.equal(snapshot.items[0].notes,'关注阅读策略在不同情境中的应用。')
  assert.equal(snapshot.items[0].markCount,2)
  await click('.row')
  await click('#details [data-do=pdf]')
  await wait('.cr-total','2')
  assert.equal(await p.inputValue('.cr-page'),'1')
  const marks=await p.frameLocator('#readers iframe').locator('body').evaluate(body=>JSON.parse(body.ownerDocument.defaultView.exportAnnotations()))
  assert.deepEqual(marks.map(mark=>mark.text).sort(),[second.text,'来自 Windows 的批注'].sort())
  assert.deepEqual(issues,[])
  console.log('PASS real desktop PDF, page 2 and annotation up, two annotations and page 1 back after restart, WebDAV on loopback only')
}
run().catch(async e=>{
  console.error(e,issues)
  if(p&&!p.isClosed()){
    console.log((await p.locator('#modal').innerText().catch(()=>'')).slice(-490))
    await shot('error').catch(()=>{})
  }
  process.exitCode=1
}).finally(async()=>{if(app)await app.close();if(dav)await dav.close()})

