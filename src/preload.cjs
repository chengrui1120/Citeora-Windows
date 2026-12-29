const { contextBridge, ipcRenderer, webUtils } = require('electron')
contextBridge.exposeInMainWorld('citeora',{
  readListBytes: (name,...args)=>['state','feedDetail'].includes(name)?ipcRenderer.invoke('citeora:'+name,...args):null,
  call: async (name,...args)=>{
    const result=await ipcRenderer.invoke('citeora:'+name,...args)
    return name==='state'||name==='feedDetail'?JSON.parse(new TextDecoder().decode(result)):result
  },
  drop: (files,category)=>ipcRenderer.invoke('citeora:drop',files.map(f=>webUtils.getPathForFile(f)).filter(Boolean),category),
  onClosing: callback=>ipcRenderer.on('save-before-close',async()=>{
    try{await callback()}finally{ipcRenderer.send('ready-to-close')}
  }),
  onImportProgress: callback=>{ipcRenderer.on('import-progress',(_,value)=>callback(value))},
  onFeedNews: callback=>{ipcRenderer.on('feed-news',(_,value)=>callback(value))},
  onFeedProgress: callback=>{ipcRenderer.on('feed-progress',(_,value)=>callback(value))},
  onUpdate: callback=>{ipcRenderer.on('app-update',(_,value)=>callback(value))},
  onCloudSync: callback=>{
    const handler=(_,value)=>callback(value)
    ipcRenderer.on('cloud-sync',handler)
    return ()=>ipcRenderer.removeListener('cloud-sync',handler)
  },
  onPage: callback=>ipcRenderer.on('page',(_,value)=>callback(value))
})
