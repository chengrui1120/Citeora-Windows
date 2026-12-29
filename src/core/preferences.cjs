'use strict'
// Only these non-sensitive settings can be exported or reconciled across PCs.
// No server addresses, account IDs, service selection or authorization flags.
const lists={
  theme:['system','light','dark'],accent:['blue','teal','purple','orange','rose','slate'],
  language:['zh','en','system'],readerTheme:['last','original','paper','mint','night'],
  readerZoom:['last','page','width'],readerLayout:['last','continuous','spread'],
  sidebarOrder:['library,folders,tags,feeds,sites','library,tags,folders,feeds,sites','library,feeds,sites,folders,tags','folders,library,tags,sites,feeds','library,sites,feeds,folders,tags'],
  citeStyle:['bibtex','apa','mla','chicago','ieee','gbt7714','ris','csljson','endnote','harvard','vancouver','acs','nature','aip','ama','chicago-notes','gbt-author-date','refer','refworks','mods','coins','text'],
  bibPattern:['auto','authorYear','authorYearTitle','yearAuthor','keyTitle'],
  density:['comfortable','compact'],trSource:['auto','zh-CN','zh-TW','en','ja','ko','de','fr','es','it','ru','pt','nl'],
  trTarget:['zh-CN','zh-TW','en','ja','ko','de','fr','es','it','ru','pt','nl']
}
function validPreference(k,v){
  if(k==='websites')return Array.isArray(v)&&v.length<=1000&&v.every(site=>{
    if(!site||typeof site.name!=='string'||site.name.length>200||typeof site.url!=='string'||site.url.length>5000)return false
    try{const u=new URL(site.url);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password}catch{return false}
  })
  return Object.hasOwn(lists,k)&&lists[k].includes(v)
}
function preferences(lib){
  return Object.fromEntries(lib.db.prepare('SELECT * FROM preferences').all().map(x=>[x.name,JSON.parse(x.data)]))
}
function encodePrefs(patch,valid){
  if(!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('此偏好设置不受支持')
  return Object.entries(patch).map(([name,value])=>{
    if(!valid(name,value))throw Error('此偏好设置不受支持')
    return [name,JSON.stringify(value)]
  })
}
function savePrefs(lib,patch){
  const rows=encodePrefs(patch,validPreference)
  const write=lib.db.prepare('INSERT OR REPLACE INTO preferences(name,data) VALUES (?,?)')
  for(const [name,data] of rows)write.run(name,data)
}

// Keep custom layouts off the wire. Older Windows clients only accept the
// five presets above and reject an entire cloud index with unknown settings.
const sidebarGroups=['library','folders','tags','feeds','sites']
function validSidebarGroups(groups,all=false){
  if(!Array.isArray(groups)||groups.length>sidebarGroups.length)return false
  const remaining=new Set(sidebarGroups)
  for(const key of groups)if(!remaining.delete(key))return false
  return !all||remaining.size===0
}
const deviceRules={
  linkTarget:v=>v==='internal'||v==='external'||v==='webview2',
  sidebarOrder:v=>typeof v==='string'&&validSidebarGroups(v.split(',',sidebarGroups.length+1),true),
  sidebarHidden:v=>validSidebarGroups(v),
  feedRefreshMinutes:v=>Number.isInteger(v)&&v>=0&&v<=1440,
  closeToTray:v=>typeof v==='boolean',
  startInTray:v=>typeof v==='boolean',
  autoCheckUpdates:v=>typeof v==='boolean'
}
function validDevicePreference(name,value){
  return Object.hasOwn(deviceRules,name)&&deviceRules[name](value)
}
function devicePreferences(lib){
  const result={feedRefreshMinutes:60,autoCheckUpdates:true,closeToTray:true,startInTray:true,linkTarget:'webview2'}
  const read=lib.db.prepare('SELECT data FROM local_services WHERE name=?')
  for(const name of Object.keys(deviceRules)){
    const row=read.get(name)
    if(!row)continue
    let value
    try{value=JSON.parse(row.data)}catch{continue}
    if(validDevicePreference(name,value))result[name]=value
  }
  return result
}
function saveDevicePrefs(lib,patch){
  const rows=encodePrefs(patch,validDevicePreference)
  const write=lib.db.prepare('INSERT OR REPLACE INTO local_services(name,data) VALUES (?,?)')
  for(const [name,data] of rows)write.run(name,data)
}
const isDevicePreference=name=>Object.hasOwn(deviceRules,name)
module.exports={preferences,savePrefs,validPreference,devicePreferences,saveDevicePrefs,isDevicePreference}
