import {call} from './common.js'

// The main process transfers bounded pieces rather than serializing a whole
// 256 MiB PDF into one IPC message. Stop when a tab or preview is dismissed.
export async function loadPdfBytes(id,mark=false,active=()=>true){
  let taken=0,key='',bytes
  while(active()){
    const piece=await call('pdfChunk',id,taken,key,mark)
    if(!active())return null
    if(!taken){
      key=piece.key
      if(piece.size===piece.data.byteLength)return piece.data
      bytes=new Uint8Array(piece.size)
    }
    if(!piece.data.byteLength||key!==piece.key||bytes.length!==piece.size)throw Error('PDF 已更改，请重新打开')
    bytes.set(piece.data,taken)
    taken+=piece.data.byteLength
    if(taken===bytes.length)return bytes
  }
  return null
}
