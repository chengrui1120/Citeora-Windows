'use strict'

// Remote numeric IDs belong to the exporting device. Persist placement keys,
// and translate every relation to local IDs before comparing two snapshots.
const {isDeepStrictEqual:equal}=require('node:util')
const norm=name=>String(name||'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')
const key=c=>c._row?.placement?.key||''
const fields=c=>({name:c.name.trim(),parentId:c.parentId||0,sortOrder:c.sortOrder||0})
function table(rows){
  const map=new Map()
  for(const row of rows){
    if(!Number.isSafeInteger(row.id)||row.id<=0||map.has(row.id)||!norm(row.name))
      throw Error('分类编号或名称异常，已停止同步')
    map.set(row.id,row)
  }
  return map
}
function paths(rows){
  const map=table(rows), index=new Map(), visiting=new Set()
  function path(row){
    if(!row)return ''
    if(index.has(row.id))return index.get(row.id)
    if(visiting.has(row.id)||visiting.size>128||(row.parentId&&!map.has(row.parentId)))
      throw Error('分类层级不完整或存在循环，已停止同步')
    visiting.add(row.id)
    const p=path(map.get(row.parentId))+'/'+encodeURIComponent(norm(row.name))
    visiting.delete(row.id)
    index.set(row.id,p)
    return p
  }
  for(const c of rows)path(c)
  if(new Set(index.values()).size!==rows.length)throw Error('同一层有重名分类，请先在对应设备上重命名')
  return index
}

function planFolders(local,remote,base,sequence,report){
  const here=table(local),there=table(remote),leftPaths=paths(local),rightPaths=paths(remote)
  const byPath=new Map(local.map(c=>[leftPaths.get(c.id),c.id]))
  const oldKeys=new Map(base.filter(c=>c.key).map(c=>[c.key,c]))
  const oldPaths=new Map(base.map(c=>[c.path,c]))
  const oldIds=new Map(base.map(c=>[c.id,c]))
  const l2r=new Map([[0,0]]),r2l=new Map([[0,0]]),blockedLocal=new Set(),blockedRemote=new Set()
  const link=(l,r)=>{
    if(l2r.has(l)||r2l.has(r))throw Error('无法唯一匹配分类，请核对两端的分类名称')
    l2r.set(l,r)
    r2l.set(r,l)
  }
  let nextLocal=local.reduce((n,c)=>Math.max(n,c.id),sequence)
  let nextRemote=remote.reduce((n,c)=>Math.max(n,c.id),0)
  const next=new Map(base.map(c=>[c.id,c]))
  // Resolve stable identities first, so an unrelated incoming folder cannot
  // take over the old path of a renamed or moved folder.
  const currentKeys=new Map(remote.filter(r=>key(r)).map(r=>[key(r),r.id]))
  if(currentKeys.size!==remote.filter(r=>key(r)).length)throw Error('有重复的云端分类标识，请核对分类')
  for(const r of remote){
    const samePath=oldPaths.get(rightPaths.get(r.id))
    const prior=oldKeys.get(key(r))||(!key(r)||!samePath?.key?samePath:null)
    if(!prior)continue
    if(here.has(prior.id))link(prior.id,r.id)
    else blockedRemote.add(r.id)
  }
  for(const r of remote){
    if(r2l.has(r.id)||blockedRemote.has(r.id))continue
    const id=byPath.get(rightPaths.get(r.id))
    const old=oldIds.get(id)
    if(old?.key&&key(r)&&old.key!==key(r)&&!currentKeys.has(old.key)){
      blockedRemote.add(r.id)
      report('分类“'+r.name+'”已重新创建，已保留两端分类')
      continue
    }
    link(id&&!l2r.has(id)?id:++nextLocal,r.id)
  }
  for(const l of local){
    if(l2r.has(l.id))continue
    if(oldIds.has(l.id)){
      blockedLocal.add(l.id)
      report('云端分类“'+l.name+'”已移除，保留本机分类')
    }
    else link(l.id,++nextRemote)
  }
  const localWrites=[],bindings=[],out=remote.slice()
  const offsets=new Map(out.map((c,i)=>[c.id,i]))
  let uploads=0
  for(const [id,rid] of l2r){
    if(!id)continue
    const l=here.get(id),r=there.get(rid),prior=oldIds.get(id)?.value
    const a=l&&fields(l),b=r&&{...fields(r),parentId:r2l.get(r.parentId)}
    if((b&&b.parentId===undefined)||(a&&!l2r.has(a.parentId))){
      throw Error('分类的上级已被移除，请先核对两端分类')
    }
    const value={...(b||a)}
    let conflict=false
    if(a&&b&&prior){
      for(const name of Object.keys(a)){
        if(a[name]===b[name]||a[name]===prior[name])continue
        if(b[name]===prior[name])value[name]=a[name]
        else if(name!=='sortOrder')conflict=true
      }
    }
    if(conflict){report('分类“'+l.name+'”在两端有不同修改');continue}
    if(!equal(value,a))localWrites.push({id,...value,new:!l})
    if(!equal(value,b)){
      const change={...r,...value,id:rid,parentId:l2r.get(value.parentId)}
      if(r)out[offsets.get(rid)]=change
      else out.push(change)
      uploads++
    }
    bindings.push({id,rid,value})
  }
  const finalLocal=new Map(here)
  for(const row of localWrites)finalLocal.set(row.id,row)
  paths([...finalLocal.values()])
  const finalPaths=paths(out)
  function save(finalFolders){
    const remoteById=table(finalFolders)
    for(const {id,rid,value} of bindings){
      const dest=remoteById.get(rid)
      if(!dest)throw Error('写入后无法匹配分类')
      next.set(id,{id,key:key(dest),path:finalPaths.get(rid),value})
    }
    return [...next.values()]
  }
  function translate(ids,map){
    return [...new Set(ids.map(id=>{
      if(!map.has(id)||!id)throw Error('部分文献所属分类已被移除，请先核对两端分类')
      return map.get(id)
    }))].sort((a,b)=>a-b)
  }
  return {out,uploads,localWrites,save,
    toLocal:ids=>translate(ids,r2l),toRemote:ids=>translate(ids,l2r),
    missingLocal:ids=>ids.some(id=>blockedLocal.has(id)),
    missingRemote:ids=>ids.some(id=>blockedRemote.has(id))}
}

function applyFolders(lib,rows){
  const create=lib.db.prepare('INSERT INTO collections(id,name,parentId,sortOrder) VALUES(?,?,?,?)')
  const update=lib.db.prepare('UPDATE collections SET name=?,parentId=?,sortOrder=? WHERE id=?')
  for(const c of rows){
    if(c.new)create.run(c.id,c.name,c.parentId,c.sortOrder)
    else update.run(c.name,c.parentId,c.sortOrder,c.id)
  }
}
module.exports={planFolders,applyFolders}
