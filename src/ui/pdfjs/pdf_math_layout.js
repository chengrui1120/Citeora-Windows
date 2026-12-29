// Assemble the recognized glyphs of one formula. Coordinates are ink bounds
// (y increases downwards), not font boxes. Never invent a missing operand.
(function (global) {
  'use strict';

  const operators = /^(?:[+=<>×−-]|\\(?:times|cdot|in|notin|pm|mp|ne|neq|leq?|geq?|approx|equiv|otimes|odot|oplus|circ|to))$/;
  const large = /^\\(?:sum|prod|int|bigcup|bigcap)$/;
  const fences = /^[()[\]|]$/;
  const names = /^(?:sin|cos|tan|log|ln|exp|lim|max|min|det|arg|sup|inf|dim|ker)$/;
  const named = /^(?:diag|tr|vec|rank|argmax|argmin|Re|Im)$/;
  const byX = (a, b) => a.x - b.x || a.top - b.top;
  const join = parts => parts.map((part, i) =>
    i && /^[A-Za-z]/.test(part) && /\\[A-Za-z]+$/.test(parts[i - 1]) ? ' ' + part : part).join('');

  // Approximate the mathematical axis in terms of the glyph's own height.
  // This works equally for a regular capital and a smaller script capital.
  function axis(tex, top, h) {
    if (operators.test(tex) || large.test(tex) || fences.test(tex)) return top + h / 2;
    const symbol = tex.replace(/^\\(?:mathbf|mathit|mathrm|mathbb)\{(.)\}$/, '$1');
    // The dot on j balances the descender, including in small exponents.
    if (/^(?:[Qfj]|\\(?:beta|phi|psi|xi|zeta))$/.test(symbol)) return top + h * 0.5;
    if (/^(?:[gpqy]|\\(?:eta|rho|mu|gamma|chi))$/.test(symbol)) return top + h * 0.31;
    if (/^(?:[acemnorsuvwxz]|\\(?:alpha|pi|nu|tau|sigma|omega|epsilon))$/.test(symbol)) return top + h * 0.43;
    return top + h * 0.64;
  }

  // The slash in a not-equal sign and the strokes of a hat can be separate
  // image masks. Associate them before deciding which glyphs are scripts.
  function decorations(items, em) {
    for (const g of items) {
      if (g.tex === '/' || /^\\(?:ne|neq|not)$/.test(g.tex)) {
        const eq = items.find(c => c.tex === '=' && Math.abs(c.x - g.x) < em * 0.14 &&
          Math.abs(c.y - (g.top + g.bottom) / 2) < em * 0.12 &&
          (g.tex !== '/' || (g.top < c.top && g.bottom > c.bottom && g.left < c.x && g.right > c.x)));
        if (eq) { g.used = true; eq.tex = '\\neq'; }
      }
      const prime = g.tex === '\\prime' || g.tex === "'";
      if (!prime && !/^\\(?:hat|tilde|bar|vec|dot)$/.test(g.tex)) continue;
      let base, best = em * 0.55;
      for (const c of items) {
        if (c === g || c.used || operators.test(c.tex) || c.tex === '\\prime') continue;
        const dx = prime ? g.left - c.right : g.x - c.x;
        const dy = prime ? g.bottom - c.top - c.h * 0.26 : c.top - g.bottom;
        const distance = Math.abs(dx) + Math.abs(dy);
        if (distance < best && (prime ? c.x < g.x : g.bottom <= c.top + em * 0.12)) {
          best = distance;
          base = c;
        }
      }
      if (base) {
        base.tex = prime ? base.tex + "'" : g.tex + '{' + base.tex + '}';
        g.used = true;
      }
    }
    return items.filter(g => !g.used);
  }

  function fractions(items, em, depth) {
    // Fold inner (shorter) rules first. A minus sign without both an
    // aligned numerator and denominator is always left as a minus.
    const bars = items.filter(g => g.tex === '-' && g.h < em * 0.17 && g.w >= em * 0.24)
      .sort((a, b) => a.w - b.w);
    for (const bar of bars) {
      if (bar.used) continue;
      const above = [], below = [];
      for (const g of items) {
        if (g === bar || g.used || g.x < bar.left || g.x > bar.right ||
            Math.abs(g.y - bar.y) > em * 1.25) continue;
        if (g.bottom <= bar.top + em * 0.06) above.push(g);
        if (g.top >= bar.bottom - em * 0.06) below.push(g);
      }
      if (!above.length || !below.length) continue;
      bar.tex = '\\frac{' + layout(above, em * 0.72, depth + 1) + '}{' +
        layout(below, em * 0.72, depth + 1) + '}';
      for (const g of above.concat(below)) g.used = true;
      bar.compound = true;
    }
    return items.filter(g => !g.used);
  }

  function mainAxis(items, em) {
    // Full-size letters and operators carry more weight than their scripts.
    // A weighted median is insensitive to a tall stack of summation limits.
    const sorted = items.slice().sort((a, b) => a.y - b.y);
    let total = 0;
    for (const g of sorted) {
      g.weight = large.test(g.tex) ? 8 : g.compound ? 2 :
        Math.pow(Math.min(1.2, Math.max(g.h, operators.test(g.tex) ? g.w : 0) / em), 3);
      // A short lowercase base must also anchor a selected exponential
      // fragment when the exponent contains several taller characters.
      if (g === items[0] && g.h > em * 0.28) g.weight += 0.6;
      total += g.weight;
    }
    for (const g of sorted) {
      total -= g.weight * 2;
      if (total <= 0) return g.y;
    }
    return sorted[0].y;
  }

  function script(items, em, depth) {
    if (!items.length) return '';
    const rows = [];
    for (const g of items.slice().sort((a, b) => a.y - b.y)) {
      let row = rows[rows.length - 1];
      if (!row || g.y - row[0].y > em * 0.48) rows.push(row = []);
      row.push(g);
    }
    const lines = rows.map(row => layout(row.sort(byX), em * 0.7, depth + 1));
    return lines.length === 1 ? lines[0] : '\\substack{' + lines.join('\\\\') + '}';
  }

  function functions(groups, em) {
    for (let i = 0; i < groups.length; i++) {
      let word = '', end = i, name;
      for (let j = i; j < groups.length && j < i + 6; j++) {
        const { base, sub, sup } = groups[j];
        const gap = j > i ? base.left - groups[j - 1].base.right : 0;
        if (!/^[A-Za-z]$/.test(base.tex) || gap > em * (word === 'arg' ? 0.14 : 0.24)) break;
        // V/v and X/x can have identical outlines. Only fold x-height
        // lookalikes inside a recognized function, never a lone variable.
        word += /^[VX]$/.test(base.tex) && base.h < em * 0.55 ? base.tex.toLowerCase() : base.tex;
        if (names.test(word) || named.test(word)) {
          end = j;
          name = names.test(word) ? '\\' + word : '\\operatorname{' + word + '}';
        }
        // A limit centered below max may initially belong to m or a.
        // A side script between letters still terminates the word.
        if (sup.length || sub.some(g => g.top < base.bottom)) break;
      }
      if (name) {
        groups[end].base.tex = name;
        const prefix = groups.splice(i, end - i);
        groups[i].sub.unshift(...prefix.flatMap(group => group.sub));
      }
    }
    return groups;
  }

  function layout(items, em, depth) {
    if (items.length < 2 || depth > 5 || items.length > 512) return join(items.map(g => g.tex));
    items = fractions(decorations(items, em), em, depth);
    if (!items.length) return '';
    const y = mainAxis(items, em);
    const groups = [], displaced = [];
    for (const g of items) {
      const tolerance = g.h > em * 0.59 ? 0.22 : 0.145;
      if (Math.abs(g.y - y) <= tolerance * em || /^[.,;:]$/.test(g.tex)) {
        groups.push({ base: g, sub: [], sup: [] });
      } else displaced.push(g);
    }
    let pos = 0;
    for (const g of displaced) {
      while (pos + 1 < groups.length && groups[pos + 1].base.x < g.x) pos++;
      let owner = groups[pos];
      // Display-style limits can start to the left of the summation sign.
      const next = groups[pos + 1]?.base;
      if (next && large.test(next.tex) && g.x >= next.left - em * 0.4 &&
          Math.abs(g.y - next.y) > em * 0.5) owner = groups[pos + 1];
      (g.y > y ? owner.sub : owner.sup).push(g);
    }
    return join(functions(groups, em).map(({ base, sub, sup }) => base.tex +
      (sub.length ? '_{' + script(sub, em, depth) + '}' : '') +
      (sup.length ? '^{' + script(sup, em, depth) + '}' : '')));
  }

  function toLatex(glyphs, em) {
    if (!Array.isArray(glyphs) || !Number.isFinite(em) || em <= 0) return '';
    const items = [];
    for (const g of glyphs) {
      if (!g) continue;
      const { left, right, top, bottom } = g;
      if (![left, right, top, bottom].every(Number.isFinite) || right <= left || bottom <= top) continue;
      const tex = typeof g.tex === 'string' && g.tex.trim() || '\\text{?}';
      const h = bottom - top;
      items.push({ left, right, top, bottom, tex, h, w: right - left,
        x: (left + right) / 2, y: axis(tex, top, h) });
    }
    return layout(items.sort(byX), em, 0);
  }

  global.CiteoraMathLayout = { toLatex };
})(globalThis);
