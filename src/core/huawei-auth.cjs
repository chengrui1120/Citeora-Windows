'use strict'
// Public client. Only the main process ever sees the verifier or access token.
const {randomBytes,createHash}=require('node:crypto')
const http=require('node:http')
const endpoint='https://oauth-login.cloud.huawei.com/oauth2/v3/'
const cancelError=()=>Error('已取消华为账号授权')
const scopes={
  applicationData:'https://www.huawei.com/auth/drive.appdata',
  drive:'https://www.huawei.com/auth/drive.readonly'
}
function validate(input={}){
  const clientId=String(input.clientId||'').trim()
  if(!/^[A-Za-z0-9._-]{4,128}$/.test(clientId)||/^com\.citeora\./i.test(clientId))
    throw Error('请填写华为开发者后台的 OAuth Client ID，不能使用应用包名')
  const redirectUri=String(input.redirectUri||'').trim()
  let redirect
  try{redirect=new URL(redirectUri)}catch{throw Error('请填写已在华为开发者后台登记的完整回调地址')}
  const loop=redirect.protocol==='http:'&&redirect.hostname==='127.0.0.1'&&Number(redirect.port)>=1024
  if(!/^https?:\/\/[^/]/i.test(redirectUri)||(!loop&&redirect.protocol!=='https:')||redirect.username||redirect.password||/[?#\\\s]/.test(redirectUri)||redirectUri.length>1024)
    throw Error('回调地址须为自有 HTTPS 地址或带端口的 http://127.0.0.1 地址，不能包含参数或片段')
  const container=input.container
  if(typeof container!=='string'||!Object.hasOwn(scopes,container))throw Error('请选择授权范围')
  return {clientId,redirectUri,container}
}
function authorizeRequest(input){
  const config=validate(input)
  const verifier=randomBytes(48).toString('base64url')
  const state=randomBytes(24).toString('hex')
  const url=new URL('authorize',endpoint)
  url.search=new URLSearchParams({
    response_type:'code',client_id:config.clientId,redirect_uri:config.redirectUri,
    scope:'openid '+scopes[config.container],state,nonce:randomBytes(24).toString('hex'),
    code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url'),
    display:'page',access_type:'online'
  })
  return {config,url:url.href,state,verifier}
}
function callbackMatches(base,value){
  try{
    const expected=new URL(base),actual=new URL(value)
    return !actual.username&&!actual.password&&!actual.hash&&actual.origin===expected.origin&&actual.pathname===expected.pathname
  }catch{return false}
}
function callbackCode(request,value){
  if(!callbackMatches(request.config.redirectUri,value))throw Error('华为授权回调地址不匹配')
  const params=new URL(value).searchParams
  if(params.getAll('state').length!==1||params.get('state')!==request.state)throw Error('授权请求已失效，请重新登录')
  if(params.has('error'))throw Error(params.get('error')==='access_denied'?'未同意华为账号授权':'华为授权未完成，请核对应用、回调地址及云空间权限')
  if(params.getAll('code').length!==1||!params.get('code')||params.get('code').length>8192)throw Error('华为未返回有效的授权码')
  return params.get('code')
}
async function exchange(request,callback,{fetchImpl=fetch,signal}={}){
  const {config,verifier}=request
  const body=new URLSearchParams({grant_type:'authorization_code',code:callbackCode(request,callback),
    client_id:config.clientId,redirect_uri:config.redirectUri,code_verifier:verifier})
  let response,data
  try {
    response=await fetchImpl(endpoint+'token',{method:'POST',body,headers:{'Content-Type':'application/x-www-form-urlencoded'},
      signal:AbortSignal.any([AbortSignal.timeout(30000),...(signal?[signal]:[])]),redirect:'error',credentials:'omit',cache:'no-store'})
    data=await response.json()
  } catch {throw signal?.aborted?cancelError():Error('无法连接华为授权服务，或服务返回格式异常')}
  if(signal?.aborted)throw cancelError()
  if(!response.ok||typeof data?.access_token!=='string'||!data.access_token||/[\r\n]/.test(data.access_token)||
    (data.token_type&&!/^bearer$/i.test(data.token_type)))
    throw Error('华为授权未成功，请核对 Client ID、回调地址及 PKCE 配置（HTTP '+response.status+'）')
  const expires=Math.min(3600,Number(data.expires_in??3600))
  if(!Number.isFinite(expires)||expires<10)throw Error('华为授权已过期，请重新登录')
  return {token:data.access_token,expiresAt:Date.now()+(expires-5)*1000}
}

// Listen only on a registered IPv4 loopback address, and only while signing in.
function loopback(request,openExternal,signal){
  const redirect=new URL(request.config.redirectUri)
  return new Promise((resolve,reject)=>{
    let done=false
    const server=http.createServer({requestTimeout:10000,headersTimeout:10000},(req,res)=>{
      let url
      try{url=new URL(req.url,redirect.origin)}catch{}
      res.setHeader('Cache-Control','no-store')
      res.setHeader('Referrer-Policy','no-referrer')
      res.setHeader('Content-Type','text/plain; charset=utf-8')
      if(done||req.method!=='GET'||req.headers.host!==redirect.host||!url||
         !callbackMatches(redirect,url)||url.searchParams.get('state')!==request.state){
        res.writeHead(404).end('请求无效')
        return
      }
      res.setHeader('Connection','close')
      res.end('授权结果已交给 Citeora，请返回 Windows 应用查看。')
      finish(null,url.href)
    })
    function finish(err,value){
      if(done)return
      done=true
      signal.removeEventListener('abort',abort)
      server.close()
      if(err)server.closeAllConnections()
      if(err)reject(err)
      else resolve(value)
    }
    const abort=()=>finish(cancelError())
    if(signal.aborted)return abort()
    signal.addEventListener('abort',abort,{once:true})
    server.on('error',()=>finish(Error('无法监听本机回调端口，请核对已登记端口是否可用')))
    server.listen(Number(redirect.port),'127.0.0.1',async()=>{
      try {if(!done)await openExternal(request.url)}
      catch{finish(Error('无法打开系统浏览器'))}
    })
  })
}

// A registered HTTPS return URL is caught before navigation. This temporary
// session has no preload, IPC bridge, persistent cookies, downloads or popups.
function loginWindow(request,{BrowserWindow,session,parent},signal){
  const partition='huawei-login-'+randomBytes(16).toString('hex')
  const isolated=session.fromPartition(partition,{cache:false})
  isolated.setPermissionRequestHandler((_contents,_permission,cb)=>cb(false))
  isolated.setPermissionCheckHandler(()=>false)
  isolated.on('will-download',event=>event.preventDefault())
  return new Promise((resolve,reject)=>{
    const win=new BrowserWindow({parent,modal:true,title:'华为账号登录 · oauth-login.cloud.huawei.com',width:750,height:790,
      autoHideMenuBar:true,webPreferences:{session:isolated,nodeIntegration:false,contextIsolation:true,
        sandbox:true,webSecurity:true,webviewTag:false,devTools:false,allowRunningInsecureContent:false}})
    let done=false
    function finish(err,value){
      if(done)return
      done=true
      signal.removeEventListener('abort',abort)
      if(!win.isDestroyed())win.destroy()
      isolated.webRequest.onBeforeRequest(null)
      isolated.clearStorageData().catch(()=>{})
      if(err)reject(err)
      else resolve(value)
    }
    const abort=()=>finish(cancelError())
    if(signal.aborted)return abort()
    signal.addEventListener('abort',abort,{once:true})
    win.once('closed',abort)
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
    win.on('page-title-updated',e=>e.preventDefault())
    win.webContents.on('did-navigate',(_event,href)=>{
      if(!done)win.setTitle('华为账号登录 · '+new URL(href).hostname)
    })
    isolated.webRequest.onBeforeRequest((details,cb)=>{
      if(done)return cb({cancel:true})
      if(details.resourceType!=='mainFrame')return cb({})
      if(callbackMatches(request.config.redirectUri,details.url)){
        cb({cancel:true})
        finish(null,details.url)
        return
      }
      const url=new URL(details.url)
      const allow=url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
        /(^|\.)(huawei\.com|huawei\.com\.cn|hicloud\.com|huaweicloud\.com)$/.test(url.hostname)
      cb({cancel:!allow})
      if(!allow)finish(Error('登录跳转被阻止，请核对华为应用回调地址'))
    })
    win.loadURL(request.url).catch(()=>finish(Error('无法打开华为官方授权页，请检查网络和回调地址')))
  })
}
async function login(input,context,signal){
  const request=authorizeRequest(input)
  const callback=new URL(request.config.redirectUri).protocol==='http:'
    ?await loopback(request,url=>context.shell.openExternal(url),signal)
    :await loginWindow(request,context,signal)
  return exchange(request,callback,{signal})
}
module.exports={validate,authorizeRequest,callbackMatches,callbackCode,exchange,loopback,login,loginWindow}
