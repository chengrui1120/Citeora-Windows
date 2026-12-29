'use strict'

const fs=require('node:fs')
const {randomUUID}=require('node:crypto')
const {isDeepStrictEqual:equal}=require('node:util')
const {decodeCatalog}=require('./compat-catalog.cjs')
const {encodeRemote}=require('./dav-wire.cjs')
const {loadRemote,publishRemote,verifyRemote,ensurePdf,downloadPdf}=require('./dav-transfer.cjs')
const {readPdf,pdfHash}=require('./library.cjs')
const {itemKey}=require('./compat-pdf.cjs')
const {planFolders,applyFolders}=require('./dav-folders.cjs')
const {remoteKey,pairItems,mergePair,values,digest}=require('./dav-items.cjs')
const {bases}=require('./reader-base.cjs')
const {fingerprint}=require('./compat-pull.cjs')

const busy=new WeakSet()
// A conflicting attachment must not consume the same slot in every batch
// while new, healthy documents at the end of the library wait indefinitely.
const deferredUploads=new WeakMap()
function openState(lib,source,previous){
  const db=lib.db
  db.exec('CREATE TABLE IF NOT EXISTS dav_baselines (source TEXT PRIMARY KEY, data TEXT NOT NULL)')
  db.exec('CREATE TABLE IF NOT EXISTS dav_origins (source TEXT, id INTEGER, origin TEXT, PRIMARY KEY(source,id))')
  db.exec('CREATE TABLE IF NOT EXISTS dav_inflight (source TEXT PRIMARY KEY, digest TEXT, data TEXT)')
  db.exec('CREATE TABLE IF NOT EXISTS compat_pulls (source TEXT NOT NULL, identity TEXT NOT NULL, itemId INTEGER NOT NULL, localDigest TEXT NOT NULL, remoteDigest TEXT NOT NULL, owned INTEGER NOT NULL, PRIMARY KEY(source,identity))')
  const row=db.prepare('SELECT data FROM dav_baselines WHERE source=?').get(source)
  const base=row?JSON.parse(row.data):{items:[],folders:[]}
  const pending=db.prepare('SELECT digest,data FROM dav_inflight WHERE source=?').get(source)
  // A lost HTTP response or application exit after PUT must not turn a
  // just-published local article into a second article on the next pass.
  if(pending&&previous&&pending.digest===digest(previous.bytes)){
    const sent=JSON.parse(pending.data)
    const rows=new Map(base.items.map(p=>[p.id,p]))
    for(const p of sent.items)rows.set(p.id,p)
    base.items=[...rows.values()]
    if(sent.folders)base.folders=sent.folders
    base.initialized=true
  }
  const owners=new Map(db.prepare('SELECT id,origin FROM dav_origins WHERE source=?').all(source)
    .map(p=>['origin:'+p.origin,p.id]))
  const receipts=new Map(db.prepare('SELECT * FROM compat_pulls WHERE source=?').all(source).map(p=>[p.identity,p]))
  const reader=bases(lib)
  const note=db.prepare('INSERT OR REPLACE INTO compat_pulls VALUES(?,?,?,?,?,1)')
  const ids=db.prepare('SELECT origin FROM dav_origins WHERE source=? AND id=?')
  const create=db.prepare('INSERT INTO dav_origins VALUES(?,?,?)')
  const seq=db.prepare("SELECT seq FROM sqlite_sequence WHERE name='collections'").get()?.seq||0
  return {base,seq,receipts,reader,owners,pending,
    origin(id){
      const old=ids.get(source,id)
      if(old)return old.origin
      const value=randomUUID()
      create.run(source,id,value)
      return value
    },
    track(local,remote,key){
      const identity=digest(key)
      const record={...remote,title:remote.title.trim()||remote.doi,collectionIds:local.collectionIds}
      note.run(source,identity,local.id,fingerprint(local),fingerprint(record))
      if(local.hash)reader.write(source,local,{reader:values(local).reader,identity,
        localRest:fingerprint(local,true),remoteRest:fingerprint(remote,true)})
    },
    sending(bytes,items,folders){
      db.prepare('INSERT OR REPLACE INTO dav_inflight VALUES(?,?,?)')
        .run(source,digest(bytes),JSON.stringify({items,folders}))
    },
    commit(data){
      db.prepare('INSERT OR REPLACE INTO dav_baselines VALUES(?,?)').run(source,JSON.stringify(data))
      db.prepare('DELETE FROM dav_inflight WHERE source=?').run(source)
    }}
}

function readerData(value,prior){
  const r={...prior}
  if(value.reader.currentPage)Object.assign(r,value.reader)
  if(value.reader.annotations.length||prior?.annotations)r.annotations=value.reader.annotations
  return r
}

function readLocal(lib,item){
  const bytes=readPdf(lib.pdfPath(item))
  if(pdfHash(bytes)!==item.hash)throw Error('本机 PDF 内容与记录不一致，请重新获取原件')
  return bytes
}

function details(stats){
  const parts=[]
  if(stats.up||stats.down)parts.push('上传 '+stats.up+' 篇，接收 '+stats.down+' 篇')
  if(stats.pdfUp||stats.pdfDown)parts.push('PDF 上传 '+stats.pdfUp+' 个，下载 '+stats.pdfDown+' 个')
  if(stats.folders)parts.push('更新 '+stats.folders+' 个分类')
  if(stats.waiting)parts.push(stats.waiting+' 篇正在阅读，关闭阅读标签后接收更改')
  if(stats.conflicts)parts.push(stats.conflicts+' 项冲突，保留两端内容 · '+stats.issues.join('；'))
  if(stats.missing)parts.push(stats.missing+' 个 PDF 尚未同步完成，下次将重试')
  if(stats.queued)parts.push('剩余 '+stats.queued+' 个附件将分批自动同步')
  return parts.length?parts.join(' · '):'已是最新版本'
}

async function exchange(lib,storage,source,options){
  const loaded={}
  const previous=await loadRemote(storage,loaded)
  const catalog=loaded.catalog||{items:[],collections:[]}
  const state=openState(lib,source,previous)
  if(state.base.initialized&&!previous)throw Error('此前同步的云端文库已不在原位置，已停止上传。请检查服务器和目录')
  const local=lib.snapshot(true,false,null)
  const stats={up:0,down:0,pdfUp:0,pdfDown:0,folders:0,conflicts:0,waiting:0,missing:0,queued:0,issues:[]}
  function report(issue){
    stats.conflicts++
    if(stats.issues.length<3)stats.issues.push(issue)
  }
  const folders=planFolders(local.collections,catalog.collections,state.base.folders,state.seq,report)
  const pairs=pairItems(local.items,catalog,state.base.items,state.receipts,report,state.owners)
  const nextItems=new Map(state.base.items.map(p=>[p.id,p]))
  const writes=[],out={...catalog,items:catalog.items.slice(),collections:folders.out}
  const now=Date.now()
  let max=catalog.items.reduce((n,r)=>Math.max(n,r.id),0)
  const isOpen=id=>!!options.openReaders?.has(id)
  const byHash=new Set()
  const filenames=new Map()
  let uploadsLeft=options.uploadLimit??Infinity
  let downloadsLeft=options.downloadLimit??uploadsLeft
  const stalled=deferredUploads.get(lib)
  const postponed=new Set(),failed=new Set()
  if(uploadsLeft!==Infinity && stalled?.source===source){
    const rank=new Map([...stalled.ids].map((id,i)=>[id,i+1]))
    pairs.sort((a,b)=>(rank.get(a.l?.id)||0)-(rank.get(b.l?.id)||0))
  }
  let yielded=Date.now()
  for(const pair of pairs){
    if(Date.now()-yielded>35){
      await new Promise(resolve=>setImmediate(resolve))
      yielded=Date.now()
    }
    const {l,r}=pair
    const prior=l?.hash&&!pair.last?state.reader.read(source,l)?.reader:null
    const row=mergePair(pair,folders,prior)
    if(row.conflict){report((l||r).title.slice(0,60)+' · '+row.conflict);continue}
    if(row.needReader&&isOpen(l.id)){stats.waiting++;continue}
    const {value,upload}=row
    // Checkpoint large first uploads. A request-limited server can otherwise
    // repeatedly stop at the same attachment before publishing any catalog.
    const newPdf=upload&&value.hash&&value.hash!==r?.hash
    if(newPdf&&uploadsLeft--<=0){
      // Preserve the order of earlier retries, then rotate this round's
      // failures behind them even when several full batches have conflicts.
      if(stalled?.source===source&&stalled.ids.has(l.id))postponed.add(l.id)
      stats.queued++;continue
    }
    if(upload&&value.reader.currentPage){
      const other=r?.reader||{}
      if((!value.reader.lastReadTime||value.reader.currentPage!==other.currentPage||
          value.reader.totalPages!==other.totalPages)&&value.reader.lastReadTime<=(other.lastReadTime||0)){
        value.reader.lastReadTime=Math.max(now,(other.lastReadTime||0)+1)
        row.download=true
      }
    }
    const {download}=row
    const sameFile=l&&l.hash===value.hash
    // Stage by content hash. No document may point at a partially transferred file.
    if(value.hash&&!byHash.has(value.hash)){
      const location=lib.pdfPath(value)
      if(!fs.existsSync(location)){
        if(!r||r.hash!==value.hash){
          if(newPdf)failed.add(l.id)
          stats.missing++;continue
        }
        if(downloadsLeft<=0){stats.queued++;continue}
        try{
          const info={}
          const pdf=await downloadPdf(storage,r,info)
          if(info.pdfName)filenames.set(value.hash,info.pdfName)
          if(lib.attach(pdf)!==value.hash)throw Error('下载的 PDF 与文献版本不一致')
          stats.pdfDown++
          downloadsLeft--
        }catch(e){
          if(e.code==='DAV_PDF_MISSING'){stats.missing++;continue}
          if(e.code==='DAV_PDF_CONFLICT'){report(r.title.slice(0,60)+' · PDF 内容与云端索引不一致');continue}
          throw e
        }
        byHash.add(value.hash)
      }else if(!newPdf){
        // An outgoing new revision is read and checked immediately before
        // upload. Do not read all its local bytes twice during a first sync.
        if(!sameFile||upload||download||!pair.last){
          try{readLocal(lib,value)}
          catch{report((l||r).title.slice(0,60)+' · 本机 PDF 无法通过校验');continue}
        }
        byHash.add(value.hash)
      }
    }
    const pdfName=value.hash?(sameFile&&l.pdfName||filenames.get(value.hash)||r?.pdfName||'original.pdf'):''
    let index=pair.index
    if(upload){
      // Never flatten a list of separate HarmonyOS notes or normalize other
      // unedited remote fields when publishing e.g. an annotation or a star.
      const before=r&&values(r,folders.toLocal(r.collectionIds))
      const remote=r?{...r}:{id:++max,dateAdded:l.dateAdded,dateModified:l.dateModified||now}
      for(const [key,data] of Object.entries(value)){
        if(before&&equal(before[key],data))continue
        if(key==='collectionIds')remote.collectionIds=folders.toRemote(data)
        else if(key==='reader')remote.reader=readerData(value,r?.reader)
        else remote[key]=data
      }
      remote.pdfName=pdfName
      if(!r){
        if(!value.doi)remote._origin=state.origin(l.id)
        index=out.items.push(remote)-1
      }else out.items[index]=remote
      stats.up++
    }
    if(download)stats.down++
    writes.push({...pair,...row,index,pdfName})
  }

  stats.folders=folders.uploads+folders.localWrites.length
  let dirty,payload,final
  function serialize(){
    dirty=stats.up>0||folders.uploads>0
    payload=dirty?encodeRemote(out,now):null
    final=dirty?decodeCatalog(payload):catalog
    if(final.items.length!==out.items.length)throw Error('云端文献数量发生变化，已停止同步')
    if(new Set(final.items.map(remoteKey)).size!==final.items.length)throw Error('文献来源标识不唯一，已停止发布')
    for(const w of writes){
      const item=final.items[w.index]
      if(!item||!equal(values(item,folders.toLocal(item.collectionIds)),w.value))
        throw Error('文献格式无法完整保存，已停止同步 · '+(w.l||w.r).title.slice(0,60))
    }
  }
  serialize()
  const blocked=new Set()
  for(const w of writes){
    const item=final.items[w.index]
    if(!w.upload||!item.hash)continue
    if(w.r?.hash===item.hash&&itemKey(w.r)===itemKey(item))continue
    let bytes
    try{bytes=readLocal(lib,item)}catch{ /* Local damage is isolated to this row. */ }
    if(bytes){
      try{
        const stored=await ensurePdf(storage,{...item,pdfName:w.pdfName},bytes)
        if(stored.uploaded)stats.pdfUp++
        continue
      }catch(e){if(e.code!=='DAV_PDF_CONFLICT')throw e}
    }
    blocked.add(w)
    if(w.l)failed.add(w.l.id)
    stats.up--
    if(w.download)stats.down--
    report(item.title.slice(0,60)+(bytes?' · 云端已有其他版本的 PDF':' · 本机 PDF 无法通过校验'))
  }
  if(blocked.size){
    const rows=out.items
    out.items=catalog.items.slice()
    for(const w of writes){
      if(!w.upload||blocked.has(w))continue
      if(w.r)out.items[w.index]=rows[w.index]
      else w.index=out.items.push(rows[w.index])-1
    }
    for(let n=writes.length-1;n>=0;n--)if(blocked.has(writes[n]))writes.splice(n,1)
    serialize()
  }
  const savedFolders=folders.save(final.collections)

  // An edit while a network request is pending always takes precedence over a
  // stale local snapshot. Retry against the newly observed remote revision.
  function checkLocal(){
    const current=lib.snapshot(true,false,null)
    if(options.editing||!equal(current.items,local.items)||!equal(current.collections,local.collections)||
       writes.some(w=>w.needReader&&isOpen(w.l.id))){
      const err=Error('同步期间本机文库有变化，已保留本机修改，请重新同步')
      err.code='DAV_LOCAL_CHANGED'
      throw err
    }
  }
  if(dirty||stats.down||folders.localWrites.length||stats.pdfDown)checkLocal()
  if(dirty){
    state.sending(payload,writes.filter(w=>w.upload&&!w.download).map(w=>({
      id:w.l.id,key:remoteKey(final.items[w.index]),value:w.value
    })),folders.localWrites.length?undefined:savedFolders)
    await publishRemote(storage,previous,payload)
  }
  else if(stats.down||folders.localWrites.length||stats.pdfDown)await verifyRemote(storage,previous)
  const changed=!!(stats.down||folders.localWrites.length||stats.pdfDown)
  lib.transaction(()=>{
    checkLocal()
    applyFolders(lib,folders.localWrites)
    for(const w of writes){
      const {l,value,download,index,pdfName}=w
      const remote=final.items[index],key=remoteKey(remote)
      let item=l
      if(download){
        const id=lib.save({...value,pdfName,dateAdded:l?.dateAdded||remote.dateAdded,
          dateModified:remote.dateModified,reader:readerData(value,l?.hash===value.hash?l.reader:null)},l?.id)
        item=lib.get(id)
      }
      if(state.pending||!w.last||w.last.key!==key||download||w.upload){
        nextItems.set(item.id,{id:item.id,key,value})
        state.track(item,remote,key)
      }
    }
    const updated={initialized:!!(previous||dirty),items:[...nextItems.values()],folders:savedFolders}
    if(dirty||state.pending||!equal(updated,state.base))state.commit(updated)
  })
  for(const id of failed)postponed.add(id)
  if(stats.queued&&postponed.size)deferredUploads.set(lib,{source,ids:postponed})
  else deferredUploads.delete(lib)
  return {...stats,changed,message:details(stats)}
}

async function syncHarmony(lib,storage,sourceKey,options={}){
  if(!sourceKey||typeof sourceKey!=='string')throw Error('请先选择 WebDAV 文库')
  if(busy.has(lib))throw Error('已有同步任务正在进行')
  busy.add(lib)
  try{return await exchange(lib,storage,digest(sourceKey),options)}
  finally{busy.delete(lib)}
}
module.exports={syncHarmony}
