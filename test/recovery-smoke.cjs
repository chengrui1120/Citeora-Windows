'use strict'
// Exercise the event handler without crashing a real process or raising
// an OS error report. All dialogs and documents belong to this test.
const {_electron}=require('playwright-core')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const assert=require('node:assert/strict')
const parent=path.resolve(os.tmpdir()),profile=fs.mkdtempSync(path.join(parent,'Citeora-Recovery-'))
let app
async function run(){
  const exe=process.argv[2]
  app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),
    args:[...(exe?[]:['.']),'--disable-gpu','--user-data-dir='+profile],timeout:25000})
  const p=await app.firstWindow()
  p.setDefaultTimeout(12000)
  await p.locator('[data-nav=all]').waitFor()
  assert.equal(await p.evaluate(async()=> (await window.citeora.call('info')).root),path.join(profile,'Library'))
  await p.evaluate(()=>window.citeora.call('edit',0,{title:'Saved test record',notes:'Saved edit'}))
  const supported=await app.evaluate(({dialog,Notification,BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0]
    win.hide()
    globalThis.__recoveryMessages=[]
    dialog.showMessageBox=async(_win,options)=>{globalThis.__recoveryMessages.push(options.message);return {response:0}}
    return Notification.isSupported()
  })
  for(const reason of ['oom','crashed']){
    const ready=p.waitForEvent('domcontentloaded')
    await app.evaluate(({BrowserWindow},reason)=>{
      BrowserWindow.getAllWindows()[0].webContents.emit('render-process-gone',{}, {reason})
    },reason)
    await ready
    await p.locator('[data-nav=all]').waitFor()
    const results=await p.evaluate(async()=> (await window.citeora.call('state',0)).items)
    assert.equal(results.length,1)
    assert.equal(results[0].notes,'Saved edit')
  }
  const prompts=await app.evaluate(()=>globalThis.__recoveryMessages)
  assert.equal(prompts.length,3)
  assert.match(prompts[0],/内存不足/)
  assert.match(prompts[1],/多次/)
  console.log('PASS simulated renderer loss, saved note retained, repeated failure needs confirmation. Notification API supported:',supported)
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  if(app)await app.close()
  if(path.dirname(profile)===parent&&/^Citeora-Recovery-[\w-]+$/.test(path.basename(profile)))fs.rmSync(profile,{recursive:true,force:true,maxRetries:8,retryDelay:250})
})
