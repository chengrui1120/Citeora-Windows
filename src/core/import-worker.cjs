'use strict'
const {parentPort,workerData}=require('node:worker_threads')
const {Library}=require('./library.cjs')
const {importJob,exportJob}=require('./backup-jobs.cjs')
const {root,files,category,destination}=workerData
let last=0
function progress(done,total){
  const now=Date.now()
  if(now-last>=100||done===total){
    parentPort.postMessage({done,total,exporting:!!destination})
    last=now
  }
}
async function run(){
  const library=new Library(root)
  try{
    if(destination){exportJob(library,destination,progress);return destination}
    return await importJob(library,files,category,progress)
  }finally{library.close()}
}
run().then(result=>parentPort.postMessage({result}),error=>parentPort.postMessage({
  failure:error.code==='ENOSPC'?'磁盘空间不足，请腾出空间后重试':error.message
}))
