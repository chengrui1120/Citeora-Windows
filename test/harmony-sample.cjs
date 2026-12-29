'use strict'
// A tiny synthetic external library. The output is local to the Windows project.
const {fixture}=require('./fixtures/cloud-pdf.cjs')
const {pdfHash}=require('../src/core/library.cjs')
const {scanFolder}=require('../src/core/harmony-folder.cjs')
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
async function run(){
  const root=path.resolve(__dirname,'../release/Citeora-Harmony-Sample')
  const group={id:1,parentId:0,name:'联调样例',sortOrder:1,dateAdded:1700000000000}
  const folder=path.join(root,group.name,'A18C034D')
  const pdf=fixture('SAMPLE-01')
  const attachment={id:'A18C034D',itemId:1,fileName:'Sample.pdf',relativePath:'Storage/A18C034D/Sample.pdf',
    isPrimary:true,fileSize:pdf.length,mimeType:'application/pdf',createdTime:1700000000000}
  const meta={schemaVersion:1,itemKey:attachment.id,item:{id:1,title:'Citeora 文件夹联调样例 01',author:'Citeora',year:2026,
    itemType:'report',summary:'仅用于确认文件夹传输与字段识别。',isStarred:true,readStatus:1,hasPrimaryAttachment:true,
    dateAdded:1700000000000,dateModified:1700000000000,deletedAt:0},
    tags:[{id:1,name:'联调样例',color:0,count:1}],collections:[group],
    notes:[{id:1,articleId:1,type:'item',content:'测试笔记 SAMPLE-01',dateAdded:1700000000000,dateModified:1700000000000}],
    generatedAt:1700000000000,attachment,attachments:[attachment],
    publicationCopies:[{id:attachment.id,fileName:attachment.fileName,digest:pdfHash(pdf)}]}
  if(!fs.existsSync(root)){
    fs.mkdirSync(folder,{recursive:true})
    fs.writeFileSync(path.join(folder,attachment.fileName),pdf,{flag:'wx'})
    fs.writeFileSync(path.join(folder,'metadata.json'),JSON.stringify(meta,null,2),{flag:'wx'})
  }
  const scan=await scanFolder(root)
  assert.equal(scan.items.length,1)
  assert.equal(scan.collections.length,1)
  assert.equal(scan.items[0].notes,meta.notes[0].content)
  assert.deepEqual(await scan.items[0].getPdf(),pdf)
  assert.equal(scan.warnings.length,0)
  console.log('PASS sample',root)
}
run().catch(err=>{console.error(err);process.exitCode=1})

