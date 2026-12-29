'use strict'
const path=require('node:path')
const {spawn}=require('node:child_process')
const {createInterface}=require('node:readline')

// Local IPC only. Page scripts have no bridge into either desktop process.
function startWebView({app,win,valid,notify}){
  const base=app.isPackaged?path.join(process.resourcesPath,'webview'):path.join(app.getAppPath(),'.scratch','webview-bin')
  const handle=win.getNativeWindowHandle().readBigUInt64LE().toString()
  const proc=spawn(path.join(base,'Citeora.WebView.exe'),[handle,String(process.pid),path.join(app.getPath('userData'),'WebView2')],{
    cwd:base,windowsHide:true,stdio:['pipe','pipe','ignore']
  })
  let closed=false,ready=false,sequence=0,url='',version=''
  const waiting=new Map()
  const startup=setTimeout(fail,18000)
  const output=createInterface({input:proc.stdout,crlfDelay:Infinity})
  function close(){
    if(closed)return
    closed=true
    clearTimeout(startup)
    for(const finish of [...waiting.values()])finish('')
    if(!proc.stdin.destroyed)proc.stdin.end('{"action":"close"}\n')
    if(proc.exitCode===null){
      const timer=setTimeout(()=>{if(proc.exitCode===null)proc.kill()},1800)
      timer.unref()
      proc.once('exit',()=>clearTimeout(timer))
    }
  }
  function fail(){
    if(closed)return
    close()
    notify({url,failed:true})
  }
  proc.on('error',fail)
  proc.on('exit',fail)
  proc.stdin.on('error',fail)
  proc.stdout.on('error',fail)
  output.on('line',line=>{
    if(closed)return
    let message
    try{message=JSON.parse(line)}catch{return fail()}
    if(message.type==='ready'){
      clearTimeout(startup)
      version=String(message.version||'').slice(0,36)
      ready=true
    }else if(message.type==='failed')fail()
    else if(message.type==='text'){
      waiting.get(message.id)?.(typeof message.value==='string'?message.value.slice(0,20000):'')
    }else if(message.type==='page'&&valid(message.url)){
      url=message.url
      notify({url,version,title:String(message.title||'').slice(0,500),blocked:!!message.blocked,
        network:!!message.network,back:!!message.back,forward:!!message.forward,loading:!!message.loading})
    }
  })
  function send(action,value,id){
    if(!closed)proc.stdin.write(JSON.stringify({action,value,id})+'\n')
  }
  function command(action,value){
    if(action==='close')return close()
    if(action==='open'){
      url=value
      notify({url,version,loading:true})
    }
    if(action==='text'){
      if(closed||!ready)return ''
      const id=++sequence
      return new Promise(resolve=>{
        const finish=text=>{clearTimeout(timer);waiting.delete(id);resolve(text)}
        const timer=setTimeout(()=>finish(''),5000)
        waiting.set(id,finish)
        send('text',null,id)
      })
    }
    if(['open','hide','show','original','resize','reload','back','forward'].includes(action))send(action,action==='open'?value:undefined)
  }
  return {command,get closed(){return closed},get url(){return url}}
}
module.exports={startWebView}
