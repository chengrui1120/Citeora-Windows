'use strict'
const { app, safeStorage, BrowserWindow, WebContentsView, session, dialog, shell, ipcMain, Menu, Tray, nativeTheme, clipboard }=require('electron')
const {desktop,loginFlag}=require('./core/desktop.cjs')
const {watchAccess,webUrl}=require('./core/web-access.cjs')
const {startWebView}=require('./core/webview.cjs')
const fs=require('node:fs')
const path=require('node:path')
const {pathToFileURL}=require('node:url')
const {serviceActions}=require('./core/services.cjs')
const {Library,readPdf}=require('./core/library.cjs')
const {importFiles,importWeb,types}=require('./core/files.cjs')
const bib=require('./core/bibliography.cjs')
const {preferences,devicePreferences}=require('./core/preferences.cjs')
const AuthorName=require('./core/citations/AuthorName.cjs')
function withCiteKey(item,pattern){
  if(!pattern||pattern==='auto'||item.bibKey)return item
  const name=AuthorName.parseAuthors(item.author)[0]?.family?.replace(/[^a-zA-Z]/g,'')||'cite'
  const word=item.title.match(/[a-zA-Z]{3,}/)?.[0]||''
  const year=item.year||String(item.id)
  const keys={authorYear:name+year,yearAuthor:String(year)+name,authorYearTitle:name+year+word,keyTitle:word+year}
  return {...item,bibKey:String(keys[pattern]||'').slice(0,120)}
}

const ui=path.join(__dirname,'ui','index.html')
const origin=pathToFileURL(ui).href
let win,lib,view,importTask,desktopApp
let access,webActive=false,nativeBrowser
let launchedAtLogin=process.argv.includes(loginFlag)
function english(){
  const lang=preferences(lib).language
  return lang==='en'||(lang==='system'&&/^en(?:-|$)/i.test(app.getLocale()))
}
const customProfile=app.commandLine.getSwitchValue('user-data-dir')
if(customProfile) app.setPath('userData',path.resolve(customProfile))
else app.setPath('userData',path.join(app.getPath('appData'),'Citeora'))
app.setAppUserModelId('com.citeora.windows')
if(!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance',(_event,args)=>{
    if(args.includes(loginFlag))return
    launchedAtLogin=false
    desktopApp?.show()
  })
  app.whenReady().then(start).catch(err=>{
    const reason=err.code==='ENOSPC'?'磁盘空间不足。请腾出空间后重试。'
      : /^(EACCES|EPERM)$/.test(err.code)?'无法访问文库文件夹。请检查读写权限后重试。'
      : /busy|locked/i.test(err.message)?'文库正在使用中。请关闭其他 Citeora 窗口后重试。'
      :'请重新打开 Citeora。如果仍无法启动，请检查文库所在的磁盘是否可用。'
    dialog.showErrorBox('Citeora 无法启动',reason)
    app.quit()
  })
  app.on('window-all-closed',()=>app.quit())
  app.on('will-quit',()=>{lib?.close()})
}

function canVisit(url){try{webUrl(url);return true}catch{return false}}
function setupSession(s) {
  s.setPermissionRequestHandler((_w,_p,callback)=>callback(false))
  s.setPermissionCheckHandler(()=>false)
  s.on('will-download',event=>event.preventDefault())
}
function pageUpdate(message='') {
  if(!view || !win || win.isDestroyed() || view.webContents.isDestroyed()) return
  const page=view.webContents
  const nav=page.navigationHistory
  const {blocked,pending,requested}=access
  const url=(blocked||pending)&&canVisit(requested)?requested:page.getURL()
  // WebContentsView sits above the HTML controls, including the notice.
  view.setVisible(webActive&&!blocked)
  win.webContents.send('page',{title:pending?'':page.getTitle(),url,blocked,loading:page.isLoading(),back:nav.canGoBack(),forward:nav.canGoForward(),message})
}
function sizeBrowser(){
  if(nativeBrowser)return nativeBrowser.command('resize')
  if(!view || !win || win.isDestroyed())return
  const [width,height]=win.getContentSize()
  view.setBounds({x:0,y:98,width,height:Math.max(height-98,0)})
}
function browser(action,value,engine){
  if(action==='reload'&&nativeBrowser?.closed&&nativeBrowser.url){
    return browser('open',nativeBrowser.url,'webview2')
  }
  if(action==='open'){
    value=webUrl(value)
    const useEdge=(engine||devicePreferences(lib).linkTarget)==='webview2'
    if((nativeBrowser&&(!useEdge||nativeBrowser.closed))||(view&&useEdge))browser('close')
    if(useEdge&&!nativeBrowser){
      const host=startWebView({app,win,valid:canVisit,notify:state=>{
        if(nativeBrowser===host&&!win.isDestroyed())win.webContents.send('page',{...state,engine:'webview2'})
      }})
      nativeBrowser=host
    }
  }
  if(nativeBrowser){
    const host=nativeBrowser
    if(action==='close')nativeBrowser=null
    return host.command(action,value)
  }
  if(action==='close') {
    if(view){
      const old=view
      view=null
      access=null
      webActive=false
      win.contentView.removeChildView(old)
      old.webContents.close()
    }
    return
  }
  if(!view && action==='open'){
    const partition='persist:research-browser'
    view=new WebContentsView({webPreferences:{partition,sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true}})
    win.contentView.addChildView(view)
    sizeBrowser()
    const page=view.webContents
    const update=message=>{if(view?.webContents===page)pageUpdate(message)}
    access=watchAccess(page,()=>update())
    page.setWindowOpenHandler(({url})=>{
      if(canVisit(url))page.loadURL(webUrl(url)).catch(()=>{})
      return {action:'deny'}
    })
    for(const event of ['will-navigate','will-redirect']) page.on(event,(e,url)=>{ if(!canVisit(e.url || url)) e.preventDefault() })
    for(const event of ['did-start-loading','did-stop-loading','did-navigate-in-page'])
      page.on(event,()=>update())
    page.on('did-fail-load',(_e,code,desc,_url,main)=>{if(main&&code!==-3)update(/CERT_/.test(desc)?'无法验证网站证书。请核对网址和系统时间。':'无法打开网页。请检查网址和网络连接后重试。')})
  }
  if(!view)return
  const page=view.webContents
  switch(action){
    case 'hide':webActive=false;view.setVisible(false);break
    case 'show':webActive=true;sizeBrowser();pageUpdate();break
    case 'open':webActive=true;page.loadURL(value).catch(()=>{});break
    case 'original':access.reveal();break
    case 'reload':page.reload();break
    case 'text':return page.executeJavaScript("String(window.getSelection()?.toString() || document.body?.innerText || '').slice(0,20000)")
    case 'back':page.navigationHistory.goBack();break
    case 'forward':page.navigationHistory.goForward();break
  }
}
async function choose(title,extensions,multi=false){
  const res=await dialog.showOpenDialog(win,{title,properties:multi?['openFile','multiSelections']:['openFile'],filters:[{name:'支持的文件',extensions}]})
  return res.canceled?[]:res.filePaths
}
async function destination(title,name,ext){
  const res=await dialog.showSaveDialog(win,{title,defaultPath:path.join(app.getPath('documents'),name+'.'+ext),filters:[{name:ext.toUpperCase(),extensions:[ext]}]})
  return res.canceled?null:res.filePath
}
function titleBar(dark){
  return {color:dark?'#191e28':'#edf2fa',symbolColor:dark?'#ebf1fa':'#182538',height:44}
}
// Use a right-sized buffer for all binary IPC, including UTF-8 lists.
// A slice of the Node buffer pool must never expose unrelated data.
function ipcBytes(bytes){
  return bytes.byteOffset||bytes.byteLength!==bytes.buffer.byteLength?Uint8Array.from(bytes):bytes
}
function register(){
  const context={BrowserWindow,session,shell,parent:win,openReaders:new Set(),editing:false}
  context.feedProgress=update=>{
    if(!win.webContents.isCrashed())win.webContents.send('feed-progress',update)
  }
  async function selectedFiles(files,category) {
    if(!files.length)return null
    if(!files.some(f=>/\.(citeora|zip)$/i.test(f)))return importFiles(lib,files,category)
    return backupTask({files,category})
  }
  async function backupTask(job) {
    if(importTask)throw Error('正在处理文库备份，请等待完成')
    if(!job.destination&&context.refreshingFeeds)throw Error('正在更新订阅，请等待本次更新完成后重试')
    if(actions.cloudStatus().busy||actions.mirrorStatus().busy)throw Error('正在同步文库，请在同步完成后重试')
    const progress=value=>{
      if(win.isDestroyed()||win.webContents.isDestroyed()||win.webContents.isCrashed())return
      win.setProgressBar(value ? (value.total ? value.done/value.total : 2) : -1)
      win.webContents.send('import-progress',value)
    }
    progress({done:0,total:0,exporting:!!job.destination})
    context.importing=true
    try {
      importTask=new Promise((resolve,reject)=>{
        const {Worker}=require('node:worker_threads')
        const worker=new Worker(path.join(__dirname,'core','import-worker.cjs'),{
          workerData:{root:lib.root,...job},execArgv:[],
          resourceLimits:{maxOldGenerationSizeMb:512,maxYoungGenerationSizeMb:32}
        })
        let result,failure
        worker.on('message',msg=>{
          if(msg.result)result=msg.result
          else if(msg.failure)failure=Error(msg.failure)
          else progress(msg)
        })
        worker.on('error',err=>{
          failure=err.code==='ERR_WORKER_OUT_OF_MEMORY'?Error('可用内存不足，备份操作已停止。请关闭部分应用后重试。'):err
        })
        worker.once('exit',code=>{
          if(failure)reject(failure)
          else if(code===0&&result)resolve(result)
          else reject(Error('备份操作中断，请检查文库后重试'))
        })
      })
      return await importTask
    } finally {importTask=null;context.importing=false;progress(null)}
  }
  const actions={
    ...desktopApp.actions,
    ...serviceActions(lib,safeStorage,async (title,readOnly=false)=>{
      const result=await dialog.showOpenDialog(win,{title,properties:readOnly?['openDirectory']:['openDirectory','createDirectory']})
      return result.canceled?'':result.filePaths[0]
    },context),
    info:()=>({version:app.getVersion(),root:lib.root}),
    state:feedId=>ipcBytes(Buffer.from(JSON.stringify(lib.snapshot(false,true,feedId)))),
    feedDetail:id=>ipcBytes(Buffer.from(JSON.stringify(lib.feed(id)))),
    folder:options=>lib.folder(options),
    edit:(id,data)=>lib.edit(id,data),
    batch:(ids,action,value)=>lib.batch(ids,action,value),
    import:async(category,kind)=>{
      const ext=({pdf:['pdf'],refs:['bib','bibtex','ris','json','xml','rdf'],backup:['citeora','zip']})[kind]||types
      const files=await choose('导入到 Citeora',ext,true)
      return selectedFiles(files,category)
    },
    drop:(files,category)=>selectedFiles(files,category),
    lookup:query=>bib.lookup(query),
    webImport:(record,cat,download)=>importWeb(lib,record,cat,download),
    reader:id=>{
      const data=lib.readerItem(id).reader
      if(Number(id)>0)context.openReaders.add(Number(id))
      return data
    },
    readerClosed:id=>{context.openReaders.delete(Number(id))},
    editing:value=>{context.editing=value===true},
    pdfChunk:(id,offset,version,mark)=>require('./core/pdf-chunks.cjs').pdfChunk(lib,id,offset,version,mark),
    peek:id=>ipcBytes(readPdf(lib.pdfPath(lib.get(id)))),
    read:id=>{
      const item=lib.readerItem(id)
      const file=lib.pdfPath(item)
      if(!file || !fs.existsSync(file))throw Error('没有找到此 PDF，请重新添加附件')
      const bytes=readPdf(file)
      if(item.readStatus===0)lib.save({readStatus:1},id)
      return ipcBytes(bytes)
    },
    saveReader:(id,reader)=>{lib.saveReader(id,reader)},
    attach:async id=>{
      const [file]=await choose('添加 PDF 附件',['pdf'])
      if(file) return lib.attachTo(id,file)
    },
    exportPdf:async id=>{
      const item=lib.readerItem(id)
      const file=await destination('另存 PDF',path.parse(path.basename(item.pdfName||'文献.pdf')).name.replace(/[\\/:*?"<>|]/g,'_').slice(0,100),'pdf')
      if(file){fs.copyFileSync(lib.pdfPath(item),file);return true}
    },
    format:(ids,style)=>{
      const pattern=style==='bibtex'?preferences(lib).bibPattern:null
      return bib.formatRecords(ids.map(id=>withCiteKey(lib.get(id),pattern)),style)
    },
    exportText:async(text,style)=>{
      const ext=({bibtex:'bib',ris:'ris',csljson:'json',endnote:'xml',mods:'xml'})[style]||'txt'
      const file=await destination('导出引用','Citeora-'+style,ext)
      if(file){fs.writeFileSync(file,text,'utf8');return true}
    },
    backup:async()=>{
      const file=await destination('备份整个文献库','Citeora-'+new Date().toISOString().slice(0,10),'citeora')
      if(file)return backupTask({destination:file})
    },
    ...require('./core/feed-alerts.cjs').feedActions(lib,win,context),
    removeFeed:id=>lib.removeFeed(id),
    theme:dark=>win.setTitleBarOverlay(titleBar(dark)),
    storage:()=>shell.openPath(lib.root),
    external:url=>shell.openExternal(webUrl(url)),
    copy:text=>clipboard.writeText(String(text)),
    browser,
    licenses:()=>shell.openPath(app.isPackaged?path.join(process.resourcesPath,'THIRD-PARTY-NOTICES.txt'):path.join(app.getAppPath(),'THIRD-PARTY-NOTICES.txt')),
    about:()=>shell.openPath(app.isPackaged?path.join(process.resourcesPath,'LICENSE-Citeora.txt'):path.join(app.getAppPath(),'LICENSE'))
  }
  const updates=require('./core/update-actions.cjs').updateActions({
    app,win,dialog,shell,automatic:app.isPackaged&&!customProfile,
    enabled:()=>devicePreferences(lib).autoCheckUpdates,
    english,
    busy:()=>!!importTask||actions.cloudStatus().busy||actions.mirrorStatus().busy
  })
  Object.assign(actions,updates.actions)
  const timer=require('./core/dav-scheduler.cjs').davScheduler(actions,context,result=>{
    if(!win.isDestroyed()&&!win.webContents.isCrashed())win.webContents.send('cloud-sync',result)
  })
  const changes=new Set(['folder','edit','batch','import','drop','webImport','read','saveReader','readerClosed','attach',
    'compatPull','compatReadersCommit','huaweiImport','harmonyImport'])
  win.webContents.on('did-finish-load',()=>{
    context.openReaders.clear()
    context.editing=false
    timer.reset()
  })
  win.on('closed',()=>timer.stop())
  for(const [name,fn] of Object.entries(actions)) {
    ipcMain.handle('citeora:'+name,async(event,...args)=>{
      if(event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame||event.senderFrame.url!==origin) throw Error('仅允许本地文献库操作')
      // Prevent concurrent writes from a reader, timer or second action
      // while the archive worker owns the SQLite transaction.
      if(importTask)await importTask.catch(()=>{})
      const result=await fn(...args)
      if(name==='updatePrefs'&&Object.hasOwn(args[0],'autoCheckUpdates'))updates.schedule(0)
      if(name==='updatePrefs'||name==='cloudRun')desktopApp.refreshMenu()
      if(name==='cloudSave'||name==='cloudForget')timer.reset()
      else if(changes.has(name)||name==='editing'&&!context.editing||name==='pdfChunk'&&!args[1]&&args[3])timer.modified()
      return result
    })
  }
}
function start(){
  lib=new Library(path.join(app.getPath('userData'),'Library'))
  setupSession(session.defaultSession)
  setupSession(session.fromPartition('persist:research-browser'))
  Menu.setApplicationMenu(null)
  win=new BrowserWindow({
    title:'Citeora',width:1390,height:900,minWidth:960,minHeight:620,show:false,
    titleBarStyle:'hidden',titleBarOverlay:titleBar(nativeTheme.shouldUseDarkColors),
    backgroundColor:nativeTheme.shouldUseDarkColors?'#191e28':'#edf2fa',
    icon:path.join(__dirname,'ui','logo.png'),
    webPreferences:{preload:path.join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false}
  })
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  win.webContents.on('will-navigate',e=>e.preventDefault())
  win.webContents.on('will-frame-navigate',(e,details)=>{
    const url=e.url || details?.url
    if(url!==pathToFileURL(path.join(__dirname,'ui','pdfjs','pdf_viewer.html')).href) e.preventDefault()
  })
  win.on('resize',sizeBrowser)
  win.on('move',()=>nativeBrowser?.command('resize'))
  win.on('closed',()=>{nativeBrowser?.command('close');nativeBrowser=null})
  desktopApp=desktop({
    app,win,Tray,Menu,english,launchedAtLogin,settings:()=>devicePreferences(lib),
    icon:app.isPackaged?path.join(process.resourcesPath,'tray.ico'):path.join(__dirname,'..','build','icon.ico'),
    allowLogin:process.platform==='win32'&&app.isPackaged&&!customProfile
  })
  // Flush pending reader edits before Chromium tears down the renderer.
  let closing=false,readyToClose=false
  win.on('close',event=>{
    if(!closing&&!readyToClose&&desktopApp.hideOnClose(event))return
    if(importTask){
      event.preventDefault()
      if(!closing){
        closing=true
        importTask.catch(()=>{}).then(()=>{closing=false;if(!win.isDestroyed())win.close()})
      }
      return
    }
    if(readyToClose || win.webContents.isCrashed())return
    event.preventDefault()
    if(closing)return
    closing=true
    browser('close')
    const finish=()=>{
      if(readyToClose||win.isDestroyed())return
      readyToClose=true
      win.close()
    }
    const timer=setTimeout(finish,2500)
    ipcMain.once('ready-to-close',e=>{
      if(e.sender!==win.webContents)return
      clearTimeout(timer)
      finish()
    })
    win.webContents.send('save-before-close')
  })
  // Never retry indefinitely if a renderer fails repeatedly. Restart only
  // the local library page. Never reopen a failed PDF or remote URL.
  let recovered=0
  win.webContents.on('render-process-gone',async (_event,details)=>{
    if(closing||win.isDestroyed()||details.reason==='clean-exit')return
    try{
      browser('close')
      if(importTask)await importTask.catch(()=>{})
      if(closing||win.isDestroyed())return
      if(recovered&&Date.now()-recovered<60000){
        const {response}=await dialog.showMessageBox(win,{type:'warning',
          message:'文库窗口多次意外停止。请关闭其他应用，释放内存后再试。',
          buttons:['重新打开文库','退出'],defaultId:1,cancelId:1})
        if(response!==0){app.quit();return}
      }
      recovered=Date.now()
      await win.loadFile(ui)
      if(!win.isDestroyed())await dialog.showMessageBox(win,{type:'warning',
        message:details.reason==='oom'?'内存不足，文库窗口已重新打开。':'文库窗口意外停止，已重新打开。',
        detail:'请检查最近的编辑。未保存的内容可能需要重新输入。',buttons:['知道了']})
    }catch{if(!win.isDestroyed())dialog.showErrorBox('Citeora','文库窗口恢复失败，请重新启动 Citeora。')}
  })
  register()
  return win.loadFile(ui)
}
