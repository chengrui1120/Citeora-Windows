'use strict'

// Only run while this profile is open. The legacy Windows-only timer is
// independent, and never opts existing users into cross-platform publishing.
function davScheduler(actions,context,notify,{start=1500,edit=5000,poll=180000,retry=30000}={}){
  let timer,deadline=0,stopped=false,runActive=false,pending=false,failures=0
  function clear(){
    clearTimeout(timer)
    deadline=0
    timer=undefined
  }
  function enabled(){
    if(stopped)return false
    const c=actions.cloudStatus()
    return c.configured&&c.type==='webdav'&&c.auto&&c.harmonySync
  }
  function schedule(ms){
    if(stopped)return
    clear()
    deadline=Date.now()+ms
    timer=setTimeout(tick,ms)
    timer.unref?.()
  }
  function reset(){
    clear()
    pending=false
    failures=0
    if(enabled())schedule(start)
  }
  function modified(){
    if(!enabled())return
    if(runActive){pending=true;return}
    if(!deadline||deadline>Date.now()+edit)schedule(edit)
  }
  async function tick(){
    clear()
    if(!enabled())return
    if(context.importing||context.editing||actions.cloudStatus().busy){schedule(edit);return}
    runActive=true
    pending=false
    let wait=poll
    try{
      const message=await actions.cloudRun()
      failures=0
      if(!stopped)notify({message,changed:!!context.lastCloudChange,error:false})
    }catch(error){
      const local=error.code==='DAV_LOCAL_CHANGED'
      wait=local?edit:Math.min(poll,retry*2**Math.min(failures++,4))
      if(!stopped&&!local)notify({message:error.message,changed:false,error:true})
    }finally{
      runActive=false
      if(enabled())schedule(pending&&!failures?edit:wait)
    }
  }
  return {reset,modified,stop(){stopped=true;clear()}}
}
module.exports={davScheduler}
