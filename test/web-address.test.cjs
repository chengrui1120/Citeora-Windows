'use strict'
const assert=require('node:assert/strict')
const test=require('node:test')
const {webUrl}=require('../src/core/web-access.cjs')

test('IEEE document links open securely without losing sections or anchors',()=>{
  for(const suffix of ['document/7780459','document/7780459/','abstract/document/7780459','document/7780459/citations?tab=all#references']){
    const address='http://ieeexplore.ieee.org/'+suffix
    assert.equal(webUrl(address),address.replace('http:','https:'))
    assert.equal(webUrl(webUrl(address)),webUrl(address))
  }
})
test('Other hosts, custom ports and non-article links keep their scheme',()=>{
  for(const address of ['http://ieeexplore.ieee.org/rss/', 'http://ieeexplore.ieee.org:8500/document/123','http://ieeexplore.ieee.org.example.org/document/456','http://127.0.0.1/document/123']){
    assert.equal(webUrl(address),address)
  }
  for(const address of ['javascript:void(0)','file:///C:/local.pdf','https://user:pass@ieeexplore.ieee.org/document/123']){
    assert.throws(()=>webUrl(address))
  }
})
