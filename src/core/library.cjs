'use strict'
const { DatabaseSync } = require('node:sqlite')
const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')

const fields = 'title author itemType publication doi bibKey keywords summary volume issue pages publisher conference place edition accessDate link notes'.split(' ')
const str = value => String(value ?? '').trim()
const unique = array => [...new Set(array)]
const normalize = text => str(text).normalize('NFKC').toLowerCase().replace(/\s+/g,' ')
const doiKey = text => normalize(text).replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/,'')
const MAX_PDF = 256*1024*1024

function readPdf(file) {
  if (fs.statSync(file).size > MAX_PDF) throw Error('PDF 超过 256 MB')
  return fs.readFileSync(file)
}

function pdfHash(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_PDF || bytes.length < 100 || !bytes.subarray(-8192).includes('%%EOF') || !bytes.subarray(0,1024).includes('%PDF-'))
    throw Error('请提供有效的 PDF 文件（最大 256 MB）')
  return createHash('sha256').update(bytes).digest('hex')
}

class Library {
  constructor(root) {
    this.root = root
    this.feedSummaries = new Map()
    this.storage = path.join(root, 'Storage')
    fs.mkdirSync(this.storage, {recursive:true})
    this.db = new DatabaseSync(path.join(root, 'library.sqlite'))
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;')
    this.db.exec([
      'CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, doi TEXT, title TEXT, hash TEXT, data TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS local_pdfs (id INTEGER PRIMARY KEY AUTOINCREMENT, itemId INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE, hash TEXT NOT NULL, pdfName TEXT NOT NULL, reader TEXT NOT NULL, UNIQUE(itemId,hash,pdfName))',
      'CREATE INDEX IF NOT EXISTS extra_hash_idx ON local_pdfs(hash)',
      'CREATE TABLE IF NOT EXISTS preferences (name TEXT PRIMARY KEY,data TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS local_services (name TEXT PRIMARY KEY,data TEXT NOT NULL)',
      'CREATE INDEX IF NOT EXISTS doi_idx ON items(doi)',
      'CREATE INDEX IF NOT EXISTS title_idx ON items(title)',
      'CREATE INDEX IF NOT EXISTS file_idx ON items(hash)',
      'CREATE TABLE IF NOT EXISTS collections (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, parentId INTEGER NOT NULL, sortOrder INTEGER NOT NULL)',
      'CREATE TABLE IF NOT EXISTS feeds (id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT UNIQUE, data TEXT NOT NULL)'
    ].join(';'))
  }
  close(){ this.db.close() }
  transaction(action) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = action()
      this.db.exec('COMMIT')
      return value
    } catch(e){ this.db.exec('ROLLBACK'); throw e }
  }
  collections() {
    return this.db.prepare('SELECT * FROM collections ORDER BY sortOrder,id').all().map(c => ({...c}))
  }
  unpack(row){
    if(!row) throw Error('找不到文献')
    return {...JSON.parse(row.data),id:row.id,hash:row.hash,hasPrimaryAttachment:!!row.hash}
  }
  // Keep secondary attachments out of cloud snapshots. In the UI a negative
  // tab ID identifies a local PDF, never a second bibliographic record.
  localPdf(row) {
    if(!row) throw Error('找不到此 PDF 附件')
    return {id:-row.id,itemId:row.itemId,title:row.pdfName,pdfName:row.pdfName,
      hash:row.hash,hasPrimaryAttachment:true,reader:JSON.parse(row.reader)}
  }
  readerItem(id) {
    return Number(id)<0 ? this.localPdf(this.db.prepare('SELECT * FROM local_pdfs WHERE id=?').get(-Number(id))) : this.get(id)
  }
  saveReader(id,reader) {
    if(Number(id)>=0)return this.save({reader},id)
    const result=this.db.prepare('UPDATE local_pdfs SET reader=? WHERE id=?').run(JSON.stringify(reader),-Number(id))
    if(!result.changes)throw Error('找不到此 PDF 附件')
  }
  // An explicit feed ID requests article data only for the selected
  // subscription. Null is for readers/sync, which do not need feeds at all.
  feedList(feedId) {
    if(feedId===null)return []
    if(feedId==='stream')return this.allFeeds()
    if(feedId===undefined)return Array.from(this.allFeeds())
    const revision=this.db.prepare('PRAGMA data_version').get().data_version
    if(revision!==this.feedVersion){
      this.feedSummaries.clear()
      this.feedVersion=revision
    }
    const list=[]
    for(const {id} of this.db.prepare('SELECT id FROM feeds ORDER BY id').iterate()){
      const detail=id===Number(feedId)
      const cached=this.feedSummaries.get(id)
      if(!detail&&cached){ list.push({...cached,articles:[]}); continue }
      const f=this.feed(id)
      const summary={id,title:f.title,url:f.url,updatedAt:f.updatedAt,articleCount:f.articles.length,
        unreadCount:f.articles.reduce((n,a)=>n+Number(!a.read),0)}
      if(!this.db.isTransaction)this.feedSummaries.set(id,summary)
      list.push({...summary,articles:detail?f.articles:[]})
    }
    return list
  }
  *allFeeds() {
    for(const row of this.db.prepare('SELECT id,url,data FROM feeds ORDER BY id').iterate()){
      yield {...JSON.parse(row.data),url:row.url,id:row.id}
    }
  }
  snapshot(full=false,includePdfs=!full,feedId) {
    const items=[]
    for(const row of this.db.prepare('SELECT id,data,hash FROM items ORDER BY id DESC').iterate()){
      const item=this.unpack(row)
      if(feedId===null) delete item.aiHistory
      if (!full) {
        item.markCount = item.reader?.annotations?.length || 0
        item.page = item.reader?.currentPage || 0
        delete item.reader
        delete item.hash
      }
      items.push(item)
    }
    if(includePdfs) {
      const byId=new Map(items.map(item=>[item.id,item]))
      for(const row of this.db.prepare('SELECT * FROM local_pdfs ORDER BY id').iterate()){
        const parent=byId.get(row.itemId)
        if(!parent)continue
        const pdf=this.localPdf(row)
        if(!full){
          pdf.page=pdf.reader?.currentPage||0
          pdf.markCount=pdf.reader?.annotations?.length||0
          delete pdf.reader
          delete pdf.hash
        }
        ;(parent.extraPdfs||=[]).push(pdf)
      }
    }
    return {items, collections:this.collections(), feeds:this.feedList(feedId)}
  }
  get(id) { return this.unpack(this.db.prepare('SELECT * FROM items WHERE id=?').get(Number(id))) }
  pdfPath(item) {
    return /^[0-9a-f]{64}$/.test(item.hash) ? path.join(this.storage,item.hash+'.pdf') : null
  }
  attach(bytes) {
    const hash=pdfHash(bytes)
    const target=this.pdfPath({hash})
    if(!fs.existsSync(target)) {
      const temp=path.join(this.storage,randomUUID()+'.part')
      try {
        fs.writeFileSync(temp,bytes,{flag:'wx',flush:true})
        fs.renameSync(temp,target)
      } finally { if(fs.existsSync(temp)) fs.unlinkSync(temp) }
    }
    return hash
  }
  save(data,id=0) {
    const old=id ? this.get(id) : {}
    const combined={...old,...data}
    const item={}
    for(const key of fields) item[key]=str(combined[key])
    if(!item.title) throw Error('请填写文献标题')
    item.doi=doiKey(item.doi)
    item.itemType ||= 'journalArticle'
    item.year=Number.parseInt(combined.year,10)||0
    item.readStatus=[0,1,2].includes(+combined.readStatus)? +combined.readStatus:0
    item.isStarred=!!combined.isStarred
    item.bibKeyLocked=!!combined.bibKeyLocked
    item.deletedAt=Number(combined.deletedAt)||0
    item.dateAdded=Number(combined.dateAdded)||Date.now()
    item.dateModified=id?Date.now():(Number(combined.dateModified)||Date.now())
    item.tags=unique((Array.isArray(combined.tags)?combined.tags:[]).map(str).filter(Boolean))
    const validIds = new Set(this.collections().map(c=>c.id))
    item.collectionIds=unique((Array.isArray(combined.collectionIds)?combined.collectionIds:[]).map(Number).filter(id=>validIds.has(id)))
    item.reader=combined.reader && typeof combined.reader==='object'?combined.reader:{}
    item.aiHistory=Array.isArray(combined.aiHistory)?combined.aiHistory.slice(-100):[]
    item.pdfName=str(combined.pdfName)
    const args=[item.doi,normalize(item.title),combined.hash||'',JSON.stringify(item)]
    if(id) this.db.prepare('UPDATE items SET doi=?,title=?,hash=?,data=? WHERE id=?').run(...args,id)
    else id=this.db.prepare('INSERT INTO items(doi,title,hash,data) VALUES (?,?,?,?)').run(...args).lastInsertRowid
    return id
  }
  // Interactive edits never control disk paths, attachment identifiers or timestamps.
  edit(id, data) {
    const keys=[...fields,'year','tags','collectionIds','isStarred','readStatus']
    return this.save(Object.fromEntries(keys.filter(k=>Object.hasOwn(data,k)).map(k=>[k,data[k]])),id)
  }
  match(data,hash,consumed) {
    const find=(field,key)=>this.db.prepare('SELECT * FROM items WHERE '+field+'=? ORDER BY id').all(key).filter(row=>!consumed?.has(row.id)).map(row=>this.unpack(row))
    const doi=doiKey(data.doi)
    if(doi) {
      const same=find('doi',doi)
      const found=(hash&&same.find(row=>row.hash===hash))||same[0]
      if(found) return found
    }
    if(hash) {
      const found=find('hash',hash).find(x=>!doi || !x.doi || x.doi===doi)
      if(found) return found
    }
    if(!str(data.title)) return
    return find('title',normalize(data.title)).find(x=>
      (!doi || !x.doi) && (!x.year || !data.year || x.year===+data.year)
      && (!x.author || !data.author || normalize(x.author)===normalize(data.author))
      && (!hash || !x.hash || x.hash===hash))
  }
  importItems(records,category=0,preserveDistinct=false,consumed=null,onProgress) {
    const result={added:0, merged:0, pdfs:0, errors:[], warnings:[], ids:[]}
    let done=0
    for(const raw of records) {
      try {
        const data={...raw,hash:'',pdfName:'',id:0}
        if(!str(data.title)) throw Error('缺少标题')
        data.collectionIds=unique([...(Array.isArray(raw.collectionIds)?raw.collectionIds:[]),category].filter(Boolean))
        let hash='',pdf
        try {
          if(typeof raw.staged?.commit==='function')hash=raw.staged.hash
          else {
            pdf=raw.getPdf?.()
            if(pdf)hash=pdfHash(pdf)
          }
        } catch(err) {
          if(raw.pdfOnly) throw err
          result.warnings.push(str(raw.title)+' 的 PDF 未导入 · '+err.message)
        }
        const old=preserveDistinct?null:this.match(data,hash,consumed)
        if(old){
          const merged={...old}
          for(const k of [...fields,'year']) if(!merged[k]&&data[k]) merged[k]=data[k]
          merged.collectionIds=unique([...old.collectionIds,...data.collectionIds])
          merged.tags=unique([...old.tags,...(Array.isArray(data.tags)?data.tags:[])])
          if(old.deletedAt) result.warnings.push(old.title+' 已在回收站，可手动恢复')
          if(data.notes && old.notes && data.notes!==old.notes && !old.notes.includes(data.notes)) {
            merged.notes=old.notes+'\n\n'+data.notes
          }
          const compatible=!old.hash||old.hash===hash
          const hasMarks=old.reader?.annotations?.length
          if(compatible && !hasMarks && data.reader && (data.reader.annotations?.length || !old.reader?.currentPage)) merged.reader=data.reader
          if(old.reader?.annotations?.length && data.reader?.annotations?.length && JSON.stringify(old.reader.annotations)!==JSON.stringify(data.reader.annotations))
            result.warnings.push(old.title+' 已有批注，保留了本地批注')
          Object.assign(data,merged)
        }
        if(hash && (!old?.hash || (hash===old.hash && !fs.existsSync(this.pdfPath(old))))) {
          data.hash=pdf?this.attach(pdf):raw.staged.commit()
          data.pdfName=str(raw.pdfName)||'文献.pdf'
          result.pdfs++
        } else if(hash && old?.hash && hash!==old.hash) result.warnings.push(old.title+' 已有不同附件，保留了本地 PDF')
        const id=this.save(data,old?.id)
        consumed?.add(id)
        for(const extra of raw.extraPdfs||[]){
          try{
            const hash=typeof extra.staged?.commit==='function'?extra.staged.commit():this.attach(extra.getPdf())
            const saved=this.db.prepare('INSERT INTO local_pdfs(itemId,hash,pdfName,reader) VALUES(?,?,?,?) ON CONFLICT(itemId,hash,pdfName) DO NOTHING')
              .run(id,hash,str(extra.pdfName)||'附件.pdf',JSON.stringify(extra.reader||{}))
            result.pdfs+=saved.changes
          }catch(err){result.warnings.push(str(raw.title)+' 的附加 PDF 未导入 · '+err.message)}
        }
        result.ids.push(id)
        if(old) result.merged++
        else result.added++
      } catch(e){result.errors.push((str(raw.title)||'文献')+' · '+e.message)}
      onProgress?.(++done,records.length)
    }
    return result
  }
  attachTo(id,file) {
    const item=this.get(id)
    if(item.hash && fs.existsSync(this.pdfPath(item))) throw Error('文献已有 PDF')
    return this.save({hash:this.attach(readPdf(file)),pdfName:path.basename(file)},id)
  }
  batch(ids,action,value) {
    const unused=new Set()
    this.transaction(()=>{
      for(const id of unique(ids)) {
        const item=this.get(id)
        switch(action){
          case 'star': this.save({isStarred:!!value},id); break
          case 'status': this.save({readStatus:value},id); break
          case 'trash': this.save({deletedAt:Date.now()},id); break
          case 'restore': this.save({deletedAt:0},id); break
          case 'purge':
            if(!item.deletedAt) throw Error('请先移入回收站')
            if(item.hash) unused.add(item.hash)
            for(const row of this.db.prepare('SELECT hash FROM local_pdfs WHERE itemId=?').all(id))unused.add(row.hash)
            this.db.prepare('DELETE FROM items WHERE id=?').run(id)
            break
          case 'collect': this.save({collectionIds:[...item.collectionIds,Number(value)]},id); break
          case 'uncollect': this.save({collectionIds:item.collectionIds.filter(c=>c!==Number(value))},id); break
          case 'tag': this.save({tags:[...item.tags,str(value)]},id); break
          default: throw Error('未知操作')
        }
      }
    })
    for(const hash of unused) {
      if(!this.db.prepare('SELECT 1 FROM items WHERE hash=? UNION ALL SELECT 1 FROM local_pdfs WHERE hash=? LIMIT 1').get(hash,hash)){
        const file=this.pdfPath({hash})
        if(file && fs.existsSync(file)) fs.unlinkSync(file)
      }
    }
  }
  folder({id=0,name,parentId=0,remove=false,before=0}) {
    const list=this.collections(), folder=list.find(c=>c.id===id)
    if(id && !folder) throw Error('找不到此分类')
    if(remove && folder){
      const siblings=list.filter(c=>c.id!==id && c.parentId===folder.parentId)
      for(const child of list.filter(c=>c.parentId===id)) {
        if(siblings.some(s=>normalize(s.name)===normalize(child.name))) throw Error('上级已存在同名分类，请先重命名子分类“'+child.name+'”')
      }
      return this.transaction(()=>{
        for(const item of this.snapshot(false,false,null).items) if(item.collectionIds.includes(id)) this.save({collectionIds:item.collectionIds.filter(n=>n!==id)},item.id)
        this.db.prepare('UPDATE collections SET parentId=? WHERE parentId=?').run(folder.parentId,id)
        this.db.prepare('DELETE FROM collections WHERE id=?').run(id)
      })
    }
    name=str(name)
    if(!name) throw Error('请输入分类名称')
    let p=parentId
    while(p){
      if(p===id) throw Error('无法将分类移入其子分类')
      const parent=list.find(c=>c.id===p)
      if(!parent) throw Error('找不到上级分类')
      p=parent.parentId
    }
    const siblings=list.filter(c=>c.parentId===parentId && c.id!==id)
    if(siblings.some(c=>normalize(c.name)===normalize(name))) throw Error('该层级已存在同名分类')
    const pos=before?siblings.findIndex(c=>c.id===before):-1
    const order=(siblings.at(-1)?.sortOrder||0)+1
    if(!id) return this.db.prepare('INSERT INTO collections (name,parentId,sortOrder) VALUES (?,?,?)').run(name,parentId,order).lastInsertRowid
    this.db.prepare('UPDATE collections SET name=?,parentId=?,sortOrder=? WHERE id=?').run(name,parentId,parentId===folder.parentId?folder.sortOrder:order,id)
    if(pos>=0) {
      siblings.splice(pos,0,folder)
      const update=this.db.prepare('UPDATE collections SET sortOrder=? WHERE id=?')
      siblings.forEach((c,i)=>update.run(i+1,c.id))
    }
    return id
  }
  mergeArchive(archive,onProgress) {
    const mapping=new Map([[0,0]])
    const pending=[...archive.collections]
    while(pending.length) {
      const index=pending.findIndex(c=>mapping.has(c.parentId||0))
      const [c]=pending.splice(Math.max(index,0),1)
      const parentId=mapping.get(c.parentId)||0
      const existing=this.collections().find(x=>x.parentId===parentId && normalize(x.name)===normalize(c.name))
      mapping.set(c.id,existing?.id||this.folder({name:c.name,parentId}))
    }
    // An empty library can reproduce a backup's intentional duplicate entries exactly.
    const empty=!this.db.prepare('SELECT 1 FROM items LIMIT 1').get()
    const result=this.importItems(archive.items.map(item=>({...item,collectionIds:(item.collectionIds||[]).map(id=>mapping.get(id)).filter(Boolean)})),0,empty && archive.isBackup,archive.isBackup&&!empty ? new Set() : null,onProgress)
    result.warnings.push(...archive.warnings||[])
    for(const feed of archive.feeds||[]){
      try{
        if (!this.db.prepare('SELECT 1 FROM feeds WHERE url=?').get(feed.url)) this.setFeed({...feed,id:0})
      } catch(e){result.warnings.push('订阅导入失败 · '+e.message)}
    }
    return result
  }
  feed(id) {
    const row=this.db.prepare('SELECT * FROM feeds WHERE id=?').get(id)
    if(!row) throw Error('订阅已不存在')
    return {...JSON.parse(row.data),url:row.url,id}
  }
  setFeed({id=0,title,url,articles=[],updatedAt=0}) {
    if(!/^https?:\/\//i.test(url)) throw Error('订阅地址无效')
    const data=JSON.stringify({title:str(title)||url,articles:articles.slice(0,500),updatedAt})
    if(id) this.db.prepare('UPDATE feeds SET url=?,data=? WHERE id=?').run(url,data,id)
    else id=this.db.prepare('INSERT INTO feeds(url,data) VALUES (?,?)').run(url,data).lastInsertRowid
    this.feedSummaries.delete(Number(id))
    return id
  }
  removeFeed(id){ this.db.prepare('DELETE FROM feeds WHERE id=?').run(id);this.feedSummaries.delete(Number(id)) }
}
module.exports={ Library, readPdf, pdfHash }
