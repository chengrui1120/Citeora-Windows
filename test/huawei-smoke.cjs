'use strict'
// Simulates both OAuth and Drive in the isolated test process. The app itself
// has no debug endpoint, test credentials, provider switch or mock login.
const {_electron}=require('playwright-core')
const path=require('node:path')
const fs=require('node:fs')
const net=require('node:net')
const assert=require('node:assert/strict')
const {startCompatDav}=require('./fixtures/compat-dav.cjs')
const {encodeCatalog,decodeCatalog}=require('../src/core/compat-catalog.cjs')
const {encodePdf,zipPaths}=require('../src/core/compat-pdf.cjs')
const {pdfHash}=require('../src/core/library.cjs')
const {writeArchive}=require('../src/core/archive.cjs')
const base=path.resolve('.scratch','hw-flow-'+Date.now())
fs.mkdirSync(base,{recursive:true})
const exe=process.argv[2]
let app,p,dav
const errors=[]
const click=s=>p.locator(s).first().click()
const wait=(selector,hasText)=>p.locator(selector,{hasText}).first().waitFor()
const call=(...args)=>p.evaluate(a=>window.citeora.call(...a),args)
const shot=name=>p.screenshot({path:path.join(base,name+'.png'),scale:'css'})
async function run(){
  console.log('Huawei mock workflow',base)
  const pdf=Buffer.from('%PDF-1.4\n'+'% Isolated mock PDF\n'.repeat(23)+'%%EOF\n')
  const bytes=encodeCatalog({items:[{id:1,title:'模拟云端文献',notes:'来自原版的笔记',doi:'10.1234/mockpaper',
    tags:['模拟'],hash:pdfHash(pdf),collectionIds:[1]}],collections:[{id:1,name:'云文库样例'}]})
  const item=decodeCatalog(bytes).items[0]
  const zip=encodePdf({...item,pdfName:'样例.pdf'},pdf)
  const filename=path.basename(zipPaths(item)[0])
  const backupPath=path.join(base,'备份.citeora')
  writeArchive(backupPath,{items:[{id:8,title:'独立备份',notes:'备份笔记'}]})
  const backup=fs.readFileSync(backupPath)
  const portProbe=net.createServer()
  await new Promise(ok=>portProbe.listen(0,'127.0.0.1',ok))
  const port=portProbe.address().port
  await new Promise(ok=>portProbe.close(ok))
  const calls=[]
  dav=await startCompatDav({intercept:({method})=>{calls.push(method)}})
  dav.files.set('/dav/Citeora/.citeora-sync/library.citeora',encodeCatalog({items:[{id:2,title:'DAV 原版',notes:'来自 DAV'}]}))
  app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),args:[...(exe?[]:['.']),'--disable-gpu','--user-data-dir='+path.join(base,'profile')],timeout:20000})
  p=await app.firstWindow()
  p.setDefaultTimeout(8500)
  p.on('pageerror',e=>errors.push(e.message))
  await p.locator('[data-nav=all]').waitFor()
  assert.equal((await call('info')).root,path.join(base,'profile','Library'))
  await app.evaluate(({shell},fixture)=>{
    const original=globalThis.fetch
    const directory='application/vnd.huawei-apps.folder'
    const docs=[['index','library.citeora','idx'],['idx','.citeora-sync','root',directory],
      ['attach','attachments','root',directory],['file',fixture.name,'attach'],['other','unrelated.txt','root']]
    const activity=globalThis.__activity=[]
    shell.openExternal=async href=>{
      const url=new URL(href)
      const back=new URL(url.searchParams.get('redirect_uri'))
      if(url.hostname!=='oauth-login.cloud.huawei.com'||!url.searchParams.get('code_challenge')||
        back.hostname!=='127.0.0.1'||back.port!==String(fixture.port)) throw Error('Unexpected OAuth request')
      activity.push('auth')
      back.searchParams.set('code','local-mock-code')
      back.searchParams.set('state',url.searchParams.get('state'))
      const response=await original(back.href,{redirect:'error'})
      await response.text()
    }
    globalThis.fetch=async(input,options)=>{
      const url=new URL(input)
      if(url.origin===fixture.dav&&options.method==='GET')return original(input,options)
      if(url.href==='https://oauth-login.cloud.huawei.com/oauth2/v3/token'&&options.method==='POST'){
        if(options.body.get('code')!=='local-mock-code'||!options.body.get('code_verifier')||options.body.has('client_secret'))throw Error('Unexpected exchange')
        activity.push('token')
        return Response.json({access_token:'TEST-ONLY-TEMPORARY',expires_in:3500})
      }
      if(url.origin!=='https://driveapis.cloud.huawei.com.cn'||options.method!=='GET'||options.headers.Authorization!=='Bearer TEST-ONLY-TEMPORARY')throw Error('Unexpected request blocked')
      if(url.pathname==='/drive/v1/files'){
        const container=url.searchParams.get('containers')
        activity.push('list:'+container)
        return Response.json({files:(container==='applicationData'?docs:[['backup','独立.citeora','drive-root']]).map(([id,fileName,parent,mimeType])=>({
          id,fileName,containers:[container],parentFolder:[parent],mimeType
        }))})
      }
      const file=url.pathname.split('/').at(-1)
      if(!['index','file','backup'].includes(file)||url.searchParams.get('form')!=='content')throw Error('Non-Citeora file')
      activity.push('download:'+file)
      return new Response(Buffer.from(fixture[file],'base64'))
    }
  },{dav:new URL(dav.server).origin,port,name:filename,index:bytes.toString('base64'),file:zip.toString('base64'),backup:backup.toString('base64')})
  const activity=()=>app.evaluate(()=>globalThis.__activity)
  await click('footer [data-do=settings]')
  await click('[data-section="5"]')
  await click('[data-settings-action="huawei-account"]')
  await p.locator('#hwLogin').waitFor()
  await shot('huawei')
  await click('#hwLogin')
  await wait('#hwMessage','连接信息')
  assert.deepEqual(await activity(),[])
  await p.fill('#hwId','mock-test-client')
  await p.fill('#hwUri','http://127.0.0.1:'+port+'/test')
  await click('#hwSave')
  await wait('#hwMessage','已保存')
  assert.deepEqual(await activity(),[])
  await click('#hwLogin')
  await wait('#hwMessage','授权成功')
  assert.deepEqual(await activity(),['auth','token'])
  assert.equal(JSON.stringify(await call('huaweiStatus')).includes('TEST-ONLY'),false)
  await click('#hwReload')
  await wait('#hwMessage','找到 1')
  assert.deepEqual(await activity(),['auth','token','list:applicationData'])
  await click('#hwPreview')
  await wait('#hwSample','模拟云端文献')
  assert.equal((await call('state')).items.length,0)
  assert.deepEqual((await activity()).slice(3),['download:index'])
  await click('#hwPull')
  await wait('#hwMessage','下载 1 个 PDF')
  let state=await call('state')
  assert.equal(state.items.length,1)
  assert.equal(state.items[0].notes,'来自原版的笔记')
  assert.ok(state.items[0].hasPrimaryAttachment)
  assert.equal((await activity()).filter(a=>a==='download:file').length,1)
  await click('#hwPreview')
  await wait('#hwSample','模拟云端文献')
  await click('#hwPull')
  await wait('#hwMessage','新增 0')
  assert.equal((await call('state')).items.length,1)
  assert.equal((await activity()).filter(a=>a==='download:file').length,1)
  await click('#hwLogout')
  await wait('#hwMessage','已清除')
  await p.selectOption('#hwContainer','drive')
  await click('#hwLogin')
  await wait('#hwMessage','授权成功')
  await click('#hwReload')
  await wait('#hwMessage','找到 1')
  await click('#hwPreview')
  await wait('#hwSample','独立备份')
  await click('#hwPull')
  await wait('#hwMessage','备份已合并')
  assert.equal((await call('state')).items.length,2)
  await click('#hwLogout')
  await wait('#hwMessage','已清除')
  await p.keyboard.press('Escape')
  await click('footer [data-do=cloud]')
  await p.fill('#davServer',dav.server)
  await p.fill('#davUser',dav.user)
  await p.fill('#davPassword',dav.password)
  await click('#pullLegacy')
  assert.deepEqual(calls,[])
  await click('#cloudAccept')
  await wait('#cloudMessage','已从鸿蒙文库读取')
  assert.equal((await call('state')).items.length,3)
  assert.deepEqual(calls,['GET'])
  assert.equal((await call('cloudStatus')).configured,false)
  await click('#hwAccount')
  await p.locator('#hwLogin').waitFor()
  assert.equal(await p.inputValue('#hwId'),'mock-test-client')
  assert.equal((await call('huaweiStatus')).connected,false)
  // Exercise the real isolated HTTPS window too. The isolated session's
  // entire HTTPS protocol is replaced before navigation, using an in-memory
  // fixture. Nothing is sent to Huawei or to the callback server.
  await app.evaluate(({session})=>{
    const fromPartition=session.fromPartition.bind(session)
    session.fromPartition=(name,opts)=>{
      const isolated=fromPartition(name,opts)
      if(name.startsWith('huawei-login-')){
        isolated.protocol.handle('https',request=>{
          const url=new URL(request.url)
          if(url.hostname!=='oauth-login.cloud.huawei.com'||url.pathname!=='/oauth2/v3/authorize') {
            globalThis.__activity.push('unexpected-page')
            return new Response('blocked',{status:403})
          }
          const callback=new URL(url.searchParams.get('redirect_uri'))
          callback.searchParams.set('state',url.searchParams.get('state'))
          callback.searchParams.set('code','local-mock-code')
          globalThis.__activity.push('mock-window')
          return new Response('<html><body>Local mock<script>location.replace('+JSON.stringify(callback.href)+')</script></body></html>',
            {headers:{'content-type':'text/html'}})
        })
      }
      return isolated
    }
    if(session.fromPartition===fromPartition)throw Error('Mock session unavailable')
  })
  await click('#hwAdvanced > summary')
  await p.fill('#hwUri','https://callback.citeora.invalid/finish')
  await click('#hwLogin')
  await wait('#hwMessage','授权成功')
  assert.deepEqual((await activity()).slice(-2),['mock-window','token'])
  await click('#hwLogout')
  await wait('#hwMessage','已清除')
  await p.keyboard.press('Escape')
  // The folder projection is distinct from the account and two-way folder protocols.
  const source=path.join(base,'模拟华为云盘','Citeora')
  const folder=path.join(source,'文献试验','FA7C93B4')
  fs.mkdirSync(folder,{recursive:true})
  const folderPdf=Buffer.from('%PDF-1.4\n'+'% A different external PDF\n'.repeat(25)+'%%EOF\n')
  const main={id:'FA7C93B4',itemId:31,isPrimary:true,fileSize:folderPdf.length,fileName:'原文.pdf',relativePath:'Storage/FA7C93B4/原文.pdf',mimeType:'application/pdf'}
  const metadata={schemaVersion:1,itemKey:main.id,generatedAt:Date.now(),attachment:main,attachments:[main],
    item:{id:31,title:'鸿蒙目录样本',hasPrimaryAttachment:true,author:'样例作者',doi:'10.1000/isolated-folder',isStarred:true},
    tags:[{id:35,name:'测试标签'}],notes:[{id:18,articleId:31,type:'item',content:'来自外部目录的文献笔记'}],
    collections:[{id:35,parentId:0,name:'文献试验'}],publicationCopies:[{id:main.id,fileName:main.fileName,digest:pdfHash(folderPdf)}]}
  const file=path.join(folder,main.fileName),marker=path.join(folder,'metadata.json')
  fs.writeFileSync(marker,JSON.stringify(metadata))
  await app.evaluate(({dialog},root)=>{dialog.showOpenDialog=async()=>({filePaths:[root],canceled:false})},source)
  await click('footer [data-do=settings]')
  await click('[data-section="5"]')
  await click('[data-settings-action="harmony-source"]')
  await click('#hfPick')
  await wait('#hfExample','鸿蒙目录样本')
  await wait('#hfProblems','缺失附件')
  assert.equal((await call('state')).items.length,3)
  // The sync client finishes an attachment after preview. A stale preview must never commit.
  fs.writeFileSync(file,folderPdf)
  await click('#hfPull')
  await wait('#hfMessage','目录发生变化')
  assert.equal((await call('state')).items.length,3)
  await click('#hfPick')
  await wait('#hfSummary','1 个 PDF')
  await shot('harmony-folder')
  await click('#hfPull')
  await wait('#hfMessage','复制 1 个 PDF')
  state=await call('state')
  const imported=state.items.find(x=>x.title===metadata.item.title)
  assert.ok(imported.hasPrimaryAttachment && imported.tags.includes('测试标签'))
  assert.equal(imported.notes,metadata.notes[0].content)
  assert.equal(state.items.length,4)
  assert.equal((await call('harmonyStatus')).root,source)
  await click('#hfScan')
  await wait('#hfExample','鸿蒙目录样本')
  await click('#hfPull')
  await wait('#hfMessage','新增 0')
  assert.equal((await call('state')).items.length,4)
  await click('#hfForget')
  await wait('#hfMessage','已忘记')
  assert.equal((await call('harmonyStatus')).root,'')
  assert.deepEqual(fs.readdirSync(folder).sort(),['metadata.json',main.fileName].sort())
  assert.deepEqual(fs.readFileSync(file),folderPdf)
  assert.deepEqual(fs.readFileSync(marker,'utf8'),JSON.stringify(metadata))
  assert.equal(fs.readdirSync(source,{recursive:true}).length,4)
  assert.deepEqual(errors,[])
  console.log('PASS HarmonyOS folder mock, missing PDF, stale preview, read-only pull, repeat, forget')
  console.log('PASS local OAuth, Drive Kit mock, preview, PDF, retry, backup, logout, read-only WebDAV')
}
run().catch(async err=>{
  console.error(err,errors)
  if(p){
    console.log(await p.locator('#modal').innerText().catch(()=>''))
    await shot('failed').catch(()=>{})
  }
  process.exitCode=1
}).finally(async()=>{if(app)await app.close();if(dav)await dav.close()})
