'use strict'
// Exercise the real tray with a disposable profile. A command-line flag
// simulates a login launch, without registering an actual Windows startup item.
const {_electron}=require('playwright-core')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const scratch=path.resolve(__dirname,'..','.scratch')
fs.mkdirSync(scratch,{recursive:true})
const root=fs.mkdtempSync(path.join(scratch,'tray-'))
const profile=path.join(root,'profile')
const errors=[]
let app,p,win
const call=name=>p.evaluate(name=>window.citeora.call(name),name)

async function launch(login=false){
  const exe=process.argv[2]
  app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),
    args:[...(exe?[]:['.']),'--disable-gpu','--disable-background-networking','--user-data-dir='+profile,
      ...(login?['--citeora-login']:[])],timeout:18000})
  await app.evaluate(async({app,session})=>{
    globalThis.__loginWrites=0
    app.setLoginItemSettings=()=>{globalThis.__loginWrites++;throw Error('Login item writes disabled in tray test')}
    app.getLoginItemSettings=()=>({openAtLogin:false,executableWillLaunchAtLogin:false,launchItems:[]})
    globalThis.fetch=async()=>{throw Error('Offline test')}
    await app.whenReady()
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_request,cb)=>cb({cancel:true}))
  })
  p=await app.firstWindow({timeout:10000})
  p.setDefaultTimeout(7000)
  p.on('pageerror',error=>errors.push(error.message))
  await p.locator('#feedNotice').waitFor({state:'attached'})
  assert.equal((await call('info')).root,path.join(profile,'Library'))
  win=await app.browserWindow(p)
  const status=await call('desktopStatus')
  assert.equal(status.trayAvailable,true)
  assert.equal(status.canAutoStart,false)
  assert.equal(status.autoStart,false)
  const prefs=await call('preferences')
  assert.equal(prefs.closeToTray,true)
  assert.equal(prefs.startInTray,true)
  await checkWindow(!login)
}

async function checkWindow(visible){
  const state=await win.evaluate(async(w,visible)=>{
    // ready-to-show can arrive after the renderer has populated the sidebar.
    if(visible&&!w.isDestroyed()&&!w.isVisible()){
      await new Promise(resolve=>{
        const timer=setTimeout(resolve,4000)
        w.once('show',()=>{clearTimeout(timer);resolve()})
      })
    }
    return {destroyed:w.isDestroyed(),visible:!w.isDestroyed()&&w.isVisible()}
  },visible)
  assert.deepEqual(state,{destroyed:false,visible})
  assert.equal(p.isClosed(),false)
  assert.equal(app.windows().length,1)
}
async function restore(){
  await app.evaluate(({app})=>app.emit('second-instance',{},['Citeora.exe'],'',{}))
  await checkWindow(true)
  assert.equal((await call('desktopStatus')).trayAvailable,true)
}
async function exit(byWindow){
  assert.equal(await app.evaluate(()=>globalThis.__loginWrites),0)
  const closed=app.waitForEvent('close',{timeout:10000})
  // ElectronApplication.close() invokes app.quit(), which must bypass the
  // close-to-tray preference even when the main window is already hidden.
  await Promise.all([closed,byWindow?win.evaluate(w=>{setImmediate(()=>w.close())}):app.close()])
  assert.equal(p.isClosed(),true)
  app=null
}
// Simulate the status returned by an installed build. The real system login
// APIs remain blocked, even if a UI interaction takes an unexpected path.
async function checkStartupControls(){
  await app.evaluate(({ipcMain})=>{
    const state={trayAvailable:true,canAutoStart:true,autoStart:false}
    ipcMain.removeHandler('citeora:desktopStatus')
    ipcMain.removeHandler('citeora:setAutoStart')
    ipcMain.handle('citeora:desktopStatus',()=>state)
    ipcMain.handle('citeora:setAutoStart',(_event,value)=>{
      state.autoStart=value
      return state
    })
  })
  await p.locator('#sidebar footer [data-do=settings]').click()
  const startup=p.locator('[name=autoStart]')
  const hidden=p.locator('[name=startInTray]')
  assert.equal(await hidden.isDisabled(),true)
  await p.locator('#modal').screenshot({path:path.join(scratch,'tray-settings-zh.png'),scale:'css'})
  await startup.check()
  await p.waitForFunction(()=>!document.querySelector('[name=startInTray]').disabled)
  assert.equal((await call('desktopStatus')).autoStart,true)
  await hidden.uncheck()
  await p.waitForFunction(async()=>!(await window.citeora.call('preferences')).startInTray)
  await hidden.check()
  await p.waitForFunction(async()=>(await window.citeora.call('preferences')).startInTray)
  await startup.uncheck()
  await p.waitForFunction(()=>document.querySelector('[name=startInTray]').disabled)
  assert.equal((await call('desktopStatus')).autoStart,false)
  await p.keyboard.press('Escape')
  await p.locator('#modal').waitFor({state:'hidden'})
}
async function run(){
  await launch()
  await checkStartupControls()
  await win.evaluate(w=>w.close())
  await checkWindow(false)
  await restore()
  await win.evaluate(w=>w.close())
  await checkWindow(false)
  await exit(false)

  await launch(true)
  await restore()
  await p.locator('#sidebar footer [data-do=settings]').click()
  await p.locator('#modal [data-section="0"]').click()
  assert.equal(await p.isChecked('#modal [name=closeToTray]'),true)
  assert.equal(await p.isChecked('#modal [name=startInTray]'),true)
  assert.equal(await p.isDisabled('#modal [name=autoStart]'),true)
  await p.locator('#modal [name=closeToTray]').click()
  await p.waitForFunction(async()=>!(await window.citeora.call('preferences')).closeToTray)
  assert.equal((await call('preferences')).closeToTray,false)
  await p.keyboard.press('Escape')
  await p.locator('#modal').waitFor({state:'hidden'})
  await exit(true)
  assert.deepEqual(errors,[])
  console.log('PASS tray hide/restore, explicit quit, simulated login, disabled startup registration and ordinary window exit.')
}
run().catch(error=>{
  console.error(error)
  process.exitCode=1
}).finally(async()=>{
  if(app)await app.close().catch(()=>{})
  assert.equal(path.dirname(root),scratch)
  assert.match(path.basename(root),/^tray-[\w-]+$/)
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5})
})
