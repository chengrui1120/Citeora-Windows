'use strict'
const {translate,supportsProvider}=require('./translation.cjs')
const {preferences,validPreference,savePrefs}=require('./preferences.cjs')

// Older Windows clients reject an entire synced index with unknown language
// codes. Keep extended dialects and consent settings only on this device.
const extraLanguages=new Set(['en-US','en-GB','pt-BR','ar','hi','th','vi','id','ms','tr','pl','sv','da','fi','no','el','he','uk','cs','hu','ro'])
const numberIn=(n,lo,hi,def)=>Number.isInteger(n)&&n>=lo&&n<=hi?n:def
const defaults={endpoint:'',model:'',region:'',domain:''}
function translationSettings({lib,read,save,protect,reveal,checkEndpoint}){
  function state(){
    const old=read('translation')
    const provider=supportsProvider(old.provider)?old.provider:'google'
    // 2.5.2 had a single profile. Preserve its encrypted key as-is until
    // the user changes this service's address or explicitly clears the key.
    const profiles=old.profiles||{[provider]:{endpoint:old.endpoint||'',model:old.model||'',secret:old.secret||''}}
    return {old,provider,profiles}
  }
  function fields(raw){
    const entry={}
    for(const name of Object.keys(defaults)){
      const v=raw[name]??''
      if(typeof v!=='string'||v.length>(name==='endpoint'?2048:256)||/[\r\n\0]/.test(v))throw Error('请检查翻译服务设置')
      entry[name]=v.trim()
    }
    return entry
  }
  function translationStatus(){
    const {old,provider,profiles}=state(),p=preferences(lib)
    const visible={}
    for(const [id,config] of Object.entries(profiles)){
      if(supportsProvider(id))visible[id]={provider:id,...fields(config),hasKey:!!config.secret}
    }
    return {provider,...defaults,hasKey:false,...visible[provider],profiles:visible,
      source:old.source||p.trSource||'auto',target:old.target||p.trTarget||'zh-CN',
      fallbacks:old.fallbacks||[],pdfAuto:old.pdfAuto===true,pdfWords:old.pdfWords!==false,
      pdfDelay:numberIn(old.pdfDelay,300,3000,800),pdfMin:numberIn(old.pdfMin,1,100,3)}
  }
  function profile(input,profiles,testing){
    const {provider,key='',forgetKey=false}=input
    if(!supportsProvider(provider)||typeof key!=='string'||key.length>8192)throw Error('无效的服务')
    const values=fields(input)
    checkEndpoint(values.endpoint)
    const prev=profiles[provider]
    const retained=!forgetKey&&prev?.endpoint===values.endpoint?prev.secret||'':''
    if(testing)return {provider,...values,key:forgetKey?'':key||reveal(retained)}
    return {...values,secret:forgetKey?'':key?protect(key):retained}
  }
  function translationSave(input){
    const {profiles}=state(),{provider,source,target}=input
    const config=profile(input,profiles,false)
    const patch={},local={}
    for(const [name,code] of Object.entries({source,target})){
      const k=name==='source'?'trSource':'trTarget'
      if(validPreference(k,code))patch[k]=code
      else if(extraLanguages.has(code))local[name]=code
      else throw Error('请选择有效的翻译语言')
    }
    if(source===target)throw Error('请选择与原文不同的目标语言。')
    const picks=Array.isArray(input.fallbacks)?input.fallbacks:[]
    const fallbacks=[...new Set(picks.filter(id=>supportsProvider(id)&&id!==provider))].slice(0,2)
    lib.transaction(()=>{
      savePrefs(lib,patch)
      save('translation',{provider,profiles:{...profiles,[provider]:config},...local,fallbacks,
        pdfAuto:input.pdfAuto===true&&!input.forgetKey,pdfWords:input.pdfWords!==false,
        pdfDelay:numberIn(input.pdfDelay,300,3000,800),pdfMin:numberIn(input.pdfMin,1,100,3)})
    })
  }
  function translationTest(input){
    const config=profile(input,state().profiles,true)
    return translate({...config,source:'en',target:'zh-CN',text:'Hello, world!'})
  }
  function run({text,source,target,provider,automatic=false}){
    const current=state(),id=provider??current.provider
    if(!supportsProvider(id))throw Error('无效的服务')
    if(automatic&&(current.old.pdfAuto!==true||id!==current.provider))throw Error('自动翻译已关闭')
    const config=current.profiles[id]||{}
    return translate({provider:id,...fields(config),key:reveal(config.secret),text,source,target})
  }
  return {translationStatus,translationSave,translationTest,translate:run}
}
module.exports={translationSettings}
