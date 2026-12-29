'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {Library,pdfHash}=require('../src/core/library.cjs')
const {startCompatDav}=require('./fixtures/compat-dav.cjs')
const {fixture}=require('./fixtures/cloud-pdf.cjs')
const {createCompatStorage}=require('../src/core/compat-storage.cjs')
const {syncHarmony}=require('../src/core/dav-sync.cjs')
const {decodeCatalog}=require('../src/core/compat-catalog.cjs')
const {encodeRemote}=require('../src/core/dav-wire.cjs')
const {zipPaths,encodePdf}=require('../src/core/compat-pdf.cjs')
const {serviceActions}=require('../src/core/services.cjs')
const {davScheduler}=require('../src/core/dav-scheduler.cjs')
const root='/dav/Citeora/', index=root+'.citeora-sync/library.citeora'
const note=(id,text=id)=>({type:'note',id,page:1,x:.3,y:.4,text})
const reader=(page,at,...ids)=>({currentPage:page,totalPages:10,lastReadTime:at,annotations:ids.map(id=>note(id))})

async function setup(t,intercept){
  const calls=[]
  const dav=await startCompatDav({intercept:async req=>{
    calls.push(req.method+' '+req.path)
    return intercept?.(req)
  }})
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'citeora-harmdav-'))
  const open=s=>new Library(path.join(dir,s))
  const config={type:'webdav',server:dav.server,user:dav.user,password:dav.password,remoteDir:'Citeora',harmonySync:true,auto:false}
  const store=()=>createCompatStorage(config)
  await store().init()
  const libraries={a:open('a'),b:open('b')}
  t.after(async()=>{
    await dav.close()
    for(const lib of Object.values(libraries))lib.close()
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})
  })
  const read=()=>decodeCatalog(dav.files.get(index))
  const set=c=>dav.files.set(index,encodeRemote(c))
  return {libraries,read,set,config,files:dav.files,calls,
    restart(name){libraries[name].close();libraries[name]=open(name)},
    run:(name='a',options={})=>syncHarmony(libraries[name],store(),'dav:demo',options)}
}

test('Windows creates the native WebDAV library and another device round-trips every type without republishing stale data',async t=>{
  const f=await setup(t)
  const {a,b}=f.libraries
  const topic=a.folder({name:'课题'})
  const nested=a.folder({name:'文献',parentId:topic})
  const pdf=fixture('paper')
  const id=a.save({title:'论文',doi:'10.1001/example',author:'甲',notes:'笔记 1',tags:['初读'],collectionIds:[nested],
    hash:a.attach(pdf),pdfName:'paper.pdf',reader:reader(3,100,'start'),aiHistory:[{answer:'private text'}]})
  assert.equal((await f.run()).pdfUp,1)
  const cat=f.read()
  assert.equal(cat.items.length,1)
  assert(!JSON.stringify(cat).includes('private text'))
  assert(f.files.has(root+zipPaths(cat.items[0])[0]))
  assert(!f.calls.some(c=>c.includes('Citeora-Windows-v1')))
  b.folder({name:'其他'})
  b.save({title:'没有 DOI'})
  assert.equal((await f.run('b')).pdfDown,1)
  const copy=b.get(2)
  assert.equal(copy.pdfName,'paper.pdf')
  assert.deepEqual(fs.readFileSync(b.pdfPath(copy)),pdf)
  assert.deepEqual(copy.collectionIds,[3])
  assert.equal(copy.notes,'笔记 1')
  assert.equal(copy.reader.currentPage,3)
  assert.deepEqual(copy.tags,['初读'])
  const fi=b.collections().find(c=>c.name==='文献')
  b.folder({...fi,name:'重点'})
  b.save({title:'更正题名',tags:['精读'],notes:'第二版',reader:reader(2,150,'start','remote')},2)
  await f.run('b')
  a.save({author:'乙',tags:['初读','本地'],reader:reader(4,140,'start','local')},id)
  const result=await f.run()
  assert.equal(result.conflicts,0)
  assert.equal(a.get(id).title,'更正题名')
  assert.deepEqual(a.get(id).tags.sort(),['本地','精读'].sort())
  assert.equal(a.get(id).author,'乙')
  assert.equal(a.get(id).notes,'第二版')
  assert.equal(a.get(id).aiHistory.length,1)
  assert.equal(a.get(id).reader.currentPage,2)
  assert.equal(a.get(id).reader.annotations.length,3)
  assert.equal(a.collections().find(c=>c.id===nested).name,'重点')
  assert.equal(a.get(2).title,'没有 DOI')
  await f.run('b')
  assert.equal(b.get(2).author,'乙')
  assert.equal(b.get(2).reader.annotations.length,3)
  f.restart('a')
  f.calls.length=0
  assert.equal((await f.run()).message,'已是最新版本')
  assert(!f.calls.some(c=>c.startsWith('PUT')||c.includes('attachments/')))
  assert.equal(f.libraries.a.snapshot().items.length,2)
  assert.equal(f.libraries.a.collections().length,3)
})

test('origin tracks a no-DOI rename, folder move, remote numeric IDs and changed PDF address',async t=>{
  const f=await setup(t),{a}=f.libraries
  const id=a.folder({name:'一级'}),child=a.folder({name:'二级',parentId:id})
  a.save({title:'文件名',hash:a.attach(fixture('rename')),collectionIds:[child]})
  await f.run()
  const orig=f.read().items[0]
  a.edit(1,{title:'新的标题'})
  a.folder({id:child,name:'新分类',parentId:0})
  assert.equal((await f.run()).pdfUp,1)
  const cat=f.read()
  assert.equal(cat.items[0]._row.origin,orig._row.origin)
  assert.notEqual(zipPaths(cat.items[0])[0],zipPaths(orig)[0])
  assert.equal(cat.collections[1].parentId,0)
  cat.items[0]._row.item.item.id=99
  cat.items[0]._row.item.sourceId=99
  cat.items[0].id=99
  cat.items[0].notes='更新'
  f.set(cat)
  await f.run()
  assert.equal(a.get(1).notes,'更新')
  assert.equal(a.snapshot().items.length,1)
})

test('conflicting same mark and same metadata never overwrite either copy, while an unrelated article syncs',async t=>{
  const f=await setup(t),{a,b}=f.libraries
  a.save({title:'A',doi:'10.1/a',hash:a.attach(fixture('x')),reader:reader(1,10,'one')})
  await f.run();await f.run('b')
  b.save({reader:{...b.get(1).reader,annotations:[note('one','b')]}},1)
  await f.run('b')
  a.save({reader:{...a.get(1).reader,annotations:[note('one','a')]}},1)
  a.save({title:'B'})
  assert.equal((await f.run()).conflicts,1)
  assert.equal(a.get(1).reader.annotations[0].text,'a')
  assert.equal(f.read().items[0].reader.annotations[0].text,'b')
  assert.equal(f.read().items.length,2)
  a.save({reader:b.get(1).reader},1)
  await f.run()
  b.save({author:'first'},1);await f.run('b')
  a.save({author:'second'},1)
  assert.equal((await f.run()).conflicts,1)
  assert.equal(f.read().items[0].author,'first')
  assert.equal(a.get(1).author,'second')
})

test('a missing PDF is retried, a reading tab defers incoming edits, and purged or trashed items are not resurrected',async t=>{
  const f=await setup(t),{a,b}=f.libraries
  a.save({title:'A',hash:a.attach(fixture('A')),reader:reader(1,100,'a')})
  await f.run()
  const key=root+zipPaths(f.read().items[0])[0],zip=f.files.get(key)
  f.files.delete(key)
  assert.equal((await f.run('b')).missing,1)
  assert.equal(b.snapshot().items.length,0)
  f.files.set(key,zip)
  await f.run('b')
  a.save({reader:reader(2,150,'a','b')},1);await f.run()
  assert.equal((await f.run('b',{openReaders:new Set([1])})).waiting,1)
  assert.equal(b.get(1).reader.currentPage,1)
  await f.run('b')
  assert.equal(b.get(1).reader.currentPage,2)
  b.batch([1],'trash')
  await f.run('b')
  assert(b.get(1).deletedAt)
  b.batch([1],'purge')
  await f.run('b')
  assert.equal(b.snapshot().items.length,0)
  assert.equal(f.read().items.length,1)
  const cat=f.read()
  cat.items[0].deletedAt=Date.now()
  f.set(cat)
  await f.run()
  assert.equal(f.read().items.length,0)
  assert.equal(a.get(1).title,'A')
})

test('upload of a new PDF can resume after index failure without duplicating it, and disappearing indexes never reset',async t=>{
  let fail=true
  const f=await setup(t,({method,path,res})=>{
    if(fail&&method==='PUT'&&path===index){res.writeHead(503);res.end();return true}
  })
  const {a}=f.libraries
  a.save({title:'offline',hash:a.attach(fixture('offline'))})
  await assert.rejects(f.run(),/503/)
  fail=false;f.restart('a')
  await f.run()
  assert.equal(f.read().items.length,1)
  assert.equal(f.calls.filter(s=>s.includes('PUT /dav/Citeora/attachments/')).length,1)
  f.files.delete(index)
  await assert.rejects(f.run(),/已不在原位置/)
  assert(!f.files.has(index))
})

test('new remote PDF version rebinds reading data only if there are no unpushed edits',async t=>{
  const f=await setup(t),{a}=f.libraries
  a.save({title:'one',doi:'10.1002/test',hash:a.attach(fixture('before')),reader:reader(3,15,'before')})
  await f.run()
  const cat=f.read(),bytes=fixture('after')
  cat.items[0].hash=pdfHash(bytes);cat.items[0].reader=reader(1,20,'after')
  f.set(cat)
  const remote=f.read().items[0]
  f.files.set(root+zipPaths(remote)[0],encodePdf(remote,bytes))
  await f.run()
  assert.equal(a.get(1).reader.annotations[0].id,'after')
  assert.equal(a.get(1).hash,pdfHash(bytes))
})

test('deferred local edits never overwrite work, even when a remote request was in flight',async t=>{
  let edit,count=0
  const f=await setup(t,({path,method})=>{
    if(path===index&&method==='GET'&&edit&&++count===2)edit()
  })
  f.libraries.a.save({title:'demo',doi:'10.1001/example'});await f.run()
  edit=()=>f.libraries.b.save({title:'added during download'})
  await assert.rejects(f.run('b'),e=>e.code==='DAV_LOCAL_CHANGED')
  assert.equal(f.libraries.b.get(1).title,'added during download')
  await f.run('b')
  assert.equal(f.libraries.b.snapshot().items.length,2)
})

test('automatic scheduler starts on opt-in, retries offline changes, handles both directions, stops on disconnect and excludes other modes',async t=>{
  let offline=true
  const f=await setup(t,({res,method})=>{
    if(offline&&method==='GET'){res.writeHead(503);res.end();return true}
  })
  const responses=[]
  const a=f.libraries.a,ctx={}
  const actions=serviceActions(a,{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()},null,ctx)
  const timer=davScheduler(actions,ctx,msg=>responses.push(msg),{start:8,edit:10,poll:100,retry:25})
  t.after(()=>timer.stop())
  async function wait(fn){
    for(let n=0;n<300;n++){
      if(fn())return
      await new Promise(resolve=>setTimeout(resolve,10))
    }
    assert.fail('automatic sync timeout '+JSON.stringify(responses))
  }
  a.save({title:'one',doi:'10.1/my'})
  for(const c of [{...f.config,harmonySync:false,auto:true},f.config]){
    actions.cloudSave(c);timer.reset();timer.modified()
    await new Promise(resolve=>setTimeout(resolve,30))
    assert.equal(responses.length,0)
  }
  actions.cloudSave({...f.config,auto:true})
  assert(!JSON.stringify(actions.cloudStatus()).includes(f.config.password))
  timer.reset()
  await wait(()=>responses[0]?.error)
  offline=false
  await wait(()=>responses.length>=2)
  assert.equal(f.read().items[0].title,'one')
  a.edit(1,{notes:'edited'});timer.modified()
  await wait(()=>f.read().items[0].notes==='edited'&&!actions.cloudStatus().busy)
  f.libraries.b.save({title:'Remote'})
  await f.run('b')
  await wait(()=>responses.some(r=>r.changed))
  assert.equal(a.get(2).title,'Remote')
  actions.cloudForget();timer.reset()
  const count=responses.length
  await new Promise(resolve=>setTimeout(resolve,130))
  assert.equal(responses.length,count)
})

test('a rename during first PUT survives a restart without republishing the same origin twice',async t=>{
  let edited=false
  const f=await setup(t,({path,method})=>{
    if(!edited&&method==='PUT'&&path===index){
      edited=true
      f.libraries.a.edit(1,{title:'renamed'})
    }
  })
  f.libraries.a.save({title:'first',hash:f.libraries.a.attach(fixture('late'))})
  await assert.rejects(f.run(),e=>e.code==='DAV_LOCAL_CHANGED')
  const origin=f.read().items[0]._row.origin
  f.restart('a')
  assert.equal((await f.run()).conflicts,0)
  assert.equal(f.read().items.length,1)
  assert.equal(f.read().items[0].title,'renamed')
  assert.equal(f.read().items[0]._row.origin,origin)
  assert.equal((await f.run()).message,'已是最新版本')
})

test('new folders never inherit a deleted classification key, including same-name replacement',async t=>{
  const f=await setup(t),{a}=f.libraries
  const id=a.folder({name:'旧名'})
  await f.run()
  const fresh=()=>({id:2,name:'旧名',sortOrder:1,parentId:0})
  const cat=f.read()
  cat.collections[0].name='新名'
  cat.collections.push(fresh())
  f.set(cat)
  await f.run()
  assert.equal(a.collections().find(c=>c.id===id).name,'新名')
  assert.equal(a.collections().length,2)
  a.folder({id,name:'本机修改'})
  f.set({collections:[{id:1,name:'新名'},fresh()]})
  assert((await f.run()).conflicts>0)
  assert.equal(f.read().collections[0].name,'新名')
})

test('unrelated metadata edits preserve separate notes, remote whitespace, clocks and local unbound marks',async t=>{
  const f=await setup(t),{a}=f.libraries
  f.set({items:[{id:1,title:'测试',doi:'10.101/testing'}]})
  const cat=f.read()
  const notes=[{id:42,content:'  hello',dateModified:32},{id:45,content:'world.',dateModified:35}]
  cat.items[0]._row.item.notes=notes
  cat.items[0].notes='  hello\n\nworld.'
  f.set(cat)
  await f.run()
  a.edit(1,{isStarred:true})
  await f.run()
  assert.deepEqual(f.read().items[0]._row.item.notes,notes)
  a.save({reader:reader(2,300,'unbound')},1)
  const pdf=fixture('link'),updated=f.read()
  updated.items[0].hash=pdfHash(pdf)
  f.set(updated)
  const remote=f.read().items[0]
  f.files.set(root+zipPaths(remote)[0],encodePdf(remote,pdf))
  assert.equal((await f.run()).conflicts,1)
  assert.equal(a.get(1).reader.annotations[0].id,'unbound')
  assert.equal(a.get(1).hash,'')
})

test('reading progress imported without a timestamp gets a stable common version',async t=>{
  const f=await setup(t),{a}=f.libraries
  a.save({title:'progress',hash:a.attach(fixture('time')),reader:reader(3,0,'one')})
  await f.run()
  const stamp=f.read().items[0].reader.lastReadTime
  assert(stamp>0)
  assert.equal(a.get(1).reader.lastReadTime,stamp)
  assert.equal((await f.run()).message,'已是最新版本')
})

test('probe verifies actual target permissions without publishing anything',async t=>{
  let forbidden=false
  const f=await setup(t,({path,res})=>{
    if(forbidden&&path===index){res.writeHead(403);res.end();return true}
  })
  const actions=serviceActions(f.libraries.a,{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()})
  f.calls.length=0
  assert.match(await actions.cloudProbe(f.config),/未找到/)
  forbidden=true
  await assert.rejects(actions.cloudProbe(f.config),/目录权限/)
  assert(!f.calls.some(c=>c.startsWith('PUT')||c.startsWith('MKCOL')))
})

test('bounded batches resume at unpublished files and isolate a conflicting remote attachment',async t=>{
  const f=await setup(t),{a,b}=f.libraries
  for(const title of ['a','b','c','d','e']){
    a.save({title,doi:'10.1001/'+title,hash:a.attach(fixture(title))})
  }
  const path=root+zipPaths(a.get(5))[0]
  const other=Buffer.from('unrelated attachment')
  f.files.set(path,other)
  const sync=()=>f.run('a',{uploadLimit:3})
  const first=await sync()
  assert.equal(first.queued,2)
  assert.equal(first.conflicts,1)
  assert.equal(f.read().items.length,2)
  assert.deepEqual(f.files.get(path),other)
  const second=await sync()
  assert.equal(second.pdfUp,2)
  assert.equal(f.read().items.length,4)
  await f.run('b')
  assert.equal(b.snapshot().items.length,4)
  assert.deepEqual(f.files.get(path),other)
})

test('when available an earlier manual import receipt remains usable for bidirectional edits',async t=>{
  const f=await setup(t),{a,b}=f.libraries
  a.save({title:'A',doi:'10.1/a',hash:a.attach(fixture('A')),notes:'old',reader:reader(1,20,'a')})
  await f.run()
  const {pullCatalog}=require('../src/core/compat-pull.cjs')
  await pullCatalog(b,createCompatStorage(f.config),'dav:demo')
  b.edit(1,{title:'B',notes:'updated'})
  assert.equal((await f.run('b')).up,1)
  await f.run()
  assert.equal(a.get(1).title,'B')
  assert.equal(a.get(1).notes,'updated')
  await pullCatalog(b,createCompatStorage(f.config),'dav:demo')
  assert.equal(b.snapshot().items.length,1)
})

test('automatic downloads advance by bounded batches including after a restart, even with a missing earlier PDF',async t=>{
  const f=await setup(t)
  for(let i=0;i<6;i++)f.libraries.a.save({title:'document-'+i,hash:f.libraries.a.attach(fixture('download-'+i))})
  await f.run()
  const pending=root+zipPaths(f.read().items[0])[0],bytes=f.files.get(pending)
  f.files.delete(pending)
  const next=()=>f.run('b',{uploadLimit:2})
  const first=await next()
  assert.equal(first.pdfDown,2)
  assert.equal(first.queued,3)
  assert.equal(first.missing,1)
  f.restart('b')
  const second=await next()
  assert.equal(second.pdfDown,2)
  assert.equal(second.queued,1)
  f.files.set(pending,bytes)
  assert.equal((await next()).pdfDown,2)
  assert.equal((await next()).message,'已是最新版本')
  assert.equal(f.libraries.b.snapshot().items.length,6)
  assert.equal(new Set(f.libraries.b.snapshot().items.map(it=>it.title)).size,6)
})

test('an entire first upload batch of unavailable files cannot starve healthy items',async t=>{
  const f=await setup(t),{a}=f.libraries
  for(let i=0;i<4;i++)a.save({title:'pending-'+i,hash:a.attach(fixture('pending-'+i))})
  const pause=a.pdfPath(a.get(4)),saved=fs.readFileSync(pause)
  fs.writeFileSync(pause,fixture('wrong'))
  const rival=root+zipPaths(a.get(3))[0]
  f.files.set(rival,Buffer.from('unrelated'))
  const next=()=>f.run('a',{uploadLimit:2})
  const bad=await next()
  assert.equal(bad.conflicts,2)
  assert.equal(bad.queued,2)
  assert.equal(bad.pdfUp,0)
  const nextBatch=await next()
  assert.equal(nextBatch.pdfUp,2)
  assert.equal(f.read().items.length,2)
  fs.writeFileSync(pause,saved)
  f.files.delete(rival)
  assert.equal((await next()).pdfUp,2)
  assert.equal(f.read().items.length,4)
  assert.equal((await next()).message,'已是最新版本')
})

test('more than two consecutive batches of conflicts rotate behind unsent papers',async t=>{
  const f=await setup(t),{a}=f.libraries
  for(let i=0;i<7;i++){
    const id=a.save({title:'rotation-'+i,hash:a.attach(fixture('rotate-'+i))})
    if(i>=1)f.files.set(root+zipPaths(a.get(id))[0],Buffer.from('wrong'))
  }
  for(let i=0;i<3;i++)assert.equal((await f.run('a',{uploadLimit:2})).conflicts,2)
  assert.equal((await f.run('a',{uploadLimit:2})).pdfUp,1)
  assert.equal(f.read().items[0].title,'rotation-0')
})
