'use strict'
const fs=require('node:fs')
const path=require('node:path')
const {createHash,randomUUID}=require('node:crypto')
const {readArchive,writeArchive}=require('./archive.cjs')

// Write only uncompressed PDF bytes to this profile's temporary area. The
// archive never supplies filesystem names. No file becomes part of Storage
// until its size, ZIP CRC, PDF markers and SHA-256 have all been verified.
async function stage(lib,entry,folder) {
  const {size,sha,stream}=entry
  const existing=sha&&lib.pdfPath({hash:sha})
  const skip=existing&&fs.existsSync(existing)&&fs.statSync(existing).size===size
  const temp=path.join(folder,randomUUID()+'.part')
  const fd=skip?null:fs.openSync(temp,'wx',0o600)
  const hash=createHash('sha256')
  const head=Buffer.alloc(Math.min(1024,size)),tail=Buffer.alloc(Math.min(8192,size))
  let received=0
  try {
    await stream(chunk=>{
      if(received+chunk.length>size)throw Error('PDF 附件大小与清单不符')
      if(received<head.length)chunk.copy(head,received)
      const start=size-tail.length
      if(received+chunk.length>start)chunk.copy(tail,Math.max(0,received-start),Math.max(0,start-received))
      hash.update(chunk)
      if(fd!==null){
        for(let i=0;i<chunk.length;){
          const n=fs.writeSync(fd,chunk,i,chunk.length-i)
          if(!n)throw Error('写入 PDF 时磁盘空间不足')
          i+=n
        }
      }
      received+=chunk.length
    })
    if(fd!==null)fs.fsyncSync(fd)
  }finally{if(fd!==null)fs.closeSync(fd)}
  const digest=hash.digest('hex')
  if(received!==size||(sha&&sha!==digest)||!head.includes('%PDF-')||!tail.includes('%%EOF'))throw Error('PDF 附件校验失败')
  return {hash:digest,commit(){
    const target=lib.pdfPath({hash:digest})
    if(!fs.existsSync(target)){
      if(skip)throw Error('本机 PDF 已变更，请重试')
      fs.renameSync(temp,target)
    }else if(fs.statSync(target).size!==size)throw Error('本机 PDF 与备份大小不符，请检查存储')
    return digest
  }}
}

async function restore(lib,file,progress) {
  const archive=readArchive(file)
  const large=archive.items.flatMap(row=>[row,...row.extraPdfs||[]]).filter(row=>row.largePdf)
  if(!large.length)return lib.transaction(()=>lib.mergeArchive(archive,progress))
  const folder=fs.mkdtempSync(path.join(lib.storage,'.incoming-'))
  try {
    let prepared=0
    const total=large.length+archive.items.length
    for(const row of large){
      try{row.staged=await stage(lib,row.largePdf,folder)}
      catch(error){
        if(error.code==='ENOSPC')throw Error('磁盘空间不足，请腾出空间后重试')
        if(error.code||/文件已更改/.test(error.message))throw error
        // Match the normal import policy for an individual bad attachment.
        row.getPdf=()=>{throw Error('PDF 附件校验失败')}
      }
      progress?.(++prepared,total)
    }
    return lib.transaction(()=>lib.mergeArchive(archive,n=>progress?.(prepared+n,total)))
  }finally{
    // Only files created by this invocation can be present here.
    for(const file of fs.readdirSync(folder)){
      if(/^[0-9a-f-]{36}\.part$/.test(file))fs.rmSync(path.join(folder,file),{force:true})
    }
    fs.rmdirSync(folder)
  }
}
async function importJob(lib,files,category,progress){
  const result={added:0,merged:0,pdfs:0,ids:[],warnings:[],errors:[]}
  for(const file of files){
    try{
      const archive=/\.(zip|citeora)$/i.test(file)
      const part=archive?await restore(lib,file,progress):require('./files.cjs').importFiles(lib,[file],category,progress)
      if(archive&&part.ids.length)result.backup=true
      for(const k of ['added','merged','pdfs'])result[k]+=part[k]
      for(const k of ['ids','warnings','errors'])result[k]=result[k].concat(part[k])
    }catch(error){result.errors.push(path.basename(file)+' · '+error.message)}
  }
  return result
}
function exportJob(lib,file,progress) {
  // Keep one read snapshot while the feed generator is consumed. WAL allows
  // a refresh already in flight to finish without changing this backup.
  lib.db.exec('BEGIN')
  try{
    const snapshot=lib.snapshot(true,true,'stream')
    return writeArchive(file,snapshot,item=>lib.pdfPath(item),progress)
  }finally{lib.db.exec('ROLLBACK')}
}
module.exports={importJob,exportJob}
