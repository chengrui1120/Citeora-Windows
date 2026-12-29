'use strict'
const path=require('node:path')
const {createUpdater}=require('./app-updates.cjs')

// Only the trusted main process knows where the installer was saved.
// A renderer can request a checked version but cannot supply an installer path.
function updateActions({app,win,dialog,shell,automatic,enabled,english,busy}){
  const updater=createUpdater({current:app.getVersion(),directory:path.join(app.getPath('userData'),'Updates'),
    fetchImpl:(...args)=>globalThis.fetch(...args)})
  let timer,state={phase:'idle'},closed=false
  const running=()=>['checking','downloading','installing'].includes(state.phase)
  const publish=(phase,props={})=>{
    state={phase,...props}
    if(!closed&&!win.isDestroyed()&&!win.webContents.isDestroyed()&&!win.webContents.isCrashed())
      win.webContents.send('app-update',state)
    return state
  }
  async function checkUpdate(){
    if(running()||state.phase==='ready')return state
    publish('checking')
    try{
      const next=await updater.check()
      return next?publish('available',next):publish('current')
    }catch(err){return publish('error',{error:err.code})}
  }
  async function downloadUpdate(version){
    if(state.phase!=='available'||state.version!==version)return state
    const {size}=state
    publish('downloading',{version,progress:0})
    try{
      await updater.download(version,progress=>publish('downloading',{version,progress}))
      return publish('ready',{version})
    }catch(err){return publish('available',{version,size,error:err.code})}
  }
  async function installUpdate(version){
    if(state.phase!=='ready'||state.version!==version)return state
    const later=error=>publish('ready',{version,error})
    if(busy())return later('UPDATE_BUSY')
    publish('installing',{version})
    try{
      const en=english()
      const {response}=await dialog.showMessageBox(win,{
        type:'question',title:'Citeora',defaultId:1,cancelId:1,noLink:true,
        message:en?'Quit and install Citeora '+version+'?':'退出并安装 Citeora '+version+'？',
        detail:en?'Save your work first. The installer was checked against the GitHub release. Windows may show an unknown publisher.':
          '请先保存工作。安装包已通过 GitHub 发布文件校验，Windows 可能提示发布者未知。',
        buttons:en?['Quit and install','Cancel']:['退出并安装','取消']
      })
      if(response!==0||closed)return later()
      const installer=await updater.verify(version)
      if(closed||busy())return later('UPDATE_BUSY')
      const error=await shell.openPath(installer)
      if(error)return later('UPDATE_LAUNCH')
      if(!closed)win.close()
      return state
    }catch(err){
      return err.code==='UPDATE_VERIFY'?publish('available',{version,error:err.code}):later('UPDATE_LAUNCH')
    }
  }
  function schedule(delay=6000){
    clearTimeout(timer)
    if(!automatic||closed||!enabled())return
    timer=setTimeout(()=>{
      if(closed||!enabled())return
      void checkUpdate()
      schedule(6*60*60*1000)
    },delay)
    timer.unref()
  }
  win.once('closed',()=>{closed=true;clearTimeout(timer)})
  schedule()
  return {schedule,actions:{checkUpdate,downloadUpdate,installUpdate,updateStatus:()=>state}}
}
module.exports={updateActions}
