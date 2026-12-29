// Reconstruct plain text with LaTeX for copying and translation. Keep the PDF
// character offsets, original quote, selection geometry and annotations intact.
(function (global) {
  'use strict';
  function prepare(model, page) {
    if (!model || !page || !model.chars.length) return;
    const alive = () => model.shell._citeoraTextModel === model && model.shell._pdfPage === page &&
      model.shell.isConnected;
    // Ordinary text-only pages do not need a second PDF operator list.
    if (!model.rows.some(r => {
      if (r.equationRects || r.beforeRects || r.runs.length > 1) return true;
      const run = r.runs[0], em = r.typicalHeight;
      if (r.left < run.left || r.right > run.right) return true;
      return run.chars.some((c,i,a) => (i && c.rawRect.left - a[i-1].rawRect.right > em*0.3) ||
        (c.ignorable && c.rawRect.width > em*0.5));
    })) return;
    model.mathReady = CiteoraMathMasks.read(page, model.viewport, alive).then(glyphs => {
      if (alive()) model.mathGlyphs = glyphs;
    }).catch(() => { model.mathGlyphs = []; });
  }

  function layout(glyphs, em) {
    // Do not promote an isolated rule or an unrecognizable graphic to math.
    if (!glyphs.some(g => !g.bar && g.tex) || glyphs.length > 512) return '';
    return CiteoraMathLayout.toLatex(glyphs, em);
  }

  function display(bands, em) {
    // A split band above or below a large operator often contains only
    // its limits. Associate these with the nearest full line of the proof.
    const lines = bands.filter(b => b.bottom-b.top >= em * 0.73 && b.right-b.left > em * 1.6);
    if (!lines.length) return layout(bands.flatMap(b => b.glyphs), em);
    for (const band of bands) {
      if (lines.includes(band)) continue;
      const distance = b => {
        const overOperator = b.glyphs.some(g => /^\\(?:sum|int|prod)$/.test(g.tex) &&
          g.left < band.right && g.right > band.left);
        return Math.abs(b.top+b.bottom-band.top-band.bottom) * (overOperator ? 0.45 : 1);
      };
      const near = lines.reduce((a,b) => distance(a) <= distance(b) ? a : b);
      near.glyphs.push(...band.glyphs);
    }
    const parts = lines.map(line => layout(line.glyphs, em)).filter(Boolean);
    return parts.length > 1 ? '\\begin{aligned}' + parts.join(' \\\\ ') + '\\end{aligned}' : parts.join('');
  }

  // Build insertion sites only inside the selected region. A formula on the
  // far side of a column gutter or a clipped endpoint must not leak into it.
  function selectedLines(model, range) {
    const chars = model.reading || model.chars;
    const lines = [], sites = [];
    const start = Math.min(range.anchorOffset, range.headOffset);
    const end = Math.max(range.anchorOffset, range.headOffset);
    let bands = [];
    for (const rect of range.rects) {
      if (rect.equation) { bands.push({...rect, glyphs:[]}); continue; }
      if (rect.lowerLimit || rect.lineId === undefined) continue;
      const row = model.rows[rect.lineId], em = row.typicalHeight;
      const first = row.runs[0], last = row.runs[row.runs.length-1];
      const from = Math.max(start, first.readStart), to = Math.min(end, last.readStart + last.chars.length);
      if (from >= to) continue;
      const line = {from, to, em, bands, gaps:[], row};
      sites.push(...bands);
      bands = [];
      lines.push(line);
      if (!model.mathGlyphs?.length) continue;
      let left = rect.left;
      function gap(right, i) {
        if (right - left < em*0.16) return;
        const site = {left, right, top:row.top, bottom:row.bottom, i, glyphs:[]};
        line.gaps.push(site);
        sites.push(site);
      }
      for (let i = from; i < to; i++) {
        if (chars[i].ignorable) continue;
        const r = chars[i].rawRect;
        gap(r.left, i);
        left = Math.max(left, r.right);
      }
      gap(rect.right, to);
      if (row.limits) for (const limit of row.limits) {
        const site = line.gaps.find(s => s.left <= limit.left + em*0.2 && s.right >= limit.right - em*0.2);
        if (site) site.limit = limit;
      }
    }
    // At small zoom levels ink detection can split one formula into two
    // fragments on the same baseline. Reconnect only within one column.
    for (let i = 1; i < lines.length; i++) {
      const prev = lines[i-1], next = lines[i];
      const tail = prev.gaps.at(-1), head = next.gaps[0];
      if (!tail || !head || tail.i !== prev.to || head.i !== next.from ||
          prev.row.rightColumn !== next.row.rightColumn ||
          Math.abs(prev.row.centerY-next.row.centerY) > prev.em*0.25 ||
          head.left < tail.left || head.left - tail.right > prev.em*1.8) continue;
      tail.right = head.right;
      head.right = head.left;
    }
    // Bucket the sites by height so long selections need no all-pairs scan.
    if (model.mathGlyphs?.length && sites.length) {
      const bucket = Math.max(1, model.viewport.scale*12), byY = new Map();
      for (const site of sites) {
        const lo = Math.floor(site.top/bucket)-1, hi = Math.floor((site.limit?.bottom || site.bottom)/bucket)+1;
        for (let y = lo; y <= hi; y++) {
          if (!byY.has(y)) byY.set(y, []);
          byY.get(y).push(site);
        }
      }
      for (const g of model.mathGlyphs) {
        const x = (g.left+g.right)/2, y = (g.top+g.bottom)/2;
        let best, score = Infinity;
        for (const site of byY.get(Math.floor(y/bucket)) || []) {
          const h = site.bottom-site.top;
          if (x < site.left || x > site.right) continue;
          const lim = site.limit;
          const distance = lim && x >= lim.left && x <= lim.right && y >= lim.top && y <= lim.bottom ?
            0 : Math.abs(y - (site.top+site.bottom)/2) / h;
          if (distance < score && distance < (site.equation ? 0.72 : 0.84)) {
            best = site;
            score = distance;
          }
        }
        if (best) best.glyphs.push(g);
      }
    }
    return lines;
  }

  function textPart(chars, from, to) {
    let text = '';
    const glyphs = [];
    for (let i = from; i < to; i++) {
      const c = chars[i];
      if (i > from && c.lineId !== chars[i-1].lineId && !/\s$/.test(text) && !/^[\s,.;:!?)]/.test(c.c)) {
        text += ' ';
        glyphs.push(null);
      }
      text += c.c;
      glyphs.push(c);
    }
    return CiteoraMathText.convert(text, glyphs);
  }

  function renderLine(line, chars) {
    let offset = line.from, result = '';
    const block = display(line.bands, line.em);
    if (block) result = '$$' + block + '$$ ';
    for (const gap of line.gaps) {
      const tex = layout(gap.glyphs, line.em);
      if (!tex) continue;
      result += textPart(chars, offset, gap.i).trimEnd();
      if (result && !/[\s([“‘\p{Script=Han}]$/u.test(result)) result += ' ';
      result += '$' + tex + '$';
      if (gap.i < line.to && !/^[\s,.;:!?%)\]”’\p{Script=Han}，。；：、！？）]/u.test(chars[gap.i].c)) result += ' ';
      offset = gap.i;
    }
    return result + textPart(chars, offset, line.to);
  }

  function copy(captured, pagesHost) {
    const flatten = CiteoraPdfSelection.clipboardText;
    try {
      const lines = [];
      for (const range of captured.ranges) {
        const model = pagesHost.querySelector('.page-shell[data-page="' + range.page + '"]')?._citeoraTextModel;
        if (!model) return flatten(captured.text);
        const chars = model.reading || model.chars;
        for (const line of selectedLines(model, range)) {
          const text = renderLine(line, chars);
          const last = lines.length - 1;
          // A wrapped right-hand side is still one inline equation.
          if (last >= 0 && /[=+-]\$\s*$/.test(lines[last]) && /^\$[^$]/.test(text)) {
            lines[last] = lines[last].trimEnd().slice(0,-1) + text.slice(1);
          } else lines.push(text);
        }
      }
      const text = flatten(lines.join('\n'));
      if (text && text.includes('$')) return text;
    } catch { /* Leave standard copy available for an incomplete text layer. */ }
    return flatten(captured.text);
  }
  function pending(captured, pagesHost) {
    const tasks = [];
    for (const range of captured.ranges) {
      const model = pagesHost.querySelector('.page-shell[data-page="' + range.page + '"]')?._citeoraTextModel;
      if (model?.mathReady && !model.mathGlyphs) tasks.push(model.mathReady);
    }
    return tasks.length ? Promise.all(tasks) : null;
  }
  global.CiteoraMathCopy = {prepare, copy, pending};
})(globalThis);
