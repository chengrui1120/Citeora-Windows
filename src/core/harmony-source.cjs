'use strict'
const {createHash,randomUUID}=require('node:crypto')
const path=require('node:path')
const fingerprint=catalog=>createHash('sha256').update(JSON.stringify({
  revision:catalog.revision,
  items:catalog.items.map(({getPdf,...row})=>({...row,available:typeof getPdf==='function'})).sort((a,b)=>a.id-b.id),
  collections:[...catalog.collections].sort((a,b)=>a.id-b.id),warnings:[...catalog.warnings].sort()
})).digest('hex')

function folderActions({lib,read,save,busy,pick}){
  let pending
  function status(){
    const {root='',time=0,last=''}=read('harmony-source')
    return {root,time,last,auto:!!read('cloud').auto||!!read('mirror').auto,busy:busy.has('cloud')||busy.has('mirror')}
  }
  function idle(){
    if(status().busy)throw Error('同步或镜像正在进行，请稍后再试')
  }
  async function exclusive(fn){
    idle()
    busy.add('cloud')
    busy.add('mirror')
    try{return await fn()}
    finally{busy.delete('cloud');busy.delete('mirror')}
  }
  async function scan(root){
    if(!root||!path.isAbsolute(root)||path.parse(root).root===path.resolve(root))
      throw Error('请选择鸿蒙版文库专用的子文件夹')
    const catalog=await require('./harmony-folder.cjs').scanFolder(root)
    return {catalog,digest:fingerprint(catalog)}
  }
  return {
    harmonyStatus:status,
    harmonyScan:(mode='pick')=>exclusive(async()=>{
      const root=mode==='saved'?status().root:await pick('选择已下载到本机的鸿蒙文库文件夹',true)
      pending=null
      if(!root)return null
      const {catalog,digest}=await scan(root)
      const {items,collections,warnings,markers,duplicates,conflicts,missing,invalid,skipped,available,offline}=catalog
      const ticket=randomUUID()
      if(items.length)pending={root,ticket,digest,expires:Date.now()+10*60000}
      return {root,ticket,items:items.length,folders:collections.length,
        preview:items.slice(0,4).map(item=>item.title.slice(0,100)),warnings:warnings.slice(0,5),
        markers,duplicates,conflicts,missing,invalid,skipped,available,offline}
    }),
    harmonyDiscard:ticket=>{if(ticket===pending?.ticket)pending=null},
    harmonyPull:ticket=>exclusive(async()=>{
      const choice=pending
      if(!choice||ticket!==choice.ticket||Date.now()>=choice.expires)throw Error('预览已过期，请重新扫描')
      pending=null
      const {root,digest}=choice
      const scanned=await scan(root)
      if(scanned.digest!==digest)throw Error('扫描后目录发生变化，请等云盘同步完成再重新扫描')
      const source='harmony-folder:'+path.resolve(root).toLowerCase()
      const last=await require('./compat-pull.cjs').pullFolder(lib,scanned.catalog,source)
      save('harmony-source',{root,time:Date.now(),last})
      return last
    }),
    harmonyForget:()=>{
      idle()
      pending=null
      save('harmony-source',{})
      return status()
    }
  }
}
module.exports={folderActions}
