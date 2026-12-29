// Some publishers paint each mathematical symbol as a separate monochrome
// PDF image mask. Compare its original pixels (independent of zoom/theme)
// with local, unmodified KaTeX fonts. No capture of a page or network calls.
(function (global) {
  'use strict';
  const N = 16, size = 128, upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', letters = upper + upper.toLowerCase();
  const symbols = {};
  function commands(chars, names) {
    const list = names.split(' ');
    Array.from(chars).forEach((c, i) => { symbols[c] = '\\' + list[i]; });
    return chars;
  }
  const greek = commands('αβγδεζηθικλμνξπρστυφχψωϑϵϕϖϱς',
    'alpha beta gamma delta varepsilon zeta eta theta iota kappa lambda mu nu xi pi rho sigma tau upsilon varphi chi psi omega vartheta epsilon phi varpi varrho varsigma');
  const caps = commands('ΓΔΘΛΞΠΣΥΦΨΩ', 'Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega');
  const big = commands('∑∏∫∐⋃⋂', 'sum prod int coprod bigcup bigcap');
  const ops = commands('±×÷∓⋅∘⊗⊕⊙∈∋∼≈≡≤≥∞∂∇√∀∃∅∩∪⊂⊃⊆⊇→←⇒⇔⊥∥ℓℏℜℑ′¬∝∧∨∗∠†',
    'pm times div mp cdot circ otimes oplus odot in ni sim approx equiv leq geq infty partial nabla sqrt forall exists emptyset cap cup subset supset subseteq supseteq to leftarrow Rightarrow Leftrightarrow perp parallel ell hbar Re Im prime neg propto wedge vee ast angle dagger');
  Object.assign(symbols, {'−':'-', 'ˆ':'\\hat', '˜':'\\tilde', '≠':'\\neq', '̸':'\\not', '{':'\\{', '}':'\\}'});
  const fences = '()[]{}|';
  const families = [
    ['Main-Regular', letters + '0123456789=+−.,:;<>/!ˆ˜' + fences + caps + ops],
    ['Main-Bold', letters + caps, 'mathbf'],
    ['Math-Italic', letters + greek],
    ['Math-BoldItalic', letters + greek, 'boldsymbol'],
    ['AMS-Regular', upper + '≠', 'mathbb'],
    ['Caligraphic-Regular', upper, 'mathcal'],
    ['Size1-Regular', big + fences], ['Size2-Regular', big + fences]
  ];

  // Normalize the tight alpha bounds into a small density grid. Keep aspect
  // ratio separately: a subscript and a full-size letter use the same shape.
  let sampler;
  function sample(ctx, w, h) {
    const pixels = ctx.getImageData(0, 0, w, h).data;
    let l = w, r = -1, t = h, b = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (pixels[4 * (y * w + x) + 3] < 64) continue;
      if (x < l) l = x;
      if (x > r) r = x;
      if (y < t) t = y;
      if (y > b) b = y;
    }
    if (r < l || b < t) return null;
    const width = r + 1 - l, height = b + 1 - t;
    // Resample to a common size before reducing. Otherwise a 7-pixel dot
    // and its high-resolution counterpart land in different grid cells.
    const side = 4 * N;
    if (!sampler) sampler = new OffscreenCanvas(side, side).getContext('2d', {willReadFrequently:true});
    sampler.clearRect(0, 0, side, side);
    sampler.drawImage(ctx.canvas, l, t, width, height, 0, 0, side, side);
    const square = sampler.getImageData(0, 0, side, side).data;
    const grid = new Float32Array(N * N);
    let norm = 0;
    for (let y = 0; y < side; y++) {
      const row = (y >> 2) * N;
      for (let x = 0; x < side; x++) grid[row + (x >> 2)] += square[4 * (y * side + x) + 3];
    }
    for (const value of grid) norm += value * value;
    for (let j = 0; j < grid.length; j++) grid[j] /= Math.sqrt(norm);
    return {grid, aspect: Math.log(width / height), left: l/w, right: (r+1)/w, top: t/h, bottom: (b+1)/h};
  }

  let reference;
  const cache = new WeakMap();
  const yieldToInput = () => global.scheduler?.yield?.() || new Promise(resolve => setTimeout(resolve, 0));
  function templates() {
    if (!reference) reference = Promise.all(families.map(async ([family, chars, style], i) => {
      const name = 'CiteoraSymbol' + i;
      const font = await new FontFace(name, 'url("./math_fonts/KaTeX_' + family + '.woff2")').load();
      document.fonts.add(font);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d', {willReadFrequently:true});
      ctx.font = (family.startsWith('Size') ? 48 : 104) + 'px ' + name;
      const items = [];
      for (const ch of chars) {
        if (items.length && items.length % 48 === 0) await yieldToInput();
        const metrics = ctx.measureText(ch);
        ctx.clearRect(0, 0, size, size);
        ctx.fillText(ch, 5 + metrics.actualBoundingBoxLeft, 5 + metrics.actualBoundingBoxAscent);
        const shape = sample(ctx, size, size);
        if (!shape) continue;
        const symbol = symbols[ch] || ch;
        const tex = style && /[A-Za-z]/.test(ch) ? '\\' + style + '{' + symbol + '}' :
          style && ch !== '≠' ? '\\boldsymbol{' + symbol + '}' : symbol;
        items.push({...shape, tex});
      }
      document.fonts.delete(font);
      return items;
    })).then(groups => groups.flat());
    return reference;
  }

  function recognize(ctx, image, refs) {
    const bmp = image && image.bitmap;
    if (!bmp || !bmp.width || !bmp.height) return null;
    const scale = Math.min(size / bmp.width, size / bmp.height);
    const w = Math.max(2, Math.round(scale * bmp.width)), h = Math.max(2, Math.round(scale * bmp.height));
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    const shape = sample(ctx, w, h);
    if (!shape) return null;
    let score = 0, tex = '';
    for (const ref of refs) {
      const delta = Math.abs(shape.aspect - ref.aspect);
      if (delta > 0.58) continue;
      let sim = -0.2 * delta;
      for (let i = 0; i < N * N; i++) sim += ref.grid[i] * shape.grid[i];
      if (sim > score) { score = sim; tex = ref.tex; }
    }
    return {left:shape.left, top:shape.top, right:shape.right, bottom:shape.bottom,
      tex:score > 0.73 ? tex : ''};
  }

  // Respect the PDF graphics stack. Rectangular fills are useful as
  // fraction bars only within a formula containing recognized masks.
  async function read(page, viewport, alive) {
    const O = pdfjsLib.OPS, ops = await page.getOperatorList();
    if (!alive() || ops.fnArray.length > 80000 || !ops.fnArray.includes(O.paintImageMaskXObject)) return [];
    const refs = await templates();
    if (!alive()) return [];
    const ctx = new OffscreenCanvas(size, size).getContext('2d', {willReadFrequently:true});
    const shapes = new Map(), glyphs = [], stack = [];
    let m = viewport.transform;
    const scale = viewport.scale;
    for (let i = 0; i < ops.fnArray.length; i++) {
      const f = ops.fnArray[i], a = ops.argsArray[i];
      if (f === O.save || f === O.paintFormXObjectBegin) {
        stack.push(m);
        if (f === O.paintFormXObjectBegin && a[0]) m = pdfjsLib.Util.transform(m, a[0]);
      } else if (f === O.restore || f === O.paintFormXObjectEnd) {
        m = stack.pop() || viewport.transform;
      } else if (f === O.transform) m = pdfjsLib.Util.transform(m, a);
      else if (f === O.constructPath && a[0].length === 1 && a[0][0] === O.rectangle &&
          ops.fnArray[i+1] === O.fill && !m[1] && !m[2]) {
        const [x, y, w, h] = a[1], left = m[4] + x*m[0], bottom = m[5] + y*m[3];
        if (h * -m[3] > 0 && h * -m[3] < scale && w*m[0] > 2*scale && w*m[0] < 120*scale)
          glyphs.push({tex:'-', left, bottom, right:left+w*m[0], top:bottom+h*m[3], bar:true});
      } else if (f === O.paintImageMaskXObject && !m[1] && !m[2] && m[0] > 0 && m[3] < 0) {
        const mask = a[0], key = mask.data;
        if (mask.width < 3 || mask.height < 3 || mask.width > 768 || mask.height > 768 ||
            m[0] > scale*35 || -m[3] > scale*38) continue;
        if (!shapes.has(key)) {
          if (shapes.size >= 320) break;
          const image = typeof key === 'string' ? (page.objs.has(key) && page.objs.get(key)) : mask;
          if (image && !cache.has(image)) {
            if (shapes.size && shapes.size % 24 === 0) {
              await yieldToInput();
              if (!alive()) return [];
            }
            cache.set(image, recognize(ctx, image, refs));
          }
          shapes.set(key, cache.get(image));
        }
        const hit = shapes.get(key);
        if (!hit) continue;
        const left = m[4] + m[0] * hit.left, top = m[5] + m[3] * (1-hit.top);
        // Synthetic bold is often a second/third slightly offset impression.
        if (glyphs.slice(-3).some(g => g.tex === hit.tex && Math.abs(g.left-left) < scale*0.8 &&
            Math.abs(g.top-top) < scale*0.8)) continue;
        glyphs.push({tex:hit.tex, left, top, right:m[4]+m[0]*hit.right, bottom:m[5]+m[3]*(1-hit.bottom)});
      }
      if (glyphs.length >= 3000) break;
    }
    return glyphs;
  }

  global.CiteoraMathMasks = {read};
})(globalThis);
