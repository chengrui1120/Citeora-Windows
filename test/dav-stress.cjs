'use strict'
// Explicit slow check: node --max-old-space-size=128 test/dav-stress.cjs
// Two temporary libraries and a loopback WebDAV server need ~2.6 GiB of
// local scratch space. No personal library, account or outside network.
const assert=require('node:assert/strict')
const path=require('node:path')
const os=require('node:os')
const fs=require('node:fs')
const {fork}=require('node:child_process')
const {once}=require('node:events')
const {createHash}=require('node:crypto')
const {startCompatDav}=require('./fixtures/compat-dav.cjs')
const {fixture}=require('./fixtures/cloud-pdf.cjs')
const {Library,pdfHash}=require('../src/core/library.cjs')
const {createCompatStorage}=require('../src/core/compat-storage.cjs')
const {syncHarmony}=require('../src/core/dav-sync.cjs')
const MiB=1024*1024
const count=325, batch=16

async function server(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'citeora-local-dav-'))
  const dav=await startCompatDav()
  try {
    // The fixture normally retains every remote byte. Put those objects
    // on disk and isolate server allocations in a different process.
    const files=dav.files
    files.set=(key,data)=>{
      const dest=path.join(root,createHash('sha256').update(key).digest('hex'))
      fs.writeFileSync(dest,data)
      return Map.prototype.set.call(files,key,dest)
    }
    files.get=key=>files.has(key)?fs.readFileSync(Map.prototype.get.call(files,key)):undefined
    const finished=once(process,'disconnect')
    process.send({server:dav.server,user:dav.user,password:dav.password})
    await finished
  } finally {
    await dav.close()
    fs.rmSync(root,{recursive:true,force:true,maxRetries:5})
  }
}

function generate(i){
  const sample=fixture('paper-'+i)
  const split=sample.indexOf('startxref')
  assert(split>0)
  const bytes=Buffer.alloc(i===count-1?44661720:2.5*MiB,0x20)
  sample.copy(bytes,0,0,split)
  bytes[bytes.length-(sample.length-split)-1]=10
  sample.copy(bytes,bytes.length-(sample.length-split),split)
  return bytes
}

async function exercise(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'citeora-dav-memory-'))
  const a=new Library(path.join(dir,'a')), b=new Library(path.join(dir,'b'))
  const peer=fork(__filename,['server'])
  const start=Date.now()
  const peak=()=>Math.round(process.resourceUsage().maxRSS/1024)
  try{
    const [config]=await once(peer,'message')
    assert.equal(new URL(config.server).hostname,'127.0.0.1')
    const expected=new Map()
    let length=0
    a.transaction(()=>{
      for(let i=0;i<count;i++){
        const bytes=generate(i),hash=a.attach(bytes),doi='10.1001/stress-'+i
        length+=bytes.length
        expected.set(doi,hash)
        a.save({doi,title:'Paper '+i,hash,pdfName:'paper.pdf',tags:['test']})
      }
    })
    console.log('Generated',count,'synthetic primary PDFs,',length,'bytes. Setup peak RSS MiB',peak())
    for(const [lib,key] of [[a,'pdfUp'],[b,'pdfDown']]){
      let total=0,runs=0,queued
      do{
        const result=await syncHarmony(lib,createCompatStorage({...config,remoteDir:'Citeora'}),'dav:isolated',{uploadLimit:batch})
        assert.equal(result.conflicts,0)
        assert.equal(result.missing,0)
        assert(result[key]>0&&result[key]<=batch)
        total+=result[key]
        queued=result.queued
        assert.equal(total+queued,count)
        runs++
      }while(queued&&runs<=count)
      assert.equal(total,count)
      assert.equal(runs,Math.ceil(count/batch))
      console.log(key,total,'in',runs,'batches. Client peak RSS MiB',peak())
      const same=await syncHarmony(lib,createCompatStorage({...config,remoteDir:'Citeora'}),'dav:isolated',{uploadLimit:batch})
      assert.equal(same.pdfUp+same.pdfDown+same.down+same.up+same.conflicts,0)
    }
    for(const row of b.snapshot(true,false,null).items){
      assert.equal(row.hash,expected.get(row.doi))
      assert.equal(pdfHash(fs.readFileSync(b.pdfPath(row))),row.hash)
      expected.delete(row.doi)
    }
    assert.equal(expected.size,0)
    console.log('PASS unique PDFs verified, no retransmission. Elapsed ms',Date.now()-start)
  } finally {
    a.close();b.close()
    if(peer.connected){const done=once(peer,'exit');peer.disconnect();await done}
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5})
  }
}
;(process.send&&process.argv[2]==='server'?server():exercise()).catch(e=>{console.error(e);process.exitCode=1})
