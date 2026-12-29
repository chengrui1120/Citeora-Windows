'use strict'
const {isDeepStrictEqual:equal}=require('node:util')
const {createHash}=require('node:crypto')
const fs=require('node:fs')
const {decodeCatalog}=require('./compat-catalog.cjs')
const {fingerprint}=require('./compat-pull.cjs')
const {bases}=require('./reader-base.cjs')
const {mergeReaders,sharedReader}=require('./reader-merge.cjs')
const {patchReaders}=require('./compat-reader-wire.cjs')
const {isStrongEtag}=require('./compat-storage.cjs')
const {publishReaders}=require('./reader-publish.cjs')

const INDEX='.citeora-sync/library.citeora'
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const norm=s=>String(s||'').trim().toLowerCase().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/,'')
const MAX=256*1024*1024
function byPdf(items){
  const index=new Map()
  for(const item of items){
    if(!item.hash||item.deletedAt)continue
    index.set(item.hash,index.has(item.hash)?null:item)
  }
  return index
}
function validPair(local,remote){
  if(!local||!remote||!local.hash||local.hash!==remote.hash)return false
  const a=norm(local.doi),b=norm(remote.doi)
  return !a||!b||a===b
}
function progress(reader){
  const {currentPage,totalPages,lastReadTime}=sharedReader(reader)
  return {currentPage,totalPages,lastReadTime}
}
function removed(before,after){
  const key=mark=>String(mark.id).trim()
  const next=new Set((after.annotations||[]).map(key))
  return (before.annotations||[]).filter(mark=>!next.has(key(mark))).length
}

async function prepareReaders(lib,storage,sourceKey){
  const previous=await storage.get(INDEX,MAX)
  if(!previous?.bytes.length)throw Error('没有找到鸿蒙文库。请先用鸿蒙版同步到此 WebDAV 目录。')
  const catalog=decodeCatalog(previous.bytes)
  if(catalog.raw.legacy||catalog.raw.end.attachmentCount||catalog.raw.extraFiles||catalog.raw.header.pdfVersionFormat!==undefined||
      catalog.raw.end.missingPdfCount!==undefined||![undefined,1].includes(catalog.raw.header.organizationVersion))
    throw Error('该目录不是可更新的原版云同步索引，请保留现有文件，改用只读拉取。')
  const source=sha(sourceKey)
  const state=bases(lib)
  const localPdf=byPdf(lib.snapshot(true,false,0).items),cloudPdf=byPdf(catalog.items)
  const stats={matched:0,upload:0,receive:0,missing:0,conflicts:0,removeLocal:0,removeRemote:0,examples:[],issues:[]}
  const updates=new Map(),rows=[]
  function skip(remote,why){
    stats.conflicts++
    if(stats.issues.length<5)stats.issues.push(remote.title.slice(0,70)+' · '+why)
  }
  for(const [index,remote] of catalog.items.entries()){
    if(remote.deletedAt||!remote.hasPrimaryAttachment)continue
    const body=remote._row.item
    if(!remote.hash||remote.hash!==body.activeDigest){skip(remote,'缺少可核对的 PDF 版本');continue}
    if(!localPdf.has(remote.hash)){stats.missing++;continue}
    const local=localPdf.get(remote.hash)
    if(!validPair(local,cloudPdf.get(remote.hash))){skip(remote,'重复 PDF 或文献标识不一致');continue}
    const path=lib.pdfPath(local)
    if(!path||!fs.existsSync(path)){stats.missing++;continue}
    const versions=(Array.isArray(body.pdfVersions)?body.pdfVersions:[]).filter(v=>v.digest===remote.hash)
    if(versions.length!==1){skip(remote,'PDF 版本记录不完整');continue}
    const shared=state.read(source,local)
    const annotated={...remote.reader,annotationsModifiedTime:versions[0].marks?.modifiedTime??body.annotationsModifiedTime??0}
    if(!versions[0].marks&&!body.annotationsModifiedTime&&!annotated.annotations?.length)delete annotated.annotations
    const {reader,conflicts}=mergeReaders(shared?.reader||null,local.reader||{},annotated)
    if(conflicts.length){skip(remote,conflicts[0]);continue}
    const common=sharedReader(reader),here=sharedReader(local.reader||{}),there=sharedReader(annotated)
    const upload=!equal(common,there),receive=!equal(common,here)
    if(upload){
      const patch={}
      if(!equal(common.annotations,there.annotations))patch.annotations=common.annotations
      if(!equal(progress(common),progress(there)))Object.assign(patch,progress(common))
      updates.set(index,patch)
      stats.upload++
      stats.removeRemote+=removed(there,common)
    }
    if(receive){
      stats.receive++
      stats.removeLocal+=removed(here,common)
    }
    if((upload||receive)&&stats.examples.length<5)
      stats.examples.push((upload&&receive?'双向':upload?'上传':'接收')+' · '+local.title.slice(0,90))
    stats.matched++
    rows.push({index,local,remote,shared,reader,common,upload,receive})
  }
  if(updates.size&&!isStrongEtag(previous.etag))
    throw Error('服务器没有提供强 ETag，或文库仍是旧分片。无法安全回写，请使用只读拉取。')
  return {stats,source,previous,rows,updates}
}

function verifyLocal(lib,rows,afterPublish=false){
  for(const {local} of rows){
    const db=lib.db.prepare('SELECT id,hash,data FROM items WHERE id=?').get(local.id)
    if(!db||!equal(lib.unpack(db),local)||
      lib.db.prepare("SELECT COUNT(*) AS n FROM items WHERE hash=? AND COALESCE(json_extract(data,'$.deletedAt'),0)=0").get(local.hash).n!==1)
      throw Error((afterPublish?'远端已更新，':'')+'本机文献在预览后发生了变化，未覆盖本机内容。请重新检查。')
  }
}
async function verifyPdf(lib,local){
  const file=lib.pdfPath(local)
  const hash=createHash('sha256')
  let bytes=0
  try{
    for await(const chunk of fs.createReadStream(file)){
      bytes+=chunk.length
      if(bytes>MAX)throw Error()
      hash.update(chunk)
    }
    if(hash.digest('hex')!==local.hash)throw Error()
  }catch{throw Error('本机 PDF 无法读取或版本已变化，已停止同步。请检查《'+local.title.slice(0,70)+'》。')}
}

// Keep a prior read-only import receipt aligned if only the reader changed.
// Metadata edits remain pending for the separate, additive import flow.
function acceptBase(lib,state,source,row,now,remote){
  const {shared,common}=row
  const next={reader:common}
  if(shared?.identity&&shared.localRest===fingerprint(now,true)&&shared.remoteRest===fingerprint(remote,true)){
    const snapshot={...remote,title:remote.title.trim()||remote.doi,collectionIds:now.collectionIds}
    lib.db.prepare('UPDATE compat_pulls SET localDigest=?,remoteDigest=? WHERE source=? AND itemId=? AND identity=? AND owned=1')
      .run(fingerprint(now),fingerprint(snapshot),source,now.id,shared.identity)
    Object.assign(next,{identity:shared.identity,localRest:shared.localRest,remoteRest:shared.remoteRest})
  }
  state.write(source,now,next)
}

async function commitReaders(lib,storage,plan){
  const {stats,source,previous,rows,updates}=plan
  if(!rows.length)throw Error('没有可安全匹配的 PDF。请先拉取鸿蒙版文库并核对附件版本。')
  verifyLocal(lib,rows)
  for(const row of rows)if(row.receive||row.upload)await verifyPdf(lib,row.local)
  const bytes=updates.size?patchReaders(previous.bytes,updates):previous.bytes
  const outgoing=decodeCatalog(bytes)
  for(const row of rows){
    const file=outgoing.items[row.index]
    const result=sharedReader(file?.reader)
    if(row.upload&&updates.get(row.index)?.currentPage&&result.lastReadTime>row.common.lastReadTime){
      // HarmonyOS requires a strictly increasing timestamp for an edited page.
      row.common.lastReadTime=result.lastReadTime
      row.reader.lastReadTime=result.lastReadTime
      row.receive=true
    }
    if(file?.hash!==row.local.hash||!equal(result,row.common))
      throw Error('批注或页码回读校验不一致，已停止写入。')
  }
  verifyLocal(lib,rows)
  if(updates.size){
    await publishReaders(storage,previous,bytes)
  }else{
    const live=await storage.get(INDEX,MAX)
    if(!live||!previous.bytes.equals(live.bytes)||previous.etag!==live.etag)
      throw Error('检查后云端文库已变化，请重新检查。')
  }
  lib.transaction(()=>{
    verifyLocal(lib,rows,updates.size>0)
    const state=bases(lib)
    for(const row of rows){
      if(row.receive)lib.save({reader:row.reader},row.local.id)
      acceptBase(lib,state,source,row,lib.get(row.local.id),outgoing.items[row.index])
    }
  })
  return '已核对 '+stats.matched+' 篇 PDF，上传 '+stats.upload+' 篇阅读记录，接收 '+stats.receive+' 篇'+
    (stats.conflicts?'，冲突或版本不明跳过 '+stats.conflicts+' 篇':'')+
    (stats.missing?'，本机缺少 '+stats.missing+' 篇':'')+
    (stats.upload?'。写入前的索引已备份在 .citeora-sync/windows-backups/。请在鸿蒙版执行同步。':'。未改写云端索引。')
}
module.exports={prepareReaders,commitReaders}
