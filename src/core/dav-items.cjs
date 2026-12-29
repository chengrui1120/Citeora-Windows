'use strict'

const {isDeepStrictEqual:equal}=require('node:util')
const {createHash}=require('node:crypto')
const {itemKey}=require('./compat-pdf.cjs')
const {sharedReader,mergeReaders}=require('./reader-merge.cjs')
const {fingerprint}=require('./compat-pull.cjs')

const text='title author itemType publication doi bibKey keywords summary volume issue pages publisher conference place edition accessDate link notes'.split(' ')
const fields=[...text,'year','readStatus','isStarred','bibKeyLocked']
const normalize=s=>String(s||'').trim().normalize('NFKC').toLowerCase().replace(/\s+/g,' ')
const doi=s=>normalize(s).replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/,'')
const digest=s=>createHash('sha256').update(s).digest('hex')
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
function remoteKey(r){
  const origin=r._row?.origin
  if(origin&&!uuid.test(origin))throw Error('云端文献的来源标识无效')
  return origin?'origin:'+origin.toLowerCase():itemKey(r)
}
function citation(item){
  return itemKey({...item,_row:undefined})
}
function safeWebLink(value){
  if(!value)return true
  try{
    const url=new URL(value)
    return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password
  }catch{return false}
}
function values(item,collections=item.collectionIds){
  const out={}
  for(const name of text)out[name]=String(item[name]??'').trim()
  out.title ||= out.doi
  out.doi=doi(out.doi)
  out.itemType ||= 'journalArticle'
  for(const name of ['year','readStatus'])out[name]=Number(item[name])||0
  for(const name of ['isStarred','bibKeyLocked'])out[name]=!!item[name]
  out.tags=[...new Set(item.tags.map(t=>t.trim()).filter(Boolean))].sort()
  out.collectionIds=[...collections].sort((a,b)=>a-b)
  out.hash=item.hash||''
  out.reader=sharedReader(item.reader||{})
  return out
}
function membership(base,a,b){
  const left=new Set(a),right=new Set(b),old=new Set(base||[])
  return [...new Set([...a,...b])].filter(v=>!old.has(v)||left.has(v)&&right.has(v))
}
function combineNotes(a,b){
  if(!a||!b)return a||b
  if(a.split('\n\n').includes(b))return a
  if(b.split('\n\n').includes(a))return b
  return b+'\n\n'+a
}

// Compare each field with the last confirmed common version. Clock drift must
// never decide which title, notes or PDF survives a simultaneous edit.
function combine(local,remote,a,b,base,priorReader){
  if(!a||!b)return {value:a||b}
  const value={}
  for(const k of fields){
    if(a[k]===b[k]||base&&a[k]===base[k])value[k]=b[k]
    else if(base&&b[k]===base[k])value[k]=a[k]
    else if(k==='notes')value[k]=combineNotes(a[k],b[k])
    else if(!base&&(!a[k]||!b[k]))value[k]=a[k]||b[k]
    else if(!base&&k==='readStatus')value[k]=Math.max(a[k],b[k])
    else if(!base&&k==='doi'&&doi(a[k])===doi(b[k]))value[k]=a[k]
    else return {conflict:'同一文献字段在两端内容不同'}
  }
  if(base&&base.doi!==value.doi&&a.doi!==b.doi&&!remote._row?.origin)
    return {conflict:'文献 DOI 已改变，请核对两端的文献身份'}
  value.tags=membership(base?.tags,a.tags,b.tags).sort()
  value.collectionIds=membership(base?.collectionIds,a.collectionIds,b.collectionIds).sort((x,y)=>x-y)
  if(a.hash&&b.hash&&a.hash!==b.hash){
    // A replacement revision is accepted only if it came from the remote and
    // no local notes on the old PDF would be detached by that replacement.
    if(base?.hash!==a.hash||!equal(base.reader,a.reader))return {conflict:'两端 PDF 版本不同'}
    value.hash=b.hash
    value.reader=b.reader
  }else if(a.hash!==b.hash){
    if(a.hash&&base?.hash&&base.hash===a.hash)return {conflict:'云端 PDF 暂不可用'}
    const unbound=a.hash?b.reader:a.reader
    if((unbound.currentPage||unbound.annotations.length)&&!equal(a.reader,b.reader))
      return {conflict:'已有阅读记录尚未关联这份 PDF'}
    value.hash=a.hash||b.hash
    value.reader=a.hash?a.reader:b.reader
  }else{
    value.hash=a.hash
    const old=base?.hash===a.hash?base.reader:priorReader
    const body=remote._row.item
    const marks=body.pdfVersions?.find(v=>v.digest===b.hash)?.marks
    const other={...remote.reader,annotationsModifiedTime:marks?.modifiedTime||body.annotationsModifiedTime||0}
    if(!marks&&!other.annotationsModifiedTime&&!other.annotations?.length)delete other.annotations
    const merged=mergeReaders(old||null,local.reader||{},other)
    if(merged.conflicts.length)return {conflict:merged.conflicts[0]}
    value.reader=sharedReader(merged.reader)
  }
  return {value}
}

function indexBy(items,key){
  const map=new Map()
  for(const it of items){
    const k=key(it)
    if(k)map.set(k,map.has(k)?null:it)
  }
  return map
}
function pairItems(local,catalog,prior,receipts,report,owners){
  const remote=catalog.items
  const byId=new Map(local.map(i=>[i.id,i]))
  const oldById=new Map(prior.map(p=>[p.id,p]))
  const old=indexBy(prior,p=>p.key)
  const here=indexBy(local,citation),there=indexBy(remote,citation)
  const byHash=indexBy(local,i=>i.hash),remoteHashes=indexBy(remote,i=>i.hash)
  const keys=indexBy(remote,remoteKey)
  const consumed=new Set(),paired=new Map(),skip=new Set()
  const tombstones=catalog.raw?.tombstones||[]
  const removedDoi=new Set(tombstones.map(t=>doi(t?.doi)).filter(Boolean))
  const removedTitle=new Set(tombstones.filter(t=>t?.title&&!t.doi).map(t=>normalize(t.title)))
  const result=[]
  const reject=(r,why)=>{
    skip.add(r)
    report((r.title||r.doi||'文献').slice(0,60)+' · '+why)
  }
  // A matched item is never re-assigned solely by the exporting device's id.
  for(const r of remote){
    const k=remoteKey(r)
    if(!keys.get(k))throw Error('云端有来源标识重复的文献，请先在鸿蒙版核对')
    let last=old.get(k)
    if(!last&&Array.isArray(r._row?.aliases)){
      const candidates=r._row.aliases.map(a=>old.get('origin:'+String(a).toLowerCase())).filter(Boolean)
      if(candidates.length>1)throw Error('云端文献关联了多个历史版本，请先核对')
      last=candidates[0]
    }
    const receipt=receipts.get(digest(k))
    const id=last?.id||owners.get(k)||receipt?.itemId
    if(!id)continue
    if(consumed.has(id))throw Error('两篇云端文献对应同一本机条目，请先核对')
    consumed.add(id)
    const l=byId.get(id)
    if(!l||l.deletedAt||r.deletedAt){skip.add(r);continue}
    paired.set(r,{l,last,receipt})
  }
  for(const [index,r] of remote.entries()){
    if(skip.has(r)||r.deletedAt)continue
    if(!r.title.trim()&&!r.doi.trim()){reject(r,'缺少文献标题');continue}
    const k=citation(r)
    let pair=paired.get(r)
    if(!pair){
      let l=here.get(k)
      if(here.has(k)&&(!l||!there.get(k))){
        reject(r,'同名或同 DOI 文献无法唯一匹配')
        if(l)consumed.add(l.id)
        continue
      }
      if(!l&&r.hash&&remoteHashes.get(r.hash)){
        const match=byHash.get(r.hash)
        if(match&&(!match.doi||!r.doi||doi(match.doi)===doi(r.doi))&&
            normalize(match.title)===normalize(r.title))l=match
      }
      if(l){
        if(consumed.has(l.id)||oldById.has(l.id)&&oldById.get(l.id).key!==remoteKey(r)){
          reject(r,'文献的云端身份有变化');continue
        }
        consumed.add(l.id)
        if(l.deletedAt)continue
      }
      pair={l}
    }
    result.push({...pair,r,index})
  }
  for(const l of local){
    if(consumed.has(l.id)||l.deletedAt)continue
    if(oldById.has(l.id)||removedDoi.has(doi(l.doi))||(!l.doi&&removedTitle.has(normalize(l.title)))){
      report(l.title.slice(0,60)+' · 云端条目已移除，已保留本机副本')
      continue
    }
    if(!here.get(citation(l))||there.has(citation(l))){
      report(l.title.slice(0,60)+' · 同名或同 DOI 文献无法唯一匹配')
      continue
    }
    result.push({l})
  }
  return result
}

function mergePair(pair,folders,readerBase){
  const {l,r,last,receipt}=pair
  if((r&&folders.missingRemote(r.collectionIds))||(l&&folders.missingLocal(l.collectionIds)))
    return {conflict:'所属分类已被移除'}
  if(r?.hasPrimaryAttachment&&!r.hash)return {conflict:'云端附件缺少可核对的版本'}
  if(!safeWebLink(l?.link)||!safeWebLink(r?.link))return {conflict:'请先核对文献链接'}
  const a=l&&values(l),b=r&&values(r,folders.toLocal(r.collectionIds))
  let base=last?.value
  if(!base&&receipt?.owned&&l&&r){
    // Migration from the manual reader/import workflow. A receipt holds only
    // fingerprints, so infer a base solely for a demonstrably untouched side.
    if(fingerprint(l)===receipt.localDigest)base=a
    else if(fingerprint({...r,title:r.title.trim()||r.doi,collectionIds:b.collectionIds})===receipt.remoteDigest)base=b
  }
  const {value,conflict}=combine(l,r,a,b,base,readerBase)
  if(conflict)return {conflict}
  const download=!equal(a,value),upload=!equal(b,value)
  const needReader=download&&!!a&&(value.hash!==a.hash||!equal(value.reader,a.reader))
  return {value,upload,download,needReader}
}
module.exports={remoteKey,pairItems,mergePair,values,digest}
