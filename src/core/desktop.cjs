'use strict'

const loginFlag='--citeora-login'

// Use the installed NSIS executable. Never create a Windows startup entry
// for Electron development builds or a library opened in a custom profile.
function desktop({app,win,Tray,Menu,icon,allowLogin,launchedAtLogin,settings,english}){
  const login={path:process.execPath,args:[loginFlag]}
  let tray,quitting=false
  const available=()=>!!tray&&!tray.isDestroyed()
  function status(){
    const state={trayAvailable:available(),canAutoStart:false,autoStart:false}
    if(!allowLogin)return state
    try{
      const item=app.getLoginItemSettings(login)
      state.canAutoStart=true
      state.autoStart=item.openAtLogin&&item.executableWillLaunchAtLogin!==false
    }catch{/* Keep window options available if Windows blocks startup settings. */}
    return state
  }
  function setAutoStart(enabled){
    if(!allowLogin||typeof enabled!=='boolean')throw Error('请在安装后的 Citeora 中设置开机自动启动。')
    try{
      app.setLoginItemSettings({...login,openAtLogin:enabled,enabled})
      const current=status()
      if(current.canAutoStart&&current.autoStart===enabled)return current
    }catch{/* Use the same message for a rejected change or an unavailable login item. */}
    throw Error('无法更改开机启动设置，请在 Windows 设置的“应用 → 启动”中检查 Citeora。')
  }
  function show(){
    if(quitting||win.isDestroyed())return
    if(win.isMinimized())win.restore()
    win.show()
    win.focus()
  }
  function cleanup(){
    if(available())tray.destroy()
    tray=null
  }
  let menuEnglish
  function refreshMenu(){
    if(!available())return
    const en=english()
    if(en===menuEnglish)return
    tray.setContextMenu(Menu.buildFromTemplate([
      {label:en?'Open Citeora':'打开 Citeora',click:show},
      {type:'separator'},
      {label:en?'Quit Citeora':'退出 Citeora',click:()=>app.quit()}
    ]))
    menuEnglish=en
  }
  try{
    tray=new Tray(icon)
    tray.setToolTip('Citeora')
    tray.on('click',show)
    tray.on('double-click',show)
    refreshMenu()
  }catch{
    // Without a working tray, never leave an invisible instance behind.
    cleanup()
  }
  app.on('before-quit',()=>{quitting=true})
  win.on('session-end',()=>{quitting=true})
  win.once('closed',cleanup)
  win.once('ready-to-show',()=>{
    if(!launchedAtLogin||!available()||!settings().startInTray)show()
  })
  function hideOnClose(event){
    if(quitting||!available()||win.webContents.isCrashed()||!settings().closeToTray)return false
    event.preventDefault()
    win.hide()
    return true
  }
  return {show,hideOnClose,refreshMenu,actions:{desktopStatus:status,setAutoStart}}
}

module.exports={desktop,loginFlag}
