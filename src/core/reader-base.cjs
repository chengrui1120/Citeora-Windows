'use strict'
const {isDeepStrictEqual:equal}=require('node:util')

// This table is deliberately local to a WebDAV target and a particular
// PDF revision. It is not part of any export or preference sync.
function bases(lib){
  lib.db.exec('CREATE TABLE IF NOT EXISTS reader_bases (source TEXT NOT NULL, itemId INTEGER NOT NULL, digest TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(source,itemId,digest))')
  lib.db.exec('CREATE TRIGGER IF NOT EXISTS remove_reader_base AFTER DELETE ON items BEGIN DELETE FROM reader_bases WHERE itemId=OLD.id; END')
  const get=lib.db.prepare('SELECT data FROM reader_bases WHERE source=? AND itemId=? AND digest=?')
  const put=lib.db.prepare('INSERT OR REPLACE INTO reader_bases VALUES(?,?,?,?)')
  return {
    read(source,local){
      const row=get.get(source,local.id,local.hash)
      return row?JSON.parse(row.data):null
    },
    write(source,local,data){
      put.run(source,local.id,local.hash,JSON.stringify(data))
    }
  }
}
function fromPull(lib,source,local,remote,identity,fingerprint){
  if(!remote.hash||remote.hash!==local.hash)return
  const {sharedReader}=require('./reader-merge.cjs')
  const reader=sharedReader(local.reader||{})
  if(!equal(reader,sharedReader(remote.reader||{})))return
  bases(lib).write(source,local,{reader,identity,localRest:fingerprint(local,true),remoteRest:fingerprint(remote,true)})
}
module.exports={bases,fromPull}
