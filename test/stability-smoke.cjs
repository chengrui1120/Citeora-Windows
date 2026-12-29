'use strict'
// Run with a packaged executable or use Electron from this checkout.
// Optionally point CITEORA_STRESS_ARCHIVE at a trusted local archive.
// Never print file names, titles, URLs, document contents or user settings.
const { _electron }=require('playwright-core')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const assert=require('node:assert/strict')
const {Library}=require('../src/core/library.cjs')
const {writeArchive}=require('../src/core/archive.cjs')
const parent=path.resolve(os.tmpdir()),work=fs.mkdtempSync(path.join(parent,'Citeora-Stability-'))
const src=process.env.CITEORA_STRESS_ARCHIVE || path.join(work,'test.citeora')
const out=path.join(work,'export.citeora')
const executablePath=process.argv[2]?path.resolve(process.argv[2]):require('electron')
let app,p,errors=0,version,stage='setup'
const wait=ms=>new Promise(r=>setTimeout(r,ms))
async function launch(profile){
  app=await _electron.launch({executablePath,timeout:30000,args:[...(process.argv[2]?[]:['.']),'--user-data-dir='+profile,'--disable-gpu','--disable-background-timer-throttling','--disable-renderer-backgrounding']})
  p=await app.firstWindow()
  p.on('pageerror',()=>errors++)
  p.on('crash',()=>errors++)
  await p.locator('[data-nav=all]').waitFor({timeout:30000})
  const info=await p.evaluate(()=>window.citeora.call('info'))
  assert.equal(info.root,path.join(profile,'Library'))
  version=info.version
  await app.evaluate(({app,BrowserWindow,session,dialog},{src,out})=>{
    BrowserWindow.getAllWindows()[0].hide()
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_d,cb)=>cb({cancel:true}))
    globalThis.fetch=async()=>{throw Error('Offline test')}
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[src]})
    dialog.showSaveDialog=async()=>({canceled:false,filePath:out})
    let prev=Date.now(),stats
    app.on('render-process-gone',()=>stats.lost++)
    app.on('browser-window-unresponsive',()=>stats.hung++)
    app.beginProbe=()=>{prev=Date.now();stats=app.probe={mainMiB:0,totalMiB:0,gapMs:0,samples:0,incomplete:0,lost:0,hung:0}}
    app.beginProbe()
    setInterval(()=>{
      const now=Date.now()
      stats.gapMs=Math.max(stats.gapMs,now-prev);prev=now
      const m=app.getAppMetrics()
      // A child process can exit between enumeration and the OS memory query.
      // Keep the previous complete sample instead of emitting a partial total.
      if(!m.length||!m.every(x=>Number.isFinite(x.memory?.workingSetSize))){stats.incomplete++;return}
      stats.lastMiB=Math.ceil(m.reduce((a,x)=>a+x.memory.workingSetSize,0)/1024)
      stats.totalMiB=Math.max(stats.totalMiB,stats.lastMiB)
      stats.rendererMiB=Math.ceil(m.filter(x=>x.type==='Tab').reduce((a,x)=>a+x.memory.workingSetSize,0)/1024)
      stats.mainMiB=Math.max(stats.mainMiB,Math.ceil(process.memoryUsage.rss()/1048576))
      stats.samples++
    },50).unref()
  },{src,out})
  await wait(250)
}
async function measure(name,run) {
  stage=name
  await app.evaluate(({app})=>app.beginProbe())
  const start=Date.now(),data=await run(),ms=Date.now()-start
  await wait(140)
  const m=await app.evaluate(({app})=>({...app.probe}))
  console.log(JSON.stringify({version,name,ms,...m,...data}))
  assert(m.samples>0)
  assert.equal(m.lost+m.hung+errors,0)
  return data
}
function synthArchive() {
  const pdf=path.join(work,'file.pdf')
  const b=Buffer.alloc(1024*1024,32);b.write('%PDF-1.7\n');b.write('%%EOF',b.length-6)
  fs.writeFileSync(pdf,b)
  const items=Array.from({length:325},(_,n)=>({title:'Synthetic '+n,pdfName:'file.pdf',extraPdfs:n<23?[{pdfName:'extra.pdf'}]:[]}))
  writeArchive(src,{items},()=>pdf)
}
async function close(){
  if(app){await app.close();app=null}
}
async function run(){
  if(process.env.CITEORA_FEEDS_ONLY==='1')return subscriptions()
  if(!process.env.CITEORA_STRESS_ARCHIVE)synthArchive()
  const before=fs.statSync(src)
  await launch(path.join(work,'first'))
  const restore=()=>p.evaluate(async()=>{
    const r=await window.citeora.call('import',0,'backup')
    return {added:r.added,merged:r.merged,pdfs:r.pdfs,errors:r.errors.length,warnings:r.warnings.length}
  })
  const first=await measure('import',restore)
  assert(first.added>0&&!first.errors)
  const rounds=process.env.CITEORA_STRESS_SOAK==='1'?4:1
  for(let n=0;n<rounds;n++){
    const repeat=await measure('repeat'+(n||''),restore)
    assert(!repeat.added&&!repeat.errors&&repeat.merged===first.added)
  }
  await measure('export',async()=>{
    await p.evaluate(async()=>{await window.citeora.call('backup')})
    return {bytes:fs.statSync(out).size}
  })
  await close()
  assert.equal(fs.statSync(src).mtimeMs,before.mtimeMs)
  assert.equal(fs.statSync(src).size,before.size)
  return subscriptions()
}
async function subscriptions(){
  const profile=path.join(work,'feeds')
  const lib=new Library(path.join(profile,'Library'))
  try {
    for(let n=0;n<36;n++)lib.setFeed({title:'Example '+n,url:'https://example.invalid/'+n,
      articles:Array.from({length:500},(_,i)=>({guid:n+'-'+i,title:'Article '+i,summary:'test '.repeat(200),read:i%5===0}))})
  }finally{lib.close()}
  await launch(profile)
  await p.evaluate(async()=>{window.measureData=(await import('./common.js')).call})
  const result=await measure('feed-state',()=>p.evaluate(async()=>{
    let s
    for(let i=0;i<12;i++)s=await window.measureData('state',0)
    const one=await window.measureData('state',s.feeds[0].id)
    return {feeds:s.feeds.length,articlesOnList:s.feeds.reduce((n,f)=>n+f.articles.length,0),active:one.feeds[0].articles.length}
  }))
  assert.equal(result.feeds,36);assert.equal(result.active,500)
  if(process.env.CITEORA_STRESS_SOAK==='1'){
    const cycles=process.env.CITEORA_FEEDS_ONLY==='1'?60:3
    for(let n=0;n<cycles;n++){
      await measure('subscription-switches-'+(n+1),()=>p.evaluate(async mode=>{
        let loaded=0
        for(let i=0;i<36;i++){
          if(mode==='detail'){
            const feed=await window.measureData('feedDetail',i+1)
            loaded+=feed.articles.length
          }else {
            const list=await window.measureData('state',i+1)
            loaded+=list.feeds[i].articles.length
          }
        }
        return {loaded,rendererHeapMiB:Math.round(performance.memory.usedJSHeapSize/1048576)}
      },process.env.CITEORA_READ_MODE))
      const peak=await app.evaluate(({app})=>app.probe.totalMiB)
      assert(peak<=1300,'Stopping the stress test above 1300 MiB aggregate working set')
    }
    if(cycles>3){
      await measure('after-idle',async()=>{await wait(2500);return {}})

    }
  }
  await close()
}
run().catch(e=>{console.error('Stability test stopped at',stage,e.code||e.name);process.exitCode=1}).finally(async()=>{
  await close()
  if(path.dirname(work)===parent&&/^Citeora-Stability-[\w-]+$/.test(path.basename(work)))fs.rmSync(work,{recursive:true,force:true,maxRetries:10,retryDelay:250})
  console.log('Isolated profiles removed',!fs.existsSync(work))
})
