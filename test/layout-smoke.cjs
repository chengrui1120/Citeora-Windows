'use strict'
// Use a fresh profile for both launches. No feeds, cloud accounts or real
// update checks are needed to verify scheduling and persistence.
const {_electron}=require('playwright-core')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const scratch=path.resolve(__dirname,'..','.scratch')
fs.mkdirSync(scratch,{recursive:true})
const root=fs.mkdtempSync(path.join(scratch,'layout-'))
const profile=path.join(root,'profile')
const groups=['library','folders','tags','feeds','sites']
const moved=['library','folders','feeds','tags','sites']
const interval='select[name=feedRefreshMinutes]'
const custom='input[name=customRefreshMinutes]'
const auto='input[name=autoCheckUpdates]'
const errors=[]
let app,p
const click=selector=>p.locator(selector).click()
const section=i=>click('#modal [data-section="'+i+'"]')
const row=key=>'#modal [data-sidebar-key="'+key+'"]'
const toggle=key=>row(key)+' input[type=checkbox]'
const saved=(key,value)=>p.waitForFunction(async([key,value])=>{
  const prefs=await window.citeora.call('preferences')
  return JSON.stringify(prefs[key])===JSON.stringify(value)
},[key,value])

async function launch(){
  const exe=process.argv[2]
  app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),
    args:[...(exe?[]:['.']),'--disable-gpu','--disable-background-networking','--user-data-dir='+profile],timeout:18000})
  await app.evaluate(async({app,session})=>{
    await app.whenReady()
    globalThis.fetch=async()=>{throw Error('Offline test')}
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_request,cb)=>cb({cancel:true}))
  })
  p=await app.firstWindow()
  p.setDefaultTimeout(7000)
  p.on('pageerror',err=>errors.push(err.message))
  await p.locator('#feedNotice').waitFor({state:'attached'})
  const info=await p.evaluate(()=>window.citeora.call('info'))
  assert.equal(info.root,path.join(profile,'Library'))
  await p.addInitScript(()=>{
    const set=window.setInterval.bind(window),clear=window.clearInterval.bind(window)
    const active=new Map()
    window.setInterval=(fn,delay,...args)=>{
      const id=set(fn,delay,...args)
      // Exclude the 10 and 15 minute cloud and mirror jobs.
      if([5,7,30,60,120,360,720,1440].includes(delay/60000))active.set(id,delay/60000)
      return id
    }
    window.clearInterval=id=>{active.delete(id);clear(id)}
    window.__feedIntervals=()=>[...active.values()]
  })
  await reload()
}
async function reload(){
  await p.reload()
  await p.locator('#feedNotice').waitFor({state:'attached'})
}
async function checkTimer(minutes){
  await saved('feedRefreshMinutes',minutes)
  await p.waitForFunction(expected=>JSON.stringify(window.__feedIntervals())===JSON.stringify(expected),
    minutes?[minutes]:[])
}
async function checkGroups(expected){
  await p.waitForFunction(expected=>{
    const visible=[...document.querySelectorAll('#navigation section[data-sidebar-group]')]
      .filter(el=>el.checkVisibility()).map(el=>el.dataset.sidebarGroup)
    return JSON.stringify(visible)===JSON.stringify(expected)
  },expected)
}
async function openSettings(){
  await click('#sidebar footer [data-do=settings]')
  await section(0)
}
async function closeSettings(){
  await p.keyboard.press('Escape')
  await p.locator('#modal').waitFor({state:'hidden'})
}
async function run(){
  await launch()
  await checkGroups(groups)
  await checkTimer(60)
  await openSettings()
  await p.locator('.layoutRows').scrollIntoViewIfNeeded()
  await p.locator(row('library')+' .layoutGrip').dragTo(p.locator(row('sites')),{targetPosition:{x:60,y:31}})
  await checkGroups(['folders','tags','feeds','sites','library'])
  await click('#modal [data-reset-sidebar]')
  await checkGroups(groups)
  for(const direction of [-1,1,-1]){
    await click(row('feeds')+' button[data-move="'+direction+'"]')
    const expected=direction===-1?moved:groups
    await checkGroups(expected)
    await saved('sidebarOrder',expected.join(','))
  }
  await click(toggle('tags'))
  await checkGroups(moved.filter(key=>key!=='tags'))
  await saved('sidebarHidden',['tags'])
  await section(1)
  assert.equal(await p.inputValue(interval),'60')
  assert.deepEqual(await p.locator(interval+' option').evaluateAll(options=>options.map(o=>o.value).sort()),
    ['0','5','15','30','60','120','360','720','1440','custom'].sort())
  for(const minutes of [5,30,0]){
    await p.selectOption(interval,String(minutes))
    await checkTimer(minutes)
  }
  await p.selectOption(interval,'custom')
  await p.fill(custom,'7')
  await p.locator(custom).press('Tab')
  await checkTimer(7)
  await section(7)
  assert.equal(await p.isChecked(auto),true)
  await click(auto)
  await saved('autoCheckUpdates',false)
  await closeSettings()
  await app.close()
  app=null

  await launch()
  await checkGroups(moved.filter(key=>key!=='tags'))
  await checkTimer(7)
  await openSettings()
  assert.deepEqual(await p.locator('#modal [data-sidebar-key]').evaluateAll(rows=>rows.map(r=>r.dataset.sidebarKey)),moved)
  assert.equal(await p.isChecked(toggle('tags')),false)
  await section(7)
  assert.equal(await p.isChecked(auto),false)
  await section(1)
  assert.equal(await p.inputValue(interval),'custom')
  assert.equal(await p.inputValue(custom),'7')
  await p.selectOption(interval,'0')
  await checkTimer(0)
  await section(0)
  const visible=moved.filter(key=>key!=='tags')
  while(visible.length){
    await click(toggle(visible.pop()))
    await checkGroups(visible)
  }
  await closeSettings()
  await reload()
  await checkTimer(0)
  await checkGroups([])
  await openSettings()
  await click('#modal [data-reset-sidebar]')
  await checkGroups(groups)
  await section(1)
  assert.equal(await p.inputValue(interval),'0')
  await p.selectOption(interval,'60')
  await checkTimer(60)
  await closeSettings()
  await reload()
  await checkGroups(groups)
  await checkTimer(60)
  assert.deepEqual(errors,[])
  console.log('PASS sidebar order, visibility, reset, refresh timer replacement, manual mode and update preferences across restarts.')
}
run().catch(error=>{
  console.error(error)
  process.exitCode=1
}).finally(async()=>{
  if(app)await app.close()
  assert.equal(path.dirname(root),scratch)
  assert.match(path.basename(root),/^layout-[\w-]+$/)
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5})
})
