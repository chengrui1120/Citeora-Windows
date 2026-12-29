import {$,call,report} from './common.js'
import {releaseReaders} from './tabs.js'

let state={phase:'idle'}
const errors={
  UPDATE_NETWORK:['无法连接 GitHub，请检查网络后重试。','Cannot connect to GitHub. Check your network and try again.'],
  UPDATE_RELEASE:['未找到可用的 Windows 安装包，请稍后重新检查更新。','No compatible Windows installer was found. Check again later.'],
  UPDATE_VERIFY:['安装包校验失败，请重新下载。','Installer verification failed. Download it again.'],
  UPDATE_STORAGE:['无法保存安装包，请检查磁盘空间和文件夹权限。','Cannot save the installer. Check disk space and folder permissions.'],
  UPDATE_BUSY:['正在备份或同步，请完成后再安装。','Wait for backup or sync to finish before installing.'],
  UPDATE_LAUNCH:['无法打开安装程序，请重试。','Could not open the installer. Try again.']
}

export function renderUpdate(next=state){
  state=next
  const {phase,version,size,error,progress}=state
  const en=document.documentElement.lang==='en'
  const label=(zh,english)=>en?english:zh
  const badge=$('updateAvailable')
  badge.hidden=!version
  if(version)badge.textContent=label('更新至 ','Update to ')+version
  if(!$('updateStatus'))return
  const busy=['checking','downloading','installing'].includes(phase)
  const amount=size?' · '+Math.ceil(size/1048576)+' MB':''
  const text={
    idle:'',
    checking:label('正在检查更新…','Checking for updates…'),
    current:label('已是最新版本','Citeora is up to date'),
    available:label('发现新版本 ','New version ')+version+amount,
    downloading:label('正在下载 ','Downloading ')+version+(progress?' · '+progress+'%':'…'),
    ready:label('安装包已校验，可更新至 ','Verified and ready to update to ')+version,
    installing:label('正在准备安装…','Preparing to install…')
  }
  $('updateStatus').textContent=error?(errors[error]||errors.UPDATE_NETWORK)[Number(en)]:text[phase]
  $('checkUpdates').disabled=busy||phase==='ready'
  $('downloadUpdate').hidden=phase!=='available'
  $('installUpdate').hidden=phase!=='ready'&&phase!=='installing'
  $('installUpdate').disabled=busy
  $('updateProgress').hidden=phase!=='downloading'
  if(progress)$('updateProgress').value=progress
  else $('updateProgress').removeAttribute('value')
}
export function watchUpdates(){
  window.citeora.onUpdate(renderUpdate)
  call('updateStatus').then(renderUpdate).catch(report)
}
export function bindUpdates(form){
  renderUpdate()
  for(const id of ['checkUpdates','downloadUpdate','installUpdate']){
    const button=form.querySelector('#'+id)
    button.onclick=async()=>{
      button.disabled=true
      try{
        if(id==='installUpdate')await releaseReaders()
        renderUpdate(await call(id==='checkUpdates'?'checkUpdate':id,state.version))
      }catch(err){report(err)}
      finally{button.disabled=false;renderUpdate()}
    }
  }
}
