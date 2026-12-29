'use strict'
const {createHash,randomUUID}=require('node:crypto')
const path=require('node:path')
const os=require('node:os')
const fs=require('node:fs')
const {createStorage}=require('./cloud-storage.cjs')
const {syncLibrary}=require('./cloud-sync.cjs')
const {translate,askAI}=require('./translation.cjs')
const {preferences,savePrefs,devicePreferences,saveDevicePrefs,isDevicePreference}=require('./preferences.cjs')

function serviceActions(lib,safeStorage,pick,context={}) {
  const busy=new Set()
  let readingPreview,previewTimeout
  function discardReading(){
    clearTimeout(previewTimeout)
    readingPreview=null
  }
  function read(name){
    const row=lib.db.prepare('SELECT data FROM local_services WHERE name=?').get(name)
    return row?JSON.parse(row.data):{}
  }
  function save(name,data){
    lib.db.prepare('INSERT OR REPLACE INTO local_services(name,data) VALUES(?,?)').run(name,JSON.stringify(data))
  }
  function protect(value){
    if(!value)return ''
    if(!safeStorage.isEncryptionAvailable())throw Error('Windows 本地加密不可用，未保存凭据')
    return safeStorage.encryptString(value).toString('base64')
  }
  function reveal(secret){
    if(!secret)return ''
    try{return safeStorage.decryptString(Buffer.from(secret,'base64'))}
    catch{throw Error('无法使用本机已保存的凭据，请在设置中重新输入')}
  }
  function identity(c) {
    const fields=c.type==='webdav'?[c.server.replace(/\/+$/,''),c.user,c.remoteDir.replace(/^\/+|\/+$/g,'')]:[path.resolve(c.folder).toLowerCase()]
    return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
  }
  function idle(name){
    if(busy.has(name))throw Error('操作正在进行，请稍候')
  }
  function cloudConfig(input){
    const {type,server='',user='',remoteDir='',folder='',password='',auto=false}=input
    const old=read('cloud')
    const secret=type!=='webdav'?'':password?protect(password):old.server===server && old.user===user?old.secret||'':''
    const config={type,server,user,remoteDir,folder,secret,auto:!!auto,huawei:type==='folder' && !!input.huawei,
      harmonySync:type==='webdav'&&input.harmonySync===true}
    if(type==='webdav'&&!!user!==!!secret)throw Error('请同时填写账号和密码，匿名连接时都留空')
    createStorage({...config,password:reveal(secret)})
    return config
  }
  function cloudStatus(){
    const {secret,...info}=read('cloud')
    return {type:'webdav',server:'',user:'',remoteDir:'Citeora',folder:'',lastSync:0,lastMessage:'',auto:false,
      ...info,configured:!!info.type,hasPassword:!!secret,busy:busy.has('cloud')}
  }
  async function run(name){
    idle(name)
    const c=read(name)
    if(!c.type&&!c.folder)throw Error('请先完成设置')
    busy.add(name)
    try{
      let message
      if(name==='cloud'&&c.type==='webdav'&&c.harmonySync){
        discardReading()
        context.lastCloudChange=false
        const storage=require('./compat-storage.cjs').createCompatStorage({...c,password:reveal(c.secret)})
        const options={openReaders:context.openReaders,get editing(){return context.editing},
          uploadLimit:c.auto?16:Infinity}
        const result=await require('./dav-sync.cjs').syncHarmony(lib,storage,'dav:'+identity(c),options)
        context.lastCloudChange=result.changed
        message=result.message
      }else if(name==='cloud'){
        const storage=createStorage({...c,password:reveal(c.secret)})
        const result=await syncLibrary(lib,storage,identity(c))
        message=result.changed?'同步完成 · 上传 '+result.uploaded+' 项，接收 '+result.downloaded+' 项'+
          (result.conflicts?'，已保留 '+result.conflicts+' 个冲突副本':''):'已是最新版本'
      }else {
        const {mirrorLibrary}=require('./mirror.cjs')
        message=await mirrorLibrary(lib,c.folder)
      }
      save(name,{...c,lastSync:Date.now(),lastMessage:message})
      return message
    }catch(e){
      save(name,{...c,lastMessage:'上次未完成 · '+e.message})
      throw e
    }finally{busy.delete(name)}
  }
  function integration(name){
    const {secret,...info}=read(name)
    if(name==='translation'){
      const p=preferences(lib)
      return {provider:'google',endpoint:'',model:'',...info,hasKey:!!secret,source:p.trSource||'auto',target:p.trTarget||'zh-CN'}
    }
    return {endpoint:'https://api.openai.com/v1',model:'',...info,hasKey:!!secret}
  }
  function setIntegration(name,c) {
    const old=read(name)
    const {provider='openai',endpoint='',model='',key='',forgetKey=false}=c
    if(!['google','mymemory','deepl','openai','libre'].includes(provider))throw Error('无效的服务')
    if(endpoint) {
      let url
      try{url=new URL(endpoint)}catch{throw Error('服务地址无效')}
      if(url.username||url.password||url.search||url.hash||
        !(url.protocol==='https:'||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw Error('请使用 HTTPS 服务地址，不要添加账号或查询参数')
    }
    const secret=forgetKey?'':key?protect(key):old.endpoint===endpoint&&old.provider===provider?old.secret||'':''
    lib.transaction(()=>{
      if(name==='translation')savePrefs(lib,{trSource:c.source,trTarget:c.target})
      save(name,{provider,endpoint,model,secret})
    })
  }
  return {
    ...require('./harmony-source.cjs').folderActions({lib,read,save,busy,pick}),
    ...require('./huawei.cjs').huaweiActions({lib,read,save,busy,context}),
    compatReadersPreview:async input=>{
      idle('cloud')
      if(input.type!=='webdav')throw Error('请选择 WebDAV')
      discardReading()
      const c=cloudConfig(input)
      const storage=require('./compat-storage.cjs').createCompatStorage({...c,password:reveal(c.secret)})
      busy.add('cloud')
      try{
        const plan=await require('./reader-sync.cjs').prepareReaders(lib,storage,'dav:'+identity(c))
        const ticket=randomUUID()
        if(plan.rows.length){
          readingPreview={ticket,storage,plan}
          previewTimeout=setTimeout(discardReading,300000)
          previewTimeout.unref()
        }
        return {ticket,...plan.stats}
      }finally{busy.delete('cloud')}
    },
    compatReadersDiscard:ticket=>{if(readingPreview?.ticket===ticket)discardReading()},
    compatReadersCommit:async ticket=>{
      idle('cloud')
      if(!readingPreview||readingPreview.ticket!==ticket)throw Error('预览已失效，请重新检查')
      const {plan,storage}=readingPreview
      discardReading()
      busy.add('cloud')
      try{return await require('./reader-sync.cjs').commitReaders(lib,storage,plan)}
      finally{busy.delete('cloud')}
    },
    compatPull:async input=>{
      idle('cloud')
      if(input.type!=='webdav')throw Error('请选择 WebDAV')
      const c=cloudConfig(input)
      const storage=require('./compat-storage.cjs').createCompatStorage({...c,password:reveal(c.secret)})
      busy.add('cloud')
      try {
        return await require('./compat-pull.cjs').pullCatalog(lib,{get:storage.get},'dav:'+identity(c))
      }finally{busy.delete('cloud')}
    },
    preferences:()=>({...preferences(lib),...devicePreferences(lib)}),
    updatePrefs:values=>lib.transaction(()=>{
      const entries=Object.entries(values)
      saveDevicePrefs(lib,Object.fromEntries(entries.filter(([k])=>isDevicePreference(k))))
      savePrefs(lib,Object.fromEntries(entries.filter(([k])=>!isDevicePreference(k))))
    }),
    cloudStatus,
    cloudPick:()=>pick('选择本机网盘同步文件夹'),
    huaweiFolder:()=>{
      const folder=path.join(os.homedir(),'Huawei Drive')
      try{return fs.statSync(folder).isDirectory()?folder:''}catch{return ''}
    },
    cloudProbe:async input=>{
      const c=cloudConfig(input)
      if(c.harmonySync){
        const storage=require('./compat-storage.cjs').createCompatStorage({...c,password:reveal(c.secret)})
        await storage.probe()
        const file=await require('./dav-transfer.cjs').loadRemote(storage)
        return file?'连接成功，已找到鸿蒙文库。首次同步时会检查能否上传。':
          '已连接服务器，未找到鸿蒙文库。请核对目录，首次上传将在这里新建文库。'
      }
      await createStorage({...c,password:reveal(c.secret)}).probe()
      return '连接成功，目标可读取。首次同步将检查写入能力。'
    },
    cloudSave:input=>{
      idle('cloud')
      discardReading()
      const c=cloudConfig(input),old=read('cloud')
      const same=old.type&&identity(old)===identity(c)&&!!old.harmonySync===c.harmonySync
      save('cloud',same?{...old,...c}:c)
      return '同步设置已保存'
    },
    cloudRun:()=>run('cloud'),
    cloudForget:()=>{
      idle('cloud')
      discardReading()
      save('cloud',{})
      return '已断开，保留本机与远端文库'
    },
    mirrorStatus:()=>({folder:'',auto:false,lastSync:0,lastMessage:'',...read('mirror'),busy:busy.has('mirror')}),
    mirrorPick:()=>pick('选择保存文库副本的文件夹'),
    mirrorSave:({folder,auto})=>{
      idle('mirror')
      if(folder&&!path.isAbsolute(folder))throw Error('请选择有效文件夹')
      const old=read('mirror')
      save('mirror',{...(old.folder===folder?old:{}),folder,auto:!!folder&&!!auto})
      return '外部目录设置已保存'
    },
    mirrorRun:()=>run('mirror'),
    translationStatus:()=>integration('translation'),
    translationSave:c=>setIntegration('translation',c),
    translate:({text,source,target})=>{
      const config=integration('translation')
      return translate({...config,text,source,target,key:reveal(read('translation').secret)})
    },
    aiStatus:()=>integration('ai'),
    aiSave:c=>setIntegration('ai',{...c,provider:'openai'}),
    aiAsk:async({prompt,context,ids=[],mindMap=false})=>{
      const config=integration('ai')
      const answer=await askAI({...config,prompt,context,mindMap:mindMap===true,key:reveal(read('ai').secret)})
      for(const id of ids){
        try{
          const it=lib.get(id)
          lib.save({aiHistory:[...it.aiHistory,{time:Date.now(),prompt,answer,model:config.model}]},id)
        }catch{ /* The item may have been removed while the answer was generated. */ }
      }
      return answer
    }
  }
}
module.exports={serviceActions}
