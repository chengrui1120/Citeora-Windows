'use strict'
const {randomUUID}=require('node:crypto')
const {validate,login}=require('./huawei-auth.cjs')
const {createDrive}=require('./huawei-drive.cjs')
const {pullCatalog}=require('./compat-pull.cjs')
const {decodeCatalog}=require('./compat-catalog.cjs')
const {readArchive}=require('./archive.cjs')
const MiB=1024*1024
const catalogPath='.citeora-sync/library.citeora'

function inspect(file,bytes){
  let data,linked=false
  if(/^library\.citeora$/i.test(file.fileName)&&bytes.length<=256*MiB){
    const parsed=decodeCatalog(bytes)
    const {raw}=parsed
    linked=!raw.legacy&&!raw.header.pdfVersionFormat&&!raw.end.attachmentCount&&!raw.extraFiles
    if(linked)data=parsed
  }
  if(!data)data=readArchive(bytes)
  return {
    linked,items:data.items.length,collections:data.collections.length,
    pdfs:data.items.filter(x=>x.hasPrimaryAttachment||x.getPdf).length,
    sample:data.items.slice(0,3).map(x=>x.title.slice(0,100))
  }
}

function huaweiActions({lib,read,save,busy,context,signIn=login,driveFactory=createDrive}){
  let active,flow,expiry,previewTimer
  const clearPreview=()=>{
    clearTimeout(previewTimer)
    if(active)active.preview=null
  }
  function clear(){
    clearTimeout(expiry)
    clearPreview()
    active=null
  }
  function ensure(){
    if(!active||Date.now()>=active.expiresAt){
      clear()
      throw Error('请先登录华为账号，授权过期后需重新登录')
    }
    return active
  }
  function status(){
    if(active&&Date.now()>=active.expiresAt)clear()
    const {clientId='',redirectUri='',container='applicationData'}=read('huawei')
    return {clientId,redirectUri,container,expiresAt:active?.expiresAt||0,connected:!!active,
      signingIn:!!flow,busy:busy.has('cloud'),auto:!!read('cloud').auto}
  }
  function idle(){
    if(busy.has('cloud')||flow)throw Error('已有同步或登录操作正在进行，请稍候')
  }
  async function withSession(task){
    idle()
    const current=ensure()
    busy.add('cloud')
    try{return await task(current)}
    catch(error){
      if(error.status===401)clear()
      throw error
    }finally{busy.delete('cloud')}
  }
  return {
    huaweiStatus:status,
    huaweiSave:input=>{
      idle()
      const config=validate(input)
      clear()
      save('huawei',config)
      return status()
    },
    huaweiLogin:async input=>{
      idle()
      const config=validate(input)
      clear()
      save('huawei',config)
      const ctrl=new AbortController()
      flow=ctrl
      const timeout=setTimeout(()=>ctrl.abort(),300000)
      try {
        const {token,expiresAt}=await signIn(config,context,ctrl.signal)
        if(ctrl.signal.aborted)throw Error('华为授权已取消或超时')
        const drive=driveFactory({token,container:config.container})
        active={config,drive,expiresAt,files:[]}
        expiry=setTimeout(clear,Math.max(0,expiresAt-Date.now()))
        expiry.unref()
      }finally{
        clearTimeout(timeout)
        flow=null
      }
      return status()
    },
    huaweiCancel:()=>{flow?.abort()},
    huaweiLogout:()=>{
      idle()
      clear()
      return status()
    },
    huaweiList:()=>withSession(async current=>{
      clearPreview()
      current.files=[]
      const found=await current.drive.list()
      ensure()
      current.files=found.map(file=>({...file,key:randomUUID()}))
      return current.files.map(({fileName,editedTime,size,key})=>({fileName,editedTime,size,key}))
    }),
    huaweiInspect:key=>withSession(async current=>{
      clearPreview()
      const file=current.files.find(f=>f.key===key)
      if(!file)throw Error('请重新查询并选择文库')
      const bytes=await current.drive.download(file.id,512*MiB)
      ensure()
      const details=inspect(file,bytes)
      const ticket=randomUUID()
      current.preview={ticket,file,bytes,linked:details.linked}
      previewTimer=setTimeout(clearPreview,5*60000)
      previewTimer.unref()
      return {...details,ticket}
    }),
    huaweiDiscard:()=>clearPreview(),
    huaweiPull:ticket=>withSession(async current=>{
      const preview=current.preview
      if(!preview||preview.ticket!==ticket)throw Error('预览已失效，请重新预览')
      clearPreview()
      const {bytes,linked,file}=preview
      if(linked){
        const store=current.drive.storage(file.id)
        const source=JSON.stringify(['huawei',current.config.clientId,current.config.container,file.id])
        const storage={get:async(path,max)=>{
          ensure()
          if(path===catalogPath){
            if(bytes.length>max)throw Error('原版文库索引超过大小限制')
            return {bytes}
          }
          return store.get(path,max)
        }}
        return pullCatalog(lib,storage,source)
      }
      const data=readArchive(bytes)
      const result=lib.transaction(()=>lib.mergeArchive(data))
      return '备份已合并，新增 '+result.added+' 篇，合并 '+result.merged+' 篇，导入 '+result.pdfs+' 个 PDF'+
        (result.warnings.length?'，'+result.warnings.length+' 条提醒 · '+result.warnings[0]:'')+
        (result.errors.length?'，'+result.errors.length+' 项失败 · '+result.errors[0]:'')
    })
  }
}
module.exports={huaweiActions,inspect}

