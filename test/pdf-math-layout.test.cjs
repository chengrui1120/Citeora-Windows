'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
require('../src/ui/pdfjs/pdf_math_layout.js')
const { toLatex } = globalThis.CiteoraMathLayout

// Synthetic boxes only. Check translation, scaling, reverse discovery order
// and reuse of masks independently of the renderer and recognition stage.
function check(boxes, expected) {
  for (const scale of [0.7, 1, 2.5]) {
    const glyphs = boxes.map(([tex,x,y,w,h]) => Object.freeze({
      tex, left: 40+x*scale, top: 70+y*scale,
      right: 40+(x+w)*scale, bottom: 70+(y+h)*scale
    }))
    assert.equal(toLatex(glyphs,10*scale),expected)
    assert.equal(toLatex(glyphs.reverse(),10*scale),expected)
  }
}

test('math layout handles missing glyphs and invalid bounds without inventing operands',()=>{
  assert.equal(toLatex(null,10),'')
  assert.equal(toLatex([],10),'')
  assert.equal(toLatex([null,{left:0,right:1,top:NaN,bottom:1}],10),'')
  check([[null,0,0,4,7]],'\\text{?}')
})

test('mix capital and Greek symbols with subscripts',()=>{
  check([
    ['\\mathbf{X}',0,0,8,7],['\\ell',9,3.5,3,4.8],['=',15,3,7,2.6],
    ['\\mathbf{S}',25,0,5,7],['\\ell',31,3.5,3,4.8],['+',36,1,7,7],
    ['\\mathbf{N}',44,0,8,7],['\\ell',53,3.5,3,4.8]
  ],'\\mathbf{X}_{\\ell}=\\mathbf{S}_{\\ell}+\\mathbf{N}_{\\ell}')
  check([['\\beta',0,0,6,9],['\\ell',6,3.7,3,4.8],['Q',10,0,8,9]],'\\beta_{\\ell}Q')
  check([['x',0,0,4,4.5],['2',5,-4,4,4.7]],'x^{2}')
})

test('summation groups side limits and never consumes the next operand',()=>{
  check([
    ['\\sum',0,0,9,10],['L',10,-2,5,5],['\\ell',10,5.5,3,5],
    ['=',14,7.8,5,2],['1',20,5.5,3,5],['\\beta',26,0.5,6,9],
    ['\\ell',32,4,3,5],['=',42,3.7,7,2.6],['1',54,1,4,6.6]
  ],'\\sum_{\\ell=1}^{L}\\beta_{\\ell}=1')
})

test('stacked conditions, primes and two overlaid glyphs for not-equal',()=>{
  check([
    ['\\sum',0,0,9,10],['L',10,-2,5,5],
    ['\\ell',11,5,3,4.8],['\\prime',15,4,1.5,2.6],['=',18,7,5,2],['1',24,5,3,4.8],
    ['\\ell',11,12,3,4.8],['\\prime',15,11,1.5,2.6],['\\neq',18.5,12,4,6],
    ['=',18,14,5,2],['\\ell',24,12,3,4.8],
    ['S',31,0.6,6,7],['\\ell',37,4,3,4.8],['\\prime',41,4,1.5,2.6]
  ],"\\sum_{\\substack{\\ell'=1\\\\\\ell'\\neq\\ell}}^{L}S_{\\ell'}")
  check([
    ['L',11,-7,5,5],['\\sum',8,0,11,12],['k',6,14,4,5],['=',11,16,5,2],
    ['1',17,14,3,5],['x',24,4,5,4]
  ],'\\sum_{k=1}^{L}x')
})

test('only a slash crossing both equal strokes becomes a not-equal sign',()=>{
  check([
    ['\\sum',0,0,10,10],['k',11,5.6,3,5],['=',16,7.8,5,2],
    ['/',16.6,5.6,3.8,6.4],['0',23,5.6,3,5],['A',30,0.6,6,7]
  ],'\\sum_{k\\neq0}A')
  check([['x',0,2,4,4.5],['=',6,3,6,2],['a',14,2,4,4.5],['/',19,0,4,7],
    ['b',24,0,4,7]],'x=a/b')
})

test('function names use x-height lookalikes without changing capitals or variables',()=>{
  const ec = [['e',5,2,4,4.5],['c',10,2,4,4.5]]
  check([['V',0,2,4.5,4.5],...ec],'\\operatorname{vec}')
  check([['V',0,0,4.5,6.5],...ec],'Vec')
  check([['V',0,2,4.5,4.5],['+',6,1,6,6],['X',14,2,4.5,4.5]],'V+X')
  check([['m',0,2,7,4.5],['a',8,2,4,4.5],['X',13,0,6,6.5]],'maX')
})

test('a centered condition belongs to the full operator in arg max',()=>{
  check([
    ['a',0,0,4,4.5],['r',5,0,3,4.5],['g',9,0,4,6.5],
    ['m',15,0,7,4.5],['a',23,0,4,4.5],['X',28,0,5,4.5],
    ['k',18,6,3,5],['=',22,8,5,2],['1',28,6,3,5],
    ['f',36,-2.5,4,9],['(',41,-3,3,10],['k',45,-2.5,5,7],[')',51,-3,3,10]
  ],'\\arg\\max_{k=1}f(k)')
  check([['m',0,0,7,4.5],['i',7.5,1,2,5],['a',9,0,4,4.5],['x',14,0,5,4.5]],'m_{i}ax')
})

test('dotted j shares an exponent baseline with digits and shorter Greek letters',()=>{
  check([
    ['e',0,0,4,4.5],['j',5,-4.6,2,6.2],['3',8,-4.4,3,4.7],
    ['\\pi',12,-2.7,4,3],['\\omega',17,-2.7,4,3],['k',22,-2,3,3.5],['t',26,-4,3,4.3]
  ],'e^{j3\\pi\\omega_{k}t}')
})

test('fraction preserves a denominator subscript and a separate minus sign',()=>{
  check([
    ['f',0,1,5,9],['s',5,6.5,3,3],['=',12,4,7,2.6],['1',28,-1,3,5],
    ['-',25,5,9,0.4],['T',25.5,6.6,5,4.8],['s',31,10,2,2.1]
  ],'f_{s}=\\frac{1}{T_{s}}')
  check([['a',1,2,5,4],['-',8,4,6,0.5],['b',16,0,5,7]],'a-b')
})

test('hat and scripts are compounded before function names and control-word joining',()=>{
  check([['\\hat',2,-3,3,1.6],['\\mathbf{X}',0,0,8,7],['\\ell',9,3.5,3,4.8]],
    '\\hat{\\mathbf{X}}_{\\ell}')
  check([['l',0,0,2,7],['n',3,2,4,4.5],['(',8,0,3,10],['Q',12,0,8,9],[')',21,0,3,10]],
    '\\ln(Q)')
  check([['\\theta',0,0,5,7],['t',6,1,3,5]],'\\theta t')
})
