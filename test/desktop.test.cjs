'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {EventEmitter}=require('node:events')
const {desktop,loginFlag}=require('../src/core/desktop.cjs')

function setup({login=false,allow=true,broken=false}={}){
  const app=new EventEmitter(),win=new EventEmitter()
  const prefs={startInTray:true,closeToTray:true}
  const calls=[],writes=[]
  let tray,visible=false,minimized=false,quit=false,en=false
  let registered=false,approved=true
  const item={path:process.execPath,args:['--citeora-login']}
  app.getLoginItemSettings=options=>{
    assert.deepEqual(options,item)
    return {openAtLogin:registered,executableWillLaunchAtLogin:registered&&approved}
  }
  app.setLoginItemSettings=options=>{
    writes.push(options)
    registered=options.openAtLogin
    approved=options.enabled
  }
  app.quit=()=>{quit=true;app.emit('before-quit')}
  win.isDestroyed=()=>false
  win.isMinimized=()=>minimized
  win.restore=()=>{minimized=false;calls.push('restore')}
  win.show=()=>{visible=true;calls.push('show')}
  win.hide=()=>{visible=false;calls.push('hide')}
  win.focus=()=>calls.push('focus')
  win.webContents={isCrashed:()=>false}
  class Tray extends EventEmitter{
    constructor(icon){
      super()
      if(broken)throw Error('No tray')
      this.icon=icon
      tray=this
    }
    setToolTip(text){this.tip=text}
    setContextMenu(menu){this.menu=menu}
    destroy(){this.dead=true}
    isDestroyed(){return !!this.dead}
  }
  const ctrl=desktop({app,win,Tray,Menu:{buildFromTemplate:rows=>rows},icon:'tray.ico',
    allowLogin:allow,launchedAtLogin:login,settings:()=>prefs,english:()=>en})
  const close=()=>{
    let prevented=false
    const hidden=ctrl.hideOnClose({preventDefault(){prevented=true}})
    assert.equal(hidden,prevented)
    return hidden
  }
  return {app,win,tray,prefs,calls,writes,ctrl,close,item,
    launch:()=>win.emit('ready-to-show'),visible:()=>visible,quitting:()=>quit,
    minimize:()=>{minimized=true},disableInWindows:()=>{approved=false},toEnglish:()=>{en=true;ctrl.refreshMenu()}}
}

test('the tray restores a window, follows language changes and quits without hiding again',()=>{
  const d=setup()
  d.launch()
  assert.ok(d.visible())
  assert.equal(d.tray.icon,'tray.ico')
  assert.equal(d.tray.tip,'Citeora')
  assert.equal(d.close(),true)
  assert.equal(d.visible(),false)
  d.minimize()
  d.tray.emit('click')
  assert.deepEqual(d.calls.slice(-3),['restore','show','focus'])
  assert.equal(d.tray.menu[0].label,'打开 Citeora')
  d.close()
  d.tray.menu[0].click()
  assert.ok(d.visible())
  d.toEnglish()
  assert.equal(d.tray.menu.at(-1).label,'Quit Citeora')
  d.tray.menu.at(-1).click()
  assert.ok(d.quitting())
  assert.equal(d.close(),false)
  d.win.emit('closed')
  assert.ok(d.tray.isDestroyed())
  assert.deepEqual(d.writes,[])
})

test('only sign-in launches may stay hidden, and only with a working tray',()=>{
  assert.equal(loginFlag,'--citeora-login')
  for(const [login,hidden,broken] of [[true,true,false],[true,false,false],[false,true,false],[true,true,true]]){
    const d=setup({login,broken})
    d.prefs.startInTray=hidden
    d.launch()
    assert.equal(d.visible(),!login||!hidden||broken)
    assert.equal(d.ctrl.actions.desktopStatus().trayAvailable,!broken)
    if(broken)assert.equal(d.close(),false)
    assert.deepEqual(d.writes,[])
  }
})

test('close preference, renderer failure and Windows session end bypass background mode',()=>{
  const d=setup()
  d.prefs.closeToTray=false
  assert.equal(d.close(),false)
  d.prefs.closeToTray=true
  d.win.webContents.isCrashed=()=>true
  assert.equal(d.close(),false)
  d.win.webContents.isCrashed=()=>false
  d.win.emit('session-end')
  assert.equal(d.close(),false)
})

test('explicit login changes use the same executable and argument on every read and write',()=>{
  const d=setup()
  const {desktopStatus,setAutoStart}=d.ctrl.actions
  assert.deepEqual(desktopStatus(),{trayAvailable:true,canAutoStart:true,autoStart:false})
  assert.equal(setAutoStart(true).autoStart,true)
  assert.deepEqual(d.writes[0],{...d.item,openAtLogin:true,enabled:true})
  d.disableInWindows()
  assert.equal(desktopStatus().autoStart,false)
  assert.equal(d.writes.length,1)
  assert.equal(setAutoStart(false).autoStart,false)
  assert.deepEqual(d.writes[1],{...d.item,openAtLogin:false,enabled:false})
  d.app.setLoginItemSettings=()=>{}
  assert.throws(()=>setAutoStart(true),/无法更改/)
  d.app.getLoginItemSettings=()=>{throw Error('Denied')}
  assert.equal(desktopStatus().canAutoStart,false)
})

test('isolated profiles and invalid input cannot change Windows login settings',()=>{
  const d=setup({allow:false})
  assert.equal(d.ctrl.actions.desktopStatus().canAutoStart,false)
  assert.throws(()=>d.ctrl.actions.setAutoStart(true))
  assert.deepEqual(d.writes,[])
  const installed=setup()
  for(const value of ['true',0,1,null,{},[]])assert.throws(()=>installed.ctrl.actions.setAutoStart(value))
  assert.deepEqual(installed.writes,[])
})
