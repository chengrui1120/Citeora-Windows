'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const vm=require('node:vm')
const source=fs.readFileSync(require.resolve('../src/ui/pdfjs/pdf_math_text.js'),'utf8')
const {convert}=vm.runInNewContext(source+'\nglobalThis.CiteoraMathText')

test('mixed prose keeps punctuation and spacing outside each formula',()=>{
  assert.equal(convert('The estimate  x_i = α + βx² is stable.'),
    'The estimate  $x_{i} = \\alpha + \\beta x^{2}$ is stable.')
  assert.equal(convert('由θ ∈ [0,π]可得 x²+y² ≤ 1。'),
    '由$\\theta \\in [0, \\pi]$可得 $x^{2} + y^{2} \\leq 1$。')
  assert.equal(convert('Given α and β, x = −1 and y ≠ 0.'),
    'Given $\\alpha$ and $\\beta$, $x = -1$ and $y \\neq 0$.')
})

test('Unicode indices, powers, scientific notation and mathematical alphabets',()=>{
  assert.equal(convert('xᵢ₊₁ = xᵢ + Δx'), '$x_{i+1} = x_{i} + \\Delta x$')
  assert.equal(convert('𝑥 ∈ ℝⁿ,  θ ≈ 3×10⁻³'), '$x \\in \\mathbb{R}^{n}$,  $\\theta \\approx 3 \\times 10^{-3}$')
  assert.equal(convert('XᵀX=I, E=mc²'), '$X^{T}X = I$, $E = mc^{2}$')
  assert.equal(convert('x̂ = −2×10^-3, F=ma'), '$\\hat{x} = -2 \\times 10^{-3}$, $F = ma$')
  assert.equal(convert('v⃗ = 0'), '$\\vec{v} = 0$')
  assert.equal(convert('A_ij, x_i^2, x′, β⁻¹'), "$A_{ij}$, $x_{i}^{2}$, $x'$, $\\beta^{-1}$")
})

test('limits, sums, grouped operands and functions preserve the expression',()=>{
  assert.equal(convert('求和 ∑ᵢ₌₁ⁿ xᵢ = S。'), '求和 $\\sum_{i=1}^{n} x_{i} = S$。')
  assert.equal(convert('∑_{k=1}^N x_k'), '$\\sum_{k = 1}^{N} x_{k}$')
  assert.equal(convert('∫₀¹ f(x)dx = 1'), '$\\int_{0}^{1} f(x)dx = 1$')
  assert.equal(convert('f(x,y) = √(x²+y²)'), '$f(x, y) = \\sqrt{x^{2} + y^{2}}$')
  assert.equal(convert('∇f(x) ≈ sin(πx)'), '$\\nabla f(x) \\approx \\sin(\\pi x)$')
})

test('plain prose, dashes, identifiers, references and prices stay literal',()=>{
  for(const s of [
    '正文和普通字母 A, B, x 及缩写 MIMO-OFDM，例见 Fig. 1(a).',
    'state-of-the-art, p-value, X-ray, C++, X-Y, A/B, 5G, 2025-11-29, 15–30%',
    'Volumes 3 - 5 (2017 - 2020), I / O, AI - ML, 978-3-16-148410-0',
    'Estimates of the parame-\nter depend on x and y [3, 5].',
    'The file_name and model_v2 cost $5 and $20.00, or ¥120 / €16.',
    'doi:10.1109/foo_x=2.123 and https://example.org/?x=1&y=2',
    '', '   \n\t', 'Η Ελλάδα και Αθήνα'
  ]) assert.equal(convert(s),s)
  assert.equal(convert(null),'')
})

test('retain existing LaTeX and leave the original row delimiters intact',()=>{
  const input='已知 $x_i$、\\(a+b\\)、\\[x^2\\] 和 $$y=3$$，求 α。\r\n结果 z=1。'
  const expected=input.replace('α','$\\alpha$').replace('z=1','$z = 1$')
  assert.equal(convert(input),expected)
  assert.equal(convert(expected),expected)
  assert.equal(convert('\\frac{a_i}{b_j} + \\sqrt{x}'),'\\frac{a_i}{b_j} + \\sqrt{x}')
  assert.equal(convert('Cost $5 and $x_i$, then y=2.'),'Cost $5 and $x_i$, then $y = 2$.')
})

test('use aligned PDF glyph geometry for raised and lowered text only',()=>{
  const base={left:0,right:8,top:1,bottom:13}
  const high={left:8,right:12,top:-2,bottom:6}
  const low={left:8,right:12,top:8,bottom:16}
  assert.equal(convert('x2',[base,high]),'$x^{2}$')
  assert.equal(convert('xi2',[base,low,high].map(rawRect=>({rawRect}))), '$x_{i}^{2}$')
  assert.equal(convert('𝑥2',[base,high]),'$x^{2}$')
  assert.equal(convert('图中 $x_i$，y2',[...Array(9).fill(null),base,high]),'图中 $x_i$，$y^{2}$')
  assert.equal(convert('x2',[base,{...high,top:3,bottom:11}]),'x2')
  assert.equal(convert('x2',[base,{...high,left:30,right:34}]),'x2')
  assert.equal(convert('x2',[base]),'x2')
  assert.equal(convert('ref2',[null,null,base,high]),'ref2')
})

test('bound malformed input and avoid quadratic rescans of long runs',{timeout:3000},()=>{
  const long='αx'.repeat(8000)
  assert.equal(convert(long),'$'+'\\alpha x'.repeat(8000)+'$')
  const broken='('.repeat(12000)
  assert.equal(convert(broken),broken)
  const oversized='β+'.repeat(25000)
  assert.equal(convert(oversized),oversized)
})
