'use strict'
const {test}=require('node:test')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict')
const {createHash}=require('node:crypto')
const {Library}=require('../src/core/library.cjs')
const {writeArchive}=require('../src/core/archive.cjs')
const {openArchiveFile}=require('../src/core/archive-file.cjs')
const {importJob,exportJob}=require('../src/core/backup-jobs.cjs')
const {pdfChunk}=require('../src/core/pdf-chunks.cjs')
const AdmZip=require('adm-zip')
const MiB=1024*1024
function files(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'Citeora-Limit-'))
  const lib=new Library(path.join(root,'a'))
  t.after(()=>{lib.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:5})})
  return {root,lib,src:path.join(root,'source.pdf'),zip:path.join(root,'input.citeora')}
}
function makePdf(file,n){
  const fd=fs.openSync(file,'wx')
  try{fs.writeSync(fd,Buffer.from('%PDF-1.7\n'));fs.writeSync(fd,Buffer.from('%%EOF'),0,5,n-5)}
  finally{fs.closeSync(fd)}
}
test('Subscription summaries stay small, retain unread counts and invalidate after external writes',t=>{
  const {lib}=files(t)
  const f={url:'https://example.invalid/news',title:'X',articles:Array.from({length:500},(_,i)=>({title:String(i),read:i%2===0,summary:'abc'.repeat(500)}))}
  const id=lib.setFeed(f)
  lib.setFeed({...f,url:f.url+'2'})
  const s=lib.snapshot(false,true,0)
  assert(JSON.stringify(s).length<1024)
  assert.equal(s.feeds[0].unreadCount,250)
  assert.deepEqual(lib.snapshot(false,true,id).feeds.map(f=>f.articles.length),[500,0])
  assert.equal(lib.snapshot(true,false,null).feeds.length,0)
  const db=new Library(lib.root)
  try{db.setFeed({...f,id,articles:[{title:'Replacement'}]})}finally{db.close()}
  assert.equal(lib.snapshot(false,true,0).feeds[0].unreadCount,1)
  lib.setFeed({...f,id,articles:[]})
  assert.equal(lib.snapshot(false,true,0).feeds[0].articleCount,0)
})
test('Chunked PDF API rejects file changes, preserves bytes and keeps preview separate from reading',async t=>{
  const {lib}=files(t)
  const pdf=Buffer.alloc(5*MiB,32)
  pdf.write('%PDF-1.7\n');pdf.write('%%EOF',pdf.length-5)
  const [id]=lib.importItems([{title:'Sample',getPdf:()=>pdf}]).ids
  const first=await pdfChunk(lib,id)
  assert.equal(first.data.length,2*MiB)
  assert.equal(lib.get(id).readStatus,0)
  await assert.rejects(pdfChunk(lib,id,first.data.length,'wrong'),/更改/)
  await assert.rejects(pdfChunk(lib,id,9,first.key),/位置/)
  const second=await pdfChunk(lib,id,first.data.length,first.key)
  const last=await pdfChunk(lib,id,4*MiB,first.key)
  assert(Buffer.concat([first.data,second.data,last.data]).equals(pdf))
  await pdfChunk(lib,id,0,'',true)
  assert.equal(lib.get(id).readStatus,1)
})
test('Large compressed PDFs enforce checksum and leave no partial files',async t=>{
  const {lib,zip}=files(t)
  const bytes=Buffer.alloc(4*MiB,32)
  bytes.write('%PDF-1.4');bytes.write('%%EOF',bytes.length-5)
  const make=sha=>{
    const z=new AdmZip()
    z.addFile('files/test.pdf',bytes)
    z.addFile('library.json',Buffer.from(JSON.stringify({kind:'citeora-library',schemaVersion:1,collections:[],items:[{item:{title:'Test'},attachments:[{relativePath:'files/test.pdf',attachment:{isPrimary:true},sha256:sha}]}]})))
    z.writeZip(zip)
  }
  make('a'.repeat(64))
  const bad=await importJob(lib,[zip])
  assert.equal(bad.warnings.length,1)
  assert.equal(bad.pdfs,0)
  assert.deepEqual(fs.readdirSync(lib.storage),[])
  const hash=createHash('sha256').update(bytes).digest('hex')
  make(hash)
  const good=await importJob(lib,[zip])
  assert.equal(good.pdfs,1)
  assert.equal(good.merged,1)
  assert.deepEqual(fs.readdirSync(lib.storage),[hash+'.pdf'])
  assert(fs.readFileSync(lib.pdfPath({hash})).equals(bytes))
})
test('Streaming import and export read bounded chunks and preserve large secondary attachments',async t=>{
  const {lib,root,src,zip}=files(t)
  const n=(process.env.CITEORA_LIMIT_RUN==='1'?256:6)*MiB
  makePdf(src,n)
  const backup=path.join(root,'output.citeora')
  writeArchive(zip,{items:[{title:'Large',pdfName:'main.pdf',extraPdfs:[{pdfName:'other.pdf',reader:{currentPage:3}}]}]},()=>src)
  const orig=fs.readFileSync
  t.mock.method(fs,'readFileSync',function(file,...args){
    if(/\.(pdf|citeora)$/i.test(String(file)))throw Error('unexpected whole file read')
    return orig.call(this,file,...args)
  })
  const r=await importJob(lib,[zip])
  assert.deepEqual([r.added,r.pdfs,r.warnings.length,r.errors.length],[1,2,0,0])
  assert.equal(lib.snapshot().items[0].extraPdfs[0].page,3)
  assert.equal(exportJob(lib,backup).attachmentCount,2)
  const entries=openArchiveFile(backup).getEntries().filter(x=>x.entryName.endsWith('.pdf'))
  let maxChunk=0,total=0
  for(const entry of entries)await entry.stream(b=>{maxChunk=Math.max(maxChunk,b.length);total+=b.length})
  assert.equal(total,n*2)
  assert(maxChunk<=MiB)
  const repeat=await importJob(lib,[backup])
  assert.equal(repeat.pdfs,0)
  assert.equal(repeat.merged,1)
  assert.equal(fs.readdirSync(lib.storage).length,1)
  if(process.env.CITEORA_LIMIT_RUN==='1')console.log('PDF MiB',n/MiB,'RSS peak MiB',Math.ceil(process.resourceUsage().maxRSS/1024))
})
