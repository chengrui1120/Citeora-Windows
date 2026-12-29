'use strict'
const fs=require('node:fs')
const PIECE=2*1024*1024
const MAX=256*1024*1024
// One request at a time, no persistent file handles. Paths come exclusively
// from the database. Verify the active version between consecutive chunks.
async function pdfChunk(lib,id,offset=0,version='',mark=false){
  if(!Number.isSafeInteger(id)||!id||!Number.isSafeInteger(offset)||offset<0||offset%PIECE!==0)
    throw Error('PDF 读取位置无效')
  const table=id<0?'local_pdfs':'items'
  const item=lib.db.prepare('SELECT hash FROM '+table+' WHERE id=?').get(Math.abs(id))
  const file=item&&lib.pdfPath(item)
  if(!file)throw Error('没有找到此 PDF，请重新添加附件')
  const handle=await fs.promises.open(file,'r')
  try{
    const stat=await handle.stat()
    const key=item.hash+'-'+stat.size+'-'+stat.mtimeMs
    if(offset&&version!==key)throw Error('PDF 已更改，请重新打开')
    if(!stat.isFile()||stat.size>MAX||offset>=stat.size)throw Error('请提供有效的 PDF 文件（最大 256 MB）')
    const data=new Uint8Array(Math.min(PIECE,stat.size-offset))
    for(let i=0;i<data.length;){
      const {bytesRead}=await handle.read(data,i,data.length-i,offset+i)
      if(!bytesRead)throw Error('PDF 文件不完整，请重新打开')
      i+=bytesRead
    }
    if(!offset&&mark&&id>0){
      const current=lib.get(id)
      if(current.hash!==item.hash)throw Error('PDF 已更改，请重新打开')
      if(current.readStatus===0)lib.save({readStatus:1},id)
    }
    return {size:stat.size,key,data}
  }finally{await handle.close()}
}
module.exports={pdfChunk}
