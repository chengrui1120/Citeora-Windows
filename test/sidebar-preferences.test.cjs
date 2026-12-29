'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const {Library}=require('../src/core/library.cjs')
const {createStorage}=require('../src/core/cloud-storage.cjs')
const {syncLibrary}=require('../src/core/cloud-sync.cjs')
const {preferences,savePrefs,validPreference,devicePreferences,saveDevicePrefs}=require('../src/core/preferences.cjs')

const groups=['library','folders','tags','feeds','sites']
const defaults={feedRefreshMinutes:60,autoCheckUpdates:true,closeToTray:true,startInTray:true,linkTarget:'webview2'}
const custom={sidebarOrder:'sites,feeds,folders,tags,library',sidebarHidden:['library','tags'],feedRefreshMinutes:0,autoCheckUpdates:false,closeToTray:false,startInTray:false,linkTarget:'external'}

function setup(t){
  const scratch=path.resolve(__dirname,'..','.scratch')
  fs.mkdirSync(scratch,{recursive:true})
  const root=fs.mkdtempSync(path.join(scratch,'sidebar-'))
  const open=new Map()
  function device(name){
    open.get(name)?.close()
    const lib=new Library(path.join(root,name))
    open.set(name,lib)
    return lib
  }
  t.after(()=>{
    for(const lib of open.values())lib.close()
    assert.equal(path.dirname(root),scratch)
    assert.match(path.basename(root),/^sidebar-[\w-]+$/)
    fs.rmSync(root,{recursive:true,force:true,maxRetries:5})
  })
  return {root,device}
}

function* orders(keys){
  if(!keys.length){yield [];return}
  for(const key of keys){
    for(const rest of orders(keys.filter(k=>k!==key)))yield [key,...rest]
  }
}

test('All 120 group orders and all visibility subsets work locally, with five portable presets',t=>{
  const lib=setup(t).device('A')
  assert.deepEqual(devicePreferences(lib),defaults)
  const portable=[]
  let checked=0
  lib.transaction(()=>{
    for(const order of orders(groups)){
      checked++
      const sidebarOrder=order.join(',')
      if(validPreference('sidebarOrder',sidebarOrder))portable.push(sidebarOrder)
      saveDevicePrefs(lib,{sidebarOrder})
      assert.equal(devicePreferences(lib).sidebarOrder,sidebarOrder)
    }
    for(let mask=0;mask<32;mask++){
      const sidebarHidden=groups.filter((_,i)=>mask&(1<<i))
      saveDevicePrefs(lib,{sidebarHidden})
      assert.deepEqual(devicePreferences(lib).sidebarHidden,sidebarHidden)
    }
  })
  assert.equal(checked,120)
  assert.deepEqual(portable.sort(),[
    'library,folders,tags,feeds,sites','library,tags,folders,feeds,sites',
    'library,feeds,sites,folders,tags','folders,library,tags,sites,feeds','library,sites,feeds,folders,tags'
  ].sort())
  assert.deepEqual(preferences(lib),{})
})

test('Missing overrides fall back to the legacy order and saved overrides retain false and zero on restart',t=>{
  const {device}=setup(t)
  const a=device('A')
  const legacy={sidebarOrder:'folders,library,tags,sites,feeds',theme:'dark'}
  savePrefs(a,legacy)
  assert.deepEqual({...preferences(a),...devicePreferences(a)},{...legacy,...defaults})
  saveDevicePrefs(a,custom)
  const reopened=device('A')
  assert.deepEqual(devicePreferences(reopened),custom)
  assert.deepEqual(preferences(reopened),legacy)
  for(const feedRefreshMinutes of [1,37,1440]){
    saveDevicePrefs(reopened,{feedRefreshMinutes})
    assert.deepEqual(devicePreferences(reopened),{...custom,feedRefreshMinutes})
  }
  saveDevicePrefs(reopened,{autoCheckUpdates:true,sidebarHidden:[]})
  assert.deepEqual(devicePreferences(reopened),{...custom,feedRefreshMinutes:1440,autoCheckUpdates:true,sidebarHidden:[]})
})

test('Unreadable or invalid local values fall back to defaults without exposing unrelated services',t=>{
  const lib=setup(t).device('A')
  const insert=lib.db.prepare('INSERT INTO local_services(name,data) VALUES(?,?)')
  insert.run('sidebarOrder','"tags,feeds"')
  insert.run('sidebarHidden','["sites","sites"]')
  insert.run('feedRefreshMinutes','-10')
  insert.run('autoCheckUpdates','broken JSON')
  insert.run('feedAlertMode','"app"')
  assert.deepEqual(devicePreferences(lib),defaults)
})

test('Invalid patches cannot partially change preferences or overwrite other local services',t=>{
  const lib=setup(t).device('A')
  saveDevicePrefs(lib,custom)
  savePrefs(lib,{language:'zh'})
  const invalid={
    linkTarget:[null,'',true,'browser','file:'],
    sidebarOrder:[null,groups,'','library,folders,tags,sites','library,folders,tags,feeds,feeds',
      'library,folders,tags,feeds,unknown','library,folders,tags,feeds, sites',groups.join(',')+','],
    sidebarHidden:[null,'feeds',['unknown'],['feeds','feeds'],[''],[2],new Array(1),[...groups,'tags']],
    feedRefreshMinutes:[null,'60',true,NaN,Infinity,1.5,-1,1441],
    autoCheckUpdates:[null,0,1,'true'],
    startInTray:[null,0,'true'],closeToTray:[null,1,'false'],autoStart:[true,false],
    cloud:[{}],feedAlertMode:['off'],theme:['light'],constructor:['value']
  }
  for(const [key,values] of Object.entries(invalid)){
    for(const value of values){
      const preceding=key==='autoCheckUpdates'?{feedRefreshMinutes:15}:{autoCheckUpdates:true}
      assert.throws(()=>saveDevicePrefs(lib,{...preceding,[key]:value}),/不受支持/)
      assert.deepEqual(devicePreferences(lib),custom)
    }
  }
  for(const [key,value] of Object.entries(custom)){
    assert.throws(()=>savePrefs(lib,{language:'en',[key]:value}),/不受支持/)
    assert.deepEqual(preferences(lib),{language:'zh'})
  }
})

test('Folder sync shares legacy preferences only and respects different local layouts',async t=>{
  const {root,device}=setup(t)
  const a=device('A'),b=device('B')
  const storage=createStorage({type:'folder',folder:root})
  const sync=lib=>syncLibrary(lib,storage,'sidebar-test')
  const legacy={sidebarOrder:'library,sites,feeds,folders,tags',language:'en'}
  savePrefs(a,legacy)
  saveDevicePrefs(a,custom)
  await sync(a)
  const heads=await storage.list('heads')
  assert.equal(heads.length,1)
  const {records}=JSON.parse(await storage.get('heads/'+heads[0],1024*1024))
  assert.deepEqual(Object.fromEntries(records.map(r=>[r.value.name,r.value.data])),legacy)
  await sync(b)
  assert.deepEqual(preferences(b),legacy)
  assert.deepEqual(devicePreferences(b),defaults)
  saveDevicePrefs(b,{sidebarHidden:['sites'],feedRefreshMinutes:15})
  assert.equal((await sync(b)).changed,false)
  assert.equal((await sync(a)).changed,false)
  assert.deepEqual(devicePreferences(a),custom)
})
