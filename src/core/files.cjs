const fs=require('node:fs')
const {createHash}=require('node:crypto')
const path=require('node:path')
const {readPdf}=require('./library.cjs')
const bib=require('./bibliography.cjs')
const {readArchive}=require('./archive.cjs')

const types=['pdf','bib','bibtex','ris','json','xml','citeora','zip','rdf']
function importFiles(lib,files,category=0,onProgress) {
  const out={added:0,merged:0,pdfs:0,ids:[],warnings:[],errors:[]}
  for(const file of files) {
    try{
      const ext=path.extname(file).toLowerCase()
      const stat=fs.statSync(file)
      if(!stat.isFile() || !types.includes(ext.slice(1))) throw Error('不支持该文件类型')
      let part
      if(['.zip','.citeora','.rdf'].includes(ext)) {
        const data=readArchive(file)
        part=lib.transaction(()=>lib.mergeArchive(data,onProgress))
        if(data.isBackup && part.ids.length)out.backup=true
      } else if(ext==='.pdf') {
        part=lib.importItems([{title:path.basename(file,path.extname(file)),pdfName:path.basename(file),pdfOnly:true,getPdf:()=>readPdf(file)}],category)
      } else {
        if(stat.size>32*1024*1024) throw Error('文献文件超过 32 MB')
        const records=bib.parseRecords(bib.decodeBibliography(fs.readFileSync(file)),ext)
        part=lib.transaction(()=>lib.importItems(records,category))
      }
      for(const key of ['added','merged','pdfs']) out[key]+=part[key]
      for(const key of ['ids','warnings','errors']) out[key]=out[key].concat(part[key])
    }catch(e){out.errors.push(path.basename(file)+' · '+e.message)}
  }
  return out
}

async function importWeb(lib,record,category,fetchPdf) {
  const data={...record}
  let warning
  if(fetchPdf && data.pdfUrl && !lib.match(data)?.hash){
    try{
      const buffer=await bib.downloadPdf(data.pdfUrl)
      data.getPdf=()=>buffer
      data.pdfName='article.pdf'
    }catch(e){ warning='已保留文献信息，未能下载 PDF · '+e.message }
  }
  const out=lib.importItems([data],category)
  if(warning) out.warnings.push(warning)
  return out
}

// Keep only bounded fingerprints locally. A rotating feed can repeat entries
// after the article cache has evicted them. Never sync notification history.
const stamp=key=>createHash('sha256').update(key).digest('base64url').slice(0,22)
const articleKey=a=>{
  const key=String(a.guid||a.link||a.title||'')
  return key.length>1024?'citeora:'+stamp(key):key
}
const cacheLimit=8*1024*1024
function clip(value,limit){
  if(typeof value!=='string'||value.length<=limit)return value
  if(limit<1)return ''
  return value.slice(0,limit-1).replace(/[\ud800-\udbff]$/,'')+'…'
}
// A small number of feeds publish entire books in their description. Keep
// the identities and read flags of all 500 entries, allocating cached text to
// the newest first. Never splice a URL or change the identity on truncation.
function boundArticles(articles){
  const summaries=[]
  let budget=cacheLimit-articles.length-2
  for(const a of articles){
    const key=articleKey(a)
    if(String(a.guid||a.link||a.title||'')!==key)a.guid=key
    if(a.link?.length>5000)a.link=''
    a.title=clip(a.title,2048)
    if(a.author)a.author=clip(a.author,1024)
    summaries.push(a.summary)
    if(a.summary)a.summary=''
    budget-=Buffer.byteLength(JSON.stringify(a))
  }
  if(budget<0)throw Error('订阅文章信息过大，已保留上次更新的内容')
  for(const [i,article] of articles.entries()){
    let value=clip(summaries[i],32768)
    if(!value)continue
    let bytes=Buffer.byteLength(JSON.stringify(value))-2
    if(bytes>budget){
      value=clip(value,Math.floor(budget/6))
      bytes=Buffer.byteLength(JSON.stringify(value))-2
    }
    if(bytes<=budget){article.summary=value;budget-=bytes}
  }
}
async function pullFeed(lib,{id=0,url,title},refresh=false) {
  const feed=await bib.readFeed(url)
  // Read the latest state after the HTTP request, including concurrent reads
  // or removal/replacement of the subscription.
  const existing=id?lib.feed(id):null
  if(refresh&&existing?.url!==url)throw Error('订阅地址已更改，请重新刷新')
  if(!existing&&lib.db.prepare('SELECT 1 FROM feeds WHERE url=?').get(url))throw Error('已添加此订阅源')
  lib.db.exec('CREATE TABLE IF NOT EXISTS feed_history (feedId INTEGER PRIMARY KEY REFERENCES feeds(id) ON DELETE CASCADE, origin TEXT NOT NULL, seen TEXT NOT NULL)')
  const same=existing?.url===url
  const origin=stamp(url)
  const record=same&&lib.db.prepare('SELECT seen FROM feed_history WHERE feedId=? AND origin=?').get(id,origin)
  const prior=new Map()
  if(same)for(const article of existing.articles)prior.set(articleKey(article),article)
  const seen=new Set(record?JSON.parse(record.seen):[])
  for(const key of prior.keys())seen.add(stamp(key))
  const all=new Map()
  for(const a of feed.articles) {
    const key=articleKey(a)
    if(!key||all.has(key))continue
    all.set(key,{...a,read:!!prior.get(key)?.read})
  }
  for(const [key,a] of prior)if(!all.has(key))all.set(key,a)
  const articles=[...all.values()].sort((a,b)=>(b.date||0)-(a.date||0)).slice(0,500)
  boundArticles(articles)
  const baseline=record||prior.size>0
  let added=0,first=''
  for(const a of articles){
    const key=articleKey(a), hash=stamp(key)
    if(baseline&&!seen.has(hash)){
      if(!added&&key.length<=1024)first=key
      added++
    }
    seen.delete(hash)
    seen.add(hash)
  }
  const updatedAt=Date.now()
  const newTitle=clip((refresh?existing.title:title)||feed.title,2048)
  const saved=lib.transaction(()=>{
    const feedId=lib.setFeed({id,title:newTitle,url,articles,updatedAt})
    lib.db.prepare('INSERT OR REPLACE INTO feed_history(feedId,origin,seen) VALUES(?,?,?)')
      .run(feedId,origin,JSON.stringify([...seen].slice(-2000)))
    return feedId
  })
  if(!refresh)return saved
  return {id:saved,added,first,title:newTitle,updatedAt,articleCount:articles.length,
    unreadCount:articles.filter(a=>!a.read).length}
}
module.exports={ importFiles,importWeb,pullFeed,articleKey,types }
