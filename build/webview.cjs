'use strict'
// .NET Framework and the Windows compiler are part of Windows 10/11.
// Only redistribute the SDK adapter and loader, never a private browser profile.
const fs=require('node:fs')
const path=require('node:path')
const {execFileSync}=require('node:child_process')
const {createHash}=require('node:crypto')
const AdmZip=require('adm-zip')
if(process.platform!=='win32')throw Error('The embedded WebView2 host must be built on Windows.')
const sdk='1.0.4402.50'
const expected='ce932a5fc2e49a050839434eec3d31f8ff0b7cb8e2ffcc79cb541b256f4b1f2b'
const name='microsoft.web.webview2.'+sdk+'.nupkg'
const url='https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/'+sdk+'/'+name
const root=path.resolve(__dirname,'..','.scratch')
const out=path.join(root,'webview-bin'),cache=path.join(root,name)
const system=process.env.SystemRoot
const csc=path.join(system,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
const run={windowsHide:true,stdio:'inherit'}
fs.mkdirSync(out,{recursive:true})
function verified(file){
  return fs.existsSync(file)&&createHash('sha256').update(fs.readFileSync(file)).digest('hex')===expected
}
if(!verified(cache)){
  const temp=cache+'.'+process.pid+'.part'
  execFileSync(path.join(system,'System32','curl.exe'),[
    '--fail','--silent','--show-error','--location','--proto','=https','--retry','2',
    '--max-time','90','--output',temp,url
  ],run)
  if(!verified(temp))throw Error('WebView2 SDK checksum mismatch')
  fs.renameSync(temp,cache)
}
const zip=new AdmZip(cache)
for(const [source,target] of [
  ['lib/net462/Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.Core.dll'],
  ['runtimes/win-x64/native/WebView2Loader.dll','WebView2Loader.dll'],
  ['LICENSE.txt','LICENSE.txt'],['NOTICE.txt','NOTICE.txt']
]){
  const data=zip.readFile(source)
  if(!data?.length)throw Error('Missing SDK file: '+source)
  const file=path.join(out,target)
  if(!fs.existsSync(file)||!fs.readFileSync(file).equals(data))fs.writeFileSync(file,data)
}
execFileSync(csc,[
  '/nologo','/optimize+','/platform:x64','/target:winexe','/out:'+path.join(out,'Citeora.WebView.exe'),
  '/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:System.Web.Extensions.dll',
  '/r:'+path.join(out,'Microsoft.Web.WebView2.Core.dll'),path.join(__dirname,'WebViewHost.cs')
],run)
console.log('Built Windows x64 WebView2 host with SDK '+sdk)
