'use strict'
// All responses and the "installer" are synthetic. Even an unexpected
// launch is recorded by the mock and cannot start an external program.
const {_electron}=require('playwright-core')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const {createHash}=require('node:crypto')
const current=require('../package.json').version
const version=current.replace(/\d+$/,part=>String(Number(part)+1))
const filename='Citeora-Setup-'+version+'-x64.exe'
const text='Citeora update test. Plain text only.'
const digest='sha256:'+createHash('sha256').update(text).digest('hex')
const scratch=path.resolve(__dirname,'..','.scratch')
fs.mkdirSync(scratch,{recursive:true})
const root=fs.mkdtempSync(path.join(scratch,'updates-'))
const profile=path.join(root,'profile')
const directory=path.join(profile,'Updates')
const errors=[]
let app,p
const click=selector=>p.locator(selector).click()
const mode=value=>app.evaluate((_,value)=>{globalThis.__updates.mode=value},value)
const status=message=>p.locator('#updateStatus',{hasText:message}).waitFor()
const results=()=>app.evaluate(()=>globalThis.__updates)
async function launch(){
  const exe=process.argv[2]
  app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),
    args:[...(exe?[]:['.']),'--disable-gpu','--disable-background-networking','--user-data-dir='+profile],timeout:18000})
  const mocked=await app.evaluate(async({app,session,dialog,shell},{current,version,filename,text,digest})=>{
    await app.whenReady()
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_request,cb)=>cb({cancel:true}))
    const state=globalThis.__updates={mode:'same',checks:0,downloads:0,answers:[],opened:[],unexpected:[]}
    const api='https://api.github.com/repos/chengrui1120/Citeora-Windows/releases/latest'
    const base='https://github.com/chengrui1120/Citeora-Windows/releases/'
    const download=base+'download/'+version+'/'+filename
    const mockFetch=async url=>{
      const link=String(url)
      if(link===api)state.checks++
      if(state.mode==='offline'&&(link===api||link===base+'latest'))throw new TypeError('Offline test')
      if(link===api){
        const same=state.mode==='same'
        return Response.json({tag_name:same?current:version,draft:false,prerelease:false,
          assets:same?[]:[{name:filename,state:'uploaded',size:text.length,digest,browser_download_url:download}]})
      }
      if(link===download){
        state.downloads++
        return new Response(state.mode==='bad'?text.toUpperCase():text)
      }
      state.unexpected.push(link)
      throw new TypeError('Unexpected test URL')
    }
    const confirm=async()=>{
      const response=state.answers.length===0?1:0
      state.answers.push(response)
      return {response}
    }
    const blocked=async target=>{state.opened.push(target);return 'Blocked by update test'}
    globalThis.fetch=mockFetch
    dialog.showMessageBox=confirm
    shell.openPath=blocked
    shell.openExternal=blocked
    return globalThis.fetch===mockFetch&&dialog.showMessageBox===confirm&&shell.openPath===blocked
  },{current,version,filename,text,digest})
  assert.ok(mocked)
  p=await app.firstWindow()
  p.setDefaultTimeout(7500)
  p.on('pageerror',error=>errors.push(error.message))
  await p.locator('#feedNotice').waitFor({state:'attached'})
  const info=await p.evaluate(()=>window.citeora.call('info'))
  assert.equal(info.root,path.join(profile,'Library'))
  assert.equal(info.version,current)
}

async function run(){
  await launch()
  await click('#sidebar footer [data-do=settings]')
  await click('#modal [data-section="7"]')
  assert.equal((await results()).checks,0)
  await click('#checkUpdates')
  await status('已是最新版本')
  assert.equal((await results()).checks,1)
  await mode('offline')
  await click('#checkUpdates')
  await status('无法连接 GitHub')
  await mode('bad')
  await click('#checkUpdates')
  await status(version)
  assert.equal((await results()).downloads,0)
  await click('#downloadUpdate')
  await status('安装包校验失败')
  assert.equal(await p.isVisible('#installUpdate'),false)
  assert.deepEqual(fs.existsSync(directory)?fs.readdirSync(directory):[],[])
  await mode('good')
  if(!await p.isVisible('#downloadUpdate')){
    await click('#checkUpdates')
    await status(version)
  }
  await click('#downloadUpdate')
  await p.locator('#installUpdate').waitFor()
  const folders=fs.readdirSync(directory)
  assert.equal(folders.length,1)
  assert.match(folders[0],/^setup-[\w-]+$/)
  const file=path.join(directory,folders[0],filename)
  assert.equal(fs.readFileSync(file,'utf8'),text)
  await click('#installUpdate')
  await p.waitForFunction(()=>document.querySelector('#installUpdate:enabled')?.checkVisibility())
  const cancelled=await results()
  assert.deepEqual(cancelled.answers,[1])
  assert.deepEqual(cancelled.opened,[])
  // Alter the verified file without changing its length. A second confirmation
  // must fail re-verification before handing the path to the operating system.
  fs.writeFileSync(file,text.toUpperCase(),{flag:'r+'})
  await click('#installUpdate')
  await status('安装包校验失败')
  const final=await results()
  assert.deepEqual(final.answers,[1,0])
  assert.deepEqual(final.opened,[])
  assert.equal(final.downloads,2)
  assert.deepEqual(final.unexpected,[])
  assert.deepEqual(errors,[])
  // A successful handoff must quit the process, even with close-to-tray
  // enabled. Only accept a test file, never run it.
  await click('#downloadUpdate')
  await p.locator('#installUpdate').waitFor()
  await app.evaluate(({shell},filename)=>{
    shell.openPath=async target=>target.endsWith(filename)?'':'Unexpected installer'
  },filename)
  const closed=app.waitForEvent('close',{timeout:10000})
  await click('#installUpdate')
  await closed
  app=null
  console.log('PASS current release, offline check, rejected download, retry, cancellation, recheck and quit for update. No installer executed.')
}
run().catch(error=>{
  console.error(error)
  process.exitCode=1
}).finally(async()=>{
  if(app)await app.close()
  assert.equal(path.dirname(root),scratch)
  assert.match(path.basename(root),/^updates-[\w-]+$/)
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5})
})
