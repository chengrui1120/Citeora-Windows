'use strict'
const {createHash,randomBytes}=require('node:crypto')
const fs=require('node:fs')
const {pdfHash,readPdf}=require('./library.cjs')
const sum=data=>createHash('sha256').update(data).digest('hex')
const uid=()=>randomBytes(16).toString('hex')
const filePattern=/^([a-f0-9]{32})-(\d{1,16})-([a-f0-9]{64})\.json$/
const {preferences,savePrefs,validPreference}=require('./preferences.cjs')
const validKey=/^[ifsp]-[0-9a-f]{64}$/
const MAX_META=64*1024*1024, MAX_PDF=256*1024*1024
const locks=new WeakSet()
const check=(ok,message='云端文献索引无效，未覆盖本地文库')=>{if(!ok)throw Error(message)}
const canonical=data=>JSON.stringify(data,(_,v)=>{
  if(!v||typeof v!=='object'||Array.isArray(v))return v
  return Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]]))
})
const fingerprint=v=>sum(canonical(v))
const newer=(a,b)=>Object.keys(b).every(key=>(a[key]||0)>=b[key])
const combine=(...clocks)=>{
  const joined={}
  for(const c of clocks)for(const device of Object.keys(c))joined[device]=Math.max(joined[device]||0,c[device])
  return joined
}
const bump=(clock,device)=>({...clock,[device]:(clock[device]||0)+1})
function validate(record) {
  check(record && validKey.test(record.key)&&record.clock&&Object.keys(record.clock).length>0)
  for(const [id,v] of Object.entries(record.clock))check(/^[a-f0-9]{32}$/.test(id)&&Number.isSafeInteger(v)&&v>0)
  const v=record.value
  if(v===null)return
  check(v && typeof v==='object' && !Array.isArray(v))
  if(record.key[0]==='p'){
    check(validPreference(v.name,v.data) && record.key==='p-'+sum(v.name))
  }else if(record.key[0]==='i'){
    check(typeof v.title==='string' && v.title.trim() && typeof v.hash==='string' && (!v.hash||/^[a-f0-9]{64}$/.test(v.hash)))
    check(Array.isArray(v.groups) && v.groups.every(k=>/^f-[0-9a-f]{64}$/.test(k)))
    check(Array.isArray(v.tags) && v.tags.every(t=>typeof t==='string'))
    check(!v.reader?.annotations || Array.isArray(v.reader.annotations))
  }else if(record.key[0]==='f') {
    check(typeof v.name==='string' && v.name.trim() && (!v.parent||/^f-[a-f0-9]{64}$/.test(v.parent)) && Number.isSafeInteger(v.sortOrder))
  }else {
    check(typeof v.url==='string' && /^https?:\/\//i.test(v.url)&&Array.isArray(v.articles))
    check(v.articles.every(a=>a&&typeof a==='object'&&typeof a.title==='string'))
  }
}
function decode(bytes,expected) {
  check(bytes && sum(bytes)===expected,'云端索引缺失或校验失败，请等待网盘下载完成后重试')
  let doc
  try {doc=JSON.parse(bytes.toString('utf8'),(k,v)=>['__proto__','constructor','prototype'].includes(k)?undefined:v)}
  catch{throw Error('无法读取云端文献索引')}
  check(doc?.schema===1 && Array.isArray(doc.records) && doc.records.length<=250000)
  const unique=new Set()
  for(const r of doc.records){validate(r);check(!unique.has(r.key));unique.add(r.key)}
  return doc.records
}
// Use stable record identities. Numeric SQLite IDs are local to each PC.
function collect(lib,meta) {
  const snap=lib.snapshot(true),records=new Map(),ids=new Map(),reverse=new Map()
  let changes=0
  for(const [key,row] of Object.entries(meta.links)){
    if(row.id)reverse.set(key[0]+row.id,key)
  }
  function add(type,id,natural,value) {
    let key=reverse.get(type+id)||type+'-'+sum(natural)
    if(records.has(key) || (meta.links[key] && meta.links[key].id!==id))key=type+'-'+sum(uid())
    const old=meta.links[key],fp=fingerprint(value)
    const dirty=!old||fp!==old.fp
    if(dirty)changes++
    ids.set(key,id)
    records.set(key,{key,clock:dirty?bump(old?.clock||{},meta.device):old.clock,value:old?.removed&&!dirty?null:value})
    return key
  }
  const folders=new Map(snap.collections.map(c=>[c.id,c])),keys=new Map()
  function visit(id,depth=0){
    if(!id||!folders.has(id))return ''
    if(keys.has(id))return keys.get(id)
    check(depth<256,'本地分类层级过多')
    const {name,parentId,sortOrder}=folders.get(id),parent=visit(parentId,depth+1)
    const key=add('f',id,parent+'/'+name,{name,parent,sortOrder})
    keys.set(id,key)
    return key
  }
  for(const c of snap.collections)visit(c.id)
  for(const {id,collectionIds,dateModified,hasPrimaryAttachment,...v} of snap.items){
    v.groups=collectionIds.map(n=>keys.get(n)).filter(Boolean).sort()
    add('i',id,v.doi||v.hash||[v.title,v.author,v.year].join('\n'),v)
  }
  for(const {id,...v} of snap.feeds)add('s',id,v.url,v)
  for(const [name,data] of Object.entries(preferences(lib)))add('p',name,name,{name,data})
  for(const [key,row] of Object.entries(meta.links)){
    if(records.has(key))continue
    if(!row.removed)changes++
    records.set(key,{key,value:null,clock:row.removed?row.clock:bump(row.clock,meta.device)})
  }
  return {records,ids,changes}
}

function feedMerge(first,others){
  const a=new Map()
  for(const v of [first,...others]){
    if(!v)continue
    for(const article of v.articles){
      const k=article.guid||article.link||article.title
      if(a.has(k))a.get(k).read ||= !!article.read
      else a.set(k,{...article})
    }
  }
  return {...first,articles:[...a.values()].sort((x,y)=>(y.date||0)-(x.date||0)).slice(0,500)}
}
// Resolve only concurrent versions. An earlier, causally superseded version
// never wins because of an inaccurate system clock.
function resolve(local,incoming,device){
  const groups=new Map()
  for(const row of [...local.values(),...incoming]){
    const current=groups.get(row.key)||[]
    if(current.some(x=>newer(x.clock,row.clock)))continue
    groups.set(row.key,[...current.filter(x=>!newer(row.clock,x.clock)),row])
  }
  const final=new Map(),copies=[]
  let conflicts=0,merged=0
  for(const [key,options] of groups) {
    if(options.length===1){final.set(key,options[0]);continue}
    const byValue=new Map(options.map(o=>[fingerprint(o.value),o]))
    const ranked=[...byValue.values()].sort((a,b)=>Number(!a.value)-Number(!b.value)||fingerprint(a.value).localeCompare(fingerprint(b.value)))
    const [winner,...losers]=ranked
    let value=winner.value
    const clock=bump(combine(...options.map(x=>x.clock)),device)
    if(key.startsWith('i-')&&value){
      for(const other of losers) {
        if(!other.value)continue
        // Two independently imported copies may differ only in local timestamps.
        const substantive=({dateAdded,...rest})=>fingerprint(rest)
        if(substantive(value)===substantive(other.value))continue
        const copyKey='i-'+sum('conflict:'+key+':'+fingerprint(other.value))
        copies.push({key:copyKey,clock,value:{...other.value,title:other.value.title+'（冲突副本）'}})
        conflicts++
      }
    }else if(key.startsWith('p-') && value?.name==='websites'){
      const urls=new Map()
      for(const r of ranked)for(const s of r.value?.data||[])urls.set(s.url,s)
      value={name:'websites',data:[...urls.values()]}
    }else if(key.startsWith('s-')&&value)value=feedMerge(value,losers.map(o=>o.value))
    final.set(key,{key,clock,value})
    merged++
  }
  for(const row of copies)if(!final.has(row.key))final.set(row.key,row)
  return {final,merged,conflicts}
}

function apply(lib,meta,local,rows) {
  const ids=local.ids
  const touched=[...rows.values()].filter(r=>!local.records.has(r.key)||fingerprint(local.records.get(r.key).value)!==fingerprint(r.value))
  const folders=[...rows.values()].filter(r=>r.key[0]==='f'&&r.value)
  for(const r of folders){
    let p=r,depth=0
    while(p?.value?.parent){
      check(++depth<256,'同步分类层级冲突，请检查两端的上级分类')
      p=rows.get(p.value.parent)
    }
    if(!ids.has(r.key))ids.set(r.key,lib.db.prepare('INSERT INTO collections(name,parentId,sortOrder) VALUES (?,0,?)').run(r.value.name,r.value.sortOrder).lastInsertRowid)
  }
  const colId=key=>rows.get(key)?.value?ids.get(key)||0:0
  for(const {key,value:v} of touched){
    const id=ids.get(key)
    if(key[0]==='f'){
      if(v)lib.db.prepare('UPDATE collections SET name=?,parentId=?,sortOrder=? WHERE id=?').run(v.name,colId(v.parent),v.sortOrder,id)
      else if(id){
        lib.db.prepare('UPDATE collections SET parentId=0 WHERE parentId=?').run(id)
        lib.db.prepare('DELETE FROM collections WHERE id=?').run(id)
        ids.delete(key)
      }
    }
  }
  for(const {key,value:v} of touched){
    const id=ids.get(key)
    if(key[0]==='i'){
      if(v)ids.set(key,lib.save({...v,collectionIds:v.groups.map(colId).filter(Boolean)},id))
      else if(id && !lib.get(id).deletedAt)lib.save({deletedAt:Date.now()},id)
    }else if(key[0]==='s'){
      if(v)ids.set(key,lib.setFeed({...v,id:id||0}))
      else if(id){lib.removeFeed(id);ids.delete(key)}
    }else if(key[0]==='p'&&v){
      savePrefs(lib,{[v.name]:v.data})
      ids.set(key,v.name)
    }
  }
  // Retain a local soft-deleted copy when a peer purged an item.
  meta.links=Object.fromEntries([...rows].map(([key,r])=>[key,{id:ids.get(key)||0,clock:r.clock,fp:'',removed:!r.value}]))
  const applied=collect(lib,meta)
  for(const [key,row] of applied.records)meta.links[key].fp=fingerprint(row.value)
  return touched.length
}

async function transferPdfs(lib,storage,rows,known){
  const hashes=new Set([...rows.values()].map(r=>r.value?.hash).filter(Boolean))
  if(!hashes.size)return []
  const remote=new Set(await storage.list('objects'))
  for(const hash of hashes){
    const file=lib.pdfPath({hash})
    const name=hash+'.pdf',key='objects/'+name
    if(!fs.existsSync(file)){
      const data=await storage.get(key,MAX_PDF)
      check(data && pdfHash(data)===hash,'云端 PDF 尚未到达或校验失败，未写入文献，请稍后重试')
      lib.attach(data)
    } else if(!remote.has(name)){
      const bytes=readPdf(file)
      check(pdfHash(bytes)===hash,'本地 PDF 已变化，已停止同步')
      await storage.put(key,bytes)
      const uploaded=await storage.get(key,MAX_PDF)
      check(uploaded && pdfHash(uploaded)===hash,'上传的 PDF 未通过一致性校验，请重试')
    } else if(!known.has(hash)){
      const existing=await storage.get(key,MAX_PDF)
      check(existing&&pdfHash(existing)===hash,'云端同名附件内容不一致，已停止同步')
    }
  }
  return [...hashes]
}

async function syncLibrary(lib,storage,scope) {
  check(!locks.has(lib),'已有云同步任务在运行')
  locks.add(lib)
  try{
    lib.db.exec('CREATE TABLE IF NOT EXISTS cloud_state (scope TEXT PRIMARY KEY, data TEXT NOT NULL)')
    const saved=lib.db.prepare('SELECT data FROM cloud_state WHERE scope=?').get(scope)
    const meta=saved?JSON.parse(saved.data):{device:uid(),sequence:0,links:{},seen:[],objects:[],pending:0}
    const store=()=>lib.db.prepare('INSERT OR REPLACE INTO cloud_state(scope,data) VALUES (?,?)').run(scope,JSON.stringify(meta))
    // Check raw cache size in SQLite before loading, hashing or cloning it.
    // An oversized cache alone cannot fit the existing 64 MiB manifest.
    const cacheBytes=lib.db.prepare('SELECT COALESCE(SUM(length(CAST(data AS BLOB))),0) AS n FROM feeds').get().n
    check(cacheBytes<MAX_META,'订阅缓存超过 64 MiB，本次同步已暂停，请先精简订阅缓存')
    await storage.init()
    // Immutable manifests prevent a simultaneous upload from overwriting
    // another device. The newest complete manifest per device is sufficient.
    const latest=new Map()
    for(const name of await storage.list('heads')){
      const match=name.match(filePattern)
      if(!match)continue
      const [,device,seq,hash]=match
      if(!latest.has(device)||latest.get(device).seq<+seq)latest.set(device,{name,seq:+seq,hash})
    }
    // Discard superseded versions as each device arrives. Keep concurrent
    // versions for the usual conflict resolver, even across many devices.
    const fresh=new Map()
    for(const {name,hash} of latest.values()){
      if(meta.seen.includes(name))continue
      const bytes=await storage.get('heads/'+name,MAX_META)
      for(const r of decode(bytes,hash)){
        const rows=fresh.get(r.key)||[]
        if(!rows.some(old=>newer(old.clock,r.clock))){
          fresh.set(r.key,[...rows.filter(old=>!newer(r.clock,old.clock)),r])
        }
      }
    }
    const version=()=>lib.db.prepare('SELECT total_changes() AS n').get().n
    const start=version()
    const local=collect(lib,meta)
    const {final,merged,conflicts}=resolve(local.records,[...fresh.values()].flat(),meta.device)
    fresh.clear()
    const publish=local.changes+merged+meta.pending
    const bytes=publish?Buffer.from(JSON.stringify({schema:1,records:[...final.values()]})):null
    check(!bytes||bytes.length<=MAX_META,'文库索引超过 64 MiB，请先精简订阅缓存')
    meta.objects=await transferPdfs(lib,storage,final,new Set(meta.objects))
    check(version()===start,'同步期间文库有新编辑，已保留本机更改，请重新同步')
    meta.seen=[...latest.values()].map(h=>h.name)
    meta.sequence=Math.max(meta.sequence,latest.get(meta.device)?.seq||0)
    meta.pending=publish
    const downloaded=lib.transaction(()=>{
      const count=apply(lib,meta,local,final)
      store()
      return count
    })
    if(publish){
      const hash=sum(bytes)
      const name=meta.device+'-'+(++meta.sequence)+'-'+hash+'.json'
      await storage.put('heads/'+name,bytes)
      const confirmed=await storage.get('heads/'+name,MAX_META)
      check(confirmed && sum(confirmed)===hash,'云端未确认文库索引，本地更改会在下次同步重试')
      meta.pending=0
      meta.seen=meta.seen.filter(n=>!n.startsWith(meta.device+'-')).concat(name)
      store()
    }
    return {uploaded:publish,downloaded,conflicts,changed:!!(publish||downloaded)}
  }finally{locks.delete(lib)}
}
module.exports={syncLibrary}
