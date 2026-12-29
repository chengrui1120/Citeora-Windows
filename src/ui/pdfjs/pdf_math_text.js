// Convert only mathematical runs in PDF text. Graphics and the selection
// geometry stay with the reader. This file also runs without a DOM in tests.
(function (global) {
  'use strict';

  const symbols = new Map();
  function names(chars, commands) {
    const words = commands.split(' ');
    Array.from(chars).forEach((ch, i) => symbols.set(ch, '\\' + words[i]));
  }
  names('αβγδεζηθικλμνξπρστυφχψω', 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi pi rho sigma tau upsilon phi chi psi omega');
  names('ΓΔΘΛΞΠΣΥΦΨΩ', 'Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega');
  names('ϵϑϖϱςϕℓℏ∞∂∇∅∑∫∏∮', 'varepsilon vartheta varpi varrho varsigma varphi ell hbar infty partial nabla emptyset sum int prod oint');
  for (const ch of 'ℂℕℙℚℝℤ') symbols.set(ch, '\\mathbb{' + ch.normalize('NFKC') + '}');
  const ops = new Map(Object.entries({
    '=': '=', '<': '<', '>': '>', '≤': '\\leq', '≥': '\\geq', '≠': '\\neq',
    '<=': '\\leq', '>=': '\\geq', '!=': '\\neq', '≈': '\\approx', '≡': '\\equiv',
    '∈': '\\in', '∉': '\\notin', '∝': '\\propto', '⊂': '\\subset', '⊆': '\\subseteq',
    '∩': '\\cap', '∪': '\\cup', '→': '\\to', '⇒': '\\Rightarrow', '↦': '\\mapsto',
    '+': '+', '-': '-', '−': '-', '*': '*', '/': '/', '±': '\\pm', '∓': '\\mp',
    '×': '\\times', '÷': '\\div', '⋅': '\\cdot', '·': '\\cdot', '⊗': '\\otimes'
  }));
  const scripts = new Map();
  function script(chars, plain, kind) {
    Array.from(chars).forEach((ch, i) => scripts.set(ch, { kind, value: plain[i] }));
  }
  script('⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ', '0123456789+-=()ni', '^');
  script('ᵀᴴᵃᵇᶜᵈᵉᵏᵐᵖʳˢᵗᵘᵛʷˣʸᶻ', 'THabcdekmprstuvwxyz', '^');
  script('₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ', '0123456789+-=()aehijklmnoprstuvx', '_');
  const accents = new Map(Object.entries({
    '\u0302': 'hat', '\u0303': 'tilde', '\u0304': 'bar', '\u0305': 'bar',
    '\u0307': 'dot', '\u0308': 'ddot', '\u20d7': 'vec'
  }));

  // glyphs follows Array.from(text), including spaces. Require a marked
  // size AND baseline change next to a variable, not a citation after a word.
  function withScripts(text, glyphs) {
    if (!glyphs) return text;
    const chars = Array.from(text);
    const rect = i => glyphs[i]?.rawRect || glyphs[i];
    const out = [];
    for (let i = 0; i < chars.length; i++) {
      const base = rect(i), ch = chars[i];
      out.push(ch);
      if (!base || !/^[A-Za-zα-ωΑ-Ω∑∫∏)]$/.test(ch.normalize('NFKC')) || (i && /[A-Za-z]/.test(chars[i - 1]))) continue;
      const h = base.bottom - base.top;
      let kind = '';
      while (i + 1 < chars.length && /^[a-zA-Z0-9α-ω+=−-]$/.test(chars[i + 1])) {
        const r = rect(i + 1);
        if (!r || !(h > 0)) break;
        const scale = (r.bottom - r.top) / h;
        const offset = (r.top + r.bottom - base.top - base.bottom) / (2 * h);
        if (!(scale >= 0.4 && scale <= 0.86 && Math.abs(offset) >= 0.15 && Math.abs(offset) <= 0.85) ||
            r.left > rect(i).right + h * 0.45 || r.right < base.left) break;
        const next = offset < 0 ? '^' : '_';
        if (kind !== next) out.push((kind ? '}' : '') + next + '{');
        kind = next;
        out.push(chars[++i]);
      }
      if (kind) out.push('}');
    }
    return out.join('');
  }

  // Adjacent prose and punctuation terminate a run. Keep source offsets
  // so even unusual whitespace survives unchanged outside expressions.
  function convertRun(source) {
    const tokens = [];
    for (const m of source.matchAll(/[a-zA-Z]+|[\p{Script=Greek}]+|\d+(?:\.\d+)?|<=|>=|!=|\S/gu)) {
      const raw = m[0];
      const value = /^[\u{1D400}-\u{1D7FF}]$/u.test(raw) ? raw.normalize('NFKC') : raw;
      tokens.push({ value, raw, start: m.index, end: m.index + raw.length });
    }
    const at = i => tokens[i]?.value || '';
    const joined = i => i > 0 && tokens[i]?.start === tokens[i - 1].end;
    const numeric = v => /^\d/.test(v);
    const closes = new Map([['(', ')'], ['[', ']'], ['{', '}']]);
    function atom(i, depth) {
      if (depth > 6) return null;
      const v = at(i);
      let tex = symbols.get(v) || v, signal = symbols.has(v) || tokens[i]?.raw !== v;
      let end = i + 1, takesArg = /^[∑∏∫∮∂∇]$/.test(v);
      if (closes.has(v)) {
        const inner = expression(i + 1, depth + 1);
        if (!inner || at(inner.end) !== closes.get(v)) return null;
        tex = v + inner.tex + closes.get(v);
        signal = inner.signal;
        end = inner.end + 1;
      } else if (v === '√') {
        const inner = atom(end, depth + 1);
        if (!inner) return null;
        tex = '\\sqrt{' + (at(end) === '(' ? inner.tex.slice(1, -1) : inner.tex) + '}';
        signal = true;
        end = inner.end;
      } else if (/^(sin|cos|tan|exp|log|ln|lim|det|arg|min|max)$/.test(v)) {
        tex = '\\' + v;
        takesArg = true;
      } else if (!symbols.has(v) && !numeric(v) && !/^(?:[a-zA-Z]|[A-Z]{2,3}|[ijkmn]{2,3}|ma|mc|mv|hf|xy|ax|dx|dt)$/.test(v)) {
        return null;
      }
      if (joined(end) && accents.has(at(end))) {
        tex = '\\' + accents.get(at(end++)) + '{' + tex + '}';
        signal = true;
      }
      return { tex, end, signal, takesArg };
    }

    function expression(start, depth) {
      let end = start, tex = '', signal = false, takesArg = false, command = false;
      while (end < tokens.length) {
        let i = end;
        const op = ops.get(at(i)) || (depth && at(i) === ',' ? ',' : depth && at(i) === '|' ? '\\mid' : '');
        let sign = '';
        if (op) {
          if (i === start && !['-', '+', '\\pm'].includes(op)) break;
          i++;
          if (i > start + 1 && /^[-−]$/.test(at(i))) { sign = '-'; i++; }
        } else if (i > start && !joined(i) && !takesArg) break;
        const term = atom(i, depth);
        if (!term) break;
        if (end > start) {
          // A date, page range, acronym pair or unit alone is not enough.
          const spacedVars = !joined(end) && !joined(i) && /^[a-z]$/.test(at(end - 1)) && /^[a-z]$/.test(at(i));
          signal ||= op ? op !== ',' && (!['-', '/'].includes(op) || spacedVars || at(end) === '−')
            : at(i) === '(' && !numeric(at(end - 1));
          if (op) tex += op === ',' ? ', ' : ' ' + op + ' ' + sign;
          else if (!joined(i) || (command && /^[a-zA-Z]/.test(term.tex))) tex += ' ';
        } else if (op) {
          tex += op === '\\pm' ? op + ' ' : op;
          signal = op === '\\pm';
        }
        tex += term.tex;
        signal ||= term.signal;
        end = term.end;
        takesArg = term.takesArg;
        while (end < tokens.length && (joined(end) || takesArg)) {
          const mark = at(end), unicode = scripts.get(mark);
          if (unicode) {
            let body = '';
            do { body += scripts.get(at(end++)).value; }
            while (joined(end) && scripts.get(at(end))?.kind === unicode.kind);
            tex += unicode.kind + '{' + body + '}';
          } else if (mark === '_' || mark === '^') {
            const negative = /^[-−]$/.test(at(end + 1));
            const argument = atom(end + (negative ? 2 : 1), depth + 1);
            if (!argument) break;
            tex += mark + (at(end + 1) === '{' ? argument.tex : '{' + (negative ? '-' : '') + argument.tex + '}');
            end = argument.end;
          } else if (mark === '′' || mark === '″') {
            tex += mark === '′' ? "'" : "''";
            end++;
          } else break;
          signal = true;
        }
        command = end === term.end && /^\\[a-zA-Z]+$/.test(term.tex);
      }
      return end > start ? { tex, end, signal } : null;
    }

    let result = '', offset = 0;
    for (let i = 0; i < tokens.length;) {
      const math = expression(i, 0);
      if (!math) { i++; continue; }
      if (math.signal) {
        result += source.slice(offset, tokens[i].start) + '$' + math.tex + '$';
        offset = tokens[math.end - 1].end;
      }
      i = math.end;
    }
    return result + source.slice(offset);
  }

  // Recognize a price before pairing dollar signs across ordinary prose.
  const protectedText = new RegExp([
    /\$\$[^$\r\n]*\$\$/, /\$\d+(?:[.,]\d+)*(?=\s+[a-z]{2,}\b|[，。；,;:!?]|\.(?:\s|$)|$)/,
    /\$[^$\r\n]+\$/, /\\\([^\r\n]*?(?:\\\)|$)/, /\\\[[^\r\n]*?(?:\\\]|$)/, /\\[A-Za-z]+[^\r\n]*/,
    /(?:https?:\/\/|www\.|10\.\d{4,9}\/)[^\s，。；]+/, /[$€£¥]\s?\d+(?:[.,]\d+)*/, /[\r\n]+/
  ].map(re => re.source).join('|'), 'gim');

  function convert(text, glyphs) {
    const input = String(text ?? '');
    if (!input || input.length > 32768) return input;
    if (!Array.isArray(glyphs) || glyphs.length !== Array.from(input).length) glyphs = null;
    let result = '', offset = 0, position = 0;
    function append(stop) {
      const part = input.slice(offset, stop);
      if (!part) return;
      const end = glyphs ? position + Array.from(part).length : 0;
      result += convertRun(withScripts(part, glyphs && glyphs.slice(position, end)));
      position = end;
    }
    for (const m of input.matchAll(protectedText)) {
      append(m.index);
      result += m[0];
      offset = m.index + m[0].length;
      if (glyphs) position += Array.from(m[0]).length;
    }
    append(input.length);
    return result;
  }

  global.CiteoraMathText = { convert };
})(globalThis);
